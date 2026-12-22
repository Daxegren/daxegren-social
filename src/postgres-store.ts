import type {
  Asset,
  AssetKind,
  BrandProfile,
  BriefStatus,
  Channel,
  ContentBrief,
  MediaJob,
  MediaJobStatus,
  Memo,
  MemoStatus,
  Metrics,
  PostVariant,
  Product,
  ProductAsset,
  ProductReview,
  PublishedPost,
  VariantStatus,
} from "./domain.js";
import type { Store } from "./store.js";

/**
 * The only thing the store needs from a database driver. Adapt any driver:
 *   pg:          { query: async (t, p) => (await pool.query(t, p)).rows }
 *   postgres.js: { query: (t, p) => sql.unsafe(t, p) }
 *   PGlite:      { query: async (t, p) => (await db.query(t, p)).rows }
 */
export interface SqlClient {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

type Row = Record<string, any>;

const iso = (v: unknown): string | undefined =>
  v === null || v === undefined ? undefined : v instanceof Date ? v.toISOString() : new Date(v as string).toISOString();
const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);

function toAsset(r: Row): Asset {
  return { id: r.id, kind: r.kind, origin: r.origin, uri: r.uri, createdAt: iso(r.created_at)!, meta: opt(r.meta) };
}

function toPost(r: Row): PublishedPost {
  return {
    id: r.id,
    channel: r.channel,
    externalId: r.external_id,
    url: opt(r.url),
    text: r.body,
    mediaKinds: r.media_kinds as AssetKind[],
    publishedAt: iso(r.published_at)!,
    metrics: opt(r.metrics) as Metrics | undefined,
    variantId: opt(r.variant_id),
    brandId: opt(r.brand_id),
  };
}

function toBrief(r: Row): ContentBrief {
  return {
    id: r.id,
    idea: r.idea,
    angle: opt(r.angle),
    goal: opt(r.goal),
    sourcePostIds: r.source_post_ids,
    assetIds: r.asset_ids,
    channels: opt(r.channels),
    memoId: opt(r.memo_id),
    brandId: opt(r.brand_id),
    productId: opt(r.product_id),
    format: r.format === "carousel" || r.format === "reel" ? r.format : undefined,
    ctaKeyword: opt(r.cta_keyword),
    status: r.status,
    error: opt(r.error),
    claimedAt: iso(r.claimed_at),
    createdAt: iso(r.created_at)!,
  };
}

function toBrand(r: Row): BrandProfile {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    niche: opt(r.niche),
    playbook: opt(r.playbook),
    handle: opt(r.handle),
    accent: opt(r.accent),
    theme: opt(r.theme),
    language: opt(r.language),
    bufferChannels: (opt(r.buffer_channels) ?? {}) as BrandProfile["bufferChannels"],
    createdAt: iso(r.created_at)!,
  };
}

function toProduct(r: Row): Product {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    brandId: opt(r.brand_id),
    description: opt(r.description),
    url: opt(r.url),
    facts: (opt(r.facts) ?? []) as Product["facts"],
    allowedClaims: r.allowed_claims ?? [],
    forbiddenClaims: r.forbidden_claims ?? [],
    rightsNote: opt(r.rights_note),
    createdAt: iso(r.created_at)!,
  };
}

function toProductAsset(r: Row): ProductAsset {
  return {
    id: r.id,
    productId: r.product_id,
    kind: r.kind,
    uri: r.uri,
    driveFileId: opt(r.drive_file_id),
    caption: opt(r.caption),
    rightsConfirmed: r.rights_confirmed,
    createdAt: iso(r.created_at)!,
  };
}

function toReview(r: Row): ProductReview {
  return {
    id: r.id,
    productId: r.product_id,
    quote: r.quote,
    author: opt(r.author),
    source: opt(r.source),
    consent: r.consent,
    createdAt: iso(r.created_at)!,
  };
}

