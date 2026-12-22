import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_BRAND, type Brand } from "../carousel/render.js";
import { detectBeats, type BeatGrid } from "./beats.js";
import { BADGE, LOWER_CARD, MONTAGE_HEIGHT, MONTAGE_WIDTH, renderBadge, renderLowerCard, renderTitleCard, TITLE_CARD, type CardStyle } from "./cards.js";
import { planMontage, type CutPattern, type MontagePlan } from "./plan.js";

const execFileAsync = promisify(execFile);
const FPS = 30;
/** Analysing more than this of a track adds nothing and costs time. */
const ANALYSE_SECONDS = 90;
const ANALYSE_RATE = 11025;
export const MAX_CLIPS = 12;
export const MAX_CARDS = 8;
export const MAX_SFX = 40;

export type MontageGrade = "none" | "clean" | "punchy" | "dark" | "warm";
export const GRADES: MontageGrade[] = ["none", "clean", "punchy", "dark", "warm"];

/** One filter chain per look. Every one is a plain ffmpeg chain, so a look can be tuned without touching the rest. */
const GRADE_FILTERS: Record<MontageGrade, string> = {
  none: "null",
  clean: "eq=contrast=1.05:saturation=1.08,unsharp=5:5:0.4:5:5:0",
  punchy: "eq=contrast=1.14:saturation=1.18:brightness=-0.02,curves=m='0/0 0.18/0.12 0.5/0.5 0.85/0.9 1/1',unsharp=5:5:0.6:5:5:0,vignette=PI/5,noise=alls=6:allf=t",
  dark: "eq=contrast=1.2:saturation=0.85:brightness=-0.06,colorbalance=rs=-0.05:bs=0.08:rh=0.06:bh=-0.04,vignette=PI/4,noise=alls=7:allf=t",
  warm: "eq=contrast=1.1:saturation=1.12,colorbalance=rs=0.06:gs=0.01:bs=-0.06:rh=0.05:bh=-0.05,vignette=PI/6",
};

export interface MontageClip {
  bytes: Uint8Array;
  /** Generated material is labelled as such. Set false for your own footage. Default true. */
  ai?: boolean;
  name?: string;
}

export interface MontageMusic {
  bytes: Uint8Array;
  name?: string;
  /** Skip this far into the track (it is moved to the nearest beat). */
  start?: number;
}

export interface MontageCard {
  text: string;
  /** When it appears, in seconds or in beats from the start (one of the two). */
  at?: number;
  atBeat?: number;
  /** How long it stays, in seconds or in beats. Default 2 beats. */
  seconds?: number;
  beats?: number;
  /** title: big and central. lower: a line low in the picture. Default title. */
  style?: CardStyle;
}

export interface MontageInput {
  clips: MontageClip[];
  /** The track the cuts follow. Without it, give `bpm` and the video gets sound effects only. */
  music?: MontageMusic;
  bpm?: number;
  /** Wanted length in seconds. The result is whole bars. Default 15. */
  duration?: number;
  pattern?: CutPattern;
  ramps?: "auto" | "off";
  grade?: MontageGrade;
  cards?: MontageCard[];
  /** Whoosh on cuts and a thud on the first beat of each bar. Default true. */
  sfx?: boolean;
  /** The label over generated material. Default "AI-genererad". `false` removes it (only for material that is not generated). */
  aiLabel?: string | false;
  brand?: Brand;
}

export interface MontageResult {
  /** An MP4 (H.264 + AAC), 1080x1920. */
  bytes: Uint8Array;
  plan: MontagePlan;
  /** What the beat detection found, when there was music. */
  grid?: BeatGrid;
}

/** Cuts clips together to music. Swap implementations without touching the engine. */
export interface MontageRenderer {
  render(input: MontageInput): Promise<MontageResult>;
}

