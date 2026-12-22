import type {
  Asset,
  BrandProfile,
  BriefStatus,
  Channel,
  ContentBrief,
  MediaJob,
  MediaJobStatus,
  Memo,
  MemoStatus,
  PostVariant,
  Product,
  ProductAsset,
  ProductReview,
  PublishedPost,
  VariantStatus,
} from "./domain.js";

/**
 * Persistence boundary. The engine only talks to this interface so it can run
 * against memory (tests), or Postgres/Supabase (see db/migrations).
 */
export interface Store {
  putAsset(asset: Asset): Promise<void>;
  getAssets(ids: string[]): Promise<Asset[]>;

  /** Upsert keyed on (channel, externalId). Returns the stored post. */
  upsertPost(post: PublishedPost): Promise<PublishedPost>;
  /** `brandId`: omitted = every post, `null` = the default brand's posts, a string = that brand's. */
  listPosts(filter?: { channel?: Channel; brandId?: string | null }): Promise<PublishedPost[]>;
  getPost(id: string): Promise<PublishedPost | undefined>;

  putBrief(brief: ContentBrief): Promise<void>;
  getBrief(id: string): Promise<ContentBrief | undefined>;
  listBriefs(filter?: { status?: BriefStatus; limit?: number }): Promise<ContentBrief[]>;
  /** Atomic compare-and-swap on a brief's status. Returns the updated brief, or undefined if it was not in `from`. */
  transitionBrief(id: string, from: BriefStatus, to: BriefStatus): Promise<ContentBrief | undefined>;

  putVariant(variant: PostVariant): Promise<void>;
  getVariant(id: string): Promise<PostVariant | undefined>;
  listVariants(filter?: { status?: VariantStatus; briefId?: string }): Promise<PostVariant[]>;

  putBrand(brand: BrandProfile): Promise<void>;
  /** By id or by slug. */
  getBrand(idOrSlug: string): Promise<BrandProfile | undefined>;
  listBrands(): Promise<BrandProfile[]>;

  putProduct(product: Product): Promise<void>;
  /** By id or by slug. */
  getProduct(idOrSlug: string): Promise<Product | undefined>;
  /** `brandId`: undefined = all, null = your own accounts, string = that brand. */
  listProducts(filter?: { brandId?: string | null }): Promise<Product[]>;
  putProductAsset(asset: ProductAsset): Promise<void>;
  listProductAssets(productId: string): Promise<ProductAsset[]>;
  putReview(review: ProductReview): Promise<void>;
  listReviews(productId: string): Promise<ProductReview[]>;
  deleteReview(id: string): Promise<void>;

  putMemo(memo: Memo): Promise<void>;
  getMemo(id: string): Promise<Memo | undefined>;
  getMemoByDriveFile(driveFileId: string): Promise<Memo | undefined>;
  listMemos(filter?: { status?: MemoStatus }): Promise<Memo[]>;
  /** Atomic compare-and-swap on a memo's status. Returns the updated memo, or undefined if it was not in `from`. */
  transitionMemo(id: string, from: MemoStatus, to: MemoStatus): Promise<Memo | undefined>;

  putMediaJob(job: MediaJob): Promise<void>;
  getMediaJob(id: string): Promise<MediaJob | undefined>;
  listMediaJobs(filter?: { statuses?: MediaJobStatus[] }): Promise<MediaJob[]>;
  /** Money committed to media generation since `sinceIso`: actual cost where known, otherwise the estimate. */
  mediaSpendUsd(sinceIso: string): Promise<number>;

  /**
   * Atomically move a variant from `from` to `to`. Returns the updated variant,
   * or undefined if it was not in `from` (someone else claimed it).
   */
  transitionVariant(id: string, from: VariantStatus, to: VariantStatus): Promise<PostVariant | undefined>;
}

export class MemoryStore implements Store {
  private assets = new Map<string, Asset>();
  private posts = new Map<string, PublishedPost>();
  private briefs = new Map<string, ContentBrief>();
  private variants = new Map<string, PostVariant>();
  private mediaJobs = new Map<string, MediaJob>();
  private memos = new Map<string, Memo>();
  private brands = new Map<string, BrandProfile>();
  private products = new Map<string, Product>();
  private productAssets = new Map<string, ProductAsset>();
  private reviews = new Map<string, ProductReview>();

  constructor(private readonly opts: { now?: () => Date } = {}) {}

  private now() {
    return (this.opts.now ?? (() => new Date()))().toISOString();
  }

  async putAsset(asset: Asset) {
    this.assets.set(asset.id, structuredClone(asset));
  }

  async getAssets(ids: string[]) {
    return ids.flatMap((id) => {
      const a = this.assets.get(id);
      return a ? [structuredClone(a)] : [];
    });
  }

  async upsertPost(post: PublishedPost) {
    const existing = [...this.posts.values()].find(
      (p) => p.channel === post.channel && p.externalId === post.externalId,
    );
    // Same merge rule as PostgresStore: keep provenance and metrics the incoming post does not carry.
    const stored = structuredClone({
      ...post,
      id: existing?.id ?? post.id,
      metrics: post.metrics ?? existing?.metrics,
      variantId: post.variantId ?? existing?.variantId,
    });
    this.posts.set(stored.id, stored);
    return structuredClone(stored);
  }

  async listPosts(filter?: { channel?: Channel; brandId?: string | null }) {
    return [...this.posts.values()]
      .filter((p) => !filter?.channel || p.channel === filter.channel)
      .filter((p) => filter?.brandId === undefined || (p.brandId ?? null) === filter.brandId)
      .map((p) => structuredClone(p));
  }

