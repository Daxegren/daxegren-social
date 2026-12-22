import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ContentEngine } from "../src/engine.js";
import { MemoryStore } from "../src/store.js";
import { detectBeats, gridBeats } from "../src/montage/beats.js";
import { consumed, planMontage, rampPieces } from "../src/montage/plan.js";
import { FfmpegMontageRenderer } from "../src/montage/render.js";
import { parseCard, runMontageCommand } from "../src/worker/montage-cli.js";
import { FakeAdapter, FakeGenerator, MemoryStorage } from "./helpers.js";

/** A track of thumps: a short decaying 60 Hz tone at every beat. */
function thumps(bpm: number, seconds: number, rate = 11025, first = 0): Float32Array {
  const out = new Float32Array(Math.floor(seconds * rate));
  const period = 60 / bpm;
  for (let t = first; t < seconds; t += period) {
    const start = Math.floor(t * rate);
    for (let i = 0; i < rate * 0.12 && start + i < out.length; i++) out[start + i] = (out[start + i] ?? 0) + Math.sin((2 * Math.PI * 60 * i) / rate) * Math.exp((-i / rate) * 30);
  }
  return out;
}

describe("detectBeats", () => {
  it("finds the tempo and where the beats fall", () => {
    const grid = detectBeats(thumps(120, 12, 11025, 0.2), 11025);
    expect(grid.bpm).toBeGreaterThan(119);
    expect(grid.bpm).toBeLessThan(121);
    expect(grid.confidence).toBeGreaterThan(0.5);
    // A beat every half second, from about 0.2 s (the grid may start one beat earlier).
    expect(Math.abs(((grid.offset - 0.2) / 0.5) % 1)).toSatisfy((x: number) => x < 0.06 || x > 0.94);
    expect(grid.beats.length).toBeGreaterThan(20);
  });

  it("finds a fast tempo and a slower one", () => {
    expect(detectBeats(thumps(140, 14), 11025).bpm).toBeGreaterThan(138);
    expect(detectBeats(thumps(140, 14), 11025).bpm).toBeLessThan(142);
    expect(detectBeats(thumps(96, 14), 11025).bpm).toBeGreaterThan(94);
    expect(detectBeats(thumps(96, 14), 11025).bpm).toBeLessThan(98);
  });

  it("uses the tempo it is told to, and says it is unsure about a track without a pulse", () => {
    const told = detectBeats(thumps(120, 10), 11025, { bpm: 100 });
    expect(told.bpm).toBe(100);
    const flat = detectBeats(new Float32Array(11025 * 10), 11025);
    expect(flat.confidence).toBeLessThan(0.3);
    expect(flat.bpm).toBeGreaterThanOrEqual(70);
    expect(flat.bpm).toBeLessThanOrEqual(180);
  });

  it("gridBeats spaces beats evenly", () => {
    expect(gridBeats(120, 0.25, 2)).toEqual([0.25, 0.75, 1.25, 1.75]);
  });
});

