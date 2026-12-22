/**
 * Beat detection for cutting to music. Pure functions on a mono signal: the renderer decodes the audio (bass only, so kicks
 * stand out) and hands the samples here, which keeps this testable with a synthetic click track.
 */

export interface BeatGrid {
  bpm: number;
  /** Seconds, one per beat, evenly spaced from the first beat that fits the music. */
  beats: number[];
  /** Position of the first beat in seconds. */
  offset: number;
  duration: number;
  /** 0..1: how clearly the music has a pulse. Low means the grid is a guess and cuts may feel off. */
  confidence: number;
}

export const MIN_BPM = 70;
export const MAX_BPM = 180;
const HOP_SECONDS = 0.0116; // about 11.6 ms: fine enough to place a cut within a frame at 30 fps

/** Loudness per short hop. */
export function envelope(samples: ArrayLike<number>, sampleRate: number): { values: Float64Array; hop: number } {
  const hopSize = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
  const n = Math.floor(samples.length / hopSize);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < hopSize; j++) {
      const s = samples[i * hopSize + j] ?? 0;
      sum += s * s;
    }
    values[i] = Math.sqrt(sum / hopSize);
  }
  return { values, hop: hopSize / sampleRate };
}

/** How much louder each hop is than the recent past. Half-wave rectified, so only rises count. */
export function onsetStrength(env: Float64Array): Float64Array {
  const out = new Float64Array(env.length);
  const window = 12;
  const compress = (v: number) => Math.log1p(v * 40);
  for (let i = 1; i < env.length; i++) {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - window); k < i; k++) {
      sum += compress(env[k]!);
      count++;
    }
    out[i] = Math.max(0, compress(env[i]!) - sum / Math.max(1, count));
  }
  return out;
}

/** The tempo whose spacing repeats most in the onset strength, with a mild preference for 90..170 (the range dance music lives in). */
export function estimateBpm(onsets: Float64Array, hop: number): { bpm: number; score: number } {
  const minLag = Math.max(1, Math.floor(60 / MAX_BPM / hop));
  const maxLag = Math.min(onsets.length - 1, Math.ceil(60 / MIN_BPM / hop));
  if (maxLag <= minLag) return { bpm: 120, score: 0 };
  let mean = 0;
  for (const v of onsets) mean += v;
  mean /= onsets.length || 1;
  const centred = Float64Array.from(onsets, (v) => v - mean);
  let total = 0;
  for (const v of centred) total += v * v;
  // No pulse at all (silence, flat noise): say so with a neutral tempo instead of a random one.
  if (total < 1e-9) return { bpm: 120, score: 0 };

  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    for (let i = lag; i < centred.length; i++) sum += centred[i]! * centred[i - lag]!;
    scores[lag] = sum / (centred.length - lag || 1);
  }
  let best = minLag;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 / (lag * hop);
    const weight = bpm >= 90 && bpm <= 170 ? 1 : 0.8;
    const s = scores[lag]! * weight;
    if (s > bestScore) {
      bestScore = s;
      best = lag;
    }
  }
  // Parabolic interpolation around the peak for a sub-hop lag.
  const a = scores[best - 1] ?? 0;
  const b = scores[best]!;
  const c = scores[best + 1] ?? 0;
  const denom = a - 2 * b + c;
  const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
  const lag = best + Math.max(-0.5, Math.min(0.5, shift));
  const norm = total / (centred.length || 1);
  return { bpm: 60 / (lag * hop), score: norm > 0 ? Math.max(0, Math.min(1, bestScore / norm)) : 0 };
}

/** The grid offset (seconds from the start) where beats at `period` seconds land on the strongest onsets. */
export function bestOffset(onsets: Float64Array, hop: number, period: number): number {
  const steps = 48;
  let best = 0;
  let bestScore = -Infinity;
  for (let s = 0; s < steps; s++) {
    const offset = (s / steps) * period;
    let sum = 0;
    for (let t = offset; t < onsets.length * hop; t += period) {
      const i = Math.round(t / hop);
      // A small neighbourhood, so a hop of jitter does not lose the hit.
      sum += Math.max(onsets[i] ?? 0, onsets[i - 1] ?? 0, onsets[i + 1] ?? 0);
    }
    if (sum > bestScore) {
      bestScore = sum;
      best = offset;
    }
  }
  return best;
}

/** A beat grid from the samples of a track (mono, ideally low-passed). `bpm` overrides the estimate. */
export function detectBeats(samples: ArrayLike<number>, sampleRate: number, opts: { bpm?: number } = {}): BeatGrid {
  const duration = samples.length / sampleRate;
  const { values, hop } = envelope(samples, sampleRate);
  const onsets = onsetStrength(values);
  const estimate = opts.bpm ? { bpm: opts.bpm, score: 1 } : estimateBpm(onsets, hop);
  const period = 60 / estimate.bpm;
  const offset = bestOffset(onsets, hop, period);
  return { bpm: estimate.bpm, beats: gridBeats(estimate.bpm, offset, duration), offset, duration, confidence: estimate.score };
}

/** Evenly spaced beats from `offset` to `duration`. */
export function gridBeats(bpm: number, offset: number, duration: number): number[] {
  const period = 60 / bpm;
  const out: number[] = [];
  for (let t = offset; t < duration - 1e-6; t += period) out.push(Number(t.toFixed(4)));
  return out;
}
