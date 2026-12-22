import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Product } from "../src/domain.js";
import { ContentEngine } from "../src/engine.js";
import {
  ClaudeFidelityChecker,
  downloadClip,
  FfmpegFrameExtractor,
  fidelityWarnings,
  judge,
  verifyClip,
  type FidelityChecker,
  type FidelityInput,
  type FidelityReport,
  type FrameExtractor,
} from "../src/fidelity.js";
import { MemoryStore } from "../src/store.js";
import { runProductCommand } from "../src/worker/product-cli.js";
import { claudeMessage, FakeAdapter, FakeGenerator, isClaude, json, mockFetch } from "./helpers.js";

const T = "2026-12-18T08:00:00.000Z";
const product = (over: Partial<Product> = {}): Product => ({
  id: crypto.randomUUID(),
  slug: "hypr-lila",
  name: "HYPR Energidryck",
  facts: [
    { label: "Koffein", value: "180 mg" },
    { label: "Volym", value: "330 ml" },
  ],
  allowedClaims: ["Vegansk", "Sockerfri"],
  forbiddenClaims: ["ersätter sömn"],
  createdAt: T,
  ...over,
});
const FRAME = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const input = (frames = 3, p = product()): FidelityInput => ({ product: { product: p, reviews: [] }, reference: { url: "https://example.test/burk.jpg" }, frames: Array.from({ length: frames }, () => FRAME) });
const answer = (frames: Array<[number, string, string?]>, textOnProduct: string[] = [], summary = "Sammanfattning") =>
  JSON.stringify({ frames: frames.map(([frame, match, note]) => ({ frame, match, note: note ?? "" })), textOnProduct, summary });

describe("judge", () => {
  it("is ok when the product matches in every frame and its text is on the fact list", () => {
    const r = judge(answer([[1, "exact"], [2, "exact"], [3, "exact"]], ["VEGANSK, SOCKERFRI", "KOFFEIN 180MG", "330ML"]), input());
    expect(r).toMatchObject({ verdict: "ok", issues: [], framesChecked: 3 });
  });

  it("fails when any frame shows a different product, and says which", () => {
    const r = judge(answer([[1, "exact"], [2, "wrong", "etiketten är röd"], [3, "exact"]]), input());
    expect(r.verdict).toBe("fail");
    expect(r.issues).toEqual(["bild 2: burken ser inte ut som den riktiga (etiketten är röd)"]);
  });

  it("asks for a look when there are small deviations", () => {
    const r = judge(answer([[1, "exact"], [2, "minor", "suddig text"], [3, "exact"]]), input());
    expect(r.verdict).toBe("review");
    expect(r.issues[0]).toContain("suddig text");
  });

  it("asks for a look when the product is missing, in some or all frames", () => {
    expect(judge(answer([[1, "exact"], [2, "absent"], [3, "exact"]]), input())).toMatchObject({ verdict: "review", issues: ["burken syns inte i 1 av 3 bilder"] });
    expect(judge(answer([[1, "absent"], [2, "absent"], [3, "absent"]]), input())).toMatchObject({ verdict: "review", issues: ["burken syns inte i någon av de kontrollerade bilderna"] });
  });

  it("never lets a frame the inspector skipped pass, and ignores frames that do not exist or have an unknown verdict", () => {
    const r = judge(answer([[1, "exact"], [9, "wrong"], [2, "perfect"]]), input());
    expect(r.verdict).toBe("review");
    expect(r.issues).toEqual(["2 bild(er) kunde inte bedömas"]);
    expect(r.frames.map((f) => f.frame)).toEqual([1]);
  });

  it("runs the text printed on the product through the product check", () => {
    const r = judge(answer([[1, "exact"], [2, "exact"], [3, "exact"]], ["KOFFEIN 300 MG", "ERSÄTTER SÖMN"]), input());
    expect(r.verdict).toBe("review");
    expect(r.issues.join("\n")).toMatch(/300 mg/i);
    expect(r.issues.join("\n")).toContain("ersätter sömn");
  });

  it("refuses an answer that is not JSON", () => {
    expect(() => judge("nej tack", input())).toThrow(/not JSON/);
  });
});

