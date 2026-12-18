import { describe, expect, it } from "vitest";
import type { ChannelAdapter } from "../src/adapters/types.js";
import type { BrandProfile, Channel, PostVariant, PublishedPost } from "../src/domain.js";
import { ContentEngine, type EngineConfig } from "../src/engine.js";
import { brandSection, type ContentGenerator, type GenerationInput } from "../src/generate.js";
import { runDue } from "../src/scheduler.js";
import { MemoryStore } from "../src/store.js";
import { runCli } from "../src/worker/cli.js";
import { brandAdapters } from "../src/worker/env.js";
import { runDoctor } from "../src/worker/doctor.js";
import { FakeAdapter, FakeGenerator, json, mockFetch } from "./helpers.js";
import { freshDb } from "./pg.js";
import { PostgresStore } from "../src/postgres-store.js";

const T = "2026-12-18T08:00:00.000Z";
const brand = (over: Partial<BrandProfile> = {}): BrandProfile => ({ id: crypto.randomUUID(), slug: "tipsbanken", name: "Tipsbanken", niche: "Sparstrategier för småsparare", language: "sv", playbook: "Varje inlägg lovar ett konkret tips.", handle: "@tipsbanken", accent: "#E4572E", theme: "light", bufferChannels: { instagram: "bufIG123456" }, createdAt: T, ...over });
const post = (over: Partial<PublishedPost> = {}): PublishedPost => ({ id: crypto.randomUUID(), channel: "instagram", externalId: crypto.randomUUID(), text: "ett inlägg", mediaKinds: [], publishedAt: T, metrics: { likes: 10, impressions: 100, collectedAt: T }, ...over });

/** A brand's adapter. Platforms never hand out the same post id twice, so neither does this. */
class BrandAdapter extends FakeAdapter {
  override async publish(...args: Parameters<FakeAdapter["publish"]>) {
    const res = await super.publish(...args);
    return { ...res, externalId: `brand-${res.externalId}` };
  }
}

class SpyGenerator implements ContentGenerator {
  inputs: GenerationInput[] = [];
  private readonly inner = new FakeGenerator();
  async generate(input: GenerationInput) {
    this.inputs.push(input);
    return this.inner.generate(input);
  }
}

function setup(over: Partial<EngineConfig> = {}) {
  const store = new MemoryStore();
  const own = { linkedin: new FakeAdapter("linkedin"), instagram: new FakeAdapter("instagram") };
  const brandFakes = new Map<string, Partial<Record<Channel, FakeAdapter>>>();
  const generator = new SpyGenerator();
  const engine = new ContentEngine({
    store,
    adapters: own,
    generator,
    brandAdapters: (b) => {
      const made = Object.fromEntries(Object.keys(b.bufferChannels).map((c) => [c, new BrandAdapter(c as Channel)])) as Partial<Record<Channel, FakeAdapter>>;
      brandFakes.set(b.slug, made);
      return made;
    },
    now: () => new Date("2026-12-18T10:00:00Z"),
    ...over,
  });
  return { store, engine, own, brandFakes, generator };
}