describe("planMontage", () => {
  const clips = [{ duration: 5 }, { duration: 5 }, { duration: 4 }];

  it("makes whole bars, and every cut starts on a beat", () => {
    const plan = planMontage({ bpm: 120, clips, duration: 15 });
    expect(plan.duration).toBe(14); // 7 bars of 2 s
    const period = 0.5;
    let beats = 0;
    for (const s of plan.segments) {
      expect(s.outStart).toBeCloseTo(beats * period, 3);
      expect(s.outDuration).toBeCloseTo(s.beats * period, 3);
      beats += s.beats;
    }
    expect(beats).toBe(28);
  });

  it("never uses the same clip twice in a row, and uses them all", () => {
    const plan = planMontage({ bpm: 120, clips, duration: 15 });
    for (let i = 1; i < plan.segments.length; i++) expect(plan.segments[i]!.clip).not.toBe(plan.segments[i - 1]!.clip);
    expect(new Set(plan.segments.map((s) => s.clip))).toEqual(new Set([0, 1, 2]));
    expect(planMontage({ bpm: 120, clips: [{ duration: 5 }], duration: 8 }).segments.every((s) => s.clip === 0)).toBe(true);
  });

  it("puts ramps on long cuts, keeps the last cut at normal speed, and can switch them off", () => {
    const plan = planMontage({ bpm: 120, clips, duration: 15 });
    expect(plan.segments.some((s) => s.ramp === "slowmo" && s.beats === 4)).toBe(true);
    expect(plan.segments.some((s) => s.ramp === "punch")).toBe(true);
    expect(plan.segments.at(-1)!.ramp).toBe("none");
    expect(planMontage({ bpm: 120, clips, duration: 15, ramps: "off" }).segments.every((s) => s.ramp === "none")).toBe(true);
  });

  it("ramp pieces add up to the cut and use up the source they say", () => {
    for (const kind of ["none", "slowmo", "punch", "speedup"] as const) {
      const pieces = rampPieces(kind, 2);
      expect(pieces.reduce((a, p) => a + p.outDuration, 0)).toBeCloseTo(2, 6);
    }
    expect(consumed(rampPieces("none", 2))).toBeCloseTo(2, 6);
    expect(consumed(rampPieces("slowmo", 2))).toBeLessThan(2);
    expect(consumed(rampPieces("speedup", 2))).toBeGreaterThan(2);
  });

  it("starts every cut inside its clip and moves on through the clip", () => {
    const plan = planMontage({ bpm: 120, clips, duration: 15, ramps: "off" });
    for (const s of plan.segments) expect(s.srcStart).toBeGreaterThanOrEqual(0);
    const first = plan.segments.filter((s) => s.clip === 0);
    expect(first[1]!.srcStart).toBeGreaterThan(first[0]!.srcStart);
    for (const s of plan.segments) expect(s.srcStart + s.outDuration).toBeLessThanOrEqual(clips[s.clip]!.duration + 1e-6);
  });

  it("puts a thud and a flash on the first beat of each bar, and a whoosh after long cuts", () => {
    const plan = planMontage({ bpm: 120, clips, duration: 8, pattern: "calm" });
    expect(plan.sfx[0]).toEqual({ kind: "impact", at: 0 });
    for (const cue of plan.sfx.filter((c) => c.kind === "impact" && c.at > 0)) expect((cue.at / 0.5) % 4).toBeCloseTo(0, 3);
    expect(plan.sfx.filter((c) => c.kind === "whoosh").length).toBeGreaterThan(0);
  });

  it("labels generated material, and leaves your own footage unlabelled", () => {
    const all = planMontage({ bpm: 120, clips: [{ duration: 5 }, { duration: 5 }], duration: 8 });
    expect(all.labelled).toEqual([{ start: 0, end: all.duration }]);
    const mixed = planMontage({ bpm: 120, clips: [{ duration: 5 }, { duration: 5, ai: false }], duration: 8, pattern: "calm" });
    const own = mixed.segments.filter((s) => s.clip === 1);
    expect(own.length).toBeGreaterThan(0);
    for (const s of own) expect(mixed.labelled.some((l) => l.start < s.outStart + s.outDuration && l.end > s.outStart)).toBe(false);
    expect(planMontage({ bpm: 120, clips: [{ duration: 5, ai: false }], duration: 8 }).labelled).toEqual([]);
  });

  it("is deterministic and refuses nonsense", () => {
    expect(planMontage({ bpm: 128, clips, duration: 12 })).toEqual(planMontage({ bpm: 128, clips, duration: 12 }));
    expect(() => planMontage({ bpm: 120, clips: [] })).toThrow(/at least one clip/);
    expect(() => planMontage({ bpm: 10, clips })).toThrow(/between 40 and 240/);
  });
});