interface Cue {
  kind: "whoosh" | "impact";
  /** Seconds into the file where the sound peaks. */
  peak: number;
  gain: number;
}
const SFX: Record<"whoosh" | "impact", { cue: Cue; args: string[] }> = {
  whoosh: {
    cue: { kind: "whoosh", peak: 0.4, gain: 0.45 },
    args: ["-f", "lavfi", "-i", "anoisesrc=d=0.6:c=pink:r=44100:a=0.8,highpass=f=500,lowpass=f=9000,afade=t=in:st=0:d=0.4:curve=qua,afade=t=out:st=0.4:d=0.2,aformat=channel_layouts=stereo"],
  },
  impact: {
    cue: { kind: "impact", peak: 0.02, gain: 0.85 },
    args: ["-f", "lavfi", "-i", "aevalsrc='0.9*sin(2*PI*(48+60*exp(-18*t))*t)*exp(-4.5*t)+0.3*(random(0)*2-1)*exp(-35*t)':d=0.9:s=44100,aformat=channel_layouts=stereo"],
  },
};

export class FfmpegMontageRenderer implements MontageRenderer {
  constructor(private readonly opts: { ffmpeg?: string; ffprobe?: string; timeoutMs?: number } = {}) {}

  private async run(bin: "ffmpeg" | "ffprobe", args: string[]): Promise<string> {
    const exe = bin === "ffmpeg" ? (this.opts.ffmpeg ?? "ffmpeg") : (this.opts.ffprobe ?? "ffprobe");
    try {
      return (await execFileAsync(exe, args, { maxBuffer: 64 * 1024 * 1024, timeout: this.opts.timeoutMs ?? 10 * 60_000 })).stdout;
    } catch (err) {
      const e = err as NodeJS.ErrnoException & { stderr?: string };
      if (e.code === "ENOENT") throw new Error(`${exe} is not installed (the montage needs ffmpeg; in GitHub Actions: sudo apt-get install -y ffmpeg)`);
      throw new Error(`${bin} failed: ${(e.stderr ?? e.message).toString().trim().split("\n").slice(-4).join(" ")}`);
    }
  }

  private async duration(file: string): Promise<number> {
    const out = await this.run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
    const seconds = Number.parseFloat(out.trim());
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("a file has no readable length (is it a video?)");
    return seconds;
  }

  /** The beat grid of a track. */
  async analyse(music: MontageMusic): Promise<BeatGrid> {
    const dir = await mkdtemp(join(tmpdir(), "montage-"));
    try {
      const file = join(dir, "music");
      await writeFile(file, music.bytes);
      return await this.grid(dir, file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async grid(dir: string, file: string, bpm?: number): Promise<BeatGrid> {
    const raw = join(dir, "analyse.raw");
    // Only the bass: kicks are what the cuts should land on.
    await this.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-t", String(ANALYSE_SECONDS), "-i", file, "-vn", "-ac", "1", "-ar", String(ANALYSE_RATE), "-af", "lowpass=f=200", "-f", "s16le", raw]);
    const buf = await readFile(raw);
    const samples = new Float32Array(Math.floor(buf.length / 2));
    for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2) / 32768;
    if (samples.length < ANALYSE_RATE * 2) throw new Error("the music is too short to find a beat in");
    return detectBeats(samples, ANALYSE_RATE, { bpm });
  }

  async render(input: MontageInput): Promise<MontageResult> {
    if (input.clips.length === 0) throw new Error("a montage needs at least one clip");
    if (input.clips.length > MAX_CLIPS) throw new Error(`a montage takes at most ${MAX_CLIPS} clips`);
    if (!input.music && !input.bpm) throw new Error("give the music, or a tempo (bpm)");
    const cards = input.cards ?? [];
    if (cards.length > MAX_CARDS) throw new Error(`a montage takes at most ${MAX_CARDS} text cards`);
    const grade = input.grade ?? "punchy";
    if (!GRADES.includes(grade)) throw new Error(`grade must be one of ${GRADES.join(", ")}`);
    const brand = input.brand ?? DEFAULT_BRAND;

    const dir = await mkdtemp(join(tmpdir(), "montage-"));
    try {
      // 1. The clips and the music.
      const clipFiles: string[] = [];
      const clipLengths: number[] = [];
      for (const [i, c] of input.clips.entries()) {
        const file = join(dir, `clip-${i}`);
        await writeFile(file, c.bytes);
        clipFiles.push(file);
        clipLengths.push(await this.duration(file));
      }
      let grid: BeatGrid | undefined;
      let musicFile: string | undefined;
      if (input.music) {
        musicFile = join(dir, "music");
        await writeFile(musicFile, input.music.bytes);
        grid = await this.grid(dir, musicFile, input.bpm);
      }
      const bpm = input.bpm ?? grid!.bpm;

      // 2. Where to cut.
      const plan = planMontage({ bpm, clips: input.clips.map((c, i) => ({ duration: clipLengths[i]!, ai: c.ai })), duration: input.duration, pattern: input.pattern, ramps: input.ramps });
      const length = plan.duration;
      const period = 60 / bpm;

      // 3. The soundtrack: the track from a beat, as long as the video, then the effects on top.
      const inputs: string[] = [];
      let n = 0;
      const add = (...args: string[]) => {
        inputs.push(...args);
        return n++;
      };
      const clipIndex = clipFiles.map((f) => add("-i", f));
      let musicIndex: number | undefined;
      if (musicFile && grid) {
        const skip = Math.round((input.music!.start ?? 0) / period) * period;
        const wav = join(dir, "music.wav");
        await this.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-stream_loop", "-1", "-i", musicFile, "-ss", (grid.offset + skip).toFixed(3), "-t", length.toFixed(3), "-vn", "-ac", "2", "-ar", "44100",
          "-af", `loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:d=0.02,afade=t=out:st=${Math.max(0, length - 0.6).toFixed(3)}:d=0.6`, wav]);
        musicIndex = add("-i", wav);
      }
      const baseIndex = add("-f", "lavfi", "-t", length.toFixed(3), "-i", "anullsrc=r=44100:cl=stereo");

      const cues = input.sfx === false ? [] : plan.sfx.slice(0, MAX_SFX);
      const sfxIndex: Partial<Record<"whoosh" | "impact", number>> = {};
      for (const kind of new Set(cues.map((c) => c.kind))) {
        const file = join(dir, `${kind}.wav`);
        await this.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...SFX[kind].args, file]);
        sfxIndex[kind] = add("-i", file);
      }

