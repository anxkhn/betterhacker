# BetterHacker unified architecture

BetterHacker uses an active-passive rendering pipeline backed by Cloudflare R2 (`cdn.anaskhan.me/betterhacker`, bucket `labs-media`, prefix `betterhacker/`) and Cloudflare D1 (`betterhacker`). Azure Hermes is the primary screenshot renderer; Cloudflare Browser Rendering takes over automatically when Azure Hermes is offline or its renderer circuit breaker opens.

## System overview

```mermaid
flowchart TB
  User[Browser at labs.anaskhan.me/betterhacker]
  HN[Hacker News Firebase API]
  CDN[Cloudflare R2 + Custom Domain<br/>cdn.anaskhan.me/betterhacker]
  Worker[Cloudflare Worker<br/>betterhacker-screenshot-worker]
  D1[(Cloudflare D1<br/>shots, stories, budget, agents, rum_daily)]
  CFBrowser[Cloudflare Browser Rendering<br/>110% zoom, PREPARE_SCRIPT, CMP/ad block, fallback cards]
  Azure[Azure Hermes Worker Agent<br/>Chromium + uBOL + 1Hosts Xtra + 110% native zoom]

  User -->|GET stories.json, feeds/*.json, shots/*.webp?v=...| CDN
  User -->|POST /telemetry (5% sampled on pagehide)| Worker
  User -->|POST /jobs/request on 404| Worker

  Worker -->|1-min front page, 3-min Top 500 + rotating tabs| HN
  Worker <-->|queue leases, RUM, 7-day TTL| D1
  Worker -->|PUT betterhacker/stories.json & feeds/*.json| CDN

  Azure -->|POST /jobs/claim (30s idle, 500ms busy)| Worker
  Azure -->|POST /jobs/complete?skipRepublish=1| Worker
  Worker -->|PUT betterhacker/shots/<key>.webp| CDN

  Worker -.->|failover when Azure offline > 180s or stuck| CFBrowser
  CFBrowser -.->|PUT betterhacker/shots/<key>.webp| CDN
```

## Cloudflare Free-tier service placement

| Layer | Cloudflare service | Why it fits here |
|---|---|---|
| Static Next.js reader | **Cloudflare Pages** (`labs.anaskhan.me/betterhacker/`) | Unlimited static requests and bandwidth; `<Link prefetch={false}>` on `/item`, `/user`, and `/from` avoids speculative RSC bursts. |
| Feed JSON & WebP previews | **Cloudflare R2 + Custom Domain** (`cdn.anaskhan.me/betterhacker/`) | 10 GB storage, 1M Class A / 10M Class B ops/mo, and unlimited edge-cached reads without touching Worker quota. |
| Screenshot queue, cron & failover | **Cloudflare Worker + D1** (`betterhacker-screenshot-worker`, behind `api-anaskhan-me`) | The minute check only fetches unknown front-page stories between full sweeps. `workers_dev` is disabled so all traffic passes `anaskhan.me` WAF. |
| Primary rendering | **Azure Hermes agent** (`betterhacker-worker-agent.service`) | Chromium + uBOL + 1Hosts rendering. Uploads do not rebuild the feed. |
| Failover rendering | **Cloudflare Browser Run** (Quick Actions) | 10 min/day Free allowance (capped at 540s/day); spends 0 ms while Azure Hermes is healthy. |
| Pageviews & session analytics | **Microsoft Clarity** (`zl7ga2kg2h`) | Zero Worker or D1 cost per visitor; replaces the retired `/views` D1 counter. Runs only on `anaskhan.me` domains, or with your own `NEXT_PUBLIC_CLARITY_ID`, and never on `/search`. |
| Edge bot & abuse protection | **Cloudflare WAF + Rate Limiting** (`anaskhan.me`) | Blocks bots at 0 Worker cost on metered APIs and dynamic `/betterhacker/*` subroutes while leaving `/betterhacker/` and `/betterhacker/llms.txt` open to search/AI crawlers. |

## Active-passive failover and circuit breaker

```mermaid
stateDiagram-v2
  [*] --> AzurePrimary
  AzurePrimary --> CloudflareBackstop: No heartbeat > 180s OR 3 infra failures pause claims 510s
  CloudflareBackstop --> AzurePrimary: Azure resumes /jobs/claim & uploads cleanly
  AzurePrimary --> AzurePrimary: Renders at 110% native zoom + uBOL + 1Hosts (free)
  CloudflareBackstop --> CloudflareBackstop: Preflight PDF/WAF cards + 110% Quick Action (budgeted)
```