function toMemo(r: Row): Memo {
  return {
    id: r.id,
    source: r.source,
    driveFileId: opt(r.drive_file_id),
    name: r.name,
    transcript: opt(r.transcript),
    segments: opt(r.segments),
    brandId: opt(r.brand_id),
    status: r.status,
    error: opt(r.error),
    attempts: r.attempts,
    ideaCount: r.idea_count,
    claimedAt: iso(r.claimed_at),
    createdAt: iso(r.created_at)!,
  };
}

function toVariant(r: Row): PostVariant {
  return {
    id: r.id,
    briefId: r.brief_id,
    channel: r.channel,
    text: r.body,
    assetIds: r.asset_ids,
    status: r.status,
    rationale: opt(r.rationale),
    scheduledAt: iso(r.scheduled_at),
    attempts: r.attempts,
    lastError: opt(r.last_error),
    externalId: opt(r.external_id),
    url: opt(r.url),
    publishedAt: iso(r.published_at),
    claimedAt: iso(r.claimed_at),
    brandId: opt(r.brand_id),
    warnings: r.warnings?.length ? r.warnings : undefined,
    createdAt: iso(r.created_at)!,
  };
}

function toMediaJob(r: Row): MediaJob {
  return {
    id: r.id,
    kind: r.kind,
    provider: r.provider,
    model: r.model,
    prompt: r.prompt,
    sourceImageUri: opt(r.source_image_uri),
    providerJobId: opt(r.provider_job_id),
    status: r.status,
    estimatedCostUsd: Number(r.estimated_cost_usd),
    actualCostUsd: r.actual_cost_usd === null || r.actual_cost_usd === undefined ? undefined : Number(r.actual_cost_usd),
    assetId: opt(r.asset_id),
    error: opt(r.error),
    createdAt: iso(r.created_at)!,
    finishedAt: iso(r.finished_at),
  };
}

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

/** Store backed by the tables in db/migrations. */
export class PostgresStore implements Store {
  constructor(private readonly sql: SqlClient) {}

  async putAsset(a: Asset) {
    await this.sql.query(
      `insert into social_assets (id, kind, origin, uri, meta, created_at)
       values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (id) do update set kind = excluded.kind, origin = excluded.origin,
         uri = excluded.uri, meta = excluded.meta`,
      [a.id, a.kind, a.origin, a.uri, json(a.meta), a.createdAt],
    );
  }

  async getAssets(ids: string[]) {
    if (ids.length === 0) return [];
    const rows = await this.sql.query<Row>(`select * from social_assets where id = any($1::uuid[])`, [ids]);
    const byId = new Map(rows.map((r) => [r.id as string, toAsset(r)]));
    return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  }

  async upsertPost(p: PublishedPost) {
    // variant_id and metrics are kept when the incoming post does not carry them,
    // so re-ingesting a post we published ourselves cannot erase its provenance.
    const rows = await this.sql.query<Row>(
      `insert into social_posts (id, channel, external_id, url, body, media_kinds, published_at, metrics, variant_id, brand_id)
       values ($1, $2, $3, $4, $5, $6::text[], $7, $8::jsonb, $9, $10::uuid)
       on conflict (channel, external_id) do update set
         url = excluded.url, body = excluded.body, media_kinds = excluded.media_kinds,
         published_at = excluded.published_at,
         metrics = coalesce(excluded.metrics, social_posts.metrics),
         variant_id = coalesce(excluded.variant_id, social_posts.variant_id),
         brand_id = coalesce(excluded.brand_id, social_posts.brand_id)
       returning *`,
      [p.id, p.channel, p.externalId, p.url ?? null, p.text, p.mediaKinds, p.publishedAt, json(p.metrics), p.variantId ?? null, p.brandId ?? null],
    );
    return toPost(rows[0]!);
  }

  async listPosts(filter?: { channel?: Channel; brandId?: string | null }) {
    const rows = await this.sql.query<Row>(
      `select * from social_posts
       where ($1::text is null or channel = $1)
         and ($2::boolean = false or brand_id is not distinct from $3::uuid)
       order by published_at`,
      [filter?.channel ?? null, filter?.brandId !== undefined, filter?.brandId ?? null],
    );
    return rows.map(toPost);
  }