describe("brand storage", () => {
  it("MemoryStore: round-trips a brand, finds it by id or slug, refuses a taken slug", async () => {
    const store = new MemoryStore();
    const b = brand();
    await store.putBrand(b);
    expect(await store.getBrand(b.id)).toEqual(b);
    expect(await store.getBrand("tipsbanken")).toEqual(b);
    expect(await store.getBrand("nej")).toBeUndefined();
    await expect(store.putBrand(brand())).rejects.toThrow(/taken/);
    expect((await store.listBrands()).map((x) => x.slug)).toEqual(["tipsbanken"]);
  });

  it("PostgresStore: the same, and posts, briefs, variants and memos remember their brand", async () => {
    const { sql } = await freshDb();
    const store = new PostgresStore(sql);
    const b = brand();
    await store.putBrand(b);
    expect(await store.getBrand(b.id)).toEqual(b);
    expect(await store.getBrand(b.slug)).toEqual(b);
    await expect(store.putBrand(brand())).rejects.toThrow(/unique|duplicate/);
    await store.putBrand({ ...b, name: "Nytt namn", bufferChannels: { instagram: "bufIG123456", linkedin: "bufLI123456" } });
    expect(await store.getBrand(b.slug)).toMatchObject({ name: "Nytt namn", bufferChannels: { instagram: "bufIG123456", linkedin: "bufLI123456" } });

    await store.upsertPost(post({ brandId: b.id, externalId: "p-brand" }));
    await store.upsertPost(post({ externalId: "p-own" }));
    expect((await store.listPosts()).map((p) => p.externalId).sort()).toEqual(["p-brand", "p-own"]);
    expect((await store.listPosts({ brandId: b.id })).map((p) => p.externalId)).toEqual(["p-brand"]);
    expect((await store.listPosts({ brandId: null })).map((p) => p.externalId)).toEqual(["p-own"]);
    expect((await store.listPosts({ channel: "instagram", brandId: null })).map((p) => p.externalId)).toEqual(["p-own"]);
    // Re-reading a post without a brand does not take it away from its brand.
    await store.upsertPost(post({ externalId: "p-brand" }));
    expect((await store.listPosts({ brandId: b.id })).map((p) => p.externalId)).toEqual(["p-brand"]);

    const brief = { id: crypto.randomUUID(), idea: "i", sourcePostIds: [], assetIds: [], brandId: b.id, status: "ready" as const, createdAt: T };
    await store.putBrief(brief);
    expect((await store.getBrief(brief.id))!.brandId).toBe(b.id);
    const variant: PostVariant = { id: crypto.randomUUID(), briefId: brief.id, channel: "instagram", text: "t", assetIds: [], status: "draft", attempts: 0, brandId: b.id, createdAt: T };
    await store.putVariant(variant);
    expect((await store.getVariant(variant.id))!.brandId).toBe(b.id);
    await store.putMemo({ id: crypto.randomUUID(), source: "cli", name: "m", status: "transcribed", attempts: 0, ideaCount: 0, brandId: b.id, createdAt: T });
    expect((await store.listMemos())[0]!.brandId).toBe(b.id);
    await expect(sql.query(`delete from social_brands where id = '${b.id}'`)).rejects.toThrow(/foreign key|violates/); // content must not silently change owner
  });
});

