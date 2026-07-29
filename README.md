# BetterHacker

A fully decoupled, Cloudflare-native Hacker News frontend with automated screenshot generation.

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Cloudflare Pages                     │
│                   (Static Frontend)                     │
│  • Next.js static export                                │
│  • Reads stories.json from R2                           │
│  • Images loaded from R2 via the `shot` key             │
└────────────────┬────────────────────────────────────────┘
                 │ fetches stories.json + images
                 ↓
┌─────────────────────────────────────────────────────────┐
│                    Cloudflare R2                        │
│                 (Object Storage)                        │
│  • stories.json      - front page + screenshot keys     │
│  • shots/{key}.webp  - one object per unique URL        │
└────────────────↑────────────────────────────────────────┘
                 │ uploads
┌────────────────┴────────────────────────────────────────┐
│                 Cloudflare Workers                      │
│              (Scheduled Screenshot Generator)           │
│  • Cron every minute, processes only the delta          │
│  • Browser Run Quick Actions for capture                │
│  • D1 for URL-keyed dedupe, retry backoff, tombstones   │
│  • Hard daily browser-time budget                       │
└────────────────┬────────────────────────────────────────┘
                 │
                 ↓
┌─────────────────────────────────────────────────────────┐
│                Cloudflare D1 (SQLite)                   │
│  • shots    - per-URL capture state                     │
│  • stories  - cached HN item metadata                   │
│  • budget   - browser-ms spent per UTC day              │
└─────────────────────────────────────────────────────────┘
```

## Key design principles

1. **Dedupe by URL, not by story id.** Reposts are common on HN. The same
   article appears under several story ids, and id-keyed storage re-renders the
   identical page every time. Screenshots are keyed by
   `sha256(normalized_url)[:20]`, so each distinct page is rendered exactly once.
2. **Never retry forever.** Every failure is recorded with exponential backoff
   and tombstoned after `MAX_ATTEMPTS`. Without this, one permanently dead URL
   is retried on every cron tick for as long as it sits on the front page.
3. **Delta processing.** A tick that finds nothing new costs about two D1
   queries and one edge-cached fetch. That is what makes a 1-minute cron
   affordable, and a 1-minute cron is what makes capture near-realtime.
4. **Budget before spend.** The Worker stops when the daily browser-time
   ceiling is reached, rather than discovering the overage on the invoice.
5. **R2 as contract.** `stories.json` is the only thing the frontend needs.

## Project structure

```
betterhacker/
├── backend/                 # Cloudflare Worker
│   ├── src/
│   │   ├── index.ts         # Cron orchestration, budget guard, publishing
│   │   ├── hn-api.ts        # HN client (batched, subrequest-budget aware)
│   │   ├── screenshot.ts    # Quick Actions + Browser Session fallback
│   │   ├── store.ts         # D1 access layer (batched queries)
│   │   └── url-key.ts       # URL normalization + content-addressed keys
│   ├── schema.sql           # D1 schema
│   └── wrangler.jsonc
│
├── frontend/                # Next.js static site
│   └── src/
│       ├── app/             # Pages and layouts
│       ├── components/      # React components
│       └── config.ts        # R2 bucket URL
│
└── README.md
```

## Browser Run: how capture actually works

There are three ways to reach a headless browser on Cloudflare. They differ in
billing, which is the whole story.

| | What it is | Billed for | Runs on |
|---|---|---|---|
| **Quick Actions** | Stateless `env.BROWSER.quickAction('screenshot', …)` or the REST `/screenshot` endpoint | Browser hours **only** | Workers |
| **`@cloudflare/puppeteer`** | Cloudflare's fork of `puppeteer-core`, adapted to the Workers runtime. `puppeteer.launch(env.BROWSER)` | Browser hours **+ concurrent browsers** | Workers |
| **`puppeteer-core`** | Stock npm Puppeteer with no bundled Chromium. Connects to a browser you supply | Whatever you host it on | Node, **not** Workers |

Both Cloudflare options use the same `browser` binding, so a Worker can call
either from the same code path. `puppeteer-core` is the Node-side library and is
what you would use against a self-hosted Chrome or a third-party CDP endpoint.

This project uses a two-tier strategy in `src/screenshot.ts`:

- **Tier 1 — Quick Actions.** The default. No concurrency charge, no browser
  launch to pay for, and no per-instance rate limit beyond the plan's request
  cap. Handles the overwhelming majority of HN links.
- **Tier 2 — Browser Sessions (`@cloudflare/puppeteer`).** Full CDP control, for
  pages that need interaction before they are worth capturing (cookie walls,
  lazy-loaded hero images). Only attempted on a URL's **final** retry, because
  a fallback doubles the browser time spent on a URL that is failing anyway.

A fallback is only safe in combination with tombstoning. Retrying a bad URL
through two tiers with no attempt cap is worse than having no fallback at all.

## Limits and cost

### Browser Run

| Feature | Workers Free | Workers Paid |
|---|---|---|
| Browser hours | **10 minutes per day** | 10 hours/month included, then **$0.09/hour** |
| Concurrent browsers (Sessions only) | 3 | 10 included, then $2.00/browser |
| New browser instances (Sessions only) | 1 per 20s | 1 per second |
| Quick Actions requests | **1 per 10 seconds** | 10 per second |
| Browser idle timeout | 60s (up to 10 min via `keep_alive`) | same |

Billing is per browser-second, totalled daily and rounded to the nearest hour
monthly. So the cost model reduces to seconds-per-screenshot:

```
$0.09 / 3600s = $0.000025 per browser-second

