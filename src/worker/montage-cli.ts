import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import type { FetchLike } from "../adapters/types.js";
import type { ContentEngine } from "../engine.js";
import { downloadClip, MAX_VIDEO_BYTES } from "../fidelity.js";
import { GRADES, MAX_CARDS, MAX_CLIPS, type MontageCard, type MontageGrade, type MontageInput } from "../montage/render.js";
import { CUT_PATTERNS, type CutPattern } from "../montage/plan.js";

export interface MontageFlags {
  clips?: string;
  music?: string;
  "music-start"?: string;
  bpm?: string;
  duration?: string;
  pattern?: string;
  grade?: string;
  ramps?: string;
  card?: string[];
  own?: string;
  label?: string;
  "no-label"?: boolean;
  "no-sfx"?: boolean;
  out?: string;
  product?: string;
}

export const MONTAGE_USAGE = `  montage --clips a.mp4,b.mp4 --music track.mp3   cut clips together to the beat of a track (needs ffmpeg)
           [--duration 15] [--bpm <n>] [--pattern calm|mixed|fast] [--grade none|clean|punchy|dark|warm] [--ramps off]
           [--card "TEXT@2.5/1.5"]... [--own 2,3] [--music-start <sec>] [--no-sfx] [--out file.mp4]
           clips and music are file paths or https links. A card is "TEXT@<seconds>/<length>", "TEXT@b<beat>/<beats>"
           or "lower:TEXT@..." for a line low in the picture. Without --out the video is saved and its asset id printed.
           Generated clips are labelled "AI-genererad"; --own marks clips (by number) that are your own footage.`;

/** "TEXT@2.5/1.5", "TEXT@b8/4" (beats), "lower:TEXT@3". */
export function parseCard(spec: string): MontageCard {
  let text = spec.trim();
  let style: MontageCard["style"];
  const prefix = /^(title|lower):/.exec(text);
  if (prefix) {
    style = prefix[1] as MontageCard["style"];
    text = text.slice(prefix[0].length);
  }
  const at = text.lastIndexOf("@");
  if (at <= 0) throw new Error(`a card is "TEXT@<seconds>" or "TEXT@b<beat>", got "${spec}"`);
  const when = text.slice(at + 1);
  text = text.slice(0, at).trim();
  const m = /^(b?)(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/.exec(when.trim());
  if (!m || !text) throw new Error(`could not read the card "${spec}": use TEXT@2.5/1.5 (seconds) or TEXT@b8/4 (beats)`);
  const start = Number(m[2]);
  const length = m[3] === undefined ? undefined : Number(m[3]);
  const beats = m[1] === "b";
  return { text, style, ...(beats ? { atBeat: start, beats: length } : { at: start, seconds: length }) };
}

function number(value: string | undefined, label: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} must be a number from ${min} to ${max}`);
  return n;
}

async function load(source: string, fetchFn?: FetchLike): Promise<Uint8Array> {
  if (/^https?:\/\//.test(source)) return downloadClip(source, fetchFn);
  let size: number;
  try {
    size = statSync(source).size;
  } catch {
    throw new Error(`cannot read ${source}`);
  }
  if (size > MAX_VIDEO_BYTES) throw new Error(`${source} is larger than ${MAX_VIDEO_BYTES / 1024 / 1024} MB`);
  return new Uint8Array(readFileSync(source));
}

/** `montage ...`. Returns what to print. */
export async function runMontageCommand(engine: ContentEngine, flags: MontageFlags, deps: { fetch?: FetchLike; productId?: string } = {}): Promise<string> {
  const sources = (flags.clips ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (sources.length === 0) throw new Error("montage needs --clips a.mp4,b.mp4");
  if (sources.length > MAX_CLIPS) throw new Error(`at most ${MAX_CLIPS} clips`);
  const own = new Set((flags.own ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(Number));
  for (const n of own) if (!Number.isInteger(n) || n < 1 || n > sources.length) throw new Error(`--own refers to clip ${n}, but there are ${sources.length} clip(s)`);
  const bpm = number(flags.bpm, "--bpm", 40, 240);
  if (!flags.music && !bpm) throw new Error("give --music <file or link>, or --bpm <tempo>");
  const grade = (flags.grade ?? "punchy") as MontageGrade;
  if (!GRADES.includes(grade)) throw new Error(`--grade must be one of ${GRADES.join(", ")}`);
  const pattern = (flags.pattern ?? "mixed") as CutPattern;
  if (!(pattern in CUT_PATTERNS)) throw new Error(`--pattern must be one of ${Object.keys(CUT_PATTERNS).join(", ")}`);
  if (flags.ramps !== undefined && flags.ramps !== "off" && flags.ramps !== "auto") throw new Error("--ramps must be auto or off");
  const cards = (flags.card ?? []).map(parseCard);
  if (cards.length > MAX_CARDS) throw new Error(`at most ${MAX_CARDS} cards`);
  if (flags["no-label"] && flags.label) throw new Error("use either --label or --no-label");

  const clips = [];
  for (const [i, source] of sources.entries()) clips.push({ bytes: await load(source, deps.fetch), ai: !own.has(i + 1), name: basename(source) });
  const input: MontageInput = {
    clips,
    music: flags.music ? { bytes: await load(flags.music, deps.fetch), name: basename(flags.music), start: number(flags["music-start"], "--music-start", 0, 600) } : undefined,
    bpm,
    duration: number(flags.duration, "--duration", 4, 60),
    pattern,
    ramps: flags.ramps as "auto" | "off" | undefined,
    grade,
    cards,
    sfx: flags["no-sfx"] ? false : undefined,
    aiLabel: flags["no-label"] ? false : flags.label,
  };

  const describe = (r: Awaited<ReturnType<ContentEngine["renderMontage"]>>) => {
    const beat = r.grid ? `, ${Math.round(r.plan.bpm)} BPM (${Math.round(r.grid.confidence * 100)} % säker)` : `, ${Math.round(r.plan.bpm)} BPM`;
    const warn = r.grid && r.grid.confidence < 0.3 ? "\nTakten var svår att hitta: ange --bpm om klippen känns fel i tid." : "";
    return `${r.plan.duration.toFixed(1)} s, ${r.plan.segments.length} klipp${beat}${warn}`;
  };

  if (flags.out) {
    const result = await engine.renderMontage(input);
    writeFileSync(flags.out, result.bytes);
    return `${flags.out}: ${describe(result)}`;
  }
  const { asset, result } = await engine.createMontage(input, deps.productId ? { productId: deps.productId } : {});
  return `${asset.id}\t${asset.uri}\t${describe(result)}\n(lägg till på ett utkast med --assets ${asset.id})`;
}