- **Primary (Azure Hermes)**: `betterhacker-worker-agent.service` runs four captures concurrently. It polls every 30 seconds when idle and waits 500ms between busy batches. The standalone `betterhacker-capture.timer` stays disabled.
- **Browser recovery**: The service installs the Playwright-pinned Chromium under `agent/.runtime/browsers` before starting. If the executable disappears, the agent exits before the next claim. Systemd restores the browser on restart, without using the shared browser cache.
- **Coverage**: Each full sweep reads the Top 500 ranking and one rotating secondary feed. The free plan fetches at most 40 item records per sweep, reserving up to six for stale front-page metadata. Pending jobs in the first 30, 200 and 500 take priority over other feeds, oldest first within each tier. Leases, retries and completed captures keep their state. Text-only posts have no external screenshot.
- **Circuit breaker**: If 3 consecutive jobs fail with a browser or extension launch error, Azure Hermes pauses claiming for 510 seconds without reporting per-URL failures, letting `AGENT_ALIVE_SEC` (180s) + lease (120s) + 3-minute cron (180s) expire cleanly so Cloudflare takes over with zero tombstoned URLs.
- **Backup (Cloudflare Worker)**: When Azure is offline for > 180s (or a job is stuck > 300s), the Worker runs a free `fetch()` preflight (manual 5-hop redirect validation, 256 KB bounded body read only when a fallback card needs OG metadata) to catch PDFs, 403/429/503, WAF challenges, and X.com/LinkedIn walls (rendering clean fallback cards via `quickAction('screenshot', { html })`). Normal pages render via `quickAction('screenshot')` at `1164×655` @ `deviceScaleFactor: 1.1` (110% full-page zoom parity), `rejectResourceTypes`, curated ad/CMP `rejectRequestPattern`, `addStyleTag`, and `PREPARE_SCRIPT` via `addScriptTag`.

## CDN caching, 7-day recycling, and on-demand queue

Existing D1 deployments need `backend/migrations/0002_top_priority.sql` once before deploying the Top 500 Worker, then `backend/migrations/0003_shot_expiry.sql` for indexed cleanup. New databases use `backend/schema.sql` directly. Run `node --test test/preview-queue.test.ts` from `backend/` with Node 24 to check queue ordering and URL handling.

`0004_shots_without_rowid.sql` is optional for existing databases. It copies the shots table and recreates its indexes so the join can use the URL key directly. Test on a copy first and apply the entire migration in one transaction. The Worker works with either layout.

Story and queue writes share a D1 batch. After three failed attempts, a Top story gets one more capture after six hours, then one attempt at a card with only the site name and address. A failed card stays dead. An expired lease counts as an attempt. Existing dead jobs with no cooldown are eligible on the first sweep. Update the agent before the Worker so it understands `cardOnly` jobs.

Each backstop job reserves 20 seconds of the daily browser budget atomically. It makes one Quick Action and reconciles the reservation with the reported time, including errors. Missing billing headers keep the reservation, except for rate limits. A 429 delays the job without consuming a capture attempt. The Worker allows seven external requests per fallback job after fetching HN rankings and items.

The cache key still deduplicates `www` and trailing slash variants, but the agent visits the submitted host and path.

The scheduled Worker publishes the feed independently of capture volume. Between full sweeps it reads the first 30 stories and their capture state from D1 and reuses the published tail from R2. Every third minute it reads the Top 500 and a rotating secondary feed together, uses those rows for queue priorities and both snapshots, and repairs missed updates. `/jobs/publish-feeds` is for explicit rebuilds, not the agent loop. A large capture backlog should not multiply 500-story reads by the number of batches.

```mermaid
sequenceDiagram
  participant Cron as Worker Hourly Cron
  participant D1 as Cloudflare D1
  participant R2 as R2 (labs-media/betterhacker)
  participant User as Browser
  participant Agent as Azure Hermes / CF Backstop

  Cron->>D1: pruneStories + atomic pruneExpiredShots (7 days, unreferenced)
  Cron->>R2: DELETE betterhacker/shots/<expired>.webp
  User->>R2: GET betterhacker/shots/<key>.webp?v=<captured_at>
  R2-->>User: 404 Not Found (if archived/recycled)
  User->>D1: POST /jobs/request { url } (rate-limited, known HN story)
  Agent->>D1: POST /jobs/claim
  Agent->>R2: Upload fresh 110% WebP via /jobs/complete
```

