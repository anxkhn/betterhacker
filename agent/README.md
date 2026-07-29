# BetterHacker render agent

Claims screenshot jobs from the Worker and renders them with the Chrome already
installed on this machine. While it runs, the Worker spends **zero** metered
browser time. When it stops, the Worker's Browser Run backstop takes over after
`BACKSTOP_DELAY_SEC` so the site never goes stale.

Measured on an M5 MacBook: **6 concurrent real sites in ~4.2s**, roughly 1.4
screenshots/second. Cloudflare's entire free daily allowance is about 150-200
screenshots, so this machine can do a full day's budget in under two minutes.

## Why this exists

| | Local agent | Cloudflare Browser Run |
|---|---|---|
| Cost | free, unlimited | 10 min/day on Workers Free |
| Throughput | ~1.4/s | 1 request per 10s |
| Available | only while this machine is awake | always |

Neither is sufficient alone. Together they cover everything at $0.

## Requirements

- Node.js 22+ (uses `--experimental-strip-types`, so there is **no build step**)
- Google Chrome installed in `/Applications`

Playwright is used as the driver but its bundled browsers are **not** downloaded.
`channel: 'chrome'` drives your existing Chrome install, which keeps `npm install`
small and the browser current.

## Setup

```bash
cd agent
npm install

cp .env.example .env
# Set WORKER_URL and AGENT_TOKEN.
# AGENT_TOKEN must match the Worker secret:
#   cd ../backend && npx wrangler secret put AGENT_TOKEN
```

## Run

```bash
# drain the queue once and exit (good for testing)
node --env-file=.env --experimental-strip-types src/index.ts --once

# run continuously
node --env-file=.env --experimental-strip-types src/index.ts
```

Output:

```
BetterHacker agent "anx-mbp-4821" -> https://betterhacker-screenshot-worker.you.workers.dev
concurrency=4 channel=chrome
ok    a1b2c3d4e5f6a7b8c9d0  62KB  1840ms  https://example.com/post
fail  0f1e2d3c4b5a69788796  8123ms  https://dead.example  net::ERR_NAME_NOT_RESOLVED
```

## Run it in the background (launchd)

```bash
cp com.betterhacker.agent.plist ~/Library/LaunchAgents/
# edit the copied file: set the absolute paths and your node binary
launchctl load ~/Library/LaunchAgents/com.betterhacker.agent.plist

# check it
launchctl list | grep betterhacker
tail -f /tmp/betterhacker-agent.log

# stop
launchctl unload ~/Library/LaunchAgents/com.betterhacker.agent.plist
```

The agent does **not** run while the Mac is asleep. That is expected and is
exactly what the Worker's backstop is for. On wake, the poll loop reconnects and
drains whatever the backstop did not get to.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `WORKER_URL` | required | Deployed Worker origin, no trailing slash |
| `AGENT_TOKEN` | required | Must match the Worker's `AGENT_TOKEN` secret |
| `AGENT_ID` | `hostname-pid` | Identifies the lease holder in D1 |
| `CONCURRENCY` | `4` | Jobs leased and rendered in parallel |
| `BUSY_POLL_MS` | `500` | Delay after a batch with work |
| `IDLE_POLL_MS` | `5000` | Delay after an empty poll |
| `BROWSER_IDLE_MS` | `120000` | Close Chrome after this long with no work |

`CONCURRENCY` is capped server-side at 12. On a 10-core machine 4-6 is a good
range; past that you are contending for CPU and each individual render slows
down without improving throughput.

## Design notes

**One credential.** Images are POSTed to the Worker, which streams them into R2.
No R2 storage keys ever live on this machine.

**Leases, not locks.** A claimed job carries a 120s lease. If the lid closes
mid-render the lease expires and the Worker returns the job to the pool on the
next tick. Nothing is lost and nothing is double-charged.

**Upload failures are not job failures.** If the Worker is unreachable the agent
does not report the job as failed, because that would consume one of that URL's
limited attempts for something that was not the URL's fault. The lease simply
expires and the job is retried.

**Chrome is released when idle.** This is expected to run on a laptop; an idle
Chrome process is a real battery draw. Relaunch costs about a second.

**WebP comes from CDP.** Playwright's `screenshot()` only emits PNG and JPEG.
`Page.captureScreenshot` over the DevTools Protocol emits WebP directly, which
matches what the Cloudflare backstop produces so R2 holds exactly one format.
