# Deploy and cost

On a phone? Follow [MOBILE.md](MOBILE.md) (Swedish) for the first run: it uses the **Apply database migrations** workflow
instead of the command line below.

No Lovable and no server of your own. Four pieces, each with a free tier as far as I know — **check current
pricing and limits on each provider's site before relying on this**; they change.

| Piece | Where | What it does | Cost driver |
|---|---|---|---|
| Database + login | Supabase | `social_*` tables, sign-in for the review queue | Free tier; projects on it pause when inactive (the 15-minute tick keeps it awake) |
| Review queue | Cloudflare Pages (or Netlify, Vercel, GitHub Pages) | Static site from `web/` | Static hosting |
| Worker | GitHub Actions | `tick` every 15 min, daily learn, manual "Generate drafts" | Free for public repos. Private repos have a monthly minute quota; 15-minute ticks would exceed the free quota, so use ~30–60 min or keep the repo public |
| Content generation | Anthropic API | Drafts, written by `claude-opus-5-5` (override with the variable `CLAUDE_MODEL`). It looks at your photos when it writes. | Per token: Opus 5.5 is priced at about 4 USD in / 20 USD out per million tokens at the time of writing, roughly twice a Sonnet; a handful of posts a day is cents |
| Video generation | Higgsfield | Clips from a product image or a text prompt | Per clip — roughly 0.07–0.30 USD each according to the notes in Ecomduct CoPilot; capped per month (below) |
| Image generation | Google Gemini API | Images from a prompt, optionally based on a reference photo | Per image (estimate 0.04 USD, configurable); shares the monthly cap with video |
| Generated files | Supabase Storage | Durable public URLs the platforms fetch media from | Storage quota |

Costs that scale with what you publish rather than with hosting: the Anthropic API, X's paid API, and any
image/video generation you connect later.

## Setup

### 1. Supabase

1. Create (or un-pause) a project. Copy the **Session pooler** connection string (Project → Connect). GitHub's
   runners are IPv4-only and the direct database host may be IPv6-only, so use the pooler. *(Verify this in
   the dashboard.)*
2. Apply the schema from your machine:
   ```bash
   DATABASE_URL='<pooler connection string>' npm run build && DATABASE_URL='<…>' npm run social -- migrate
   ```
3. Authentication → Users → add your user. The login form only signs in existing users, so nobody can register.
4. Authentication → URL configuration → set *Site URL* to the review queue's address (otherwise the e-mail link points to localhost).
5. Make yourself a reviewer — without this the queue is empty by design:
   ```sql
   insert into social_admins (user_id) values ('<your id from auth.users>');
   ```

The public storage bucket `social-media` is created by migration 0005 (images and video, 50 MB per file — Supabase's free
plan caps single uploads at 50 MB as far as I know; check the current limit). Files get unguessable paths, and the
platforms need a public URL to fetch media from anyway.

After setting secrets, run the **Check setup** workflow. It is free and read-only: it checks the database, migrations,
the bucket and every key you have set, and tells you what is wrong without ever printing a secret.

### 2. Review queue (Cloudflare Pages)

Connect the repo. Build command `npm ci && npm run build:web`, output directory `web/dist`, environment variables
`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (the **publishable** key — never the service-role key).

### 3. Worker (GitHub Actions)

Repository → Settings → Secrets and variables → Actions:

| Secret | Needed for |
|---|---|
| `DATABASE_URL` | everything (pooler connection string) |
| `ANTHROPIC_API_KEY` | generating drafts |
| `FACEBOOK_PAGE_ID`, `FACEBOOK_PAGE_ACCESS_TOKEN` | publishing to / learning from a Facebook Page. A **Page** access token with `pages_manage_posts` and `pages_read_engagement`; the same Meta app review as Instagram applies |
| `BUFFER_API_KEY` | publishing through, and reading results from, [Buffer](https://buffer.com): a personal API key from Buffer → Settings → API. Together with the **variable** `BUFFER_CHANNELS` (`linkedin=<channel id>`; run **List Buffer channels** to see the ids). Buffer then takes over those channels, even if direct credentials are set |
| `LINKEDIN_AUTHOR_URN`, `LINKEDIN_ACCESS_TOKEN` | publishing to LinkedIn directly, without Buffer. Optional variable `LINKEDIN_API_VERSION` (`YYYYMM`): LinkedIn supports each monthly version for about a year, then rejects it. The built-in default is `202610`; **Check setup** warns when the version in use is getting old |
| `INSTAGRAM_USER_ID`, `INSTAGRAM_ACCESS_TOKEN` | publishing to / learning from Instagram |
| `HIGGSFIELD_API_KEY` (`KEY_ID:KEY_SECRET`) | generating video |
| `GEMINI_API_KEY` | generating images and turning voice memos into text. A key from **Google AI Studio** on a **billed** project — Google's pricing page lists image generation as not available on the free tier, and a consumer Gemini subscription is not an API key |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | storing generated video, Drive photos and carousel pages. **Service-role key: Actions secret only, never in the browser** |

Extra accounts (**brands**) are created with the *Create or change a brand* workflow; see [BRANDS.md](BRANDS.md). Optional **voice memo** variables: `GEMINI_TRANSCRIBE_MODEL`, `MEMO_CHANNELS`, `MEMO_MAX_IDEAS`, and for Reels `REEL_MAX_SECONDS`, `MEMO_REELS` (see [REELS.md](REELS.md)); see [MEMOS.md](MEMOS.md). Optional **carousel look** variables: `CAROUSEL_HANDLE` (e.g. `@david`, printed on every page), `CAROUSEL_ACCENT` (`#rrggbb`, default `#4F8CFF`) and `CAROUSEL_THEME` (`dark` or `light`). See [CAROUSELS.md](CAROUSELS.md). Carousels also need `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` (the pages are stored as public images).

