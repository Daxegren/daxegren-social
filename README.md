# daxegren-social

Content engine for my own channels. It reads what I have already published, learns what works, generates new
content from a brief (using my own photos and videos, generated media, or both), and schedules and publishes it
— with a review queue in between.

- **First run from your phone, step by step (Swedish): [docs/MOBILE.md](docs/MOBILE.md)**
- Several accounts (brands): [docs/BRANDS.md](docs/BRANDS.md)
- Products, facts, real reviews and the claim check: [docs/PRODUCTS.md](docs/PRODUCTS.md)
- Montage: clips cut to the beat with speed ramps, grade, text cards and sound: [docs/MONTAGE.md](docs/MONTAGE.md)
- Carousels: [docs/CAROUSELS.md](docs/CAROUSELS.md); voice memos: [docs/MEMOS.md](docs/MEMOS.md); Reels from voice memos: [docs/REELS.md](docs/REELS.md)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Deploy, setup and running costs: [docs/DEPLOY.md](docs/DEPLOY.md)
- Importing posts you already published: [docs/IMPORT.md](docs/IMPORT.md)

```
Skapa in the app (photo + idea + channels) → tick drafts it → review queue → tick publishes → learn → better drafts
```

## Develop

```bash
npm install
npm test            # engine, Postgres store + RLS (real Postgres via PGlite), worker, review queue
npm run typecheck
npm run dev:web     # review queue; needs web/.env (see web/.env.example)
npm run build:web
```

## Worker commands

```bash
npm run build
export DATABASE_URL=...            # plus channel / ANTHROPIC_API_KEY variables, see docs/DEPLOY.md
npm run social -- doctor           # free, read-only check of the whole setup
npm run social -- migrate
npm run social -- import linkedin posts.csv --dry-run   # learn from posts you already published, see docs/IMPORT.md
npm run social -- add-asset image https://example.com/me.jpg        # your own photo/video
npm run social -- media video "slow pan" --source https://example.com/product.jpg   # costs money, capped
npm run social -- media image "a red mug on a wooden table" --aspect 4:5          # Gemini, costs money, capped
npm run social -- generate "Why I build in public" --channels linkedin,instagram --assets <id>
npm run social -- carousel "Three things about margin" --channels linkedin,instagram --keyword MALL   # swipeable pages, see docs/CAROUSELS.md
npm run social -- memo --text "Jag tänkte prata om marginal …"   # ideas from what you said, see docs/MEMOS.md
npm run social -- tick
npm run social -- ingest instagram
```

## Use as a library

```ts
import { ContentEngine, PostgresStore, LinkedInAdapter, ClaudeContentGenerator } from "@daxegren/social-engine";

const engine = new ContentEngine({
  store: new PostgresStore(sql),
  adapters: { linkedin: new LinkedInAdapter({ authorUrn, accessToken }) },
  generator: new ClaudeContentGenerator({ apiKey }),
});
```
