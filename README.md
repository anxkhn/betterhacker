# BetterHacker

Infinite scroll for HN doomscrolling, with instant previews, running at **$0/month**.

The frontend preloads 500 Hacker News stories in memory so scrolling never stalls,
and pairs each link with a rendered page preview. Direct PDF links render as page
previews too, and pages blocked by Cloudflare challenges or X.com fall back to
clean metadata cards instead of broken error screens.

The interesting part is the renderer. Screenshots are the only expensive thing
here, so the work is split between a free local renderer and a metered cloud
backstop, with a shared job queue deciding which one gets each URL.

## Architecture

```
                     ┌───────────────────────────────┐
                     │   Cloudflare Worker (brain)   │
                     │   cron: every minute          │
                     │   • reads HN front page       │
                     │   • dedupes URLs, enqueues    │
                     │   • serves the job queue      │
                     │   • backstop renderer         │
                     └───┬───────────────────────┬───┘
                         │                       │
              claim/complete (HTTPS)             │ Browser Run
                         │                       │ (metered, backstop only)
              ┌──────────┴──────────┐            │
              │  Local agent        │            │
              │  Playwright+Chrome  │            │
              │  FREE, ~1.4 shots/s │            │
              │  (while Mac awake)  │            │
              └──────────┬──────────┘            │
                         │                       │
                         └──────────┬────────────┘
                                    ▼
                   ┌────────────────────────────────┐
                   │  Cloudflare D1  │  R2          │
                   │  queue + state  │  webp + json │
                   └────────────────────────┬───────┘
                                            ▼
                              ┌──────────────────────────┐
                              │  Cloudflare Pages        │
                              │  Next.js static export   │
                              └──────────────────────────┘
```

### How the two renderers split work

A job sits in the queue as `pending`. The local agent long-polls and claims it
within a second or two, renders it for free, and uploads. If no agent is online,
the job goes unclaimed; after `BACKSTOP_DELAY_SEC` (default 60s) the Worker
renders it itself using Browser Run.

| | Local agent | Browser Run backstop |
|---|---|---|
| Cost | free, unlimited | 10 min/day on Workers Free |
| Throughput | ~1.4 shots/sec (measured, M5) | 1 request per 10s |
| Available | only while the machine is awake | always |

Neither covers the job alone. Together they cost nothing and the site never goes
stale. Closing your laptop degrades throughput, not correctness.

## Design decisions worth knowing

**Screenshots are keyed by URL, not story id.** The R2 key is
`shots/{sha256(normalized_url)[:20]}.webp`. Reposts are common on HN, and the
same article routinely appears under several story ids. Keying by id would
re-render and re-store the identical page every time. Normalization strips
tracking params, `www.`, trailing slashes and fragments, and sorts the query, so
`http://WWW.Example.com/post/?utm_source=hn#intro` and `https://example.com/post`
collapse to one key.

**Failures are tombstoned.** Every failure gets exponential backoff (5m, 20m,
80m, capped at 24h) and is marked `dead` after `MAX_ATTEMPTS`. A story sits on
the front page for 12-24 hours; without this, one dead URL is retried on every
tick for that entire window. This is the single most important cost control in
the project.

**Leases, not locks.** A claimed job carries a 120s lease. If the agent's machine
sleeps mid-render, the lease expires and the Worker returns the job to the pool.

**Only the delta is processed.** HN item metadata is cached in D1, so a typical
tick makes one edge-cached fetch and a few indexed queries. That is what makes a
1-minute cron affordable, and a 1-minute cron is what makes this near-realtime.

**The frontend never derives image paths.** Each story in `stories.json` carries
an opaque `shot` key. The renderer can change its key scheme without touching the
UI.

## Limits this design is shaped around

### Workers Free

| Feature | Limit |
|---|---|
| Requests | 100,000/day |
| CPU time per invocation | 10 ms |
| **External** subrequests (`fetch()` to the internet) | **50** per invocation |
| **Internal** subrequests (R2, D1, KV) | **1,000** per invocation |
| Simultaneous outgoing connections | 6 |
| Cron triggers per account | 5 |

Those are two separate subrequest counters, which is easy to get wrong. HN item
lookups are external, so they are the scarce resource; R2 and D1 calls are not.
Caching item metadata in D1 is what keeps a tick at 1-2 external subrequests
instead of 100.

### Browser Run (Workers Free)

| Feature | Limit |
|---|---|
| Browser hours | **10 minutes per day** |
| Quick Actions requests | 1 per 10 seconds |
| Concurrent browsers (Sessions only) | 3 |
| Browser idle timeout | 60s (up to 10 min via `keep_alive`) |

