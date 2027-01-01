# BetterHacker render agent

Claims screenshot jobs from the Worker, renders them with Chromium and uploads
the results. Cloudflare Browser Run covers outages within its daily budget.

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
- Full Chromium with extension support. The systemd service uses a private
  Playwright installation rather than a path to a revision in a shared cache.

## Setup

Run from a checkout that includes the sibling `shared/` directory. If copying the agent to another host, copy `shared/` alongside `agent/`.

```bash
cd agent
npm ci
bash scripts/install-blocker.sh
cp .env.example .env
printf '\nPLAYWRIGHT_BROWSERS_PATH="%s/.runtime/browsers"\n' "$PWD" >> .env
node --env-file=.env scripts/ensure-browser.mjs
# Set WORKER_URL and AGENT_TOKEN.
# AGENT_TOKEN must match the Worker secret:
#   cd ../backend && npx wrangler secret put AGENT_TOKEN
```

For the systemd unit, set the working directory and browser path to the actual
checkout, and use the same Node executable for `ExecStartPre` and `ExecStart`.
Keep `PLAYWRIGHT_BROWSERS_PATH` out of the systemd environment files so they
do not override the unit's writable browser directory.
The service checks Chromium before leasing work. If the binary disappears,
systemd restarts the agent and reinstalls the browser. Keep `.runtime` writable.

## Run

```bash
# drain the queue once and exit (good for testing)
node --env-file=.env --experimental-strip-types src/index.ts --once

# run continuously
node --env-file=.env --experimental-strip-types src/index.ts
```

Output:

```
BetterHacker agent "anx-mbp-4821" -> https://api.anaskhan.me/betterhacker
concurrency=4 channel=chromium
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
| `PLAYWRIGHT_BROWSERS_PATH` | Playwright cache | Private Chromium directory shared by setup, manual runs and launchd |
| `CONCURRENCY` | `4` | Jobs leased and rendered in parallel |
| `BUSY_POLL_MS` | `500` | Delay after a batch with work |
| `IDLE_POLL_MS` | `60000` | Delay after an empty poll |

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

Each capture closes its own Chromium context. Manual backfills rely on scheduled
publication unless you pass `--publish` to refresh all feeds once at the end.

**WebP comes from CDP.** Playwright's `screenshot()` only emits PNG and JPEG.
`Page.captureScreenshot` over the DevTools Protocol emits WebP directly, which
matches what the Cloudflare backstop produces so R2 holds exactly one format.
