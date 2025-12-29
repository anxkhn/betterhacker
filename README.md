# BetterHacker

A fully decoupled, Cloudflare-native Hacker News frontend with automated screenshot generation.

## Architecture

This project demonstrates a clean separation of concerns using the Cloudflare stack:

```
┌─────────────────────────────────────────────────────────┐
│                    Cloudflare Pages                     │
│                   (Static Frontend)                     │
│  • Pure HTML/CSS/JS                                     │
│  • Client-side data fetching from HN API               │
│  • Images loaded from R2                                │
└────────────────┬────────────────────────────────────────┘
                 │
                 │ Fetches images
                 ↓
┌─────────────────────────────────────────────────────────┐
│                    Cloudflare R2                        │
│                 (Object Storage)                        │
│  • Public bucket with .webp screenshots                │
│  • Files named: {story-id}.webp                        │
│  • 30-day cache headers                                 │
└────────────────↑────────────────────────────────────────┘
                 │
                 │ Uploads screenshots
                 │
┌─────────────────────────────────────────────────────────┐
│                 Cloudflare Workers                      │
│              (Scheduled Screenshot Generator)           │
│  • Runs every 5 minutes via cron                       │
│  • Fetches top 100 HN stories                          │
│  • Generates screenshots using Puppeteer               │
│  • Deduplicates (only new screenshots)                 │
└─────────────────────────────────────────────────────────┘
```

## Key Design Principles

1. **Zero Build-Time Dependencies**: Frontend never fetches data at build time
2. **Deploy Once**: Frontend can be deployed once and work indefinitely
3. **R2 as Contract**: R2 bucket is the source of truth for screenshots
4. **Scheduled Workers**: Background jobs handle heavy lifting
5. **Minimal Cost**: Designed to stay within Cloudflare free tier

## Project Structure

```
betterhacker/
├── backend/              # Cloudflare Worker
│   ├── src/
│   │   ├── index.ts     # Main worker with cron handler
│   │   ├── hn-api.ts    # Hacker News API client
│   │   └── screenshot.ts # Puppeteer screenshot logic
│   ├── wrangler.jsonc   # Worker configuration
│   └── package.json
│
├── frontend/             # Next.js static site
│   ├── src/
│   │   ├── app/         # Pages and layouts
│   │   ├── components/  # React components
│   │   ├── hn-api.ts   # HN API client (client-side)
│   │   └── config.ts   # R2 bucket URL
│   ├── next.config.mjs  # Static export config
│   └── package.json
│
└── README.md            # This file
```

## Setup Guide

### Prerequisites

- Node.js 18+
- Cloudflare account (free tier works)
- Wrangler CLI: `npm install -g wrangler`
- Authenticated with Cloudflare: `wrangler login`

### Step 1: Backend Setup

```bash
cd backend
npm install

# Create R2 bucket
npx wrangler r2 bucket create betterhacker-screenshots

# Enable public access in Cloudflare Dashboard:
# R2 > betterhacker-screenshots > Settings > Public Development URL > Enable

# Deploy Worker
npm run deploy
```

The Worker will automatically run every 5 minutes. To trigger manually:

```bash
curl -X POST https://betterhacker-screenshot-worker.YOUR-SUBDOMAIN.workers.dev/trigger
```

### Step 2: Frontend Setup

```bash
cd frontend
npm install

# Update R2 URL in src/config.ts
# Replace 'YOUR-BUCKET-ID' with your actual R2 bucket URL from dashboard
```

### Step 3: Deploy Frontend

#### Option A: Cloudflare Pages (Git Integration)

1. Push to GitHub/GitLab
2. Cloudflare Dashboard > Pages > Create Project
3. Connect repository
4. Build settings:
   - Build command: `npm run build`
   - Build output: `out`
   - Root directory: `frontend`
5. Deploy

#### Option B: Direct Upload

```bash
cd frontend
npm run build
npx wrangler pages deploy out --project-name=betterhacker
```

## How It Works

### Data Flow

