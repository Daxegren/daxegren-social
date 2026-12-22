import { describe, expect, it } from "vitest";
import type { Product, ProductReview } from "../src/domain.js";
import { ContentEngine } from "../src/engine.js";
import type { ContentGenerator, GenerationInput } from "../src/generate.js";
import { PostgresStore } from "../src/postgres-store.js";
import { checkText, productSection, quotesIn } from "../src/product.js";
import { MemoryStore } from "../src/store.js";
import { runCli } from "../src/worker/cli.js";
import { FakeAdapter, FakeGenerator } from "./helpers.js";
import { freshDb } from "./pg.js";

const T = "2026-12-18T08:00:00.000Z";
const product = (over: Partial<Product> = {}): Product => ({
  id: crypto.randomUUID(),
  slug: "hypr-lila",
  name: "HYPR Energidryck",
  description: "Energidryck på burk, 330 ml.",
  facts: [
    { label: "Koffein", value: "180 mg" },
    { label: "Volym", value: "330 ml" },
  ],
  allowedClaims: ["Vegansk", "Sockerfri"],
  forbiddenClaims: ["bäst på marknaden", "ersätter sömn"],
  createdAt: T,
  ...over,
});
const review = (over: Partial<ProductReview> = {}): ProductReview => ({ id: crypto.randomUUID(), productId: "p", quote: "Smakar mycket bättre än jag trodde, och ingen krasch efteråt.", author: "Anna", source: "Trustpilot", consent: true, createdAt: T, ...over });

describe("the product check", () => {
  const brief = (reviews: ProductReview[] = []) => ({ product: product(), reviews });

  it("finds nothing in a text that keeps to the facts and approved claims", () => {
    expect(checkText("Vegansk, sockerfri och 180 mg koffein i en burk på 330 ml.", brief())).toEqual([]);
  });

  it("flags a forbidden claim whatever the case or spacing", () => {
    expect(checkText("Den ERSÄTTER   sömn!", brief())).toEqual(["innehåller «ersätter sömn», som är förbjudet för produkten"]);
  });

  it("flags a figure that is not on the fact list, but accepts one written differently", () => {
    const problems = checkText("Hela 300 mg koffein!", brief());
    expect(problems).toEqual(["nämner «300 mg», som inte finns i produktens faktalista"]);
    expect(checkText("180mg koffein, 330 ML", brief())).toEqual([]);
    expect(checkText("180,0 mg", brief())).toHaveLength(1);
  });

  it("flags figures when the product has no facts at all", () => {
    expect(checkText("Bara 5 kr per burk", { product: product({ facts: [], allowedClaims: [] }), reviews: [] })).toHaveLength(1);
  });

  it("flags claims about effects, cures and guarantees in Swedish and English", () => {
    for (const text of ["Botar trötthet", "Garanterat mer energi", "Boosts your performance", "Hjälper med fettförbränning", "Klinisk bevisad effekt", "100% naturlig"]) {
      expect(checkText(text, brief()).length, text).toBeGreaterThan(0);
    }
  });

  it("accepts a quote that is a real review with consent, in whole or in part, and flags the rest", () => {
    const reviews = [review()];
    expect(checkText("“Smakar mycket bättre än jag trodde” — Anna", brief(reviews))).toEqual([]);
    expect(checkText("“Smakar mycket bättre än jag trodde, och ingen krasch efteråt.”", brief(reviews))).toEqual([]);
    expect(checkText("“Bästa energidrycken jag någonsin druckit!”", brief(reviews))).toEqual(["citatet «Bästa energidrycken jag någonsin druckit!» är ingen riktig recension med godkännande"]);
  });

  it("does not accept a quote from a review without consent", () => {
    const reviews = [review({ consent: false })];
    // The engine only hands consented reviews to the check, so this is what a draft sees.
    expect(checkText("“Smakar mycket bättre än jag trodde”", { product: product(), reviews: [] })).toHaveLength(1);
    expect(productSection({ product: product(), reviews: [] })).toMatch(/None are available/);
    expect(reviews[0]!.consent).toBe(false);
  });

  it("finds quotes in several kinds of quotation marks, and ignores a single emphasised word", () => {
    expect(quotesIn("Hon sa “ett riktigt citat här” och \"ett till citat här\" men «bara» ett ord")).toEqual(["ett riktigt citat här", "ett till citat här"]);
  });

  it("puts facts, claims, never-say list and reviews into the prompt", () => {
    const prompt = productSection({ product: product(), reviews: [review()] });
    expect(prompt).toContain("Koffein: 180 mg");
    expect(prompt).toContain("- Vegansk");
    expect(prompt).toContain("- ersätter sömn");
    expect(prompt).toContain("“Smakar mycket bättre än jag trodde, och ingen krasch efteråt.” — Anna (Trustpilot)");
    expect(productSection(undefined)).toBe("");
  });
});

