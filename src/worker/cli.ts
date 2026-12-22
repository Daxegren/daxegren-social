import { readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import { BRAND_SLUG, CHANNELS, type BrandProfile, type Channel } from "../domain.js";
import { IMAGE_ASPECTS, type ImageAspect } from "../media.js";
import type { FetchLike } from "../adapters/types.js";
import { PostgresStore, type SqlClient } from "../postgres-store.js";
import { formatReport, runDoctor } from "./doctor.js";
import { buildDrive, buildEngine, buildStorage, type Env } from "./env.js";
import { parseAccent } from "../carousel/render.js";
import type { Store } from "../store.js";
import { describeDriveSync, syncDrive } from "../drive-sync.js";
import { describeMemoSync, syncMemos } from "../memo-sync.js";
import { brandFromEnv, buildCarousel } from "../carousel/build.js";
import { ClaudeCarouselWriter, DEFAULT_SLIDES, MAX_SLIDES, MIN_SLIDES } from "../carousel/write.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { audioMime, MAX_AUDIO_BYTES } from "../transcribe.js";
import { listBufferChannels } from "../adapters/buffer-channels.js";
import { parsePosts } from "./importer.js";
import { migrate } from "./migrate.js";
import { ClaudeFidelityChecker } from "../fidelity.js";
import { MONTAGE_USAGE, runMontageCommand, type MontageFlags } from "./montage-cli.js";
import { PRODUCT_USAGE, runProductCommand } from "./product-cli.js";

export const USAGE = `usage: social <command>

  doctor                                    check the setup (free, read-only, never prints secrets)
  notify-test                               send a test notification to NOTIFY_URL
  buffer-channels                           list your Buffer channels and ids (for BUFFER_CHANNELS)
  migrate                                   apply database migrations
  tick                                      publish everything that is due
  ingest <channel>                          read published posts from a channel
  refresh-metrics <channel>                 update metrics on known posts
  import <channel> <file.csv|file.json>     load posts you already published (with metrics, if you have them)
           [--dry-run]
  drive-sync                                copy new photos/videos from your Drive folder into storage (no cost)
           [--max <n>]
  carousel "<idea>" --channels a,b         write a carousel (pages drawn as images) and draft one variant per channel
           [--slides 4-12] [--keyword <word>] [--assets id,id]
           [--preview <dir>]                 only draw the pages into <dir> (no database, no storage)
  memo <audio-file>                         transcribe a recording and draft ideas from it (Gemini + Claude)
  memo --text "<what you said>"             draft ideas from text you already have (no transcription)
           [--name <label>]
  memo-sync                                 pick up new voice memos from your Drive folder and draft ideas from them
           [--max <n>]
  brand set <slug> --name "<name>"          create or change a brand (an extra account with its own niche, look and channels)
           [--niche <text>] [--language sv|en] [--handle @x] [--accent #rrggbb] [--theme dark|light]
           [--buffer instagram=<id>,linkedin=<id>] [--playbook "<rules>"]
  brand list                                list the brands
${PRODUCT_USAGE}
${MONTAGE_USAGE}
  learn                                     read what is live and refresh results, for your own accounts and every brand
  (generate, carousel, memo, ingest and refresh-metrics take --brand <slug>; without it they work on your own accounts)
  add-asset <image|video> <https-url>       register a photo or video you made yourself; prints its id
  media video "<prompt>"                    generate a video (costs money; capped per month)
           [--source <https image url>] [--model <id>] [--async]
  media image "<prompt>"                    generate an image with Gemini (costs money; same cap)
           [--source <https reference image url>] [--aspect 1:1|4:5|9:16]
  generate "<idea>" --channels a,b          create a brief and draft one variant per channel
           [--angle <text>] [--goal <text>] [--assets id,id]
`;

export interface CliDeps {
  env: Env;
  sleep?: (ms: number) => Promise<void>;
  sql: SqlClient;
  fetch?: FetchLike;
  now?: () => Date;
}

function channelArg(v: string | undefined): Channel {
  if (!v || !(CHANNELS as readonly string[]).includes(v)) throw new Error(`expected a channel (${CHANNELS.join(", ")}), got "${v ?? ""}"`);
  return v as Channel;
}

function slidesArg(v: string | undefined): number {
  if (v === undefined) return DEFAULT_SLIDES;
  const n = Number(v);
  if (!Number.isInteger(n) || n < MIN_SLIDES || n > MAX_SLIDES) throw new Error(`--slides must be a whole number from ${MIN_SLIDES} to ${MAX_SLIDES}`);
  return n;
}

/** Runs one command and returns what to print. Throws on failure. */
export async function runCli(argv: string[], deps: CliDeps): Promise<string> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      channels: { type: "string" },
      angle: { type: "string" },
      goal: { type: "string" },
      assets: { type: "string" },
      source: { type: "string" },
      model: { type: "string" },
      async: { type: "boolean" },
      aspect: { type: "string" },
      "dry-run": { type: "boolean" },
      max: { type: "string" },
      slides: { type: "string" },
      keyword: { type: "string" },
      preview: { type: "string" },
      text: { type: "string" },
      name: { type: "string" },
      brand: { type: "string" },
      niche: { type: "string" },
      handle: { type: "string" },
      accent: { type: "string" },
      theme: { type: "string" },
      language: { type: "string" },
      buffer: { type: "string" },
      playbook: { type: "string" },
      product: { type: "string" },
      description: { type: "string" },
      url: { type: "string" },
      facts: { type: "string" },
      allow: { type: "string" },
      forbid: { type: "string" },
      rights: { type: "string" },
      quote: { type: "string" },
      author: { type: "string" },
      consent: { type: "boolean" },
      "rights-ok": { type: "boolean" },
      caption: { type: "string" },
      "drive-id": { type: "string" },
      reference: { type: "string" },
      frames: { type: "string" },
      clips: { type: "string" },
      music: { type: "string" },
      "music-start": { type: "string" },
      bpm: { type: "string" },
      duration: { type: "string" },
      pattern: { type: "string" },
      grade: { type: "string" },
      ramps: { type: "string" },
      card: { type: "string", multiple: true },
      own: { type: "string" },
      label: { type: "string" },
      "no-label": { type: "boolean" },
      "no-sfx": { type: "boolean" },
      out: { type: "string" },
    },
  });
  const [command, ...rest] = positionals;
  if (command === "doctor") {
    const checks = await runDoctor({ env: deps.env, sql: deps.sql, fetch: deps.fetch, now: deps.now });
    const report = formatReport(checks);
    if (checks.some((c) => c.status === "fail")) throw new Error(report);
    return report;
  }
  if (command === "buffer-channels") {
    if (!deps.env.BUFFER_API_KEY) throw new Error("BUFFER_API_KEY is not set (Buffer → Settings → API)");
    return listBufferChannels({ apiKey: deps.env.BUFFER_API_KEY, fetch: deps.fetch });
  }
  if (command === "migrate") return `applied: ${JSON.stringify(await migrate(deps.sql))}`;

  if (command === "carousel" && values.preview) {
    // Draws the pages locally so the look and the writing can be judged before anything is stored or posted.
    if (!deps.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
    const idea = rest[0];
    if (!idea) throw new Error('usage: carousel "<idea>" --channels linkedin --preview <dir>');
    const channels = (values.channels ?? "linkedin").split(",").filter(Boolean).map(channelArg);
    const slideCount = slidesArg(values.slides);
    const built = await buildCarousel({
      writer: new ClaudeCarouselWriter({ apiKey: deps.env.ANTHROPIC_API_KEY, model: deps.env.CLAUDE_MODEL, fetch: deps.fetch }),
      input: { brief: { id: "preview", idea, sourcePostIds: [], assetIds: [], createdAt: new Date().toISOString() }, channels, insights: {}, examples: [], assets: [], slideCount, keyword: values.keyword },
      brand: brandFromEnv(deps.env),
      fetch: deps.fetch,
    });
    mkdirSync(values.preview, { recursive: true });
    built.images.forEach((img, i) => writeFileSync(join(values.preview!, `page-${String(i + 1).padStart(2, "0")}.jpg`), img));
    writeFileSync(join(values.preview, "captions.txt"), built.captions.map((c) => `[${c.channel}]\n${c.text}`).join("\n\n---\n\n"));
    return `${built.images.length} pages and ${built.captions.length} caption(s) written to ${values.preview}`;
  }

  const store = new PostgresStore(deps.sql);

  if (command === "brand") {
    const [action, slug] = rest;
    if (action === "list") {
      const brands = await store.listBrands();
      if (brands.length === 0) return "no brands yet (your own accounts are the default). Create one: brand set <slug> --name \"<name>\"";
      return brands.map((b) => `${b.slug}\t${b.name}\t${Object.keys(b.bufferChannels).sort().join(",") || "no channels"}\t${b.language ?? "-"}`).join("\n");
    }
    if (action !== "set" || !slug) throw new Error('usage: brand set <slug> --name "<name>" [...]  |  brand list');
    return setBrand(store, slug, values);
  }

  if (command === "product") {
    const fidelityChecker = deps.env.ANTHROPIC_API_KEY ? new ClaudeFidelityChecker({ apiKey: deps.env.ANTHROPIC_API_KEY, model: deps.env.CLAUDE_MODEL, fetch: deps.fetch }) : undefined;
    return runProductCommand(store, rest, values, { checker: fidelityChecker, fetch: deps.fetch });
  }

  const productIdOf = async (): Promise<string | undefined> => {
    if (!values.product) return undefined;
    const product = await store.getProduct(values.product);
    if (!product) throw new Error(`unknown product "${values.product}". Create it: product set ${values.product} --name "<name>"`);
    return product.id;
  };

  const brandIdOf = async (): Promise<string | undefined> => {
    if (!values.brand) return undefined;
    const brand = await store.getBrand(values.brand);
    if (!brand) throw new Error(`unknown brand "${values.brand}". Create it: brand set ${values.brand} --name "<name>"`);
    return brand.id;
  };

  const { engine, configuredChannels, notifier } = buildEngine(deps.env, store, { fetch: deps.fetch, now: deps.now, sleep: deps.sleep });

  switch (command) {
    case "notify-test": {
      if (!notifier) throw new Error("NOTIFY_URL is not set");
      await notifier.notify({ kind: "test", title: "Testnotis", message: "Det här är ett test från din innehållsmotor.", url: deps.env.APP_URL });
      return `test notification sent (${(notifier as { format?: string }).format ?? "webhook"})`;
    }
    case "tick":
      return JSON.stringify(await engine.tick());
    case "ingest": {
      const channel = channelArg(rest[0]);
      return `ingested ${await engine.ingest(channel, undefined, await brandIdOf())} posts from ${channel}`;
    }
    case "refresh-metrics": {
      const channel = channelArg(rest[0]);
      return `updated metrics on ${await engine.refreshMetrics(channel, await brandIdOf())} posts on ${channel}`;
    }
    case "learn": {
      // Own accounts first, then every brand. One channel failing (not connected, not supported) never stops the rest.
      const targets: Array<{ label: string; brandId?: string; channels: Channel[] }> = [{ label: "own accounts", channels: configuredChannels }];
      for (const b of await store.listBrands()) targets.push({ label: b.slug, brandId: b.id, channels: Object.keys(b.bufferChannels).filter((c): c is Channel => (CHANNELS as readonly string[]).includes(c)) });
      const lines: string[] = [];
      let tried = 0;
      let failed = 0;
      for (const t of targets) {
        for (const channel of t.channels) {
          tried++;
          try {
            const read = await engine.ingest(channel, undefined, t.brandId);
            const measured = await engine.refreshMetrics(channel, t.brandId);
            lines.push(`${t.label} ${channel}: ${read} read, ${measured} measured`);
          } catch (err) {
            failed++;
            lines.push(`${t.label} ${channel}: ${(err as Error).message}`);
          }
        }
      }
      if (tried === 0) return "nothing to read: no channels are configured";
      if (failed === tried) throw new Error(lines.join("\n"));
      return lines.join("\n");
    }
    case "import": {
      const channel = channelArg(rest[0]);
      const file = rest[1];
      if (!file) throw new Error("usage: import <channel> <file.csv|file.json> [--dry-run]");
      if (statSync(file).size > 5_000_000) throw new Error("the file is larger than 5 MB");
      const { posts, skipped } = parsePosts(readFileSync(file, "utf8"), { channel, now: (deps.now ?? (() => new Date()))() });
      if (!values["dry-run"]) await engine.importPosts(posts);
      const withMetrics = posts.filter((p) => p.metrics).length;
      const head = `${values["dry-run"] ? "would import" : "imported"} ${posts.length} post(s) into ${channel} (${withMetrics} with metrics)`;
      return skipped.length ? `${head}; skipped ${skipped.length}:\n${skipped.slice(0, 20).map((s) => `  ${s.reason}`).join("\n")}${skipped.length > 20 ? `\n  …and ${skipped.length - 20} more` : ""}` : head;
    }
    case "drive-sync": {
      const drive = buildDrive(deps.env, { fetch: deps.fetch, now: deps.now });
      if (!drive) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON and DRIVE_FOLDER_ID must be set (see docs/LINKEDIN.md)");
      const storage = buildStorage(deps.env, { fetch: deps.fetch });
      if (!storage) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set: Drive files are copied to public storage");
      const maxNew = values.max ? Number(values.max) : undefined;
      if (maxNew !== undefined && !(maxNew > 0)) throw new Error("--max must be a positive number");
      const result = await syncDrive({ drive, store: new PostgresStore(deps.sql), storage, now: deps.now, maxNew });
      const text = describeDriveSync(result);
      if (result.failed.length && !result.added.length && !result.updated.length) throw new Error(text);
      return text;
    }
    case "memo-sync": {
      const drive = buildDrive(deps.env, { fetch: deps.fetch, now: deps.now });
      if (!drive) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON and DRIVE_FOLDER_ID must be set (see docs/MEMOS.md)");
      const maxNew = values.max ? Number(values.max) : undefined;
      if (maxNew !== undefined && !(maxNew > 0)) throw new Error("--max must be a positive number");
      const result = await syncMemos({ drive, store, engine, maxNew, brandId: await brandIdOf() });
      const text = describeMemoSync(result);
      if (result.failed.length && result.transcribed.length === 0 && result.planned === 0) throw new Error(text);
      return text;
    }
    case "memo": {
      const label = values.name;
      const memo = values.text
        ? await engine.addMemoFromText({ name: label ?? "Text", transcript: values.text, brandId: await brandIdOf() })
        : await (async () => {
            const file = rest[0];
            if (!file) throw new Error('usage: memo <audio-file>  or  memo --text "<what you said>"');
            if (statSync(file).size > MAX_AUDIO_BYTES) throw new Error(`the file is larger than ${MAX_AUDIO_BYTES / 1024 / 1024} MB (about 25 minutes); split it`);
            const mimeType = audioMime("", file);
            if (!mimeType) throw new Error("unsupported audio format; use m4a, mp3, wav, aac, ogg, flac or webm");
            return engine.addMemoFromAudio({ name: label ?? basename(file), bytes: new Uint8Array(readFileSync(file)), mimeType, brandId: await brandIdOf() });
          })();
      if (memo.status === "failed") throw new Error(`memo failed: ${memo.error}`);
      const done = await engine.processMemos();
      const after = await new PostgresStore(deps.sql).getMemo(memo.id);
      const summary = `memo ${memo.id}: ${after?.status ?? "unknown"}, ${after?.ideaCount ?? 0} idea(s), ${done.drafts} draft(s)`;
      if (after?.status !== "planned") throw new Error(`${summary}${after?.error ? `\n${after.error}` : ""}`);
      return after.error ? `${summary}\n${after.error}` : summary;
    }
    case "montage":
      return runMontageCommand(engine, values as MontageFlags, { fetch: deps.fetch, productId: await productIdOf() });
    case "carousel": {
      const idea = rest[0];
      if (!idea) throw new Error('carousel needs an idea: social carousel "<idea>" --channels linkedin,instagram');
      const brandId = await brandIdOf();
      const channels = (values.channels ?? (await channelsFor(store, brandId, configuredChannels)).join(",")).split(",").filter(Boolean).map(channelArg);
      if (channels.length === 0) throw new Error("no channels given and none configured");
      const assetIds = (values.assets ?? "").split(",").filter(Boolean);
      const brief = await engine.createBrief({ idea, assetIds, format: "carousel", ctaKeyword: values.keyword, brandId, productId: await productIdOf() });
      const drafts = await engine.createCarousel(brief.id, channels, { slideCount: slidesArg(values.slides), keyword: values.keyword });
      return drafts.map((d) => `${d.channel}\t${d.status}\t${d.id}\t${d.assetIds.length} pages`).join("\n");
    }
    case "add-asset": {
      const [kind, uri] = rest;
      if ((kind !== "image" && kind !== "video") || !uri) throw new Error("usage: add-asset <image|video> <https-url>");
      if (!uri.startsWith("https://")) throw new Error("the asset must be a public https URL");
      return (await engine.addCapturedAsset(kind, uri)).id;
    }
    case "media": {
      if (rest[0] === "image" && rest[1]) {
        const aspect = (values.aspect ?? "4:5") as ImageAspect;
        if (!IMAGE_ASPECTS.includes(aspect)) throw new Error(`--aspect must be one of ${IMAGE_ASPECTS.join(", ")}`);
        const asset = await engine.generateImage({ prompt: rest[1], aspect, referenceImageUri: values.source });
        return `asset ${asset.id}`;
      }
      if (rest[0] !== "video" || !rest[1]) throw new Error('usage: media video|image "<prompt>" [--source <https image url>] ...');
      const job = await engine.startVideo({ prompt: rest[1], sourceImageUri: values.source, model: values.model });
      if (values.async) return `job ${job.id} started (estimated ${job.estimatedCostUsd.toFixed(2)} USD); \`tick\` collects it when ready`;
      const done = await engine.waitForJob(job.id, { sleep: deps.sleep });
      if (done.status === "completed") return `asset ${done.assetId}`;
      if (done.status === "failed") throw new Error(`video generation failed: ${done.error}`);
      return `job ${done.id} is still running (estimated ${done.estimatedCostUsd.toFixed(2)} USD); \`tick\` collects it when ready`;
    }
    case "generate": {
      const idea = rest[0];
      if (!idea) throw new Error('generate needs an idea: social generate "<idea>" --channels linkedin,instagram');
      const brandId = await brandIdOf();
      const channels = (values.channels ?? (await channelsFor(store, brandId, configuredChannels)).join(",")).split(",").filter(Boolean).map(channelArg);
      if (channels.length === 0) throw new Error("no channels given and none configured");
      const assetIds = (values.assets ?? "").split(",").filter(Boolean);
      const brief = await engine.createBrief({ idea, angle: values.angle, goal: values.goal, assetIds, brandId, productId: await productIdOf() });
      const drafts = await engine.proposeVariants(brief.id, channels);
      return drafts.map((d) => `${d.channel}\t${d.status}\t${d.id}`).join("\n") || "generator returned no variants";
    }
    default:
      throw new Error(`unknown command "${command ?? ""}"\n\n${USAGE}`);
  }
}

