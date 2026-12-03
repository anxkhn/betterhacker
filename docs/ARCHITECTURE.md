# BetterHacker unified architecture

BetterHacker uses an active-passive rendering pipeline backed by Cloudflare R2 (`cdn.anaskhan.me/betterhacker`, bucket `labs-media`, prefix `betterhacker/`) and Cloudflare D1 (`betterhacker`). Azure Hermes is the primary screenshot renderer; Cloudflare Browser Rendering takes over automatically when Azure Hermes is offline or its renderer circuit breaker opens.

## System overview

```mermaid
flowchart TB
  User[Browser at labs.anaskhan.me/betterhacker]
  HN[Hacker News Firebase API]
  CDN[Cloudflare R2 + Custom Domain<br/>cdn.anaskhan.me/betterhacker]
  Worker[Cloudflare Worker<br/>betterhacker-screenshot-worker]
  D1[(Cloudflare D1<br/>shots, stories, budget, agents, views, rum_daily)]
  CFBrowser[Cloudflare Browser Rendering<br/>110% zoom, PREPARE_SCRIPT, CMP/ad block, fallback cards]
  Azure[Azure Hermes Worker Agent<br/>Chromium + uBOL + 1Hosts Xtra + 110% native zoom]

  User -->|GET stories.json, feeds/*.json, shots/*.webp?v=...| CDN
  User -->|GET/POST /views & POST /telemetry| Worker
  User -->|POST /jobs/request on 404| Worker

  Worker -->|1-min cron: top + rotating tabs| HN
  Worker <-->|queue leases, views, RUM, 7-day TTL| D1
  Worker -->|PUT betterhacker/stories.json & feeds/*.json| CDN

  Azure -->|POST /jobs/claim every 5s| Worker
  Azure -->|POST /jobs/complete WebP| Worker
  Worker -->|PUT betterhacker/shots/<key>.webp| CDN

  Worker -.->|failover when Azure offline > 45s or stuck| CFBrowser
  CFBrowser -.->|PUT betterhacker/shots/<key>.webp| CDN
```

## Active-passive failover and circuit breaker

```mermaid
stateDiagram-v2
  [*] --> AzurePrimary
  AzurePrimary --> CloudflareBackstop: No heartbeat > 45s OR 3 infra failures pause claims 130s
  CloudflareBackstop --> AzurePrimary: Azure resumes /jobs/claim & uploads cleanly
  AzurePrimary --> AzurePrimary: Renders at 110% native zoom + uBOL + 1Hosts (free)
  CloudflareBackstop --> CloudflareBackstop: Preflight PDF/WAF cards + 110% Quick Action (budgeted)
```

- **Primary (Azure Hermes)**: Runs `betterhacker-worker-agent.service` exclusively (local `betterhacker-capture.timer` is disabled to prevent duplicate rendering). Polls `/jobs/claim` every 5 seconds (`AGENT_ALIVE_SEC = 45`). Renders with Chromium + uBlock Origin Lite (level 3 + annoyances) + 1Hosts Xtra + `prepareCapture` (`scrollTo({ behavior: 'instant' })`) + native 110% full-page zoom (`chrome.tabs.setZoom(tab.id, 1.1)` -> `1164×655` CSS viewport scaled to `1280×720` WebP).
- **Circuit breaker**: If 3 consecutive jobs fail with a browser or extension launch error, Azure Hermes pauses claiming for 130 seconds without reporting per-URL failures, letting `AGENT_ALIVE_SEC` expire cleanly so Cloudflare's 1-minute cron observes the outage and takes over with zero tombstoned URLs.
- **Backup (Cloudflare Worker)**: When Azure is offline for > 45s (or a job is stuck > 300s), the Worker runs a free `fetch()` preflight (manual 5-hop redirect validation, 256 KB bounded body read only when a fallback card needs OG metadata) to catch PDFs, 403/429/503, WAF challenges, and X.com/LinkedIn walls (rendering clean fallback cards via `quickAction('screenshot', { html })`). Normal pages render via `quickAction('screenshot')` at `1164×655` @ `deviceScaleFactor: 1.1` (110% full-page zoom parity), `rejectResourceTypes`, curated ad/CMP `rejectRequestPattern`, `addStyleTag`, and `PREPARE_SCRIPT` via `addScriptTag`.

## CDN caching, 7-day recycling, and on-demand queue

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

- **Rate limits (`wrangler.jsonc`)**: Cloudflare Workers `ratelimits` bindings keyed by SHA-256 hashed `cf-connecting-ip` — `RL_REQUEST` (`10/60s` on `POST /jobs/request`), `RL_VIEWS` (`30/60s` on `POST /views` and `POST /telemetry`), and `RL_READ` (`60/60s` on public `GET /status` and cache-miss `GET /views`).
- **No info leaks**: `GET /` returns `404`; unauthenticated `GET /status` returns minimal 30s-cached `{ ok, day }`; full `/status` and `/telemetry` require `Authorization: Bearer <AGENT_TOKEN>`.
- **D1 view counter (`views_daily`, `views_total`)**: Fired once per route per browser session via `navigator.sendBeacon` (`text/plain`, with `fetch` fallback), filtered by Origin/`Sec-Fetch-Site`/bot UA, written in `ctx.waitUntil()`, and edge-cached for 5 minutes on `GET /views`.
- **First-party RUM smoothness telemetry (`rum_daily`)**: Measures desktop hover-to-load latency (`performance.now()`) and mobile inline/compact thumbnail load latency (`PerformanceResourceTiming`), bucketed at observation time by `(viewport, source)` into `<32ms` (instant), `32–149ms` (fast), `150–399ms` (noticeable), `>=400ms` (slow), and `err`. Flushed once on `visibilitychange`/`pagehide` (or every 40 events) to `POST /telemetry` (1 KB cap, cumulative `<= 40` events/request, bucket-consistent `sumMs` bounds). Authenticated `GET /telemetry` returns 7-day sessions, `shotsBySource`, `instantPct`, `smoothPct`, `errorPct`, `meanMs`, and `p50`/`p95`/`p99` bucket estimates.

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
