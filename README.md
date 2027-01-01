<div align="center">
  <a href="https://labs.anaskhan.me/betterhacker/">
    <img src="frontend/public/icon.svg" alt="BetterHacker icon" width="64" height="64" />
  </a>

  <h1>BetterHacker</h1>

  <p>
    <strong>A fast, dark Hacker News reader with instant page previews and 500-story in-memory infinite scroll.</strong>
  </p>

  <p>
    <a href="https://labs.anaskhan.me/betterhacker/">Live Site</a>
    &nbsp;&middot;&nbsp;
    <a href="#features">Features</a>
    &nbsp;&middot;&nbsp;
    <a href="#architecture">Architecture</a>
    &nbsp;&middot;&nbsp;
    <a href="#quick-start">Quick Start</a>
    &nbsp;&middot;&nbsp;
    <a href="#self-hosting">Self-Hosting</a>
  </p>

  <br />

  <a href="https://labs.anaskhan.me/betterhacker/">
    <img src="frontend/public/og.png" alt="BetterHacker preview banner" width="100%" />
  </a>
</div>

<br />

> [!NOTE]
> BetterHacker is a read-only Hacker News client. All feeds (`/`, `/new`, `/past`, `/best`, `/ask`, `/show`, `/jobs`), nested discussions with `root`/`parent`/`prev`/`next` jump links (`/item?id=...`), user profiles (`/user?id=...`), Algolia search (`/search?q=...`), domain feeds (`/from?site=...`), local bookmarks (`/saved`), and preferences (`/settings`) render natively inside the app.

## Features

| Area | What it does |
| --- | --- |
| **Desktop hover previews** | Row-anchored WebP previews (configurable S/M/L/XL in `/settings`) with squircle corners (`corner-shape: squircle`), locked on the Y axis per row with a bounded horizontal glide corridor and zero flicker between rows. |
| **Mobile inline & lightbox UX** | Legible `16:9` previews right beneath each title while scrolling, an icon toggle to switch between Previews and Compact mode, in-header search, and a swipeable tap-to-zoom `<dialog>` lightbox. |
| **Complete native HN navigation** | Browse `top`, `new`, `past` (date-picker archive back to 2007), `best`, `ask`, `show`, and `jobs` feeds, open nested collapsible comment threads with `root`/`parent`/`prev`/`next` jump links and a floating next-thread button (`/item?id=...`), inspect user profiles (`/user?id=...`), search all of HN via Algolia (`/search?q=...`), and filter stories by domain (`/from?site=...`). |
| **Bookmarks & persistent read tracking** | Save stories locally to `/saved` with one-click JSON export and import, track read stories across sessions, and hide already-read stories from any feed. |
| **Hide stories, mute filters & feed sort** | Hide individual stories with an Undo toast, mute noisy domains or keywords in `/settings`, and sort or live-filter loaded stories by Rank, Points, Comments, or Newest. |
| **Keyboard navigation** | Navigate feeds with `j`/`k`, open articles (`o`/`Enter`), discussions (`c`), or previews (`p`), focus search (`/`), jump between feeds (`g`+`t`/`n`/`b`/`a`/`s`/`j`), and open the shortcuts modal (`?`). |
| **Dark, light paper & text sizing** | Switch between Dark, Light paper, and System themes with anti-flash hydration and Small/Default/Large text scaling in `/settings`. |
| **On-demand feeds** | Browse up to 500 stories. Load more as you scroll, or load the full ranking when sorting or filtering. Visible tabs check for new stories and screenshots every minute. |
| **Clean captures at 110% zoom** | Runs uBlock Origin Lite (with annoyances rulesets), 1Hosts Xtra ad/tracker blocking on third-party subresources, CMP/cookie-banner suppression, instant top-of-page scroll, and native 110% full-page zoom (`Ctrl+` equivalent) on both Azure Hermes and the Cloudflare backstop. |
| **Automatic failover, 7-day recycling & sampled RUM** | Active-passive failover from Azure Hermes (`betterhacker-worker-agent.service`, 30s idle poll) to Cloudflare Browser Run. The Worker refreshes the front page every minute and the full Top feed every three minutes, independently of screenshot uploads. Versioned CDN URLs, hourly 7-day TTL pruning, rate-limited on-demand re-rendering (`POST /jobs/request`), Microsoft Clarity pageviews and 5% sampled preview telemetry. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). |
| **Browser-free PDF previews** | Detects `.pdf` URLs and `application/pdf` responses and renders page 1 directly to WebP via `pdftoppm` + `ffmpeg` without launching Chromium. |
| **WAF & X.com share cards** | Detects Cloudflare challenges, bot walls, and X.com login walls via headers, redirects, and DOM signatures, rendering clean `1280x720` Twitter oEmbed or OG metadata cards instead of error screens. |
| **Observability** | Exposes `/api/status` and `/healthz` with live `preview_coverage`, `missing_previews`, and a cumulative `failed-domains.json` / `failed-sites.jsonl` ledger for future crawler improvements. |

## Screenshots

| Ranked feed with sort, filter & curation | Discussion threads (`/item?id=...`) |
| --- | --- |
| ![BetterHacker feed with sort, filter, bookmarks, read tracking, and hide](docs/screenshots/feed.png) | ![BetterHacker native discussion thread with comment navigation](docs/screenshots/discussion.png) |

| Past front-page archive (`/past`) | Light paper theme & settings (`/settings`) |
| --- | --- |
| ![BetterHacker past front-page date archive](docs/screenshots/past.png) | ![BetterHacker settings in light paper theme](docs/screenshots/settings-light.png) |