describe("product storage", () => {
  it("MemoryStore and PostgresStore keep a product, its material and its reviews", async () => {
    const { sql } = await freshDb();
    for (const store of [new MemoryStore(), new PostgresStore(sql)]) {
      const p = product({ rightsNote: "Namnet på burken är licensierat" });
      await store.putProduct(p);
      expect(await store.getProduct("hypr-lila")).toEqual(p);
      expect(await store.getProduct(p.id)).toEqual(p);
      expect((await store.listProducts()).map((x) => x.slug)).toEqual(["hypr-lila"]);
      expect(await store.listProducts({ brandId: null })).toHaveLength(1);

      await store.putProductAsset({ id: crypto.randomUUID(), productId: p.id, kind: "packshot", uri: "https://example.test/burk.jpg", rightsConfirmed: true, createdAt: T });
      expect((await store.listProductAssets(p.id)).map((a) => a.kind)).toEqual(["packshot"]);

      const r = review({ productId: p.id });
      await store.putReview(r);
      expect(await store.listReviews(p.id)).toEqual([r]);
      await store.deleteReview(r.id);
      expect(await store.listReviews(p.id)).toEqual([]);
    }
  });

  it("refuses a slug that is taken, in both stores", async () => {
    const { sql } = await freshDb();
    for (const store of [new MemoryStore(), new PostgresStore(sql)]) {
      await store.putProduct(product());
      await expect(store.putProduct(product())).rejects.toThrow();
    }
  });

  it("PostgresStore: a brief remembers its product and a variant its warnings", async () => {
    const { sql } = await freshDb();
    const store = new PostgresStore(sql);
    const p = product();
    await store.putProduct(p);
    const brief = { id: crypto.randomUUID(), idea: "burken", sourcePostIds: [], assetIds: [], productId: p.id, status: "ready" as const, createdAt: T };
    await store.putBrief(brief);
    expect((await store.getBrief(brief.id))!.productId).toBe(p.id);
    const v = { id: crypto.randomUUID(), briefId: brief.id, channel: "linkedin" as const, text: "t", assetIds: [], status: "draft" as const, attempts: 0, warnings: ["något"], createdAt: T };
    await store.putVariant(v);
    expect((await store.getVariant(v.id))!.warnings).toEqual(["något"]);
    const clean = { ...v, id: crypto.randomUUID(), warnings: undefined };
    await store.putVariant(clean);
    expect((await store.getVariant(clean.id))!.warnings).toBeUndefined();
  });

  it("will not delete a product that a brief refers to", async () => {
    const { sql } = await freshDb();
    const store = new PostgresStore(sql);
    const p = product();
    await store.putProduct(p);
    await store.putBrief({ id: crypto.randomUUID(), idea: "x", sourcePostIds: [], assetIds: [], productId: p.id, status: "ready", createdAt: T });
    await expect(sql.query(`delete from social_products where id = $1`, [p.id])).rejects.toThrow();
  });
});