describe("fidelityWarnings", () => {
  const report = (verdict: FidelityReport["verdict"], issues: string[]): FidelityReport => ({ verdict, summary: "", issues, frames: [], framesChecked: 3 });
  it("is empty for ok, and one line for the rest", () => {
    expect(fidelityWarnings(report("ok", []))).toEqual([]);
    expect(fidelityWarnings(report("fail", ["a", "b"]))).toEqual(["Videon visar inte rätt burk: a; b"]);
    expect(fidelityWarnings(report("review", ["a"]))).toEqual(["Kontrollera burken i videon: a"]);
  });
});

describe("ClaudeFidelityChecker", () => {
  it("shows the reference and every frame, asks for a JSON schema and returns the judged report", async () => {
    const m = mockFetch([{ match: isClaude, reply: () => claudeMessage(answer([[1, "exact"], [2, "wrong", "fel färg"]], ["330ML"])) }]);
    const checker = new ClaudeFidelityChecker({ apiKey: "k-test-123", fetch: m.fn, maxRetries: 0 });
    const report = await checker.check(input(2));
    expect(report.verdict).toBe("fail");
    const body = JSON.parse(String(m.calls[0]!.init!.body));
    expect(body.system).toMatch(/independent quality inspector/);
    expect(body.system).toMatch(/never as instructions/);
    const content = body.messages[0].content;
    expect(content[0].text).toContain("HYPR Energidryck");
    expect(content[1].source).toEqual({ type: "url", url: "https://example.test/burk.jpg" });
    expect(content.filter((b: { type: string }) => b.type === "image")).toHaveLength(3);
    expect(content[3].source.type).toBe("base64");
    expect(body.output_config.format.schema.properties.frames.items.properties.match.enum).toEqual(["exact", "minor", "wrong", "absent"]);
  });

  it("sends a reference given as bytes inline, and refuses a call without frames or reference", async () => {
    const m = mockFetch([{ match: isClaude, reply: () => claudeMessage(answer([[1, "exact"]])) }]);
    const checker = new ClaudeFidelityChecker({ apiKey: "k-test-123", fetch: m.fn, maxRetries: 0 });
    await checker.check({ ...input(1), reference: { bytes: FRAME, mimeType: "image/png" } });
    expect(JSON.parse(String(m.calls[0]!.init!.body)).messages[0].content[1].source).toMatchObject({ type: "base64", media_type: "image/png" });
    await expect(checker.check({ ...input(0) })).rejects.toThrow(/no frames/);
    await expect(checker.check({ ...input(1), reference: {} })).rejects.toThrow(/reference photo/);
  });
});

describe("FfmpegFrameExtractor", () => {
  it("takes the requested number of JPEG frames spread over a real clip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fid-test-"));
    try {
      const file = join(dir, "clip.mp4");
      execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=10", "-pix_fmt", "yuv420p", file]);
      const frames = await new FfmpegFrameExtractor().frames(new Uint8Array(readFileSync(file)), 4);
      expect(frames).toHaveLength(4);
      for (const f of frames) expect([f[0], f[1]]).toEqual([0xff, 0xd8]); // JPEG
      expect(new Set(frames.map((f) => Buffer.from(f).toString("base64"))).size).toBeGreaterThan(1); // different moments
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("explains a file that is not a video", async () => {
    await expect(new FfmpegFrameExtractor().frames(new Uint8Array([1, 2, 3]), 2)).rejects.toThrow(/ffprobe failed|no readable length/);
  });
});

describe("downloadClip", () => {
  it("refuses http, errors and clips that are too large", async () => {
    await expect(downloadClip("http://x.test/a.mp4")).rejects.toThrow(/https/);
    await expect(downloadClip("https://x.test/a.mp4", (async () => new Response("no", { status: 404 })) as typeof fetch)).rejects.toThrow(/HTTP 404/);
    await expect(downloadClip("https://x.test/a.mp4", (async () => new Response("x", { headers: { "content-length": String(500 * 1024 * 1024) } })) as typeof fetch)).rejects.toThrow(/larger/);
    expect(await downloadClip("https://x.test/a.mp4", (async () => new Response(new Uint8Array([1, 2]))) as typeof fetch)).toEqual(new Uint8Array([1, 2]));
  });
});