      // 4. The text cards and the label, drawn as transparent pictures.
      const placed: Array<{ index: number; at: number; end: number; y: number }> = [];
      for (const [i, card] of cards.entries()) {
        const style = card.style ?? "title";
        const at = Math.max(0, card.at ?? (card.atBeat ?? 0) * period);
        if (at >= length) throw new Error(`card ${i + 1} ("${card.text}") starts after the video ends (${length.toFixed(1)} s)`);
        const seconds = Math.max(0.3, card.seconds ?? (card.beats ?? 2) * period);
        const end = Math.min(length, at + seconds);
        const file = join(dir, `card-${i}.png`);
        await writeFile(file, style === "lower" ? await renderLowerCard(card.text, brand) : await renderTitleCard(card.text, brand));
        placed.push({ index: add("-loop", "1", "-framerate", String(FPS), "-t", (end - at).toFixed(3), "-i", file), at, end, y: style === "lower" ? LOWER_CARD.y : TITLE_CARD.y });
      }
      let badgeIndex: number | undefined;
      const labelText = input.aiLabel === undefined ? "AI-genererad" : input.aiLabel;
      if (labelText !== false && plan.labelled.length > 0) {
        const file = join(dir, "badge.png");
        await writeFile(file, await renderBadge(labelText));
        badgeIndex = add("-loop", "1", "-framerate", String(FPS), "-t", length.toFixed(3), "-i", file);
      }

      // 5. The picture: every cut is trimmed from its clip, ramped in short steps, and joined.
      const graph: string[] = [];
      const uses = new Map<number, number>();
      for (const s of plan.segments) uses.set(s.clip, (uses.get(s.clip) ?? 0) + s.pieces.length);
      const outputs = new Map<number, string[]>();
      for (const [clip, count] of uses) {
        const labels = Array.from({ length: count }, (_, k) => `c${clip}_${k}`);
        outputs.set(clip, labels);
        graph.push(`[${clipIndex[clip]}:v]fps=${FPS},scale=${MONTAGE_WIDTH}:${MONTAGE_HEIGHT}:force_original_aspect_ratio=increase,crop=${MONTAGE_WIDTH}:${MONTAGE_HEIGHT},setsar=1,format=yuv420p,split=${count}${labels.map((l) => `[${l}]`).join("")}`);
      }
      const pieceLabels: string[] = [];
      for (const s of plan.segments) {
        let source = s.srcStart;
        const clipLength = clipLengths[s.clip]!;
        for (const p of s.pieces) {
          const label = outputs.get(s.clip)!.shift()!;
          const start = Math.min(source, Math.max(0, clipLength - 0.1));
          const take = p.outDuration * p.speed;
          const name = `p${pieceLabels.length}`;
          // Slowed or sped up, resampled to the frame rate, padded with the last frame if the clip runs out, cut to length.
          graph.push(
            `[${label}]trim=start=${start.toFixed(4)}:duration=${take.toFixed(4)},setpts=(PTS-STARTPTS)/${p.speed.toFixed(4)},fps=${FPS},tpad=stop_mode=clone:stop_duration=${(p.outDuration + 1).toFixed(3)},trim=duration=${p.outDuration.toFixed(4)},setpts=PTS-STARTPTS[${name}]`,
          );
          pieceLabels.push(name);
          source += take;
        }
      }
      graph.push(`${pieceLabels.map((l) => `[${l}]`).join("")}concat=n=${pieceLabels.length}:v=1:a=0[joined]`);