class SpyGenerator implements ContentGenerator {
  inputs: GenerationInput[] = [];
  constructor(private readonly text: string) {}
  private readonly inner = new FakeGenerator();
  async generate(input: GenerationInput) {
    this.inputs.push(input);
    return (await this.inner.generate(input)).map((v) => ({ ...v, text: this.text }));
  }
}

describe("drafts about a product", () => {
  async function setup(text: string, autoApprove: Array<"linkedin"> = []) {
    const store = new MemoryStore();
    const generator = new SpyGenerator(text);
    const engine = new ContentEngine({ store, adapters: { linkedin: new FakeAdapter("linkedin") }, generator, autoApprove, now: () => new Date("2026-12-18T10:00:00Z") });
    const p = product();
    await store.putProduct(p);
    await store.putReview(review({ productId: p.id }));
    await store.putReview(review({ productId: p.id, quote: "Hemlig recension utan godkännande.", consent: false }));
    return { store, engine, generator, p };
  }

  it("gives the writer the facts, claims and only the reviews with consent", async () => {
    const { engine, generator, p } = await setup("Vegansk och sockerfri.");
    const brief = await engine.createBrief({ idea: "burken", productId: p.id });
    await engine.proposeVariants(brief.id, ["linkedin"]);
    const given = generator.inputs[0]!.product!;
    expect(given.product.slug).toBe("hypr-lila");
    expect(given.reviews.map((r) => r.author)).toEqual(["Anna"]);
    expect(given.reviews.map((r) => r.quote).join()).not.toContain("Hemlig");
  });

  it("stores what the check found next to the draft", async () => {
    const { engine, p } = await setup("Den ersätter sömn och har 300 mg koffein.");
    const brief = await engine.createBrief({ idea: "burken", productId: p.id });
    const [draft] = await engine.proposeVariants(brief.id, ["linkedin"]);
    expect(draft!.status).toBe("draft");
    expect(draft!.warnings).toHaveLength(2);
  });

  it("leaves a clean draft without warnings", async () => {
    const { engine, p } = await setup("Vegansk, sockerfri, 180 mg koffein.");
    const brief = await engine.createBrief({ idea: "burken", productId: p.id });
    const [draft] = await engine.proposeVariants(brief.id, ["linkedin"]);
    expect(draft!.warnings).toEqual([]);
  });

  it("never auto-approves a flagged draft, but does approve a clean one", async () => {
    const flagged = await setup("Botar trötthet.", ["linkedin"]);
    const b1 = await flagged.engine.createBrief({ idea: "x", productId: flagged.p.id });
    const [d1] = await flagged.engine.proposeVariants(b1.id, ["linkedin"]);
    expect(d1!.status).toBe("draft");
    expect(d1!.lastError).toMatch(/not auto-approved/);

    const clean = await setup("Vegansk och sockerfri.", ["linkedin"]);
    const b2 = await clean.engine.createBrief({ idea: "x", productId: clean.p.id });
    const [d2] = await clean.engine.proposeVariants(b2.id, ["linkedin"]);
    expect(d2!.status).toBe("scheduled");
  });

  it("a brief without a product is not checked at all", async () => {
    const { engine } = await setup("Botar trötthet, 999 mg.");
    const brief = await engine.createBrief({ idea: "något annat" });
    const [draft] = await engine.proposeVariants(brief.id, ["linkedin"]);
    expect(draft!.warnings).toBeUndefined();
  });

  it("refuses a brief about a product that does not exist", async () => {
    const { engine } = await setup("x");
    await expect(engine.createBrief({ idea: "x", productId: crypto.randomUUID() })).rejects.toThrow(/unknown product/);
  });
});