describe("parseCard", () => {
  it("reads seconds, beats, a length and a style", () => {
    expect(parseCard("Let's get hyped@2.5/1.5")).toEqual({ text: "Let's get hyped", style: undefined, at: 2.5, seconds: 1.5 });
    expect(parseCard("Ny smak@b8/4")).toEqual({ text: "Ny smak", style: undefined, atBeat: 8, beats: 4 });
    expect(parseCard("lower:Vegansk. Sockerfri.@3")).toEqual({ text: "Vegansk. Sockerfri.", style: "lower", at: 3, seconds: undefined });
    expect(parseCard("Mejl a@b.se@1").text).toBe("Mejl a@b.se");
  });

  it("explains what is wrong", () => {
    expect(() => parseCard("ingen tid")).toThrow(/TEXT@/);
    expect(() => parseCard("text@snart")).toThrow(/could not read the card/);
    expect(() => parseCard("@3")).toThrow(/TEXT@/);
  });
});

describe("FfmpegMontageRenderer", () => {
  let dir: string;
  let clipA: Uint8Array;
  let clipB: Uint8Array;
  let track: Uint8Array;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "montage-test-"));
    const make = (name: string, source: string) => {
      const file = join(dir, name);
      execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", source, "-pix_fmt", "yuv420p", file]);
      return new Uint8Array(readFileSync(file));
    };
    clipA = make("a.mp4", "testsrc=duration=4:size=320x240:rate=15");
    clipB = make("b.mp4", "smptebars=duration=4:size=240x320:rate=15");
    const wav = join(dir, "kick.wav");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.9*sin(2*PI*(55+80*exp(-40*mod(t,0.5)))*mod(t,0.5))*exp(-9*mod(t,0.5))':d=14:s=44100", wav]);
    track = new Uint8Array(readFileSync(wav));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const probe = (bytes: Uint8Array) => {
    const file = join(dir, `probe-${Math.random().toString(36).slice(2)}.mp4`);
    writeFileSync(file, bytes);
    const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,duration", "-of", "json", file]).toString();
    return JSON.parse(out).streams as Array<{ codec_type: string; width?: number; height?: number; duration: string }>;
  };

  it("cuts clips to a track: vertical 1080x1920, whole bars long, with sound", async () => {
    const r = await new FfmpegMontageRenderer().render({
      clips: [{ bytes: clipA }, { bytes: clipB }],
      music: { bytes: track },
      duration: 6,
      cards: [{ text: "Let's get hyped", atBeat: 2, beats: 4 }, { text: "Vegansk", at: 3, seconds: 1, style: "lower" }],
    });
    expect(r.grid!.bpm).toBeGreaterThan(118);
    expect(r.grid!.bpm).toBeLessThan(122);
    expect(r.plan.duration).toBeCloseTo(6, 1);
    const streams = probe(r.bytes);
    const video = streams.find((s) => s.codec_type === "video")!;
    expect([video.width, video.height]).toEqual([1080, 1920]);
    expect(Number(video.duration)).toBeGreaterThan(5.8);
    expect(Number(video.duration)).toBeLessThan(6.2);
    expect(streams.some((s) => s.codec_type === "audio")).toBe(true);
  }, 120_000);

  it("works without music when given a tempo, in every look, with ramps off and no effects", async () => {
    const renderer = new FfmpegMontageRenderer();
    for (const grade of ["none", "clean", "dark", "warm"] as const) {
      const r = await renderer.render({ clips: [{ bytes: clipA, ai: false }], bpm: 120, duration: 4, grade, ramps: "off", sfx: false });
      expect(r.plan.labelled).toEqual([]);
      expect(probe(r.bytes).some((s) => s.codec_type === "video")).toBe(true);
    }
  }, 180_000);

  it("is really silent without music and effects, and not silent with effects", async () => {
    const renderer = new FfmpegMontageRenderer();
    const level = (bytes: Uint8Array) => {
      const file = join(dir, "level.mp4");
      writeFileSync(file, bytes);
      const err = execFileSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", "volumedetect", "-vn", "-f", "null", "-"], { stdio: ["ignore", "pipe", "pipe"] });
      return err.toString();
    };
    const quiet = await renderer.render({ clips: [{ bytes: clipA }], bpm: 120, duration: 4, sfx: false });
    const loud = await renderer.render({ clips: [{ bytes: clipA }], bpm: 120, duration: 4 });
    const loudness = (bytes: Uint8Array) => {
      const file = join(dir, "lvl.mp4");
      writeFileSync(file, bytes);
      const res = execFileSync("sh", ["-c", `ffmpeg -hide_banner -nostats -i ${file} -af volumedetect -vn -f null - 2>&1 | grep max_volume`]).toString();
      return Number(/max_volume: (-?[\d.]+) dB/.exec(res)![1]);
    };
    void level;
    expect(loudness(quiet.bytes)).toBeLessThan(-60);
    expect(loudness(loud.bytes)).toBeGreaterThan(-30);
  }, 120_000);

  it("explains what is wrong before doing any work", async () => {
    const r = new FfmpegMontageRenderer();
    await expect(r.render({ clips: [] , bpm: 120 })).rejects.toThrow(/at least one clip/);
    await expect(r.render({ clips: [{ bytes: clipA }] })).rejects.toThrow(/music, or a tempo/);
    await expect(r.render({ clips: [{ bytes: clipA }], bpm: 120, grade: "neon" as never })).rejects.toThrow(/grade must be/);
    await expect(r.render({ clips: [{ bytes: new Uint8Array([1, 2, 3]) }], bpm: 120 })).rejects.toThrow(/readable length|ffprobe failed/);
    await expect(r.render({ clips: [{ bytes: clipA }], bpm: 120, duration: 4, cards: [{ text: "sent", at: 30 }] })).rejects.toThrow(/after the video ends/);
    await expect(r.render({ clips: [{ bytes: clipA }], bpm: 120, cards: Array.from({ length: 9 }, () => ({ text: "x", at: 1 })) })).rejects.toThrow(/at most 8/);
  }, 60_000);
});