Billing on the paid plan is $0.09/browser-hour, i.e. $0.000025/second, so cost
reduces entirely to seconds-per-screenshot. The capture config
(`domcontentloaded`, 8s ceiling, 1.2s settle, `deviceScaleFactor: 1`) targets
~2.5s, or about **$0.10 per 1,000** if you ever leave the free tier. Using
`networkidle2` with a 15-30s timeout costs 3-6x more, because third-party pages
with ad refresh loops frequently never reach network idle and pay the full
timeout.

### D1 Free / R2 Free

D1: 5M rows read/day, 100k written/day, 5 GB, 50 queries per invocation, 100
bound params per query (queries are chunked accordingly). R2: 10 GB, 1M Class A,
10M Class B, **zero egress**. At ~60 KB per screenshot, 10 GB holds ~170,000
unique pages.

## Repository layout

```
betterhacker/
├── backend/              # Cloudflare Worker
│   ├── src/
│   │   ├── index.ts      # cron tick, job queue API, backstop
│   │   ├── store.ts      # D1 access layer (batched, indexed)
│   │   ├── screenshot.ts # Quick Actions + Browser Session fallback
│   │   ├── url-key.ts    # URL normalization + content-addressed keys
│   │   └── hn-api.ts     # HN client, subrequest-budget aware
│   ├── schema.sql
│   └── wrangler.jsonc
│
├── agent/                # Local renderer (no Docker, no build step)
│   ├── src/index.ts      # claim/render/upload loop
│   ├── src/render.ts     # Playwright pool driving system Chrome
│   └── com.betterhacker.agent.plist
│
└── frontend/             # Next.js static export
    └── src/
```

## Setup

### 1. Worker

```bash
cd backend
npm install

npx wrangler r2 bucket create betterhacker-screenshots
# Dashboard > R2 > betterhacker-screenshots > Settings > enable Public Development URL

npx wrangler d1 create betterhacker
# paste the printed database_id into wrangler.jsonc (replaces REPLACE_WITH_DATABASE_ID)
npx wrangler d1 execute betterhacker --remote --file=./schema.sql

# shared secret for the local agent
npx wrangler secret put AGENT_TOKEN

npm run deploy
```

### 2. Local agent

```bash
cd agent
npm install
cp .env.example .env
# set WORKER_URL and the same AGENT_TOKEN

node --env-file=.env --experimental-strip-types src/index.ts --once   # test
node --env-file=.env --experimental-strip-types src/index.ts          # run
```

To keep it running in the background, see `agent/README.md` for the launchd
setup.

### 3. Frontend

```bash
cd frontend
npm install
# set R2_BUCKET_URL in src/config.ts to your bucket's public URL
npm run build
npx wrangler pages deploy out --project-name=betterhacker
```

## Operating it

```bash
curl https://<worker>.workers.dev/status
```

```json
{
  "day": "2026-07-29",
  "plan": "free",
  "queue": { "pending": 3, "claimed": 4, "ok": 812, "retry": 2, "dead": 17 },
  "backstop": { "browserMsUsed": 41200, "browserMsLimit": 540000, "shots": 14 },
  "agentShots": 798
}
```

A healthy hybrid shows `agentShots` far above `backstop.shots`. If the backstop
is doing most of the work, your agent is not running.

```bash
# what got tombstoned, and why
npx wrangler d1 execute betterhacker --remote \
  --command "SELECT url, attempts, last_error FROM shots WHERE status='dead' LIMIT 20"

# free vs metered captures per day
npx wrangler d1 execute betterhacker --remote \
  --command "SELECT day, agent_shots, shots, browser_ms/1000 AS backstop_sec FROM budget ORDER BY day DESC LIMIT 7"
```

### Tuning the split

`BACKSTOP_DELAY_SEC` in `wrangler.jsonc` is the dial. Raise it to lean harder on
the free local renderer and spend less Cloudflare browser time; lower it to keep
the site fresher while your machine is asleep. At the default 60s, an agent that
is online essentially always wins the race.

## Troubleshooting

**Nothing is being captured.** Check `/status`. If `backstop.browserMsUsed` is at
`browserMsLimit`, the daily guard has stopped metered work for the day, and your
agent is not running to pick up the slack.

**Everything is going through the backstop.** The agent cannot reach the Worker
or the token is wrong. Run it with `--once` and read the error.

**`429 Too many requests`.** Quick Actions allow 1 request per 10s on Workers
Free. Confirm `PLAN` is not set to `"paid"` on a free account.