/** The channels a command works on when none are given: the brand's own, or the ones configured for your accounts. */
async function channelsFor(store: Store, brandId: string | undefined, own: Channel[]): Promise<Channel[]> {
  if (!brandId) return own;
  const brand = await store.getBrand(brandId);
  return Object.keys(brand?.bufferChannels ?? {}).filter((c): c is Channel => (CHANNELS as readonly string[]).includes(c));
}

type BrandFlags = { name?: string; niche?: string; handle?: string; accent?: string; theme?: string; language?: string; buffer?: string; playbook?: string };

/** Creates a brand, or changes the fields given on an existing one. A field set to an empty value is cleared. */
async function setBrand(store: Store, slug: string, flags: BrandFlags): Promise<string> {
  if (!BRAND_SLUG.test(slug)) throw new Error(`the short name "${slug}" must be lower-case letters, digits and hyphens (at most 31 characters)`);
  const existing = await store.getBrand(slug);
  const name = flags.name ?? existing?.name;
  if (!name?.trim()) throw new Error('a new brand needs --name "<name>"');
  const text = (value: string | undefined, current: string | undefined, max: number, label: string) => {
    if (value === undefined) return current;
    if (value.length > max) throw new Error(`${label} is longer than ${max} characters`);
    return value.trim() === "" ? undefined : value.trim();
  };
  let accent = existing?.accent;
  if (flags.accent !== undefined) {
    if (flags.accent.trim() === "") accent = undefined;
    else if (!(accent = parseAccent(flags.accent))) throw new Error(`--accent must look like #4F8CFF, got "${flags.accent}"`);
  }
  let theme = existing?.theme;
  if (flags.theme !== undefined) {
    if (flags.theme !== "" && flags.theme !== "dark" && flags.theme !== "light") throw new Error("--theme must be dark or light");
    theme = flags.theme === "" ? undefined : flags.theme;
  }
  let bufferChannels: BrandProfile["bufferChannels"] = { ...(existing?.bufferChannels ?? {}) };
  if (flags.buffer !== undefined) {
    if (flags.buffer.trim() === "" || flags.buffer.trim() === "none") bufferChannels = {};
    else {
      for (const part of flags.buffer.split(",").map((s) => s.trim()).filter(Boolean)) {
        const [channel, id, ...more] = part.split("=").map((s) => s.trim());
        if (!channel || !id || more.length || !(CHANNELS as readonly string[]).includes(channel)) throw new Error(`--buffer: expected channel=id (channels: ${CHANNELS.join(", ")}), got "${part}"`);
        if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) throw new Error(`--buffer: "${id}" does not look like a Buffer channel id (run buffer-channels)`);
        bufferChannels[channel as Channel] = id;
      }
    }
  }
  const language = text(flags.language, existing?.language, 20, "--language");
  if (language && !/^[A-Za-z]{2,8}(-[A-Za-z]{2,4})?$/.test(language)) throw new Error('--language must be a language code such as "sv" or "en"');
  const brand: BrandProfile = {
    id: existing?.id ?? crypto.randomUUID(),
    slug,
    name: name.trim().slice(0, 80),
    niche: text(flags.niche, existing?.niche, 300, "--niche"),
    playbook: text(flags.playbook, existing?.playbook, 12000, "--playbook"),
    handle: text(flags.handle, existing?.handle, 60, "--handle"),
    accent,
    theme,
    language,
    bufferChannels,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };
  await store.putBrand(brand);
  return `${existing ? "updated" : "created"} brand ${slug} ("${brand.name}"): ${Object.keys(bufferChannels).sort().join(", ") || "no channels yet (add them with --buffer instagram=<id>)"}`;
}