describe("brands in the engine", () => {
  it("each brand publishes through its own channels, and your own accounts through yours", async () => {
    const { engine, store, own, brandFakes } = setup();
    const b = brand({ bufferChannels: { linkedin: "bufLI123456" } });
    await store.putBrand(b);

    const mine = await engine.createBrief({ idea: "mitt" });
    const theirs = await engine.createBrief({ idea: "deras", brandId: b.id });
    const [mineDraft] = await engine.proposeVariants(mine.id, ["linkedin"]);
    const [theirDraft] = await engine.proposeVariants(theirs.id, ["linkedin"]);
    expect(theirDraft!.brandId).toBe(b.id);
    expect(mineDraft!.brandId).toBeUndefined();

    await engine.approve(mineDraft!.id, { scheduledAt: new Date("2026-12-18T09:00:00Z") });
    await engine.approve(theirDraft!.id, { scheduledAt: new Date("2026-12-18T09:00:00Z") });
    const res = await engine.tick();

    expect(res.published).toHaveLength(2);
    expect(own.linkedin.published.map((v) => v.id)).toEqual([mineDraft!.id]);
    expect(brandFakes.get("tipsbanken")!.linkedin!.published.map((v) => v.id)).toEqual([theirDraft!.id]);
    const posts = await store.listPosts();
    expect(posts.map((p) => p.brandId ?? "own").sort()).toEqual([b.id, "own"].sort());
  });

  it("a brand cannot publish to a channel it does not have, and says so", async () => {
    const { engine, store } = setup();
    const b = brand();
    await store.putBrand(b);
    const brief = await engine.createBrief({ idea: "x", brandId: b.id });
    const [d] = await engine.proposeVariants(brief.id, ["linkedin"]);
    await engine.approve(d!.id, { scheduledAt: new Date("2026-12-18T09:00:00Z") });
    const res = await engine.tick();
    expect(res.failed).toEqual([d!.id]);
    expect((await store.getVariant(d!.id))!.lastError).toBe("no adapter configured for linkedin");
  });

  it("learns per brand: a brand's insights and examples never include another brand's posts", async () => {
    const { engine, store, generator } = setup();
    const a = brand();
    const b = brand({ slug: "andra", name: "Andra" });
    await store.putBrand(a);
    await store.putBrand(b);
    const own = await store.upsertPost(post({ text: "MITT EGET INLÄGG" }));
    const mineA = await store.upsertPost(post({ text: "A:S INLÄGG", brandId: a.id }));
    await store.upsertPost(post({ text: "B:S INLÄGG", brandId: b.id }));

    const insightsA = await engine.analyze(["instagram"], a.id);
    expect(insightsA.instagram!.topPosts.map((p) => p.postId)).toEqual([mineA.id]);
    expect((await engine.analyze(["instagram"])).instagram!.topPosts.map((p) => p.postId)).toEqual([own.id]);

    const brief = await engine.createBrief({ idea: "x", brandId: a.id });
    await engine.proposeVariants(brief.id, ["instagram"]);
    expect(generator.inputs[0]!.examples.map((p) => p.text)).toEqual(["A:S INLÄGG"]);
  });

  it("tells the writer about the brand (name, niche, language, rules), and nothing for your own accounts", async () => {
    const { engine, store, generator } = setup();
    const b = brand();
    await store.putBrand(b);
    await engine.proposeVariants((await engine.createBrief({ idea: "x", brandId: b.id })).id, ["instagram"]);
    await engine.proposeVariants((await engine.createBrief({ idea: "y" })).id, ["instagram"]);
    expect(generator.inputs[0]!.brand).toEqual({ name: "Tipsbanken", niche: "Sparstrategier för småsparare", language: "sv", playbook: "Varje inlägg lovar ett konkret tips." });
    expect(generator.inputs[1]!.brand).toBeUndefined();
    const section = brandSection(generator.inputs[0]!.brand);
    expect(section).toContain('"Tipsbanken": Sparstrategier för småsparare');
    expect(section).toContain("Write every post in Swedish, whatever language the example posts are in.");
    expect(section).toContain("Varje inlägg lovar ett konkret tips.");
    expect(brandSection(undefined)).toBe("");
    expect(brandSection({ name: "X", language: "xx" })).toContain("in xx");
  });

  it("an unknown brand is an error, not a silent fall back to your own accounts", async () => {
    const { engine } = setup();
    const brief = await engine.createBrief({ idea: "x", brandId: crypto.randomUUID() });
    await expect(engine.proposeVariants(brief.id, ["instagram"])).rejects.toThrow(/unknown brand/);
  });

  it("ingest and metrics work per brand", async () => {
    const adapter: ChannelAdapter = {
      channel: "instagram",
      capabilities: { canIngest: true, canMeasure: true },
      fetchPublished: async () => [{ channel: "instagram", externalId: "x1", text: "hej", mediaKinds: [], publishedAt: T }],
      publish: async () => ({ externalId: "e" }),
      fetchMetrics: async () => ({ likes: 5, collectedAt: T }),
    };
    const { engine, store } = setup({ brandAdapters: () => ({ instagram: adapter }) });
    const b = brand();
    await store.putBrand(b);
    expect(await engine.ingest("instagram", undefined, b.id)).toBe(1);
    expect((await store.listPosts({ brandId: b.id })).map((p) => p.externalId)).toEqual(["x1"]);
    expect(await store.listPosts({ brandId: null })).toEqual([]);
    expect(await engine.refreshMetrics("instagram", b.id)).toBe(1);
    expect((await store.listPosts({ brandId: b.id }))[0]!.metrics).toMatchObject({ likes: 5 });
    await expect(engine.ingest("linkedin", undefined, b.id)).rejects.toThrow(/no adapter configured for linkedin on this brand/);
  });
});

describe("scheduler", () => {
  it("accepts a function that picks the adapters per variant", async () => {
    const store = new MemoryStore();
    const fake = new FakeAdapter("linkedin");
    const v: PostVariant = { id: crypto.randomUUID(), briefId: crypto.randomUUID(), channel: "linkedin", text: "t", assetIds: [], status: "scheduled", scheduledAt: T, attempts: 0, createdAt: T };
    await store.putBrief({ id: v.briefId, idea: "i", sourcePostIds: [], assetIds: [], createdAt: T });
    await store.putVariant(v);
    const seen: string[] = [];
    const res = await runDue(store, async (variant) => (seen.push(variant.id), { linkedin: fake }), new Date("2026-12-18T10:00:00Z"));
    expect(res.published).toEqual([v.id]);
    expect(seen).toEqual([v.id]);
  });
});

describe("env wiring", () => {
  it("builds a brand's adapters from its Buffer channels, only with a Buffer key, and skips unknown channels", () => {
    const b = brand({ bufferChannels: { instagram: "bufIG123456", linkedin: "bufLI123456", ...({ myspace: "xxxx" } as object) } });
    const built = brandAdapters({ BUFFER_API_KEY: "buf-key-123456" })(b);
    expect(Object.keys(built).sort()).toEqual(["instagram", "linkedin"]);
    expect(built.instagram!.channel).toBe("instagram");
    expect(brandAdapters({})(b)).toEqual({});
  });
});