| Native search (`/search?q=...`) | User profiles (`/user?id=...`) |
| --- | --- |
| ![BetterHacker native Algolia search](docs/screenshots/search.png) | ![BetterHacker native user profile page](docs/screenshots/user-profile.png) |

## Architecture

BetterHacker supports two deployment modes using the same static Next.js frontend (`frontend/`):

```text
                      ┌───────────────────────────────┐
                      │   Hacker News Firebase API    │
                      └───────────────┬───────────────┘
                                      │
              ┌───────────────────────┴───────────────────────┐
              ▼                                               ▼
┌───────────────────────────┐                   ┌───────────────────────────┐
│   Self-hosted VM mode     │                   │   Cloudflare hybrid mode  │
│  • agent/azure-refresh.ts │                   │  • backend/ Worker + D1   │
│  • uBOL + 1Hosts + proxy  │                   │  • local agent/ + R2      │
│  • deploy/server.mjs      │                   │  • Browser Run backstop   │
└─────────────┬─────────────┘                   └─────────────┬─────────────┘
              └───────────────────────┬───────────────────────┘
                                      ▼
                      ┌───────────────────────────────┐
                      │  Next.js static export (UI)   │
                      │  /stories.json + WebP shots   │
                      └───────────────────────────────┘
```

### Repository layout

| Directory | Purpose |
| --- | --- |
| `frontend/` | Next.js 16 + React 19 static export (`output: 'export'`), CSS Modules, `JetBrains Mono` + `Google Sans Flex`. |
| `agent/` | Playwright captures, PDF rendering, and both VM batch (`azure-refresh.ts`) and Worker queue (`index.ts`) runners. |
| `shared/` | URL keys, fallback cards and capture cleanup. Keep this directory alongside the frontend, agent and Worker when building or deploying. |
| `backend/` | Cloudflare Worker cron + D1 job queue + R2 storage + metered Browser Rendering backstop. |
| `deploy/` | Zero-dependency Node 24 static + `/stories.json` + `/api/status` server (`server.mjs`), smoke tests (`smoke.mjs`), systemd user unit templates, and the installer for the isolated Worker agent (`install-worker-agent.sh`). |

## Quick start

> [!TIP]
> You can run the frontend locally without deploying any backend. By default it loads stories and previews from the public R2 bucket and falls back to the Hacker News Firebase API.

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`.

### Build and verify

```bash
# Frontend typecheck, lint, and static export
cd frontend && npx tsc --noEmit && npm run lint && npm run build

# Agent unit tests (proxy SSRF, PDF/WAF detection, fallback cards)
cd agent && node --experimental-strip-types --test src/fallback-card.test.ts src/public-proxy.test.ts
```

## Self-hosting

<details>
<summary><strong>Linux VM / Azure deployment (systemd + Node 24)</strong></summary>

1. Install uBlock Origin Lite and 1Hosts Xtra for the capture agent:
   ```bash
   cd agent
   npm ci
   ./scripts/install-blocker.sh
   ```
   Chromium starts with its own sandbox. If your host blocks user namespaces, see `agent/README.md`.
2. Build the frontend pointing at the local server's `/previews` and `/stories.json` routes:
   ```bash
   cd frontend
   npm ci
   NEXT_PUBLIC_PREVIEW_URL=/previews NEXT_PUBLIC_STORIES_URL=/stories.json npm run build
   ```
3. Configure `BETTERHACKER_DATA` (defaults to `./data`) and start the static server and capture timer using the templates in `deploy/`:
   - `deploy/betterhacker-frontend.service` (runs `deploy/server.mjs` on `PORT=8791`)
   - `deploy/betterhacker-capture.service` and `deploy/betterhacker-capture.timer` (runs `agent/src/azure-refresh.ts` every 5 minutes, up to `CAPTURE_BATCH_SIZE=100` stories per tick)
4. Verify the deployment:
   ```bash
   BETTERHACKER_DATA=/path/to/data node deploy/smoke.mjs
   ```

</details>

<details>
<summary><strong>Cloudflare Worker + D1 + R2 + local Mac agent</strong></summary>

1. Create the D1 database and R2 bucket in `backend/wrangler.jsonc`, apply `backend/schema.sql`, set `AGENT_TOKEN`, and deploy:
   ```bash
   cd backend
   npm ci
   npx wrangler d1 execute betterhacker --remote --file=schema.sql
   npx wrangler secret put AGENT_TOKEN
   npx wrangler deploy
   ```
2. Configure `agent/.env` from `agent/.env.example` and start the local agent:
   ```bash
   cd agent
   npm ci
   npm start
   ```
   A macOS `launchd` template is included at `agent/com.betterhacker.agent.plist`. See `agent/CAPTURE.md` for capture pipeline details.

</details>

<details>
<summary><strong>Runtime endpoints &amp; observability</strong></summary>

| Endpoint | Description |
| --- | --- |
| `GET /stories.json` | Up to 500 ranked stories with cache-busted `screenshots/<id>.webp?v=<captured_at>` keys. |
| `GET /previews/screenshots/<id>.webp?v=...` | Captured WebP preview with weak `ETag` / `304 Not Modified` and `max-age=86400` when versioned. |
| `GET /api/status` &amp; `GET /healthz` | Snapshot freshness, `preview_coverage`, `missing_previews` (top 30 uncaptured with error codes), and `top_failed_domains`. |

</details>

## License

MIT