- **Versioned CDN URLs**: Feed JSON publishes `shots/<key>.webp?v=<captured_at>` alongside `shot_source` (`"agent"` or `"backstop"`), and R2 stores objects with `Cache-Control: public, max-age=300, s-maxage=3600` (no `immutable` on unversioned keys). Normal captures keep a stable URL for CDN edge hits while regenerated images automatically bust edge and browser caches.
- **7-day recycling**: Every hour, the Worker prunes `status = 'ok'` shots older than 7 days that are not referenced by any cached story in `stories` (using atomic `DELETE ... RETURNING url_key`), deletes those exact objects from R2, and drops unreferenced non-`ok` rows older than 7 days.
- **On-demand queue (`POST /jobs/request`)**: Rate-limited (`10/60s` per hashed IP), capped at 4 KB, and restricted to URLs belonging to known HN stories in D1 `stories`. Uses the current timestamp so Azure Hermes still claims first while healthy, with Cloudflare backstop taking over if Azure is offline.

## Security, rate limiting, and privacy-respecting telemetry

- **Rate limits (`wrangler.jsonc`)**: Cloudflare Workers `ratelimits` bindings keyed by SHA-256 hashed `cf-connecting-ip` — `RL_REQUEST` (`10/60s` on `POST /jobs/request`), `RL_VIEWS` (`10/60s` on `POST /telemetry`), and `RL_READ` (`20/60s` on public `GET /status`). An IPv6 `/64` counts as one client. Telemetry also stops at 3,000 events per day for each viewport and source, so it cannot use up the D1 writes of the queue. Observability uses `head_sampling_rate: 0.05` (5%).
- **No info leaks**: `GET /` returns `404`; `workers_dev` is disabled so all public traffic enters through `api.anaskhan.me` and `anaskhan.me` WAF; unauthenticated `GET /status` returns minimal 30s-cached `{ ok, day }`; full `/status` and `/telemetry` require `Authorization: Bearer <AGENT_TOKEN>`.
- **Pageview analytics**: Handled by Microsoft Clarity (`zl7ga2kg2h`) with zero Worker or D1 calls on page load. `/views` is retired (`POST` -> `204`, `GET` -> `410` cached 1h) so legacy cached tabs never hit D1.
- **Sampled preview RUM telemetry (`rum_daily`)**: 5% of human browser sessions (selected once in `sessionStorage`, skipping `navigator.webdriver` and bot UAs) measure desktop hover-to-load latency (`performance.now()`) and mobile thumbnail load latency (`PerformanceResourceTiming`), bucketed by `(viewport, source)` and flushed on `visibilitychange`/`pagehide` (and every 40 events to stay within the 40-event payload cap) to `POST /telemetry`. Authenticated `GET /telemetry` returns 7-day sessions, `shotsBySource`, `instantPct`, `smoothPct`, `errorPct`, `meanMs`, and `p50`/`p95`/`p99` bucket estimates.

## Simulation summary (300 × 24h Monte Carlo trials + live CDN samples)

| Scenario | Metric | P50 / P95 / P99 |
|---|---|---|
| Steady state (Azure up, 4 slots) | Top visible TTS | 41.1s / 68.1s / 73.2s |
| Steady state (Azure up) | Cloudflare browser-ms/day | 0 / 0 / 0 |
| 4h Azure outage (Free 540s/day cap) | Offline detection | 115.7s / 145.1s / 147.1s |
| 4h Azure outage (3× viral burst, Free cap) | Budget exhaustion time | 1.19h / 1.74h / 1.93h |
| 4h Azure outage (3× viral burst, Paid 3,000s cap) | Budget stops | 0 / 300 trials |
| Wedged Azure without breaker vs with 3-fail breaker | Dead tombstoned jobs/run | 78–122 -> 0 |
| Recovery drain (2 slots vs 4 slots) | P95 drain time | 225.5s -> 126.9s |
| Live `cdn.anaskhan.me/betterhacker/shots/*.webp` | Edge HIT (10/10), TTFB (post-TLS) | 152.6ms / 179.7ms / 179.7ms |
| Client below-fold WebP (preconnect + prefetch) | Residual wait at view | 4.0ms / 146.3ms / 165.5ms |