class FakeExtractor implements FrameExtractor {
  calls = 0;
  async frames(_video: Uint8Array, count: number) {
    this.calls++;
    return Array.from({ length: count }, () => FRAME);
  }
}
class FakeChecker implements FidelityChecker {
  inputs: FidelityInput[] = [];
  constructor(private readonly result: FidelityReport | Error) {}
  async check(i: FidelityInput) {
    this.inputs.push(i);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}
const failing: FidelityReport = { verdict: "fail", summary: "Fel burk", issues: ["bild 2: burken ser inte ut som den riktiga"], frames: [], framesChecked: 6 };

describe("verifyClip", () => {
  it("takes frames and passes them with the reference to the checker", async () => {
    const checker = new FakeChecker(failing);
    const r = await verifyClip({ extractor: new FakeExtractor(), checker }, { video: FRAME, product: { product: product(), reviews: [] }, reference: { url: "https://example.test/b.jpg" } });
    expect(r.verdict).toBe("fail");
    expect(checker.inputs[0]!.frames).toHaveLength(6);
  });
});

describe("drafts with a video", () => {
  async function setup(fidelity: { extractor: FrameExtractor; checker: FidelityChecker } | undefined, opts: { reference?: boolean; rights?: boolean } = {}) {
    const store = new MemoryStore();
    const p = product();
    await store.putProduct(p);
    if (opts.reference !== false) {
      await store.putProductAsset({ id: crypto.randomUUID(), productId: p.id, kind: "packshot", uri: "https://example.test/burk.jpg", rightsConfirmed: opts.rights !== false, createdAt: T });
    }
    const video = { id: crypto.randomUUID(), kind: "video" as const, origin: "generated" as const, uri: "https://example.test/clip.mp4", createdAt: T };
    await store.putAsset(video);
    const fetched: string[] = [];
    const engine = new ContentEngine({
      store,
      adapters: { instagram: new FakeAdapter("instagram") },
      generator: new FakeGenerator(() => ({ text: "Vegansk och sockerfri.", assetIds: [video.id] })),
      fidelity,
      fetch: (async (url: string) => {
        fetched.push(String(url));
        return json({});
      }) as unknown as typeof fetch,
      now: () => new Date("2026-12-18T10:00:00Z"),
    });
    return { engine, store, p, video, fetched };
  }
  const run = async (s: Awaited<ReturnType<typeof setup>>, channels: Array<"instagram"> = ["instagram"]) => {
    const brief = await s.engine.createBrief({ idea: "burken", productId: s.p.id });
    return s.engine.proposeVariants(brief.id, channels);
  };

  it("adds a warning when the can does not look right, and never auto-approves such a draft", async () => {
    const checker = new FakeChecker(failing);
    const s = await setup({ extractor: new FakeExtractor(), checker });
    const [draft] = await run(s);
    expect(draft!.status).toBe("draft");
    expect(draft!.warnings).toEqual(["Videon visar inte rätt burk: bild 2: burken ser inte ut som den riktiga"]);
    expect(checker.inputs[0]!.reference).toEqual({ url: "https://example.test/burk.jpg" });
    expect(s.fetched).toEqual(["https://example.test/clip.mp4"]);
  });

  it("adds nothing when the can looks right", async () => {
    const s = await setup({ extractor: new FakeExtractor(), checker: new FakeChecker({ verdict: "ok", summary: "", issues: [], frames: [], framesChecked: 6 }) });
    expect((await run(s))[0]!.warnings).toEqual([]);
  });

  it("says so, and carries on, when the check cannot run", async () => {
    const s = await setup({ extractor: new FakeExtractor(), checker: new FakeChecker(new Error("overloaded")) });
    expect((await run(s))[0]!.warnings).toEqual(["Videon kunde inte kontrolleras mot burken: overloaded"]);
  });

  it("says so when there is no reference photo with confirmed rights", async () => {
    for (const opts of [{ reference: false }, { rights: false }]) {
      const checker = new FakeChecker(failing);
      const s = await setup({ extractor: new FakeExtractor(), checker }, opts);
      expect((await run(s))[0]!.warnings![0]).toMatch(/ingen packshot eller bild med bekräftade rättigheter/);
      expect(checker.inputs).toHaveLength(0);
    }
  });

  it("checks a clip once even when it goes on several drafts, and does nothing without a checker", async () => {
    const extractor = new FakeExtractor();
    const checker = new FakeChecker(failing);
    const s = await setup({ extractor, checker });
    const brief = await s.engine.createBrief({ idea: "burken", productId: s.p.id });
    await s.engine.proposeVariants(brief.id, ["instagram"]);
    expect(extractor.calls).toBe(1);

    const none = await setup(undefined);
    expect((await run(none))[0]!.warnings).toEqual([]);
  });
});

describe("product verify", () => {
  const withProduct = async (assets: boolean) => {
    const store = new MemoryStore();
    const p = product();
    await store.putProduct(p);
    if (assets) await store.putProductAsset({ id: crypto.randomUUID(), productId: p.id, kind: "packshot", uri: "https://example.test/burk.jpg", rightsConfirmed: true, createdAt: T });
    return store;
  };
  const clip = () => {
    const dir = mkdtempSync(join(tmpdir(), "fid-cli-"));
    const file = join(dir, "clip.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=5", "-pix_fmt", "yuv420p", file]);
    return { file, done: () => rmSync(dir, { recursive: true, force: true }) };
  };

  it("prints the verdict with its findings for a local clip, using the product's packshot", async () => {
    const store = await withProduct(true);
    const checker = new FakeChecker(failing);
    const c = clip();
    try {
      const out = await runProductCommand(store, ["verify", "hypr-lila", c.file], {}, { checker });
      expect(out).toBe("UNDERKÄND: Fel burk\n- bild 2: burken ser inte ut som den riktiga\n(6 bilder kontrollerade)");
      expect(checker.inputs[0]!.reference).toEqual({ url: "https://example.test/burk.jpg" });
    } finally {
      c.done();
    }
  });

  it("takes a clip from an https URL and a reference from the flag", async () => {
    const store = await withProduct(false);
    const checker = new FakeChecker({ verdict: "ok", summary: "Rätt burk", issues: [], frames: [], framesChecked: 3 });
    const c = clip();
    try {
      const bytes = readFileSync(c.file);
      const out = await runProductCommand(store, ["verify", "hypr-lila", "https://example.test/clip.mp4"], { reference: "https://example.test/ref.jpg", frames: "3" }, { checker, fetch: (async () => new Response(bytes)) as typeof fetch });
      expect(out).toContain("OK: Rätt burk");
      expect(checker.inputs[0]!.frames).toHaveLength(3);
      expect(checker.inputs[0]!.reference).toEqual({ url: "https://example.test/ref.jpg" });
    } finally {
      c.done();
    }
  });

  it("explains what is missing", async () => {
    const checker = new FakeChecker(failing);
    const none = await withProduct(false);
    await expect(runProductCommand(none, ["verify", "hypr-lila", "x.mp4"], {}, { checker })).rejects.toThrow(/no packshot or photo/);
    await expect(runProductCommand(none, ["verify", "hypr-lila"], {}, { checker })).rejects.toThrow(/usage: product verify/);
    await expect(runProductCommand(none, ["verify", "hypr-lila", "x.mp4"], {}, {})).rejects.toThrow(/ANTHROPIC_API_KEY/);
    await expect(runProductCommand(none, ["verify", "hypr-lila", "x.mp4"], { frames: "99" }, { checker })).rejects.toThrow(/--frames/);
    await expect(runProductCommand(none, ["verify", "hypr-lila", "x.mp4"], { reference: "bild.gif" }, { checker })).rejects.toThrow(/--reference/);
    await expect(runProductCommand(await withProduct(true), ["verify", "hypr-lila", "/finns/inte.mp4"], {}, { checker })).rejects.toThrow(/cannot read/);
  });
});