2.5 s/shot  ->  $0.0625 per 1,000
4   s/shot  ->  $0.10   per 1,000
15  s timeout -> $0.375 per 1,000
```

The capture config (`domcontentloaded`, 8s ceiling, 1.2s settle,
`deviceScaleFactor: 1`) targets the ~2.5s end of that range. Using
`networkidle2` with a 15-30s timeout, as an earlier version of this project did,
costs 3-6x more because third-party pages with ad refresh loops and analytics
beacons frequently never reach network idle and pay the full timeout.

### Workers subrequests

These are **two separate counters**, which is easy to get wrong:

| | Workers Free | Workers Paid |
|---|---|---|
| External subrequests (`fetch()` to the internet) | **50** per invocation | 10,000 (configurable to 10M) |
| Internal subrequests (R2, D1, KV, Durable Objects) | **1,000** per invocation | matches configured limit |

HN item lookups are external, so they are the scarce resource on the Free plan.
The Worker caches item metadata in D1 and only fetches items it has never seen,
which keeps a normal tick at 1-2 external subrequests instead of 100.

### D1

| | Workers Free | Workers Paid |
|---|---|---|
| Rows read | 5 million/day | 25 billion/month included |
| Rows written | 100,000/day | 50 million/month included |
| Storage | 5 GB total | 5 GB included, then $0.75/GB-mo |
| Queries per Worker invocation | 50 | 1,000 |
| Bound parameters per query | 100 | 100 |

`store.ts` batches every lookup into chunked `IN` clauses, so a tick uses about
6 queries regardless of how many stories are on the front page. All lookups hit
an index, so rows-read stays proportional to results rather than table size.

### R2

10 GB storage, 1M Class A (writes), 10M Class B (reads) per month free, and
**zero egress charges**. At roughly 60 KB per WebP screenshot, 10 GB holds about
170,000 unique pages.

### Realistic monthly cost

At HN's front-page churn (roughly 100-300 new URLs/day, deduped) this project
captures on the order of 3,000-9,000 screenshots/month.

| Plan | Monthly cost | Notes |
|---|---|---|
| Workers Free | **$0** | 10 min/day of browser time is ~150-200 shots/day. Tight but workable with the budget guard; expect to defer some captures on high-churn days. |
| Workers Paid | **$5** | 10 browser-hours/month included covers ~14,000 shots at 2.5s each. R2, D1 and Workers all stay inside their free allowances. |

Marginal cost past the included allowance is about **$0.10 per 1,000**.

## Setup

### Prerequisites

- Node.js 18+
- Cloudflare account
- `npm install -g wrangler` and `wrangler login`

### 1. Backend

```bash
cd backend
npm install

# R2 bucket
npx wrangler r2 bucket create betterhacker-screenshots
# Then enable the public development URL:
#   Dashboard > R2 > betterhacker-screenshots > Settings > Public Development URL

# D1 database
npx wrangler d1 create betterhacker
# Copy the printed database_id into wrangler.jsonc (replace REPLACE_WITH_DATABASE_ID)

# Apply the schema
npx wrangler d1 execute betterhacker --remote --file=./schema.sql