describe("ContentEngine: montage", () => {
  const setup = () => {
    const store = new MemoryStore();
    const storage = new MemoryStorage();
    const calls: unknown[] = [];
    const engine = new ContentEngine({
      store,
      adapters: { instagram: new FakeAdapter("instagram") },
      generator: new FakeGenerator(),
      mediaStorage: storage,
      montageRenderer: {
        async render(input) {
          calls.push(input);
          return { bytes: new Uint8Array([1, 2, 3]), plan: planMontage({ bpm: 120, clips: input.clips.map(() => ({ duration: 5 })), duration: 8 }) };
        },
      },
      now: () => new Date("2026-12-22T10:00:00Z"),
    });
    return { engine, store, storage, calls };
  };
  const clip = (ai?: boolean) => ({ bytes: new Uint8Array([9]), ai });

  it("keeps a finished montage as a generated video asset", async () => {
    const { engine, store, storage } = setup();
    const { asset } = await engine.createMontage({ clips: [clip(), clip()], bpm: 120 }, { productId: "p" });
    expect(asset).toMatchObject({ kind: "video", origin: "generated", meta: { source: "montage", bpm: 120, seconds: 8, clips: 2, productId: "p" } });
    expect(asset.uri).toMatch(/^https:\/\/storage\.test\/public\/montages\/.+\.mp4$/);
    expect([...storage.files.values()][0]!.mimeType).toBe("video/mp4");
    expect(await store.getAssets([asset.id])).toHaveLength(1);
  });

  it("only lets the AI label go when every clip is your own footage", async () => {
    const { engine, calls } = setup();
    await expect(engine.renderMontage({ clips: [clip(false), clip()], bpm: 120, aiLabel: false })).rejects.toThrow(/every clip is marked as your own/);
    await expect(engine.renderMontage({ clips: [clip()], bpm: 120, aiLabel: false })).rejects.toThrow(/own footage/);
    expect(calls).toHaveLength(0);
    await engine.renderMontage({ clips: [clip(false), clip(false)], bpm: 120, aiLabel: false });
    expect(calls).toHaveLength(1);
  });

  it("needs storage to keep a montage, and a renderer to make one", async () => {
    const noStorage = new ContentEngine({ store: new MemoryStore(), adapters: {}, generator: new FakeGenerator(), montageRenderer: { render: async () => { throw new Error("x"); } } });
    await expect(noStorage.createMontage({ clips: [clip()], bpm: 120 })).rejects.toThrow(/public storage/);
    const noRenderer = new ContentEngine({ store: new MemoryStore(), adapters: {}, generator: new FakeGenerator(), mediaStorage: new MemoryStorage() });
    await expect(noRenderer.renderMontage({ clips: [clip()], bpm: 120 })).rejects.toThrow(/no montage renderer/);
  });
});