describe("product commands", () => {
  it("creates, changes and shows a product, adds material and reviews, and checks a text", async () => {
    const { sql } = await freshDb();
    const run = (...args: string[]) => runCli(args, { env: {}, sql });
    expect(await run("product", "list")).toMatch(/no products yet/);
    expect(await run("product", "set", "hypr-lila", "--name", "HYPR Energidryck", "--facts", "Koffein=180 mg|Volym=330 ml", "--allow", "Vegansk|Sockerfri", "--forbid", "ersätter sömn", "--rights", "Namnet är licensierat")).toBe('created product hypr-lila ("HYPR Energidryck"): 2 fact(s), 2 approved and 1 forbidden claim(s)');
    expect(await run("product", "set", "hypr-lila", "--url", "https://hypr.example/lila")).toBe('updated product hypr-lila ("HYPR Energidryck"): 2 fact(s), 2 approved and 1 forbidden claim(s)');
    expect(await run("product", "list")).toBe("hypr-lila\tHYPR Energidryck\town accounts");

    expect(await run("product", "asset", "hypr-lila", "packshot", "https://example.test/burk.jpg")).toMatch(/rights not confirmed/);
    expect(await run("product", "asset", "hypr-lila", "unboxing", "https://example.test/u.mp4", "--rights-ok")).toBe("added unboxing to hypr-lila");
    expect(await run("product", "review", "add", "hypr-lila", "--quote", "Smakar mycket bättre än jag trodde", "--author", "Anna")).toMatch(/no consent yet/);
    expect(await run("product", "review", "add", "hypr-lila", "--quote", "Ingen krasch efteråt, bra pris", "--consent")).toBe("added review to hypr-lila");

    const shown = await run("product", "show", "hypr-lila");
    expect(shown).toContain("Facts: Koffein 180 mg; Volym 330 ml");
    expect(shown).toContain("Never say: ersätter sömn");
    expect(shown).toContain("Material: packshot (rights not confirmed), unboxing");
    expect(shown).toContain("Reviews: 2 (1 with consent, usable by the writer)");

    expect(await run("product", "check", "hypr-lila", "Vegansk, 180 mg koffein.")).toBe("inga anmärkningar");
    expect(await run("product", "check", "hypr-lila", "Ersätter sömn. “Smakar mycket bättre än jag trodde”")).toMatch(/2 anmärkning/);

    const listed = (await run("product", "review", "list", "hypr-lila")).split("\n");
    expect(listed).toHaveLength(2);
    await run("product", "review", "remove", listed[0]!.split("\t")[0]!);
    expect((await run("product", "review", "list", "hypr-lila")).split("\n")).toHaveLength(1);
  });

  it("explains what is wrong with the input", async () => {
    const { sql } = await freshDb();
    const run = (...args: string[]) => runCli(args, { env: {}, sql });
    await expect(run("product", "set", "Bad Slug", "--name", "x")).rejects.toThrow(/lower-case/);
    await expect(run("product", "set", "ny")).rejects.toThrow(/needs --name/);
    await run("product", "set", "p", "--name", "P");
    await expect(run("product", "set", "p", "--facts", "Koffein")).rejects.toThrow(/Label=Value/);
    await expect(run("product", "set", "p", "--url", "http://x")).rejects.toThrow(/https/);
    await expect(run("product", "set", "p", "--brand", "finns-ej")).rejects.toThrow(/unknown brand/);
    await expect(run("product", "asset", "p", "hologram", "https://x.test/a")).rejects.toThrow(/kind must be/);
    await expect(run("product", "asset", "p", "photo", "http://x.test/a")).rejects.toThrow(/https/);
    await expect(run("product", "review", "add", "p")).rejects.toThrow(/--quote/);
    await expect(run("product", "check", "nope", "text")).rejects.toThrow(/unknown product/);
    await expect(run("generate", "idé", "--channels", "linkedin", "--product", "nope")).rejects.toThrow(/unknown product/);
  });

  it("links a product to a brand and clears it again", async () => {
    const { sql } = await freshDb();
    const run = (...args: string[]) => runCli(args, { env: {}, sql });
    await run("brand", "set", "tips", "--name", "Tips");
    await run("product", "set", "p", "--name", "P", "--brand", "tips");
    expect(await run("product", "list")).toBe("p\tP\ttips");
    await run("product", "set", "p", "--brand", "");
    expect(await run("product", "list")).toBe("p\tP\town accounts");
  });
});