npm run deploy
```

Set `PLAN` in `wrangler.jsonc` to `"paid"` if you are on Workers Paid. It
controls pacing (Quick Actions allow 1 request per 10s on Free versus 10 per
second on Paid), per-run batch size, and the default daily browser-time ceiling.

Endpoints:

```bash
curl -X POST https://<worker>.workers.dev/trigger   # run one tick, returns a JSON report
curl https://<worker>.workers.dev/status            # today's browser-time budget
curl https://<worker>.workers.dev/health
```

### 2. Frontend

```bash
cd frontend
npm install
# Set R2_BUCKET_URL in src/config.ts to your bucket's public URL
```

Screenshots are stored at `shots/{urlKey}.webp`, where `urlKey` is a hash of the
normalized story URL. The frontend never derives that path: each story in
`stories.json` carries a `shot` field with the full R2 key, or `null` when no
screenshot has been captured yet. Stories loaded directly from the HN API
(infinite scroll past the first 100, or the fallback when R2 is unreachable)
have no `shot` and simply render without a hover preview.

### 3. Deploy the frontend

```bash
cd frontend
npm run build
npx wrangler pages deploy out --project-name=betterhacker
```

Or connect the repo in Dashboard > Pages with build command `npm run build`,
output directory `out`, root directory `frontend`.

## How it works

Each cron tick:

1. Fetch `topstories.json` (one external subrequest, edge-cached 30s).
2. Ask D1 which of those story ids are already known. Fetch item metadata only
   for the unknown ones, in waves of 6 (the Workers simultaneous-connection
   limit), capped by the plan's external subrequest budget.
3. Normalize each story URL and hash it. Reposts collapse onto an existing key
   here and are never re-rendered.
4. Query D1 for the state of every key on the page. Build the work list from
   keys that have no row, or whose retry backoff has elapsed. `ok` and `dead`
   rows are skipped.
5. Check the daily browser-time budget and truncate the batch to fit.
6. Capture, upload to R2, record the outcome in D1. Failures get exponential
   backoff (5m, 20m, 80m … capped at 24h) and a tombstone after `MAX_ATTEMPTS`.
7. Republish `stories.json`, but only if something changed.

## Configuration

Set in `wrangler.jsonc` under `vars`:

| Variable | Default | Purpose |
|---|---|---|
| `PLAN` | `"free"` | `free` or `paid`. Drives pacing, batch size, budget defaults. |
| `DAILY_BROWSER_MS` | `540000` | Hard daily ceiling on browser time (ms). Free allowance is 600,000; the default leaves 10% headroom. |
| `MAX_ATTEMPTS` | `3` | Tombstone a URL after this many failures. |

## Development

```bash
cd backend && npm run dev      # http://localhost:8787
cd frontend && npm run dev     # http://localhost:3000
```

Useful queries against D1:

```bash
# What has been tombstoned and why?
npx wrangler d1 execute betterhacker --remote \
  --command "SELECT url, attempts, last_error FROM shots WHERE status='dead' LIMIT 20"

# Browser time spent per day
npx wrangler d1 execute betterhacker --remote \
  --command "SELECT day, browser_ms/1000 AS seconds, shots FROM budget ORDER BY day DESC LIMIT 7"
```

## Troubleshooting

**Images not loading.** Verify the R2 public URL is enabled and matches
`frontend/src/config.ts`. Check that `stories.json` exists in the bucket and
that its entries have a non-null `shot` field. A `null` `shot` means the Worker
has not captured that URL yet, which is expected for new stories and permanent
for tombstoned ones.

**Nothing is being captured.** Check `GET /status`. If `browserMsUsed` is at the
limit, the budget guard has stopped work for the day. On Workers Free the
allowance is 10 minutes of browser time per day.

**`429 Too many requests`.** Quick Actions are limited to 1 request per 10
seconds on Workers Free. Confirm `PLAN` is not set to `"paid"` on a free account.

**Worker not running.** `npx wrangler deployments list`, `npx wrangler tail`.

## Alternatives considered

- **Self-hosting** (`gowitness`, Puppeteer on a VPS) becomes cheaper than
  Browser Run above roughly 50,000 screenshots/month. Below that, Cloudflare is
  both cheaper and zero-ops. This project is well under that crossover.
- **AWS Lambda + `@sparticuz/chromium`** has a larger perpetual free tier
  (400,000 GB-s/month) but a worse marginal rate (~$0.13/1,000 at 2GB/4s) and
  significantly more operational surface.
- **GitHub Actions** is not a viable host. The GitHub Terms for Additional
  Products and Features prohibit using Actions "as part of a serverless
  application" and for "any activity unrelated to the production, testing,
  deployment, or publication of the software project associated with the
  repository". Enforcement can extend to account suspension.

## License

MIT

## Credits

- [Next.js](https://nextjs.org/)
- [Cloudflare Workers](https://workers.cloudflare.com/),
  [R2](https://www.cloudflare.com/products/r2/),
  [D1](https://developers.cloudflare.com/d1/),
  [Pages](https://pages.cloudflare.com/),
  [Browser Run](https://developers.cloudflare.com/browser-rendering/)
- [Hacker News API](https://github.com/HackerNews/API)
