export const CHANNELS = [
  "instagram",
  "tiktok",
  "facebook",
  "linkedin",
  "pinterest",
  "youtube",
  "snapchat",
  "x",
] as const;

export type Channel = (typeof CHANNELS)[number];

export type AssetKind = "image" | "video";

/** `captured` = filmed/photographed by the owner; `generated` = produced by a media generator. */
export type AssetOrigin = "captured" | "generated";

export interface Asset {
  id: string;
  kind: AssetKind;
  origin: AssetOrigin;
  /** Publicly reachable https URL (required by most platform APIs). */
  uri: string;
  createdAt: string;
  meta?: Record<string, unknown>;
}

export interface Metrics {
  impressions?: number;
  reach?: number;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
  collectedAt: string;
}

/** Content that already exists on a channel. Input to the learning loop. */
export interface PublishedPost {
  id: string;
  channel: Channel;
  externalId: string;
  url?: string;
  text: string;
  mediaKinds: AssetKind[];
  publishedAt: string;
  metrics?: Metrics;
  /** Set when the post was published by this engine. */
  variantId?: string;
  /** The brand whose channel it is on. Absent means the default brand (your own accounts). */
  brandId?: string;
}

/** `requested` briefs come from the review app; the worker turns them into drafts. */
export type BriefStatus = "requested" | "processing" | "ready" | "failed";

export interface ContentBrief {
  id: string;
  idea: string;
  angle?: string;
  goal?: string;
  /** Existing posts the new content builds on. */
  sourcePostIds: string[];
  /** Owner-captured or generated assets available to attach. */
  assetIds: string[];
  /** Channels to draft for. Set on requests. */
  channels?: Channel[];
  /** `carousel` = swipeable pages of text drawn by the engine; `reel` = a vertical video with the owner's own voice, made from a voice memo. Absent means an ordinary post. */
  format?: "post" | "carousel" | "reel";
  /** Carousel only: the word readers are asked to comment on the last page. */
  ctaKeyword?: string;
  /** The voice memo this idea came from. */
  memoId?: string;
  /** The brand this idea is for. Absent means the default brand (your own accounts). */
  brandId?: string;
  /** The product the idea is about. Its facts, approved and forbidden claims and real reviews are given to the writer. */
  productId?: string;
  /** Absent means `ready` (briefs created directly by the engine). */
  status?: BriefStatus;
  /** Why a request failed. */
  error?: string;
  /** When a worker started processing it. */
  claimedAt?: string;
  createdAt: string;
}

export type VariantStatus =
  | "draft"
  | "scheduled"
  | "publishing"
  | "published"
  | "failed"
  | "rejected";

export interface PostVariant {
  id: string;
  briefId: string;
  channel: Channel;
  text: string;
  assetIds: string[];
  status: VariantStatus;
  /** Why the generator chose this variant. Shown in the review queue. */
  rationale?: string;
  scheduledAt?: string;
  attempts: number;
  lastError?: string;
  externalId?: string;
  url?: string;
  publishedAt?: string;
  /** When a worker started publishing it. */
  claimedAt?: string;
  /** The brand it is published for (copied from its brief). Absent means the default brand. */
  brandId?: string;
  /** What the product check found in the text. Shown to the reviewer; empty or absent means nothing was found. */
  warnings?: string[];
  createdAt: string;
}

export type MediaJobStatus = "queued" | "in_progress" | "completed" | "failed";

/** A paid media generation (video: asynchronous; image: synchronous). Persisted before spending so a result can never be lost. */
export interface MediaJob {
  id: string;
  kind: "video" | "image";
  provider: string;
  model: string;
  prompt: string;
  sourceImageUri?: string;
  providerJobId?: string;
  status: MediaJobStatus;
  estimatedCostUsd: number;
  /** Provider-reported cost, or 0 for a failed job. The cost counted against the cap is `actual ?? estimated`. */
  actualCostUsd?: number;
  /** The generated Asset (same id as the job). Set when completed. */
  assetId?: string;
  error?: string;
  createdAt: string;
  finishedAt?: string;
}

