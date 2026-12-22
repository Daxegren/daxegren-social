import type { Product, ProductReview } from "./domain.js";

/** What the writer is given about a product: the product and the real reviews it may quote. */
export interface ProductBrief {
  product: Product;
  /** Only reviews whose author has agreed to the quote being used. */
  reviews: ProductReview[];
}

/** Reviews the writer may use: the author has agreed. */
export function quotableReviews(reviews: ProductReview[]): ProductReview[] {
  return reviews.filter((r) => r.consent);
}

/** The product section of a prompt, or nothing when the brief is not about a product. */
export function productSection(brief: ProductBrief | undefined): string {
  if (!brief) return "";
  const { product, reviews } = brief;
  const lines = [`## Product\nThe post is about "${product.name}".${product.description ? ` ${product.description}` : ""}`];
  lines.push(
    product.facts.length
      ? `### Facts you may state (the only figures allowed)\n${product.facts.map((f) => `- ${f.label}: ${f.value}`).join("\n")}`
      : "### Facts\nNo figures are approved: do not state any number about the product.",
  );
  if (product.allowedClaims.length) lines.push(`### Approved claims (you may say these)\n${product.allowedClaims.map((c) => `- ${c}`).join("\n")}`);
  if (product.forbiddenClaims.length) lines.push(`### Never say (a draft containing any of these is flagged)\n${product.forbiddenClaims.map((c) => `- ${c}`).join("\n")}`);
  lines.push(
    reviews.length
      ? `### Real customer reviews\nQuote a review only word for word, in quotation marks, and name the author. Never reword, shorten, combine or invent a review.\n${reviews.map((r) => `- “${r.quote}”${r.author ? ` — ${r.author}` : ""}${r.source ? ` (${r.source})` : ""}`).join("\n")}`
      : "### Real customer reviews\nNone are available: do not quote, paraphrase or invent any customer.",
  );
  lines.push("Give the product no effect or result beyond the approved claims. Do not invent prices, ingredients, figures, awards or reviews.");
  return lines.join("\n\n");
}

/** Statements about effects and results that no post should make without proof, in Swedish and English. */
const RISKY_CLAIMS: Array<[RegExp, string]> = [
  [/\b(botar|botade|bota)\b|\b(cures?|cured|heals?|healed|treats?)\b/i, "påstår att produkten botar eller behandlar något"],
  [/\bgarantera\w*|\bguarantee[sd]?\b/i, "lovar ett garanterat resultat"],
  [/fettförbränn\w*|\bburns? fat\b|\bfat[- ]burn\w*/i, "påstår fettförbränning"],
  [/viktminskning|\bgå ner i vikt\b|\bweight[- ]loss\b|\blose weight\b/i, "påstår viktminskning"],
  [/klinisk\w* (bevis|testad|studi)\w*|clinically (proven|tested)|vetenskapligt (bevisad|bevisat)/i, "påstår klinisk eller vetenskaplig bevisning"],
  [/\b(godkänd|rekommenderad) av (läkare|tandläkare|dietist\w*)|\brecommended by (doctors|dentists)\b|\bdoctor[- ]approved\b/i, "påstår att läkare eller experter rekommenderar produkten"],
  [/\b(ökar|boostar|förbättrar) (din )?(prestation|muskelmassa|testosteron|ämnesomsättning|fokus|energi)\b|\b(boosts?|increases?) (your )?(performance|muscle|testosterone|metabolism)\b/i, "påstår en effekt på kroppen"],
  [/\b100 ?% (naturlig|naturlig[a]?|säker|ofarlig)\b|\b100 ?% (natural|safe)\b/i, "påstår att produkten är helt naturlig eller säker"],
];

const UNIT = "(?:mg|µg|mcg|g|kg|ml|cl|dl|l|kcal|kj|%|st|kr|sek|usd|eur|\\$|€)";
const FIGURE = new RegExp(`(?<![\\w.,])\\d+(?:[.,]\\d+)?\\s?${UNIT}(?![\\p{L}])`, "giu");

/** Lower-case, one kind of quote mark, single spaces: so that "180 MG" and "180mg" are the same figure and quotes compare fairly. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[“”„«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function figureKey(figure: string): string {
  return figure.toLowerCase().replace(/\s+/g, "").replace(",", ".");
}

function figuresIn(text: string): string[] {
  return (text.match(FIGURE) ?? []).map((f) => f.trim());
}

/** Text between quotation marks that is long enough to be a quote rather than a word being emphasised. */
export function quotesIn(text: string): string[] {
  const found: string[] = [];
  for (const pattern of [/“([^”]{12,})”/g, /„([^“”]{12,})[“”]/g, /«([^»]{12,})»/g, /"([^"]{12,})"/g]) {
    for (const m of text.matchAll(pattern)) found.push(m[1]!.trim());
  }
  return found;
}

/**
 * What is wrong with a text about a product: a statement the product must never make, a risky claim about effects, a
 * figure that is not on the fact list, a quote that is not a real review. Empty means the check found nothing. It never
 * blocks anything by itself: the reviewer sees the list next to the draft and decides.
 */
export function checkText(text: string, brief: ProductBrief): string[] {
  const { product, reviews } = brief;
  const problems: string[] = [];
  const body = normalise(text);

  for (const claim of product.forbiddenClaims) {
    const needle = normalise(claim);
    if (needle && body.includes(needle)) problems.push(`innehåller «${claim}», som är förbjudet för produkten`);
  }

  for (const [pattern, what] of RISKY_CLAIMS) {
    if (pattern.test(text)) problems.push(`${what}; lägg bara till det som står bland godkända påståenden`);
  }

  const known = new Set<string>();
  for (const f of product.facts) for (const fig of figuresIn(f.value)) known.add(figureKey(fig));
  for (const c of product.allowedClaims) for (const fig of figuresIn(c)) known.add(figureKey(fig));
  const seen = new Set<string>();
  for (const fig of figuresIn(text)) {
    const key = figureKey(fig);
    if (known.has(key) || seen.has(key)) continue;
    seen.add(key);
    problems.push(`nämner «${fig}», som inte finns i produktens faktalista`);
  }

  const quotable = quotableReviews(reviews).map((r) => normalise(r.quote));
  for (const quote of quotesIn(text)) {
    const q = normalise(quote).replace(/[.!?…]+$/, "");
    if (!quotable.some((r) => r.includes(q))) problems.push(`citatet «${quote.length > 60 ? `${quote.slice(0, 57)}...` : quote}» är ingen riktig recension med godkännande`);
  }

  return problems;
}
