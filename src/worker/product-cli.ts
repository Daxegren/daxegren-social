import { readFileSync, statSync } from "node:fs";
import { downloadClip, FfmpegFrameExtractor, ClaudeFidelityChecker, MAX_VIDEO_BYTES, MAX_FRAMES, verifyClip, type FidelityChecker, type FrameExtractor, type ReferenceImage } from "../fidelity.js";
import { PRODUCT_ASSET_KINDS, PRODUCT_SLUG, type Product, type ProductAssetKind, type ProductFact } from "../domain.js";
import { checkText, quotableReviews } from "../product.js";
import type { Store } from "../store.js";

export interface ProductFlags {
  name?: string;
  brand?: string;
  description?: string;
  url?: string;
  facts?: string;
  allow?: string;
  forbid?: string;
  rights?: string;
  quote?: string;
  author?: string;
  source?: string;
  consent?: boolean;
  "rights-ok"?: boolean;
  caption?: string;
  reference?: string;
  frames?: string;
  "drive-id"?: string;
}

export const PRODUCT_USAGE = `  product set <slug> --name "<name>"        create or change a product (what the engine may say about it)
           [--brand <slug>] [--description <text>] [--url <https url>] [--rights "<who owns names, faces, logos>"]
           [--facts "Koffein=180 mg|Volym=330 ml"] [--allow "claim|claim"] [--forbid "claim|claim"]
  product list                              list the products
  product show <slug>                       show a product with its material and reviews
  product asset <slug> <photo|packshot|video|unboxing|logo> <https-url>
           [--caption <text>] [--rights-ok] [--drive-id <id>]     register material of a product
  product review add <slug> --quote "<word for word>" [--author <name>] [--source <where>] [--consent]
  product review list <slug>                list the reviews (with ids)
  product review remove <id>                delete a review
  product check <slug> "<text>"             run the product check on a text (free)
  product verify <slug> <clip.mp4|https-url> [--reference <https-url|image file>] [--frames 6]
                                            check that the product looks like itself in a video (one Claude call; needs ffmpeg)
  (generate and carousel take --product <slug>: the writer is given its facts, claims and real reviews, and every draft is checked)`;

function list(value: string, label: string): string[] {
  const items = value.split("|").map((s) => s.trim()).filter(Boolean);
  if (items.length > 30) throw new Error(`${label}: at most 30 items`);
  for (const item of items) if (item.length > 300) throw new Error(`${label}: "${item.slice(0, 30)}..." is longer than 300 characters`);
  return items;
}

function facts(value: string): ProductFact[] {
  return list(value, "--facts").map((part) => {
    const at = part.indexOf("=");
    const label = at > 0 ? part.slice(0, at).trim() : "";
    const val = at > 0 ? part.slice(at + 1).trim() : "";
    if (!label || !val) throw new Error(`--facts: expected Label=Value (separate facts with |), got "${part}"`);
    return { label, value: val };
  });
}

function text(value: string | undefined, current: string | undefined, max: number, label: string): string | undefined {
  if (value === undefined) return current;
  if (value.length > max) throw new Error(`${label} is longer than ${max} characters`);
  return value.trim() === "" ? undefined : value.trim();
}

export interface ProductCommandDeps {
  extractor?: FrameExtractor;
  checker?: FidelityChecker;
  fetch?: typeof fetch;
}