/** `planning` = a worker is turning the transcript into ideas and drafts. `planned` = done. */
export type MemoStatus = "transcribed" | "planning" | "planned" | "failed";

/** A stretch of speech with its position in the recording, in seconds. */
export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

/** A voice memo (or pasted text) that ideas and drafts are made from. Keeps the transcript, never the audio. */
export interface Memo {
  id: string;
  source: "drive" | "cli";
  /** Set for memos picked up from Drive; one memo per file. */
  driveFileId?: string;
  name: string;
  transcript?: string;
  /** The transcript split into timed stretches of speech. Present when the recording was transcribed with timings; needed for Reels. */
  segments?: TranscriptSegment[];
  status: MemoStatus;
  error?: string;
  /** The brand whose drafts come out of this memo. Absent means the default brand. */
  brandId?: string;
  /** How many times drafting from the transcript has been tried. */
  attempts: number;
  /** Ideas that became drafts. */
  ideaCount: number;
  /** When a worker started planning it. */
  claimedAt?: string;
  createdAt: string;
}

export const BRAND_SLUG = /^[a-z0-9][a-z0-9-]{0,30}$/;

/**
 * A brand is one account (or one set of accounts) with its own niche, look, channels and rules. Your own accounts are the
 * default brand and need no row; extra brands (for example anonymous niche pages) are rows in `social_brands`.
 */
export interface BrandProfile {
  id: string;
  /** Short name used on the command line and in workflows: `a-z`, `0-9` and `-`. */
  slug: string;
  name: string;
  /** One line about what the brand is for. Given to the writer. */
  niche?: string;
  /** The rules every post of this brand follows (promise, tone, structure). Given to the writer. */
  playbook?: string;
  /** Printed on carousel pages and Reels, e.g. `@mittkonto`. */
  handle?: string;
  /** `#rrggbb`. */
  accent?: string;
  theme?: "dark" | "light";
  /** Language of the posts, e.g. `sv` or `en`. */
  language?: string;
  /** Buffer channel id per channel, e.g. `{ "instagram": "abc123" }`. */
  bufferChannels: Partial<Record<Channel, string>>;
  createdAt: string;
}

export const PRODUCT_SLUG = /^[a-z0-9][a-z0-9-]{0,40}$/;

export const PRODUCT_ASSET_KINDS = ["photo", "packshot", "video", "unboxing", "logo"] as const;
export type ProductAssetKind = (typeof PRODUCT_ASSET_KINDS)[number];

export interface ProductFact {
  label: string;
  /** Written as it may appear in a post, e.g. `180 mg`. */
  value: string;
}

/** A product the engine writes about. The lists below are the only things a post may say about it. */
export interface Product {
  id: string;
  slug: string;
  name: string;
  /** Absent means your own accounts. */
  brandId?: string;
  description?: string;
  url?: string;
  /** The only figures a post may state. */
  facts: ProductFact[];
  /** Statements that are approved. */
  allowedClaims: string[];
  /** Statements that must never appear. A draft containing one is flagged. */
  forbiddenClaims: string[];
  /** Who owns names, faces and logos on the product, and what has been cleared. Read by humans. */
  rightsNote?: string;
  createdAt: string;
}

/** A photo, video or logo of a product. Only a reference: the file lives in Drive or public storage. */
export interface ProductAsset {
  id: string;
  productId: string;
  kind: ProductAssetKind;
  /** Public https URL. */
  uri: string;
  driveFileId?: string;
  caption?: string;
  /** A person or name in the material has agreed to its use. */
  rightsConfirmed: boolean;
  createdAt: string;
}

/** A real customer review, quoted word for word. */
export interface ProductReview {
  id: string;
  productId: string;
  quote: string;
  author?: string;
  /** Where it was written, e.g. a link or `Trustpilot, 2026-11-03`. */
  source?: string;
  /** The author has agreed to the quote being used in marketing. Only reviews with consent are given to the writer. */
  consent: boolean;
  createdAt: string;
}
