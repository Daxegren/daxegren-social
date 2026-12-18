# Brands (several accounts)

A **brand** is an extra account, or a set of accounts, with its own niche, look, channels and rules: for example an
anonymous niche page next to your own accounts. Your own accounts are the **default brand** and need nothing set up.

## What a brand has of its own

| | |
|---|---|
| **Name, niche, language** | Given to the writer on every post, carousel and memo idea ("write every post in Swedish"). |
| **Playbook** | The rules every post of the brand follows (the promise, the tone, the structure). Up to 12,000 characters. |
| **Look** | `--handle` (printed on carousel pages and Reels), `--accent` (`#rrggbb`) and `--theme` (`dark` or `light`). A brand never inherits your own handle. |
| **Channels** | One Buffer channel per channel, e.g. `instagram=<id>`. Posts for the brand go out through those, and only those. |
| **Ideas, drafts, posts and results** | Kept apart. A brand **learns only from its own posts**; what worked on one account never steers another. |

## Create one (from the phone)

1. Connect the account's Instagram (or LinkedIn …) to your Buffer account, then run **List Buffer channels** and copy the id.
2. *Actions → **Create or change a brand** → Run workflow*: short name (`tipsbanken`), name, niche, language (`sv` or `en`),
   handle, accent, theme, `instagram=<id>` and, if you have them, the rules. Run it again with the same short name to
   change only the fields you fill in.
3. Run **Check setup**. Each brand gets a line (`brand tipsbanken`) and its Buffer channels are checked like yours.

From a terminal: `npm run social -- brand set tipsbanken --name "Tipsbanken" --niche "Spartips" --language sv --buffer instagram=<id>`
and `brand list`. An empty value clears a field (`--niche ""`); `--buffer none` removes the channels.

## Use one

- **Review app → Skapa:** a **Konto** menu appears when there are brands. Pick it, and only its channels are offered.
  Drafts of a brand carry its name as a badge in the queue.
- **Workflows:** *Generate drafts*, *Create carousel* and *Memo from text* have a **brand** field; leave it empty for your own
  accounts. *Voice memos* has one for the memos picked up in a manual run.
- **Command line:** `generate`, `carousel`, `memo`, `memo-sync`, `ingest` and `refresh-metrics` take `--brand <short name>`.
- Publishing needs no choice: every draft goes out through its own brand's channels. The daily **Learn** run reads your own
  accounts and every brand.

## Limits (read this)

- **Nothing has run against a live Buffer or Instagram yet.** Create one brand, post one thing, and look.
- A brand needs the repository secret `BUFFER_API_KEY`, as all Buffer publishing does. Buffer's free plan allows a few
  channels (I believe three; check your plan), and every extra account needs its own connected Instagram professional account.
- The monthly spend cap on media (`MEDIA_MONTHLY_CAP_USD`) is **shared**, not per brand.
- Assets (your Drive photos, generated media) are shared too; a brand can use any asset id you attach.
- A brand's *voice memos* come from the same Drive folder as yours. Use the **brand** field when you run *Voice memos* by hand,
  or use `memo --text` with `--brand`.
- A brand cannot be deleted from the app, and one with content cannot be deleted at all (the database refuses, so content never
  silently turns into your own accounts' content).
- **Running several near-identical accounts is a platform risk.** Instagram allows several accounts, but the same content
  across them can be treated as spam, and I have not checked Meta's current rules. Give each brand its own niche and its own
  posts, and mark AI-made content as the platform asks (the Buffer hand-over marks posts as AI-assisted).
