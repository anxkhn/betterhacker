# Quick Start Guide

## Your Deployed Worker

**Worker URL**: `https://betterhacker-screenshot-worker.anaskhaaan-28.workers.dev`
**R2 Public URL**: `https://pub-221a87c6f0c446a7bea5e95d5a05e77a.r2.dev`
**Cron Schedule**: Every 5 minutes (`*/5 * * * *`)

## Testing & Monitoring

### 1. Trigger Screenshot Generation Manually

```bash
curl -X POST https://betterhacker-screenshot-worker.anaskhaaan-28.workers.dev/trigger
```

**Note**: This may return a timeout error (1101) if processing takes longer than 30 seconds. This is normal - the Worker continues running in the background.

### 2. Watch Real-Time Logs

```bash
cd backend
npx wrangler tail --format=pretty
```

This shows live logs from your Worker, including:

- When cron triggers
- HN stories being fetched
- Screenshots being generated
- R2 uploads
- Any errors

### 3. Check R2 Bucket Contents

```bash
npx wrangler r2 object list betterhacker-screenshots
```

This lists all uploaded screenshots. Each file is named `{story-id}.webp`.

### 4. Test a Specific Screenshot

After the Worker has run, test if a screenshot exists:

```bash
curl -I https://pub-221a87c6f0c446a7bea5e95d5a05e77a.r2.dev/42614450.webp
```

Replace `42614450` with an actual HN story ID.

## Understanding Worker Behavior

### Why Timeout Errors Happen

The Worker has a 30-second CPU time limit for HTTP requests. When generating 100 screenshots:

- Each screenshot takes ~2-5 seconds
- Total time can exceed 30 seconds
- HTTP request times out (error 1101)
- **But the Worker keeps running via `ctx.waitUntil()`**

### How to Know It's Working

1. **Check logs**: Use `npx wrangler tail` to see processing in real-time
2. **Check R2**: Use `wrangler r2 object list` to see uploaded files
3. **Visit R2 URL**: Open `https://pub-221a87c6f0c446a7bea5e95d5a05e77a.r2.dev/{id}.webp` in browser
4. **Check frontend**: Your Next.js app should load images from R2

### Cron Execution

The Worker runs automatically every 5 minutes. You don't need to trigger it manually. The cron handler:

- Fetches top 100 HN stories
- Generates only missing screenshots (deduplication)
- Uploads to R2
- After first run, subsequent runs will be faster (only new stories)

## Troubleshooting

### Issue: "Can't reach Worker"

**Solution**: Worker might be processing. Check logs with `npx wrangler tail`.

### Issue: "No screenshots in R2"

**Solution**:

1. Check logs to see if screenshots are being generated
2. Verify R2 bucket exists: `npx wrangler r2 bucket list`
3. Check Worker has R2 binding in `wrangler.jsonc`

### Issue: "Images not loading on frontend"

**Solution**:

1. Verify R2 public URL is enabled in Cloudflare Dashboard
2. Check `frontend/src/config.ts` has correct URL
3. Verify screenshots exist in R2
4. Check browser console for CORS errors

### Issue: "TypeError: Cannot read property..."

**Solution**: Check Worker logs for specific error. Common issues:

- Story has no URL (Worker skips these)
- Network timeout fetching URL
- Browser rendering failure

## Development Workflow

### 1. Local Testing (Without Browser Rendering)

```bash
cd backend
npx wrangler dev
```

Visit `http://localhost:8787` to see endpoints.

**Note**: Browser Rendering only works in deployed Workers, not locally. You can test the HN API fetching logic locally, but screenshots will fail.

### 2. Test Deployment

```bash
npm run deploy
```

### 3. Trigger After Deployment

```bash
curl -X POST https://betterhacker-screenshot-worker.anaskhaaan-28.workers.dev/trigger
```

### 4. Monitor Execution

```bash
npx wrangler tail --format=pretty
```

### 5. Verify R2 Upload

```bash
npx wrangler r2 object list betterhacker-screenshots --limit 10
```

## Frontend Integration

Your frontend at `frontend/` is already configured:

- `src/config.ts` has R2 URL
- Components load images from R2
- Client-side data fetching from HN API

### Test Frontend Locally

```bash
cd frontend
npm run dev
```

Open `http://localhost:3000`. Stories should load, and images will attempt to load from R2.

### Deploy Frontend to Cloudflare Pages

```bash
cd frontend
npm run build
npx wrangler pages deploy out --project-name=betterhacker
```

Or connect to GitHub and deploy via Cloudflare Dashboard.

## Useful Commands Reference

```bash
# Backend
cd backend
npm run dev              # Local development (no browser rendering)
npm run deploy           # Deploy to Cloudflare
npx wrangler tail        # View logs
npx wrangler r2 bucket list                           # List buckets
npx wrangler r2 object list betterhacker-screenshots  # List objects
npx wrangler deployments list                         # View deployments

# Frontend
cd frontend
npm run dev              # Local development
npm run build            # Build static site
npx wrangler pages deploy out --project-name=betterhacker  # Deploy

# Testing
curl https://betterhacker-screenshot-worker.anaskhaaan-28.workers.dev  # Health check
curl -X POST https://betterhacker-screenshot-worker.anaskhaaan-28.workers.dev/trigger  # Trigger
curl -I https://pub-221a87c6f0c446a7bea5e95d5a05e77a.r2.dev/123456.webp  # Test image
```

## Expected First Run

**Note**: Cloudflare Workers have a 50 subrequest limit per execution. The Worker processes 30 stories per run to stay within this limit.

On first execution:

1. Worker fetches top 30 HN stories (~2-3 seconds)
2. All 30 screenshots need to be generated
3. Each screenshot takes ~2-5 seconds
4. Total time: 1-3 minutes for 30 screenshots
5. HTTP request may timeout, but Worker continues via cron or `waitUntil()`

On subsequent runs:

- Only new stories get screenshots
- Usually 5-15 new stories per 5 minutes
- Execution time: 30 seconds - 2 minutes

**Building Screenshot Library**:

- Every 5 minutes, the Worker captures the top 30 stories
- Over time, this builds a comprehensive library of popular HN content
- Deduplication ensures screenshots are generated only once

## Next Steps

1. **Wait 5 minutes** for first cron execution, or trigger manually
2. **Check logs**: `npx wrangler tail --format=pretty`
3. **Verify R2**: `npx wrangler r2 object list betterhacker-screenshots`
4. **Test frontend**: Visit your deployed Pages site or run `npm run dev`
5. **Monitor**: Check Cloudflare Dashboard > Workers > Analytics for execution stats
