# BetterHacker Screenshot Worker

This Cloudflare Worker runs on a scheduled cron job (every 5 minutes) to generate screenshots for the top Hacker News stories and upload them to R2 storage.

**Note**: Due to Cloudflare's 50 subrequest limit, each execution processes up to 30 stories. Over time, this builds a comprehensive screenshot library for the most popular HN content.

## Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Create R2 Bucket

```bash
npx wrangler r2 bucket create betterhacker-screenshots
```

### 3. Enable Public Access

Go to the Cloudflare Dashboard > R2 > betterhacker-screenshots > Settings > Public Development URL and click "Enable".

Note the public URL (e.g., `https://YOUR-BUCKET-ID.r2.dev`). You'll need this for the frontend configuration.

### 4. Configure Browser Rendering

Browser Rendering is automatically available for Workers. The binding is configured in `wrangler.jsonc`.

## Development

Run the worker locally:

```bash
npm run dev
```

Visit `http://localhost:8787` to see available endpoints.

Manually trigger screenshot generation:

```bash
curl -X POST http://localhost:8787/trigger
```

## Deployment

Deploy to Cloudflare:

```bash
npm run deploy
```

The worker will automatically run every 5 minutes via the cron trigger.

## How It Works

1. Fetches top 100 stories from Hacker News API
2. For each story with a URL, checks if screenshot exists in R2
3. If missing, generates a 400x225 WebP screenshot using Puppeteer
4. Uploads to R2 with cache headers (30-day max-age)
5. Logs processing stats

## Architecture

- `src/index.ts`: Main worker with cron handler and HTTP endpoints
- `src/hn-api.ts`: Hacker News API client
- `src/screenshot.ts`: Screenshot generation using Puppeteer
- `wrangler.jsonc`: Worker configuration with cron, browser, and R2 bindings

## Endpoints

- `GET /`: Info page
- `GET /health`: Health check
- `POST /trigger`: Manually trigger screenshot generation