**Images not loading.** Verify the R2 public URL matches `frontend/src/config.ts`
and that `stories.json` entries have a non-null `shot`. A `null` `shot` means not
captured yet, which is expected for new stories and permanent for tombstoned URLs.

## Alternatives considered

- **Self-hosting on a VPS** (`gowitness`, Puppeteer on Hetzner) beats Browser Run
  above roughly 50,000 screenshots/month. This project is far below that, and the
  local agent already covers the volume for free.
- **AWS Lambda + `@sparticuz/chromium`** has a larger perpetual free tier
  (400,000 GB-s/month) but a worse marginal rate (~$0.13/1,000 at 2GB/4s) and much
  more operational surface.
- **GitHub Actions is not a viable host.** The GitHub Terms for Additional
  Products and Features prohibit using Actions "as part of a serverless
  application" and for "any activity unrelated to the production, testing,
  deployment, or publication of the software project associated with the
  repository". Enforcement can extend to account suspension.

## License

MIT

## Azure static frontend

`deploy/server.mjs` serves the existing `frontend/out` export using Node.js 24
and built-in modules. The Azure user service sets `PORT=8791` and binds to
`127.0.0.1:8791`; the standalone server default remains 8792. Build the frontend with
`NEXT_PUBLIC_PREVIEW_URL=/previews` and `NEXT_PUBLIC_STORIES_URL=/stories.json`.
Set `NEXT_PUBLIC_SITE_URL` to the current public tunnel URL before building.

The user service definition is `deploy/betterhacker-frontend.service`. Its
working directory is `/home/hermes/betterhacker`, and its Node executable is
`/home/hermes/.nvm/versions/node/v24.12.0/bin/node`. The existing quick tunnel
continues to target port 8791, preserving its current public URL. The old
`betterhacker-web` service is disabled. An authenticated named Cloudflare domain is not
configured; the current quick-tunnel URL is temporary.

All routes accept GET and HEAD only:

- `/stories.json` returns up to 100 stories from `current.json`'s `feeds.top` in
  snapshot order. Fields are `id`, `title`, `points`, `user`, `time`, `time_ago`,
  `comments_count`, `type`, `url`, `domain`, and `shot`. `score`, `by`, and
  `descendants` map to `points`, `user`, and `comments_count`. `type` is `story`,
   and `shot` is `screenshots/<id>.webp?v=<capture-time>` only after a real
   webpage capture succeeds. Otherwise it is null. Missing or non-HTTP story URLs fall back to the HN
  discussion URL. The frontend can fetch additional stories directly from HN.
- `/previews/screenshots/<numeric-id>.webp` streams `screenshots/<numeric-id>.webp`. Missing images
  return 404, including stories beyond the snapshot that have no local preview.
- `/healthz` and `/api/status` return the same JSON with `ok`, `fresh`,
  `generated_at`, `age_seconds`, `max_age_seconds`, `snapshot_mtime`, `feeds`,
   `thumbnail_stats`, and actual screenshot ready/total counts. Each feed has `generated_at`, `age_seconds`, and
  `count`. Both snapshot and top-feed stamps must be at most 900 seconds old,
  and the top feed must contain stories, for HTTP 200. Otherwise these routes
  return 503. Unreadable or invalid snapshots return 503 on all data routes;
  readable stale stories remain available through `/stories.json` with HTTP 200.
- Other paths serve export files, directory `index.html`, or a matching `.html`
  file. Invalid paths return 400, missing files return 404, and other methods
  return 405. There are no mutation or proxy endpoints.

`BETTERHACKER_DATA` defaults to `/home/hermes/betterhacker.news/data`. This is a
read-only dependency on the existing runtime, not a worker migration. Keep the
existing `betterhacker-refresh` user timer and its safe five-minute jobs. The
server does not generate previews, enqueue work, or modify that repository.

Static files and previews stream from disk. Snapshot reads are capped at 4 MiB,
and each exported HTML file is capped at 8 MiB during startup CSP hashing.
Traversal and symlinks are rejected. HTML and previews use `no-cache`; JSON
data uses `no-store`; only hashed Next.js JavaScript gets immutable caching.
The CSP permits local scripts plus hashes of exported inline scripts, local
images including data URLs, local fonts, direct HN API connections, inline
styles, and search form submissions to `https://hn.algolia.com`. Restart the
server after rebuilding the export to refresh its script hashes. Root and file
checks use Linux `/proc/self/fd`, so this server targets the Azure Linux VM.

Run `node deploy/smoke.mjs` with Node.js 24 for a supervised route smoke check.
It starts a temporary local server and stops it before exiting.
