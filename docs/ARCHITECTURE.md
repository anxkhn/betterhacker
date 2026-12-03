# BetterHacker unified architecture

BetterHacker uses an active-passive rendering pipeline backed by Cloudflare R2 (`cdn.anaskhan.me/betterhacker`) and Cloudflare D1 (`betterhacker`). Azure Hermes is the primary screenshot renderer; Cloudflare Browser Rendering takes over automatically when Azure Hermes is offline or its renderer circuit breaker opens.

## System overview

```mermaid
flowchart TB
  User[Browser at labs.anaskhan.me/betterhacker]
  HN[Hacker News Firebase API]
  CDN[Cloudflare R2 + Custom Domain<br/>cdn.anaskhan.me/betterhacker]
  Worker[Cloudflare Worker<br/>betterhacker-screenshot-worker]
  D1[(Cloudflare D1<br/>shots, stories, budget, agents, views)]
  CFBrowser[Cloudflare Browser Rendering<br/>110% zoom, PREPARE_SCRIPT, CMP/ad block, fallback cards]
  Azure[Azure Hermes Worker Agent<br/>Chromium + uBOL + 1Hosts Xtra + 110% native zoom]

  User -->|GET stories.json, feeds/*.json, shots/*.webp| CDN
  User -->|GET/POST /views| Worker
  User -->|POST /jobs/request on 404| Worker

  Worker -->|1-min cron: top + rotating tabs| HN
  Worker <-->|queue leases, views, 7-day TTL| D1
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
  AzurePrimary --> CloudflareBackstop: No heartbeat > 45s OR 3 infra failures open circuit breaker
  CloudflareBackstop --> AzurePrimary: Azure resumes /jobs/claim & uploads cleanly
  AzurePrimary --> AzurePrimary: Renders at 110% native zoom + uBOL + 1Hosts (free)
  CloudflareBackstop --> CloudflareBackstop: Preflight PDF/WAF cards + 110% Quick Action (budgeted)
```

- **Primary (Azure Hermes)**: Polls `/jobs/claim` every 5 seconds (`AGENT_ALIVE_SEC = 45`). Renders with Chromium + uBlock Origin Lite (level 3 + annoyances) + 1Hosts Xtra + `prepareCapture` (`scrollTo({ behavior: 'instant' })`) + native 110% full-page zoom (`chrome.tabs.setZoom(tab.id, 1.1)` -> `1164×655` CSS viewport scaled to `1280×720` WebP).
- **Circuit breaker**: If 3 consecutive jobs fail with a browser/extension launch error, Azure Hermes stops claiming for 60 seconds without reporting per-URL failures, allowing `AGENT_ALIVE_SEC` to expire cleanly so Cloudflare takes over with zero tombstoned URLs.
- **Backup (Cloudflare Worker)**: When Azure is offline for > 45s (or a job is stuck > 300s), the Worker runs a free `fetch()` preflight to catch PDFs, 403/429/503, WAF challenges, and X.com/LinkedIn walls (rendering clean fallback cards via `quickAction('screenshot', { html })`), then uses `quickAction('screenshot')` at `1164×655` @ `deviceScaleFactor: 1.1` (exact 110% zoom parity), `rejectResourceTypes`, curated ad/CMP `rejectRequestPattern`, `addStyleTag`, and `PREPARE_SCRIPT` via `addScriptTag`.

## 7-day recycling and on-demand queue

```mermaid
sequenceDiagram
  participant Cron as Worker Hourly Cron
  participant D1 as Cloudflare D1
  participant R2 as R2 (labs-media/betterhacker)
  participant User as Browser
  participant Agent as Azure Hermes / CF Backstop

  Cron->>D1: pruneExpiredShots(7 days, unreferenced)
  Cron->>R2: DELETE betterhacker/shots/<expired>.webp
  User->>R2: GET betterhacker/shots/<key>.webp
  R2-->>User: 404 Not Found
  User->>D1: POST /jobs/request { url } (enqueued_at = 0)
  Agent->>D1: POST /jobs/claim (highest priority)
  Agent->>R2: Upload fresh 110% WebP via /jobs/complete
```

- Every hour, the Worker prunes `status = 'ok'` shots older than 7 days that are no longer referenced by any cached story in `stories`, deleting both the D1 row and the R2 object in lockstep.
- If a user visits an archived or recycled story whose thumbnail returns 404, the frontend sends a deduplicated `POST /jobs/request` which enqueues the URL at top priority (`enqueued_at = 0`). Azure Hermes renders it within seconds (or Cloudflare backstop if Azure is down).

## D1 view counter

- **Tables**: `views_daily (day, path, views)` and `views_total (id, views)` in D1 `betterhacker`. No IPs, user agents, or cookies are stored.
- **Writes (`POST /views`)**: Fired once per route per browser session via `navigator.sendBeacon` (`text/plain`, zero CORS preflight). Filtered by Origin allowlist, `Sec-Fetch-Site`, and bot UA checks; written asynchronously inside `ctx.waitUntil()`.
- **Reads (`GET /views`)**: Edge-cached for 5 minutes via `caches.default` (`max-age=300, s-maxage=300`), keeping D1 reads to at most 1 per Cloudflare POP every 5 minutes.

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
