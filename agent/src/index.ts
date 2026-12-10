/**
 * Claims screenshot jobs from the Worker and renders them with local Chrome.
 * Images are posted back rather than written to R2 directly, so AGENT_TOKEN is
 * the only credential this machine needs.
 */
import { hostname } from 'node:os';
import { loadHosts } from './blocker.ts';
import { publicTarget, startPublicProxy } from './public-proxy.ts';
import { DEFAULT_RENDER, Renderer } from './render.ts';

interface Job {
  urlKey: string;
  url: string;
  attempts: number;
}

const WORKER_URL = (process.env.WORKER_URL ?? '').replace(/\/+$/, '');
const AGENT_TOKEN = process.env.AGENT_TOKEN ?? '';
const AGENT_ID = process.env.AGENT_ID ?? `${hostname()}-${process.pid}`;
const CONCURRENCY = Number.parseInt(process.env.CONCURRENCY ?? '4', 10);
const BUSY_POLL_MS = Number.parseInt(process.env.BUSY_POLL_MS ?? '500', 10);
const IDLE_POLL_MS = Number.parseInt(process.env.IDLE_POLL_MS ?? '60000', 10);
const ERROR_BACKOFF_BASE_MS = 5000;
const BROWSER_IDLE_MS = Number.parseInt(process.env.BROWSER_IDLE_MS ?? '120000', 10);
const RUN_ONCE = process.argv.includes('--once');

if (!WORKER_URL || !AGENT_TOKEN) {
  console.error(
    'Missing config. Set WORKER_URL and AGENT_TOKEN.\n' +
      'Copy .env.example to .env and run with: node --env-file=.env --experimental-strip-types src/index.ts'
  );
  process.exit(1);
}

const authHeaders = { Authorization: `Bearer ${AGENT_TOKEN}` };
let hosts: Set<string>;
try {
  hosts = await loadHosts();
} catch (err) {
  if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  console.warn('1Hosts list not found; running public proxy without ad-host blocklist');
  hosts = new Set();
}
let activeRenderer: Renderer | undefined;
const proxy = await startPublicProxy({
  hosts,
  isAllowedHost: (hostname) => activeRenderer?.isActiveNavigationHost(hostname) ?? false,
});
const renderer = new Renderer({
  ...DEFAULT_RENDER,
  channel: process.env.BETTERHACKER_CHROMIUM_CHANNEL,
  executablePath: process.env.BETTERHACKER_CHROMIUM_PATH,
  proxy: { server: proxy.server, bypass: '<-loopback>' },
  publicOnly: true,
  captureTimeoutMs: 16_000,
  rejectBotWalls: true,
  requireBlocker: true,
  maxConcurrent: CONCURRENCY,
});
activeRenderer = renderer;

let running = true;
let consecutiveErrors = 0;
let consecutiveInfraFailures = 0;
const INFRA_BREAKER_THRESHOLD = 3;
// Must exceed AGENT_ALIVE_SEC (180s) + LEASE_SEC (120s) + CRON_INTERVAL_SEC (180s)
// so at least one cron tick observes the agent offline and lets the backstop run.
const INFRA_BREAKER_PAUSE_MS = 510_000;
const inFlight = new Set<Promise<boolean>>();
let wakeSleep: (() => void) | undefined;

function isInfraFailure(message: string): boolean {
  return /Failed to launch|executable doesn't exist|uBOL extension missing|uBOL filtering did not initialize|serviceworker|Target page, context or browser has been closed|Renderer closed/i.test(
    message
  );
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      wakeSleep = undefined;
      resolve();
    }, ms);
    wakeSleep = () => {
      clearTimeout(timer);
      wakeSleep = undefined;
      resolve();
    };
  });

async function claim(max: number): Promise<Job[]> {
  const res = await fetch(`${WORKER_URL}/jobs/claim`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent: AGENT_ID, max }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`claim ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { jobs?: Job[] };
  return body.jobs ?? [];
}

async function complete(job: Job, image: Buffer, skipRepublish: boolean): Promise<void> {
  const qs = skipRepublish
    ? `key=${encodeURIComponent(job.urlKey)}&skipRepublish=1`
    : `key=${encodeURIComponent(job.urlKey)}`;
  const res = await fetch(`${WORKER_URL}/jobs/complete?${qs}`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'image/webp' },
      body: new Uint8Array(image.buffer, image.byteOffset, image.byteLength),
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (!res.ok) {
    throw new Error(`complete ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  await res.body?.cancel().catch(() => undefined);
}

