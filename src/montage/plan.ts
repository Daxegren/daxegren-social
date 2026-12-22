import { gridBeats } from "./beats.js";

/** How the speed changes inside one cut. */
export type RampKind = "none" | "slowmo" | "punch" | "speedup";

/** Rhythm of the cuts, as the number of beats each cut lasts. Every preset adds up to whole bars (4 beats). */
export const CUT_PATTERNS = {
  calm: [4, 2, 2],
  mixed: [2, 2, 1, 1, 2, 4],
  fast: [1, 1, 2, 1, 1, 2, 2, 2, 1, 1, 2],
} as const;
export type CutPattern = keyof typeof CUT_PATTERNS;

/** Speed through a cut, in six equal steps. Together they read as a smooth ramp when the steps are short. */
const CURVES: Record<Exclude<RampKind, "none">, number[]> = {
  slowmo: [1, 0.7, 0.4, 0.4, 0.7, 1],
  punch: [0.4, 0.4, 0.5, 1.8, 2, 1.2],
  speedup: [1, 1.2, 1.5, 1.8, 2.1, 2.4],
};

export interface Piece {
  /** How long it plays in the finished video. */
  outDuration: number;
  /** 1 = normal, 0.5 = half speed. */
  speed: number;
}

export interface Segment {
  /** Index into the clips. */
  clip: number;
  /** Where in the clip it starts, in the clip's own seconds. */
  srcStart: number;
  outStart: number;
  outDuration: number;
  beats: number;
  ramp: RampKind;
  pieces: Piece[];
  /** Starts on the first beat of a bar. Gets a thud and a flash. */
  downbeat: boolean;
}

export interface SfxCue {
  kind: "whoosh" | "impact";
  /** When the sound should be loudest, in seconds. */
  at: number;
}

export interface MontagePlan {
  bpm: number;
  duration: number;
  segments: Segment[];
  sfx: SfxCue[];
  /** Stretches of the video that show generated material, for the label. */
  labelled: Array<{ start: number; end: number }>;
}

export interface PlanClip {
  duration: number;
  /** Generated material. Default true: it is labelled unless you say it is your own. */
  ai?: boolean;
}

export interface PlanInput {
  bpm: number;
  clips: PlanClip[];
  /** Wanted length. The result is whole bars, so it can be a little shorter. Default 15. */
  duration?: number;
  pattern?: CutPattern;
  /** "auto" puts ramps on the long cuts; "off" keeps every cut at normal speed. */
  ramps?: "auto" | "off";
}

export const MIN_DURATION = 4;
export const MAX_DURATION = 60;

export function rampPieces(kind: RampKind, outDuration: number): Piece[] {
  if (kind === "none") return [{ outDuration, speed: 1 }];
  const curve = CURVES[kind];
  return curve.map((speed) => ({ outDuration: outDuration / curve.length, speed }));
}

/** How much of the clip a cut uses up. */
export function consumed(pieces: Piece[]): number {
  return pieces.reduce((sum, p) => sum + p.outDuration * p.speed, 0);
}

/** Cuts on the beat, clip after clip, with ramps and sound cues. Deterministic: the same input gives the same plan. */
export function planMontage(input: PlanInput): MontagePlan {
  if (input.clips.length === 0) throw new Error("a montage needs at least one clip");
  if (!(input.bpm >= 40 && input.bpm <= 240)) throw new Error("the tempo must be between 40 and 240 BPM");
  const period = 60 / input.bpm;
  const wanted = Math.min(MAX_DURATION, Math.max(MIN_DURATION, input.duration ?? 15));
  const bars = Math.max(1, Math.floor(wanted / (period * 4)));
  const totalBeats = bars * 4;
  const pattern = CUT_PATTERNS[input.pattern ?? "mixed"];

  // Cut lengths in beats, cycling the pattern and trimming the last cut to fit.
  const lengths: number[] = [];
  let used = 0;
  for (let i = 0; used < totalBeats; i++) {
    const beats = Math.min(pattern[i % pattern.length]!, totalBeats - used);
    lengths.push(beats);
    used += beats;
  }

  const cursor = input.clips.map(() => 0);
  const segments: Segment[] = [];
  const beatTimes = gridBeats(input.bpm, 0, totalBeats * period + period);
  let beat = 0;
  let previous = -1;
  for (const [i, beats] of lengths.entries()) {
    // Next clip in turn, but never the same one twice in a row when there is a choice.
    let clip = (previous + 1) % input.clips.length;
    if (input.clips.length > 1 && clip === previous) clip = (clip + 1) % input.clips.length;
    previous = clip;

    const outStart = beatTimes[beat]!;
    const outDuration = beats * period;
    const last = i === lengths.length - 1;
    const ramp: RampKind = input.ramps === "off" || last ? "none" : beats >= 4 ? "slowmo" : beats === 2 && i % 4 === 1 ? "punch" : "none";
    const pieces = rampPieces(ramp, outDuration);
    const need = consumed(pieces);
    const clipLength = input.clips[clip]!.duration;
    // Consecutive windows of a clip, wrapping to the start when it runs out.
    let srcStart = cursor[clip]!;
    if (srcStart + need > clipLength) srcStart = 0;
    cursor[clip] = srcStart + need + 0.15;
    segments.push({ clip, srcStart: Number(srcStart.toFixed(3)), outStart: Number(outStart.toFixed(4)), outDuration: Number(outDuration.toFixed(4)), beats, ramp, pieces, downbeat: beat % 4 === 0 });
    beat += beats;
  }

  const duration = Number((totalBeats * period).toFixed(4));
  const sfx: SfxCue[] = [];
  for (const [i, s] of segments.entries()) {
    if (i === 0) {
      sfx.push({ kind: "impact", at: 0 });
      continue;
    }
    if (segments[i - 1]!.beats >= 2) sfx.push({ kind: "whoosh", at: s.outStart });
    if (s.downbeat) sfx.push({ kind: "impact", at: s.outStart });
  }

  const labelled: MontagePlan["labelled"] = [];
  for (const s of segments) {
    if (input.clips[s.clip]!.ai === false) continue;
    const end = s.outStart + s.outDuration;
    const prev = labelled[labelled.length - 1];
    if (prev && Math.abs(prev.end - s.outStart) < 1e-3) prev.end = end;
    else labelled.push({ start: s.outStart, end });
  }
  return { bpm: input.bpm, duration, segments, sfx, labelled };
}