Optional variables `GEMINI_IMAGE_MODEL` (default `gemini-nano-banana-2.1`, Google's recommended image model; `gemini-2.5-flash-image` is marked legacy), `GEMINI_IMAGE_COST_USD` (default 0.04; Google's published price for a 1K image is 0.0336 plus input tokens) and `GEMINI_API_REVISION` (default `2026-05-20`, a header the Interactions API asks for) — check Google's current docs. Optional **notifications** to your phone: set the secret `NOTIFY_URL` and the variable `APP_URL` (the review app's address,
so a tap opens it). The simplest way is [ntfy](https://ntfy.sh): install the ntfy app, subscribe to a long random
topic name, and use `https://ntfy.sh/<that-topic>` as `NOTIFY_URL` — the topic name is the only protection, so treat
the address as a secret. Slack and Discord webhook addresses work too (`NOTIFY_FORMAT` overrides the detection).
Run **Send test notification** to see one arrive. You are told about: published posts, failed posts, new drafts,
failed requests, finished media, and when media spending passes 80 % of the cap. Several events in one run are
one message, and a failing notification never stops the work.

Optional variable `MEDIA_MONTHLY_CAP_USD` (default 50) is the hard monthly limit on video spend.

Then add the **variable** `SOCIAL_ENABLED` = `true`. Until it is set, none of the worker workflows do anything.
A channel is enabled when its secrets are present. Optional secret `AUTO_APPROVE_CHANNELS` (e.g. `linkedin`)
skips review for those channels — leave it unset until you trust the output.

Day to day, from your phone:

- **Skapa (in the review app):** take or pick a photo/video, say what the post is about, choose channels, press
  *Beställ utkast*. The next `tick` (every 15 minutes, or run the **Publish due posts** workflow yourself) turns the
  request into drafts, which appear under *Granskningskö › Utkast*. Failed requests show their reason in *Dina
  beställningar*. HEIC photos are refused with a hint (iPhone: Settings › Camera › Formats › Most Compatible).
- **Your own photo or video from a computer:** `npm run social -- add-asset image <public https url>` also works.
- **Generated image:** Actions → **Generate image** (optionally with a reference photo URL). **Run it once first and read the log:** the Gemini adapter follows Google's current documentation (the Interactions API) but has not been run against a live key.
- **Generated video:** Actions → **Generate video** → prompt, source image URL, model. It waits for the clip, stores it,
  and prints `asset <id>`. Costs money; refuses to start past the monthly cap. A clip that is still rendering when the
  job times out is collected by the next `tick`.
- **Drafts:** Actions → **Generate drafts** → fill in the idea and channels (paste asset ids to attach media) → review in the queue → approved
posts are published by the next tick.

## Things to know

- **Default branch.** The repository's default branch is currently the feature branch it was created on.
  Scheduled workflows only run from the default branch; change it in Settings → Branches when you merge.
- **Scheduled workflows pause.** GitHub disables scheduled workflows on public repos after 60 days without
  repository activity. Re-enable them in the Actions tab if that happens.
- **Timing.** GitHub's cron is best effort and often a few minutes late; a post goes out at the first tick after
  its scheduled time.
- **Video spend is bounded, not exact.** The cap counts started jobs at their estimate until the provider reports
  the real cost. Two jobs started at the same moment can together pass the cap slightly. Higgsfield does not
  always report actual cost, so figures are estimates.
- **Abandoned work is found, not hidden.** If a run is killed while it is publishing, the post stays "publishing"; after
  30 minutes the next run marks it **failed** with the note *Avbröts under publicering* and notifies you. It is never
  published again by itself, because it may already have gone out. Check the platform; if the post is not there, press
  **Försök igen** on the *Misslyckade* tab. An abandoned request is marked failed the same way (order it again).
- **Public repo.** Code and docs are public. Secrets live only in Actions secrets and are not exposed to
  workflows triggered from forks. Never commit tokens or `.env` files.
- **Buffer hands over, then publishes.** A post is given to Buffer when its time comes, and Buffer sends it a moment later.
  The next run checks what became of it: the link is filled in when it is live, and if Buffer could not publish it you are
  told and it moves to *Misslyckade*. Buffer reports performance about once a day, so results lag by up to a day.
  Media must be a public https address that stays up (our storage bucket qualifies; a Drive share link does not).
  Buffer's free plan allows roughly 1,000 requests per channel per 30 days, so the engine reads history and results in
  batches and only asks about hand-overs from the last six hours. Buffer only knows posts that went through Buffer: older
  LinkedIn posts need the CSV import (docs/IMPORT.md).
- **Platform access.** Instagram and Facebook publishing need a business/creator account / a Page and Meta app review; LinkedIn
  needs the Posts API product. Neither is something this repo can do for you.