  async getPost(id: string) {
    const rows = await this.sql.query<Row>(`select * from social_posts where id = $1`, [id]);
    return rows[0] ? toPost(rows[0]) : undefined;
  }

  async putBrief(b: ContentBrief) {
    await this.sql.query(
      `insert into social_briefs (id, idea, angle, goal, source_post_ids, asset_ids, channels, status, error, created_at, format, cta_keyword, memo_id, brand_id, product_id)
       values ($1, $2, $3, $4, $5::uuid[], $6::uuid[], $7::text[], $8, $9, $10, $11, $12, $13::uuid, $14::uuid, $15::uuid)
       on conflict (id) do update set idea = excluded.idea, angle = excluded.angle, goal = excluded.goal,
         source_post_ids = excluded.source_post_ids, asset_ids = excluded.asset_ids,
         channels = excluded.channels, status = excluded.status, error = excluded.error,
         format = excluded.format, cta_keyword = excluded.cta_keyword, memo_id = excluded.memo_id, brand_id = excluded.brand_id, product_id = excluded.product_id`,
      [b.id, b.idea, b.angle ?? null, b.goal ?? null, b.sourcePostIds, b.assetIds, b.channels ?? null, b.status ?? "ready", b.error ?? null, b.createdAt, b.format ?? "post", b.ctaKeyword ?? null, b.memoId ?? null, b.brandId ?? null, b.productId ?? null],
    );
  }

  async getBrief(id: string) {
    const rows = await this.sql.query<Row>(`select * from social_briefs where id = $1`, [id]);
    return rows[0] ? toBrief(rows[0]) : undefined;
  }

  async listBriefs(filter?: { status?: BriefStatus; limit?: number }) {
    const rows = await this.sql.query<Row>(
      `select * from social_briefs where ($1::text is null or status = $1) order by created_at limit $2`,
      [filter?.status ?? null, filter?.limit ?? 1000],
    );
    return rows.map(toBrief);
  }

  async transitionBrief(id: string, from: BriefStatus, to: BriefStatus) {
    const rows = await this.sql.query<Row>(`update social_briefs set status = $3, claimed_at = now() where id = $1 and status = $2 returning *`, [id, from, to]);
    return rows[0] ? toBrief(rows[0]) : undefined;
  }

  async putVariant(v: PostVariant) {
    await this.sql.query(
      `insert into social_variants (id, brief_id, channel, body, asset_ids, status, rationale, scheduled_at,
         attempts, last_error, external_id, url, published_at, created_at, brand_id, warnings)
       values ($1, $2, $3, $4, $5::uuid[], $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::uuid, $16::text[])
       on conflict (id) do update set channel = excluded.channel, body = excluded.body,
         asset_ids = excluded.asset_ids, status = excluded.status, rationale = excluded.rationale,
         scheduled_at = excluded.scheduled_at, attempts = excluded.attempts, last_error = excluded.last_error,
         external_id = excluded.external_id, url = excluded.url, published_at = excluded.published_at,
         warnings = excluded.warnings`,
      [
        v.id, v.briefId, v.channel, v.text, v.assetIds, v.status, v.rationale ?? null, v.scheduledAt ?? null,
        v.attempts, v.lastError ?? null, v.externalId ?? null, v.url ?? null, v.publishedAt ?? null, v.createdAt, v.brandId ?? null, v.warnings ?? [],
      ],
    );
  }

  async getVariant(id: string) {
    const rows = await this.sql.query<Row>(`select * from social_variants where id = $1`, [id]);
    return rows[0] ? toVariant(rows[0]) : undefined;
  }

  async listVariants(filter?: { status?: VariantStatus; briefId?: string }) {
    const rows = await this.sql.query<Row>(
      `select * from social_variants
       where ($1::text is null or status = $1) and ($2::uuid is null or brief_id = $2)
       order by created_at`,
      [filter?.status ?? null, filter?.briefId ?? null],
    );
    return rows.map(toVariant);
  }