describe("montage command", () => {
  const engine = () =>
    new ContentEngine({
      store: new MemoryStore(),
      adapters: {},
      generator: new FakeGenerator(),
      mediaStorage: new MemoryStorage(),
      montageRenderer: { render: async (i) => ({ bytes: new Uint8Array([1]), plan: planMontage({ bpm: 120, clips: i.clips.map(() => ({ duration: 5 })), duration: 8 }) }) },
    });

  it("explains what is wrong with the arguments", async () => {
    const e = engine();
    await expect(runMontageCommand(e, {})).rejects.toThrow(/--clips/);
    await expect(runMontageCommand(e, { clips: "/finns/inte.mp4", bpm: "120" })).rejects.toThrow(/cannot read/);
    const dir = mkdtempSync(join(tmpdir(), "montage-cli-"));
    try {
      const file = join(dir, "a.mp4");
      writeFileSync(file, "x");
      await expect(runMontageCommand(e, { clips: file })).rejects.toThrow(/--music .* or --bpm/);
      await expect(runMontageCommand(e, { clips: file, bpm: "500" })).rejects.toThrow(/--bpm must be/);
      await expect(runMontageCommand(e, { clips: file, bpm: "120", grade: "neon" })).rejects.toThrow(/--grade must be/);
      await expect(runMontageCommand(e, { clips: file, bpm: "120", pattern: "wild" })).rejects.toThrow(/--pattern must be/);
      await expect(runMontageCommand(e, { clips: file, bpm: "120", own: "3" })).rejects.toThrow(/clip 3/);
      await expect(runMontageCommand(e, { clips: file, bpm: "120", ramps: "maybe" })).rejects.toThrow(/--ramps/);
      await expect(runMontageCommand(e, { clips: file, bpm: "120", "no-label": true })).rejects.toThrow(/own footage/);
      await expect(runMontageCommand(e, { clips: file, bpm: "120", "no-label": true, label: "x" })).rejects.toThrow(/either --label or --no-label/);
      await expect(runMontageCommand(e, { clips: file, bpm: "120", card: ["utan tid"] })).rejects.toThrow(/TEXT@/);

      // A good call saves the video and prints its id; --out writes a file instead.
      expect(await runMontageCommand(e, { clips: file, bpm: "120", duration: "8" })).toMatch(/^[0-9a-f-]{36}\thttps:\/\/storage\.test\/public\/montages\/.+\t8\.0 s, 8 klipp, 120 BPM/);
      const out = join(dir, "out.mp4");
      expect(await runMontageCommand(e, { clips: file, bpm: "120", duration: "8", out })).toBe(`${out}: 8.0 s, 8 klipp, 120 BPM`);
      expect(readFileSync(out)).toEqual(Buffer.from([1]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