/** `product ...` commands. Returns what to print. */
export async function runProductCommand(store: Store, args: string[], flags: ProductFlags, deps: ProductCommandDeps = {}): Promise<string> {
  const [action, a, b, c] = args;

  if (action === "list") {
    const products = await store.listProducts();
    if (products.length === 0) return 'no products yet. Create one: product set <slug> --name "<name>"';
    const brands = new Map((await store.listBrands()).map((x) => [x.id, x.slug]));
    return products.map((p) => `${p.slug}\t${p.name}\t${p.brandId ? (brands.get(p.brandId) ?? "?") : "own accounts"}`).join("\n");
  }

  if (action === "set") return setProduct(store, a, flags);

  if (action === "show") {
    const p = await requireProduct(store, a);
    const [assets, reviews] = await Promise.all([store.listProductAssets(p.id), store.listReviews(p.id)]);
    return [
      `${p.name} (${p.slug})${p.url ? `  ${p.url}` : ""}`,
      p.description ?? "",
      `Facts: ${p.facts.map((f) => `${f.label} ${f.value}`).join("; ") || "none"}`,
      `Approved claims: ${p.allowedClaims.join("; ") || "none"}`,
      `Never say: ${p.forbiddenClaims.join("; ") || "none"}`,
      `Rights: ${p.rightsNote ?? "not noted"}`,
      `Material: ${assets.length ? assets.map((x) => `${x.kind}${x.rightsConfirmed ? "" : " (rights not confirmed)"}`).join(", ") : "none"}`,
      `Reviews: ${reviews.length} (${quotableReviews(reviews).length} with consent, usable by the writer)`,
    ]
      .filter((line) => line !== "")
      .join("\n");
  }

  if (action === "asset") {
    const p = await requireProduct(store, a);
    const kind = b as ProductAssetKind;
    if (!(PRODUCT_ASSET_KINDS as readonly string[]).includes(kind)) throw new Error(`kind must be one of ${PRODUCT_ASSET_KINDS.join(", ")}`);
    if (!c || !/^https:\/\//.test(c)) throw new Error("the file needs a public https URL");
    const asset = { id: crypto.randomUUID(), productId: p.id, kind, uri: c, driveFileId: flags["drive-id"], caption: text(flags.caption, undefined, 300, "--caption"), rightsConfirmed: flags["rights-ok"] === true, createdAt: new Date().toISOString() };
    await store.putProductAsset(asset);
    return `added ${kind} to ${p.slug}${asset.rightsConfirmed ? "" : " (rights not confirmed: add --rights-ok when everyone in it has agreed)"}`;
  }

  if (action === "review") {
    const [, sub, target] = args;
    if (sub === "list") {
      const p = await requireProduct(store, target);
      const reviews = await store.listReviews(p.id);
      return reviews.map((r) => `${r.id}\t${r.consent ? "consent" : "NO CONSENT"}\t“${r.quote}”${r.author ? ` — ${r.author}` : ""}${r.source ? ` (${r.source})` : ""}`).join("\n") || "no reviews yet";
    }
    if (sub === "remove") {
      if (!target) throw new Error("usage: product review remove <id>");
      await store.deleteReview(target);
      return `removed review ${target}`;
    }
    if (sub !== "add") throw new Error('usage: product review add <slug> --quote "<word for word>" [...]  |  product review list <slug>  |  product review remove <id>');
    const p = await requireProduct(store, target);
    const quote = flags.quote?.trim();
    if (!quote) throw new Error('a review needs --quote "<what the customer wrote, word for word>"');
    if (quote.length > 600) throw new Error("--quote is longer than 600 characters: use the part that matters, word for word");
    await store.putReview({ id: crypto.randomUUID(), productId: p.id, quote, author: text(flags.author, undefined, 80, "--author"), source: text(flags.source, undefined, 300, "--source"), consent: flags.consent === true, createdAt: new Date().toISOString() });
    return `added review to ${p.slug}${flags.consent ? "" : " (no consent yet: the writer will not use it. Add --consent when the author has agreed)"}`;
  }

  if (action === "check") {
    const p = await requireProduct(store, a);
    if (!b) throw new Error('usage: product check <slug> "<text>"');
    const problems = checkText(b, { product: p, reviews: quotableReviews(await store.listReviews(p.id)) });
    return problems.length ? `${problems.length} anmärkning(ar):\n- ${problems.join("\n- ")}` : "inga anmärkningar";
  }

  if (action === "verify") {
    const p = await requireProduct(store, a);
    if (!b) throw new Error("usage: product verify <slug> <clip.mp4 or https url> [--reference <https url or image file>] [--frames 6]");
    const checker = deps.checker;
    if (!checker) throw new Error("the image check needs ANTHROPIC_API_KEY");
    const frames = flags.frames === undefined ? undefined : Number(flags.frames);
    if (frames !== undefined && (!Number.isInteger(frames) || frames < 1 || frames > MAX_FRAMES)) throw new Error(`--frames must be a whole number from 1 to ${MAX_FRAMES}`);

    let reference: ReferenceImage;
    if (flags.reference) reference = await referenceFrom(flags.reference);
    else {
      const assets = await store.listProductAssets(p.id);
      const found = assets.find((x) => x.kind === "packshot") ?? assets.find((x) => x.kind === "photo");
      if (!found) throw new Error(`${p.slug} has no packshot or photo to compare with. Add one: product asset ${p.slug} packshot <https-url>  or pass --reference`);
      if (!found.rightsConfirmed) throw new Error(`the ${found.kind} of ${p.slug} has no confirmed rights; add it again with --rights-ok or pass --reference`);
      reference = { url: found.uri };
    }
    const video = /^https?:\/\//.test(b) ? await downloadClip(b, deps.fetch) : readClip(b);
    const report = await verifyClip({ extractor: deps.extractor ?? new FfmpegFrameExtractor(), checker }, { video, product: { product: p, reviews: [] }, reference, frames });
    return [
      `${{ ok: "OK", review: "GRANSKA", fail: "UNDERKÄND" }[report.verdict]}: ${report.summary}`,
      ...report.issues.map((i) => `- ${i}`),
      `(${report.framesChecked} bilder kontrollerade)`,
    ].join("\n");
  }

  throw new Error(`usage:\n${PRODUCT_USAGE}`);
}

function readClip(file: string): Uint8Array {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    throw new Error(`cannot read ${file}`);
  }
  if (size > MAX_VIDEO_BYTES) throw new Error(`the clip is larger than ${MAX_VIDEO_BYTES / 1024 / 1024} MB`);
  return new Uint8Array(readFileSync(file));
}