  async transitionVariant(id: string, from: VariantStatus, to: VariantStatus) {
    const rows = await this.sql.query<Row>(
      `update social_variants set status = $3, claimed_at = now() where id = $1 and status = $2 returning *`,
      [id, from, to],
    );
    return rows[0] ? toVariant(rows[0]) : undefined;
  }

  async putBrand(b: BrandProfile) {
    await this.sql.query(
      `insert into social_brands (id, slug, name, niche, playbook, handle, accent, theme, language, buffer_channels, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
       on conflict (id) do update set slug = excluded.slug, name = excluded.name, niche = excluded.niche, playbook = excluded.playbook,
         handle = excluded.handle, accent = excluded.accent, theme = excluded.theme, language = excluded.language,
         buffer_channels = excluded.buffer_channels`,
      [b.id, b.slug, b.name, b.niche ?? null, b.playbook ?? null, b.handle ?? null, b.accent ?? null, b.theme ?? null, b.language ?? null, JSON.stringify(b.bufferChannels ?? {}), b.createdAt],
    );
  }

  async getBrand(idOrSlug: string) {
    const rows = await this.sql.query<Row>(`select * from social_brands where slug = $1 or id::text = $1 limit 1`, [idOrSlug]);
    return rows[0] ? toBrand(rows[0]) : undefined;
  }

  async listBrands() {
    return (await this.sql.query<Row>(`select * from social_brands order by slug`)).map(toBrand);
  }

  async putProduct(p: Product) {
    await this.sql.query(
      `insert into social_products (id, slug, name, brand_id, description, url, facts, allowed_claims, forbidden_claims, rights_note, created_at)
       values ($1, $2, $3, $4::uuid, $5, $6, $7::jsonb, $8::text[], $9::text[], $10, $11)
       on conflict (id) do update set slug = excluded.slug, name = excluded.name, brand_id = excluded.brand_id, description = excluded.description,
         url = excluded.url, facts = excluded.facts, allowed_claims = excluded.allowed_claims, forbidden_claims = excluded.forbidden_claims,
         rights_note = excluded.rights_note`,
      [p.id, p.slug, p.name, p.brandId ?? null, p.description ?? null, p.url ?? null, JSON.stringify(p.facts), p.allowedClaims, p.forbiddenClaims, p.rightsNote ?? null, p.createdAt],
    );
  }

  async getProduct(idOrSlug: string) {
    const rows = await this.sql.query<Row>(`select * from social_products where slug = $1 or id::text = $1 limit 1`, [idOrSlug]);
    return rows[0] ? toProduct(rows[0]) : undefined;
  }

  async listProducts(filter?: { brandId?: string | null }) {
    const rows = await this.sql.query<Row>(
      `select * from social_products where ($1::boolean = false or brand_id is not distinct from $2::uuid) order by slug`,
      [filter?.brandId !== undefined, filter?.brandId ?? null],
    );
    return rows.map(toProduct);
  }

  async putProductAsset(a: ProductAsset) {
    await this.sql.query(
      `insert into social_product_assets (id, product_id, kind, uri, drive_file_id, caption, rights_confirmed, created_at)
       values ($1, $2::uuid, $3, $4, $5, $6, $7, $8)
       on conflict (id) do update set kind = excluded.kind, uri = excluded.uri, drive_file_id = excluded.drive_file_id,
         caption = excluded.caption, rights_confirmed = excluded.rights_confirmed`,
      [a.id, a.productId, a.kind, a.uri, a.driveFileId ?? null, a.caption ?? null, a.rightsConfirmed, a.createdAt],
    );
  }

  async listProductAssets(productId: string) {
    return (await this.sql.query<Row>(`select * from social_product_assets where product_id = $1::uuid order by created_at`, [productId])).map(toProductAsset);
  }

  async putReview(r: ProductReview) {
    await this.sql.query(
      `insert into social_reviews (id, product_id, quote, author, source, consent, created_at)
       values ($1, $2::uuid, $3, $4, $5, $6, $7)
       on conflict (id) do update set quote = excluded.quote, author = excluded.author, source = excluded.source, consent = excluded.consent`,
      [r.id, r.productId, r.quote, r.author ?? null, r.source ?? null, r.consent, r.createdAt],
    );
  }