  async getPost(id: string) {
    const p = this.posts.get(id);
    return p ? structuredClone(p) : undefined;
  }

  async putBrief(brief: ContentBrief) {
    // Same default as the database column.
    this.briefs.set(brief.id, structuredClone({ ...brief, status: brief.status ?? "ready" }));
  }

  async getBrief(id: string) {
    const b = this.briefs.get(id);
    return b ? structuredClone(b) : undefined;
  }

  async listBriefs(filter?: { status?: BriefStatus; limit?: number }) {
    return [...this.briefs.values()]
      .filter((b) => !filter?.status || (b.status ?? "ready") === filter.status)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, filter?.limit)
      .map((b) => structuredClone(b));
  }

  async transitionBrief(id: string, from: BriefStatus, to: BriefStatus) {
    const b = this.briefs.get(id);
    if (!b || (b.status ?? "ready") !== from) return undefined;
    b.status = to;
    b.claimedAt = this.now();
    return structuredClone(b);
  }

  async putBrand(brand: BrandProfile) {
    if ([...this.brands.values()].some((b) => b.slug === brand.slug && b.id !== brand.id)) throw new Error(`brand slug "${brand.slug}" is taken`);
    this.brands.set(brand.id, structuredClone(brand));
  }

  async getBrand(idOrSlug: string) {
    const b = this.brands.get(idOrSlug) ?? [...this.brands.values()].find((x) => x.slug === idOrSlug);
    return b ? structuredClone(b) : undefined;
  }

  async listBrands() {
    return [...this.brands.values()].sort((a, b) => a.slug.localeCompare(b.slug)).map((b) => structuredClone(b));
  }

  async putProduct(product: Product) {
    if ([...this.products.values()].some((x) => x.slug === product.slug && x.id !== product.id)) throw new Error(`product slug "${product.slug}" is taken`);
    this.products.set(product.id, structuredClone(product));
  }

  async getProduct(idOrSlug: string) {
    const p = this.products.get(idOrSlug) ?? [...this.products.values()].find((x) => x.slug === idOrSlug);
    return p ? structuredClone(p) : undefined;
  }

  async listProducts(filter?: { brandId?: string | null }) {
    return [...this.products.values()]
      .filter((p) => filter?.brandId === undefined || (p.brandId ?? null) === filter.brandId)
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((p) => structuredClone(p));
  }

  async putProductAsset(asset: ProductAsset) {
    this.productAssets.set(asset.id, structuredClone(asset));
  }

  async listProductAssets(productId: string) {
    return [...this.productAssets.values()].filter((a) => a.productId === productId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((a) => structuredClone(a));
  }

  async putReview(review: ProductReview) {
    this.reviews.set(review.id, structuredClone(review));
  }

  async listReviews(productId: string) {
    return [...this.reviews.values()].filter((r) => r.productId === productId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((r) => structuredClone(r));
  }

  async deleteReview(id: string) {
    this.reviews.delete(id);
  }

  async putMemo(memo: Memo) {
    this.memos.set(memo.id, structuredClone(memo));
  }

  async getMemo(id: string) {
    const m = this.memos.get(id);
    return m ? structuredClone(m) : undefined;
  }

  async getMemoByDriveFile(driveFileId: string) {
    const m = [...this.memos.values()].find((x) => x.driveFileId === driveFileId);
    return m ? structuredClone(m) : undefined;
  }

  async listMemos(filter?: { status?: MemoStatus }) {
    return [...this.memos.values()]
      .filter((m) => !filter?.status || m.status === filter.status)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => structuredClone(m));
  }

  async transitionMemo(id: string, from: MemoStatus, to: MemoStatus) {
    const m = this.memos.get(id);
    if (!m || m.status !== from) return undefined;
    m.status = to;
    m.claimedAt = this.now();
    return structuredClone(m);
  }

  async putVariant(variant: PostVariant) {
    this.variants.set(variant.id, structuredClone(variant));
  }

  async getVariant(id: string) {
    const v = this.variants.get(id);
    return v ? structuredClone(v) : undefined;
  }

  async listVariants(filter?: { status?: VariantStatus; briefId?: string }) {
    return [...this.variants.values()]
      .filter((v) => !filter?.status || v.status === filter.status)
      .filter((v) => !filter?.briefId || v.briefId === filter.briefId)
      .map((v) => structuredClone(v));
  }

  async putMediaJob(job: MediaJob) {
    this.mediaJobs.set(job.id, structuredClone(job));
  }

  async getMediaJob(id: string) {
    const j = this.mediaJobs.get(id);
    return j ? structuredClone(j) : undefined;
  }

  async listMediaJobs(filter?: { statuses?: MediaJobStatus[] }) {
    return [...this.mediaJobs.values()]
      .filter((j) => !filter?.statuses || filter.statuses.includes(j.status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((j) => structuredClone(j));
  }

  async mediaSpendUsd(sinceIso: string) {
    return [...this.mediaJobs.values()]
      .filter((j) => j.createdAt >= sinceIso)
      .reduce((sum, j) => sum + (j.actualCostUsd ?? j.estimatedCostUsd), 0);
  }

  async transitionVariant(id: string, from: VariantStatus, to: VariantStatus) {
    const v = this.variants.get(id);
    if (!v || v.status !== from) return undefined;
    v.status = to;
    v.claimedAt = this.now();
    return structuredClone(v);
  }
}