async function referenceFrom(value: string): Promise<ReferenceImage> {
  if (/^https:\/\//.test(value)) return { url: value };
  const mimeType = /\.png$/i.test(value) ? "image/png" : /\.jpe?g$/i.test(value) ? "image/jpeg" : undefined;
  if (!mimeType) throw new Error("--reference must be an https URL or a JPEG/PNG file");
  return { bytes: readClip(value), mimeType };
}

async function requireProduct(store: Store, slug: string | undefined): Promise<Product> {
  if (!slug) throw new Error("name the product: its short name (see product list)");
  const product = await store.getProduct(slug);
  if (!product) throw new Error(`unknown product "${slug}". Create it: product set ${slug} --name "<name>"`);
  return product;
}

/** Creates a product, or changes the fields given on an existing one. A field set to an empty value is cleared. */
async function setProduct(store: Store, slug: string | undefined, flags: ProductFlags): Promise<string> {
  if (!slug || !PRODUCT_SLUG.test(slug)) throw new Error(`the short name "${slug ?? ""}" must be lower-case letters, digits and hyphens (at most 41 characters)`);
  const existing = await store.getProduct(slug);
  const name = flags.name ?? existing?.name;
  if (!name?.trim()) throw new Error('a new product needs --name "<name>"');
  let brandId = existing?.brandId;
  if (flags.brand !== undefined) {
    if (flags.brand.trim() === "") brandId = undefined;
    else {
      const brand = await store.getBrand(flags.brand);
      if (!brand) throw new Error(`unknown brand "${flags.brand}". Create it: brand set ${flags.brand} --name "<name>"`);
      brandId = brand.id;
    }
  }
  const url = text(flags.url, existing?.url, 500, "--url");
  if (url && !/^https:\/\//.test(url)) throw new Error("--url must start with https://");
  const product: Product = {
    id: existing?.id ?? crypto.randomUUID(),
    slug,
    name: name.trim().slice(0, 120),
    brandId,
    description: text(flags.description, existing?.description, 2000, "--description"),
    url,
    facts: flags.facts !== undefined ? facts(flags.facts) : (existing?.facts ?? []),
    allowedClaims: flags.allow !== undefined ? list(flags.allow, "--allow") : (existing?.allowedClaims ?? []),
    forbiddenClaims: flags.forbid !== undefined ? list(flags.forbid, "--forbid") : (existing?.forbiddenClaims ?? []),
    rightsNote: text(flags.rights, existing?.rightsNote, 1000, "--rights"),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };
  await store.putProduct(product);
  return `${existing ? "updated" : "created"} product ${slug} ("${product.name}"): ${product.facts.length} fact(s), ${product.allowedClaims.length} approved and ${product.forbiddenClaims.length} forbidden claim(s)`;
}