describe("social brand", () => {
  const env = { ANTHROPIC_API_KEY: "k-test-123456", BUFFER_API_KEY: "buf-key-123456" };

  it("creates a brand, lists it, and changes only the fields given", async () => {
    const { sql } = await freshDb();
    expect(await runCli(["brand", "list"], { env, sql })).toMatch(/no brands yet/);
    const created = await runCli(["brand", "set", "tipsbanken", "--name", "Tipsbanken", "--niche", "Spartips", "--language", "sv", "--accent", "#e4572e", "--theme", "light", "--handle", "@tipsbanken", "--buffer", "instagram=bufIG123456", "--playbook", "Ett tips per inlägg."], { env, sql });
    expect(created).toBe('created brand tipsbanken ("Tipsbanken"): instagram');
    const updated = await runCli(["brand", "set", "tipsbanken", "--buffer", "linkedin=bufLI123456", "--niche", "Spartips för alla"], { env, sql });
    expect(updated).toContain("updated brand tipsbanken");
    const [row] = await sql.query<Record<string, unknown>>(`select name, niche, language, accent, theme, handle, playbook, buffer_channels from social_brands`);
    expect(row).toMatchObject({ name: "Tipsbanken", niche: "Spartips för alla", language: "sv", accent: "#e4572e", theme: "light", handle: "@tipsbanken", playbook: "Ett tips per inlägg.", buffer_channels: { instagram: "bufIG123456", linkedin: "bufLI123456" } });
    expect(await runCli(["brand", "list"], { env, sql })).toBe("tipsbanken\tTipsbanken\tinstagram,linkedin\tsv");
    await runCli(["brand", "set", "tipsbanken", "--niche", "", "--buffer", "none"], { env, sql });
    expect((await sql.query<Record<string, unknown>>(`select niche, buffer_channels from social_brands`))[0]).toEqual({ niche: null, buffer_channels: {} });
  }, 60_000);

  it("refuses bad input with the fix", async () => {
    const { sql } = await freshDb();
    const run = (...a: string[]) => runCli(["brand", ...a], { env, sql });
    await expect(run("set", "Mitt Konto", "--name", "x")).rejects.toThrow(/lower-case letters/);
    await expect(run("set", "mittkonto")).rejects.toThrow(/needs --name/);
    await expect(run("set", "mittkonto", "--name", "x", "--accent", "röd")).rejects.toThrow(/--accent/);
    await expect(run("set", "mittkonto", "--name", "x", "--theme", "blå")).rejects.toThrow(/--theme/);
    await expect(run("set", "mittkonto", "--name", "x", "--language", "svenska!")).rejects.toThrow(/--language/);
    await expect(run("set", "mittkonto", "--name", "x", "--buffer", "myspace=abcd1234")).rejects.toThrow(/--buffer/);
    await expect(run("set", "mittkonto", "--name", "x", "--buffer", "instagram=ab")).rejects.toThrow(/does not look like a Buffer channel id/);
    await expect(run("set", "mittkonto", "--name", "x", "--playbook", "x".repeat(12001))).rejects.toThrow(/12000/);
    await expect(run()).rejects.toThrow(/usage: brand set/);
    await expect(runCli(["generate", "idé", "--channels", "instagram", "--brand", "finns-inte"], { env, sql })).rejects.toThrow(/unknown brand "finns-inte"/);
  }, 60_000);

  it("--brand drafts for that brand, with its channels when none are given", async () => {
    const { sql } = await freshDb();
    await runCli(["brand", "set", "tipsbanken", "--name", "Tipsbanken", "--language", "sv", "--buffer", "instagram=bufIG123456"], { env, sql });
    const claude = mockFetch([{ match: (u) => u.startsWith("https://api.anthropic.com/v1/messages"), reply: () => json({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ variants: [{ channel: "instagram", text: "Ett spartips", assetIds: [], rationale: "r" }] }) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) }]);
    const out = await runCli(["generate", "Sparmål", "--brand", "tipsbanken"], { env, sql, fetch: claude.fn });
    expect(out).toMatch(/^instagram\tdraft\t[0-9a-f-]{36}$/);
    const body = JSON.parse(String(claude.calls[0]!.init!.body));
    expect(body.messages[0].content[0].text).toContain('You write for the brand "Tipsbanken"');
    expect(body.messages[0].content[0].text).toContain("Write every post in Swedish");
    const [variant] = await sql.query<{ brand_id: string }>(`select brand_id from social_variants`);
    const [row] = await sql.query<{ id: string }>(`select id from social_brands`);
    expect(variant!.brand_id).toBe(row!.id);
  }, 60_000);

  it("learn reads every brand and keeps going when a channel fails", async () => {
    const { sql } = await freshDb();
    await runCli(["brand", "set", "tipsbanken", "--name", "Tipsbanken", "--buffer", "instagram=bufIG123456"], { env, sql });
    const buffer = mockFetch([
      { match: (u) => u === "https://api.buffer.com", reply: () => json({ errors: [{ message: "nej", extensions: { code: "UNAUTHORIZED" } }] }) },
    ]);
    await expect(runCli(["learn"], { env, sql, fetch: buffer.fn })).rejects.toThrow(/tipsbanken instagram/);
    // Without a Buffer key the brand has no adapters: it says so, instead of silently skipping the brand.
    await expect(runCli(["learn"], { env: { ANTHROPIC_API_KEY: "x" }, sql })).rejects.toThrow(/tipsbanken instagram: no adapter configured for instagram on this brand/);
  }, 60_000);
});