      let current = "joined";
      let step = 0;
      const chain = (filter: string) => {
        const next = `v${step++}`;
        graph.push(`[${current}]${filter}[${next}]`);
        current = next;
      };
      chain(GRADE_FILTERS[grade]);
      // A short white flash on the first beat of each bar.
      const flashes = plan.segments.filter((s, i) => i > 0 && s.downbeat).slice(0, 12);
      if (flashes.length > 0) chain(flashes.map((s) => `drawbox=x=0:y=0:w=iw:h=ih:color=white@0.5:t=fill:enable='between(t,${s.outStart.toFixed(3)},${(s.outStart + 0.07).toFixed(3)})'`).join(","));
      for (const [i, c] of placed.entries()) {
        const seconds = c.end - c.at;
        graph.push(`[${c.index}:v]format=rgba,fade=t=in:st=0:d=0.1:alpha=1,fade=t=out:st=${Math.max(0, seconds - 0.12).toFixed(3)}:d=0.12:alpha=1,setpts=PTS+${c.at.toFixed(3)}/TB[card${i}]`);
        const next = `v${step++}`;
        graph.push(`[${current}][card${i}]overlay=0:${c.y}:format=auto:enable='between(t,${c.at.toFixed(3)},${c.end.toFixed(3)})'[${next}]`);
        current = next;
      }
      if (badgeIndex !== undefined) {
        const when = plan.labelled.map((l) => `between(t,${l.start.toFixed(3)},${l.end.toFixed(3)})`).join("+");
        graph.push(`[${badgeIndex}:v]format=rgba[badge]`);
        const next = `v${step++}`;
        graph.push(`[${current}][badge]overlay=${BADGE.x}:${BADGE.y}:format=auto:enable='${when}'[${next}]`);
        current = next;
      }
      graph.push(`[${current}]format=yuv420p[v]`);

      // 6. The sound: silence as the base, the music, and the effects placed so they peak on the cut.
      const audio: string[] = [`[${baseIndex}:a]anull[base]`];
      const mix = ["[base]"];
      if (musicIndex !== undefined) {
        audio.push(`[${musicIndex}:a]anull[music]`);
        mix.push("[music]");
      }
      for (const kind of ["whoosh", "impact"] as const) {
        const list = cues.filter((c) => c.kind === kind);
        const index = sfxIndex[kind];
        if (list.length === 0 || index === undefined) continue;
        const labels = list.map((_, k) => `${kind}${k}`);
        audio.push(`[${index}:a]asplit=${list.length}${labels.map((l) => `[${l}r]`).join("")}`);
        for (const [k, cue] of list.entries()) {
          const ms = Math.round(Math.max(0, cue.at - SFX[kind].cue.peak) * 1000);
          audio.push(`[${labels[k]}r]adelay=${ms}|${ms},volume=${SFX[kind].cue.gain}[${labels[k]}]`);
          mix.push(`[${labels[k]}]`);
        }
      }
      audio.push(`${mix.join("")}amix=inputs=${mix.length}:normalize=0:duration=first,alimiter=limit=0.95[a]`);

      const out = join(dir, "montage.mp4");
      await this.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs, "-filter_complex", [...graph, ...audio].join(";"), "-map", "[v]", "-map", "[a]",
        "-t", length.toFixed(3), "-r", String(FPS), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-profile:v", "high", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out]);
      return { bytes: new Uint8Array(await readFile(out)), plan, grid };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