  async listReviews(productId: string) {
    return (await this.sql.query<Row>(`select * from social_reviews where product_id = $1::uuid order by created_at`, [productId])).map(toReview);
  }

  async deleteReview(id: string) {
    await this.sql.query(`delete from social_reviews where id = $1::uuid`, [id]);
  }

  async putMemo(m: Memo) {
    await this.sql.query(
      `insert into social_memos (id, source, drive_file_id, name, transcript, segments, status, error, attempts, idea_count, claimed_at, created_at, brand_id)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13::uuid)
       on conflict (id) do update set transcript = excluded.transcript, segments = excluded.segments, status = excluded.status,
         error = excluded.error, attempts = excluded.attempts, idea_count = excluded.idea_count, claimed_at = excluded.claimed_at`,
      [m.id, m.source, m.driveFileId ?? null, m.name, m.transcript ?? null, m.segments ? JSON.stringify(m.segments) : null, m.status, m.error ?? null, m.attempts, m.ideaCount, m.claimedAt ?? null, m.createdAt, m.brandId ?? null],
    );
  }

  async getMemo(id: string) {
    const rows = await this.sql.query<Row>(`select * from social_memos where id = $1`, [id]);
    return rows[0] ? toMemo(rows[0]) : undefined;
  }

  async getMemoByDriveFile(driveFileId: string) {
    const rows = await this.sql.query<Row>(`select * from social_memos where drive_file_id = $1`, [driveFileId]);
    return rows[0] ? toMemo(rows[0]) : undefined;
  }

  async listMemos(filter?: { status?: MemoStatus }) {
    const rows = await this.sql.query<Row>(`select * from social_memos where ($1::text is null or status = $1) order by created_at`, [filter?.status ?? null]);
    return rows.map(toMemo);
  }

  async transitionMemo(id: string, from: MemoStatus, to: MemoStatus) {
    const rows = await this.sql.query<Row>(`update social_memos set status = $3, claimed_at = now() where id = $1 and status = $2 returning *`, [id, from, to]);
    return rows[0] ? toMemo(rows[0]) : undefined;
  }

  async putMediaJob(j: MediaJob) {
    await this.sql.query(
      `insert into social_media_jobs (id, kind, provider, model, prompt, source_image_uri, provider_job_id, status,
         estimated_cost_usd, actual_cost_usd, asset_id, error, created_at, finished_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (id) do update set provider_job_id = excluded.provider_job_id, status = excluded.status,
         estimated_cost_usd = excluded.estimated_cost_usd, actual_cost_usd = excluded.actual_cost_usd,
         asset_id = excluded.asset_id, error = excluded.error, finished_at = excluded.finished_at`,
      [
        j.id, j.kind, j.provider, j.model, j.prompt, j.sourceImageUri ?? null, j.providerJobId ?? null, j.status,
        j.estimatedCostUsd, j.actualCostUsd ?? null, j.assetId ?? null, j.error ?? null, j.createdAt, j.finishedAt ?? null,
      ],
    );
  }

  async getMediaJob(id: string) {
    const rows = await this.sql.query<Row>(`select * from social_media_jobs where id = $1`, [id]);
    return rows[0] ? toMediaJob(rows[0]) : undefined;
  }

  async listMediaJobs(filter?: { statuses?: MediaJobStatus[] }) {
    const rows = await this.sql.query<Row>(
      `select * from social_media_jobs where ($1::text[] is null or status = any($1::text[])) order by created_at`,
      [filter?.statuses ?? null],
    );
    return rows.map(toMediaJob);
  }

  async mediaSpendUsd(sinceIso: string) {
    const rows = await this.sql.query<{ total: string }>(
      `select coalesce(sum(coalesce(actual_cost_usd, estimated_cost_usd)), 0) as total from social_media_jobs where created_at >= $1`,
      [sinceIso],
    );
    return Number(rows[0]!.total);
  }
}