describe("doctor: brands", () => {
  it("reports each brand, and fails one that has channels but no Buffer key", async () => {
    const { sql } = await freshDb();
    const store = new PostgresStore(sql);
    await store.putBrand(brand());
    await store.putBrand(brand({ slug: "tomt", name: "Tomt", bufferChannels: {} }));
    const checks = await runDoctor({ env: {}, sql });
    expect(checks.find((c) => c.name === "brand tipsbanken")).toMatchObject({ status: "fail", detail: expect.stringContaining("BUFFER_API_KEY") });
    expect(checks.find((c) => c.name === "brand tomt")).toMatchObject({ status: "warn" });
  }, 60_000);

  it("skips quietly when there are no brands", async () => {
    const { sql } = await freshDb();
    expect((await runDoctor({ env: {}, sql })).find((c) => c.name === "brands")!.status).toBe("skip");
  }, 60_000);
});

describe("migration and access", () => {
  it("a reviewer can read brands and request drafts for one; nobody can write brands from the app", async () => {
    const { db } = await freshDb();
    const ADMIN = "00000000-0000-0000-0000-0000000000a1";
    const STRANGER = "00000000-0000-0000-0000-0000000000b2";
    await db.exec(`insert into auth.users (id) values ('${ADMIN}'), ('${STRANGER}'); insert into social_admins (user_id) values ('${ADMIN}');`);
    const id = (await db.query<{ id: string }>(`insert into social_brands (slug, name) values ('tipsbanken', 'Tipsbanken') returning id`)).rows[0]!.id;
    const as = async <T,>(uid: string, fn: () => Promise<T>) => {
      await db.exec(`set role authenticated; select set_config('test.uid', '${uid}', false);`);
      try {
        return await fn();
      } finally {
        await db.exec(`reset role; select set_config('test.uid', '', false);`);
      }
    };
    expect((await as(ADMIN, () => db.query(`select slug from social_brands`))).rows).toEqual([{ slug: "tipsbanken" }]);
    expect((await as(STRANGER, () => db.query(`select slug from social_brands`))).rows).toEqual([]);
    expect((await as(ADMIN, () => db.query(`insert into social_briefs (idea, channels, status, brand_id) values ('x', array['instagram'], 'requested', '${id}') returning brand_id`))).rows).toEqual([{ brand_id: id }]);
    await expect(as(ADMIN, () => db.query(`insert into social_brands (slug, name) values ('x', 'x')`))).rejects.toThrow(/permission denied/);
    await expect(as(ADMIN, () => db.query(`update social_brands set name = 'y'`))).rejects.toThrow(/permission denied/);
    await expect(db.query(`insert into social_brands (slug, name) values ('Stora Bokstäver', 'x')`)).rejects.toThrow(/check/);
    await expect(db.query(`insert into social_brands (slug, name, accent) values ('a', 'x', 'röd')`)).rejects.toThrow(/check/);
    await expect(db.query(`insert into social_brands (slug, name, theme) values ('b', 'x', 'blå')`)).rejects.toThrow(/check/);
  }, 60_000);
});