async function publishTopFeed(): Promise<void> {
  const res = await fetch(`${WORKER_URL}/jobs/publish-feeds`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ feed: 'top' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    console.warn(`publish-feeds ${res.status}: ${(await res.text()).slice(0, 200)}`);
  } else {
    await res.body?.cancel().catch(() => undefined);
  }
}

async function reportFailure(job: Job, error: string): Promise<void> {
  await fetch(`${WORKER_URL}/jobs/fail`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: job.urlKey, error: error.slice(0, 500) }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);
}

async function processJob(job: Job, skipRepublish: boolean): Promise<boolean> {
  const started = Date.now();
  let image: Buffer;
  try {
    const target = publicTarget(job.url);
    const domain = target.hostname.replace(/^www\./i, '');
    image = await renderer.render(job.url, { url: job.url, domain });
    consecutiveInfraFailures = 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isInfraFailure(message)) {
      consecutiveInfraFailures++;
      console.error(
        `infra fail (${consecutiveInfraFailures}/${INFRA_BREAKER_THRESHOLD}) ${job.urlKey} ${message}`
      );
      return false;
    }
    consecutiveInfraFailures = 0;
    await reportFailure(job, message);
    console.warn(`fail  ${job.urlKey}  ${Date.now() - started}ms  ${job.url}  ${message}`);
    return false;
  }
  try {
    await complete(job, image, skipRepublish);
    console.log(
      `ok    ${job.urlKey}  ${(image.byteLength / 1024).toFixed(0)}KB  ${Date.now() - started}ms  ${job.url}`
    );
    return true;
  } catch (err) {
    // Failing to reach the Worker is our problem, not the URL's: reporting it
    // would burn one of that URL's limited attempts.
    const message = err instanceof Error ? err.message : String(err);
    console.error(`upload failed ${job.urlKey}: ${message}`);
    return false;
  }
}

async function tick(): Promise<number> {
  const jobs = await claim(CONCURRENCY);
  if (jobs.length === 0) return 0;
  const batchPublish = jobs.length > 1;
  // Already bounded: the Worker leases at most CONCURRENCY jobs.
  const tasks = jobs.map((job) => {
    const task = processJob(job, batchPublish);
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
    return task;
  });
  const results = await Promise.all(tasks);
  if (batchPublish && results.some(Boolean)) {
    await publishTopFeed().catch((err) => {
      console.warn(`publish-feeds error: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
  return jobs.length;
}

async function main(): Promise<void> {
  console.log(`BetterHacker agent "${AGENT_ID}" -> ${WORKER_URL}`);
  console.log(`concurrency=${CONCURRENCY} channel=${DEFAULT_RENDER.channel}`);

  if (RUN_ONCE) {
    const n = await tick();
    console.log(`processed ${n} job(s)`);
    await renderer.close();
    await proxy.close();
    return;
  }

  while (running) {
    if (consecutiveInfraFailures >= INFRA_BREAKER_THRESHOLD) {
      console.error(
        `circuit breaker open after ${consecutiveInfraFailures} renderer infra failures; pausing claims for ${INFRA_BREAKER_PAUSE_MS}ms so Cloudflare backstop can take over`
      );
      await sleep(INFRA_BREAKER_PAUSE_MS);
      consecutiveInfraFailures = 0;
      continue;
    }
    try {
      const n = await tick();
      consecutiveErrors = 0;
      if (!running) break;
      if (n > 0) {
        await sleep(BUSY_POLL_MS);
      } else {
        await renderer.closeIfIdle(BROWSER_IDLE_MS);
        await sleep(IDLE_POLL_MS);
      }
    } catch (err) {
      if (!running) break;
      consecutiveErrors++;
      const message = err instanceof Error ? err.message : String(err);
      // Sleep and network loss land here. Cap the backoff so waking is quick.
      const backoff = Math.min(
        ERROR_BACKOFF_BASE_MS * 2 ** Math.min(consecutiveErrors, 5),
        60_000
      );
      console.error(`tick failed (${consecutiveErrors}): ${message}; retrying in ${backoff}ms`);
      await sleep(backoff);
    }
  }
}

let shuttingDown: Promise<void> | undefined;
function shutdown(exitCode: number): Promise<void> {
  if (!shuttingDown) {
    running = false;
    wakeSleep?.();
    shuttingDown = (async () => {
      await Promise.allSettled([...inFlight]);
      await renderer.close();
      await proxy.close();
    })();
  }
  return shuttingDown.finally(() => process.exit(exitCode));
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!running) process.exit(1);
    console.log(`\n${signal} received, finishing up...`);
    void shutdown(0);
  });
}

main().catch(async (err) => {
  console.error(err);
  await Promise.allSettled([...inFlight]);
  await renderer.close();
  await proxy.close();
  process.exit(1);
});