1. **User visits site** → Frontend loads from Cloudflare Pages
2. **Frontend fetches** → HN API (client-side) for top 100 stories
3. **Frontend renders** → Stories with image tags pointing to R2
4. **Images load** → Directly from R2 bucket public URL

### Screenshot Generation Flow

1. **Cron triggers** → Every 5 minutes
2. **Worker fetches** → Top 30 story IDs from HN API
3. **Worker checks** → R2 for existing screenshots (deduplication)
4. **Worker generates** → Missing screenshots using Puppeteer
5. **Worker uploads** → New screenshots to R2 as .webp files

**Note**: Cloudflare Workers have a 50 subrequest limit per execution. Processing 30 stories per run ensures we stay within this limit while building a comprehensive screenshot library over time.

### Why This Architecture?

| Anti-Pattern (Before)               | Solution (After)                 |
| ----------------------------------- | -------------------------------- |
| Server-side rendering at build time | Client-side rendering at runtime |
| Prebuild screenshot script          | Scheduled Worker with cron       |
| Local `/thumbnails/` directory      | R2 public bucket                 |
| Rebuild required for new data       | Static site works indefinitely   |
| Tight coupling                      | Clean separation of concerns     |

## Cost Estimate (Free Tier)

- **Cloudflare Pages**: 500 builds/month, unlimited requests - FREE
- **Cloudflare Workers**: 100k requests/day - FREE
- **Cloudflare R2**: 10GB storage, 1M Class B operations/month - FREE
- **Browser Rendering**: 2M browser requests/month - FREE

Expected usage with this setup:

- Pages: 1 build = 1/500 ✅
- Workers: 8,640 requests/month (12/hour) = 0.3% of daily limit ✅
- R2: ~10MB storage (100 screenshots × 100KB) = 0.1% of limit ✅
- Browser: 288 screenshots/day max = 0.01% of monthly limit ✅

**Total cost: $0/month** 🎉

## Development

### Backend Development

```bash
cd backend
npm run dev
# Visit http://localhost:8787
```

### Frontend Development

```bash
cd frontend
npm run dev
# Visit http://localhost:3000
```

### Testing the Full Flow

1. Start Worker locally: `cd backend && npm run dev`
2. Trigger manually: `curl -X POST http://localhost:8787/trigger`
3. Check logs for screenshot generation
4. Start frontend: `cd frontend && npm run dev`
5. Verify images load (will fail until R2 is configured)

## Troubleshooting

### Images not loading

1. Verify R2 public URL is enabled
2. Check `frontend/src/config.ts` has correct bucket URL
3. Verify Worker has run and uploaded screenshots
4. Check browser console for CORS errors

### Worker not running

1. Verify deployment: `npx wrangler deployments list`
2. Check cron triggers: `npx wrangler triggers list`
3. View logs: `npx wrangler tail`

### Build errors

1. Frontend: Ensure `output: 'export'` in `next.config.mjs`
2. Backend: Check TypeScript errors: `npx tsc --noEmit`

## Extending

### Custom Screenshot Size

Edit `backend/src/screenshot.ts`:

```typescript
clip: {
  x: 0,
  y: 0,
  width: 800,  // Change this
  height: 450, // And this
}
```

### Change Cron Frequency

Edit `backend/wrangler.jsonc`:

```jsonc
"crons": ["*/10 * * * *"]  // Every 10 minutes
```

### Add Custom Domain

1. Cloudflare Dashboard > Pages > Custom Domains
2. Add your domain
3. Update DNS records as instructed

## License

MIT

## Credits

Built with:

- [Next.js](https://nextjs.org/) - React framework
- [Cloudflare Workers](https://workers.cloudflare.com/) - Serverless compute
- [Cloudflare R2](https://www.cloudflare.com/products/r2/) - Object storage
- [Cloudflare Pages](https://pages.cloudflare.com/) - Static hosting
- [Puppeteer](https://pptr.dev/) - Headless browser
- [Hacker News API](https://github.com/HackerNews/API) - Data source
