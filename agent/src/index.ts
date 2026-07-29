/**
 * BetterHacker local render agent.
 *
 * Claims screenshot jobs from the Worker, renders them with a real local
 * Chrome, and uploads the result. While this is running the Worker spends zero
 * metered browser time; when it stops, the Worker's Browser Run backstop picks
 * the queue back up after BACKSTOP_DELAY_SEC.
 *
 * The only credential is AGENT_TOKEN. Images are posted to the Worker rather
 * than written to R2 directly, so no storage keys ever live on this machine.
 */
import { hostname } from 'node:os';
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
const IDLE_POLL_MS = Number.parseInt(process.env.IDLE_POLL_MS ?? '5000', 10);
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
const renderer = new Renderer(DEFAULT_RENDER);

let running = true;
let consecutiveErrors = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function claim(max: number): Promise<Job[]> {
  const res = await fetch(`${WORKER_URL}/jobs/claim`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent: AGENT_ID, max }),
  });
  if (!res.ok) throw new Error(`claim ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { jobs?: Job[] };
  return body.jobs ?? [];
}

async function complete(job: Job, image: Buffer): Promise<void> {
  const res = await fetch(
    `${WORKER_URL}/jobs/complete?key=${encodeURIComponent(job.urlKey)}`,
    {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'image/webp' },
      body: new Uint8Array(image),
    }
  );
  if (!res.ok) {
    throw new Error(`complete ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

async function reportFailure(job: Job, error: string): Promise<void> {
  await fetch(`${WORKER_URL}/jobs/fail`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: job.urlKey, error: error.slice(0, 500) }),
  }).catch(() => undefined);
}

async function processJob(job: Job): Promise<boolean> {
  const started = Date.now();
  try {
    const image = await renderer.render(job.url);
    await complete(job, image);
    console.log(
      `ok    ${job.urlKey}  ${(image.byteLength / 1024).toFixed(0)}KB  ${Date.now() - started}ms  ${job.url}`
    );
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A failure to reach the Worker is our problem, not the URL's. Reporting it
    // as a job failure would burn one of that URL's limited attempts.
    if (message.startsWith('complete ')) {
      console.error(`upload failed ${job.urlKey}: ${message}`);
      return false;
    }
    await reportFailure(job, message);
    console.warn(`fail  ${job.urlKey}  ${Date.now() - started}ms  ${job.url}  ${message}`);
    return false;
  }
}

async function tick(): Promise<number> {
  const jobs = await claim(CONCURRENCY);
  if (jobs.length === 0) return 0;
  // The Worker leases at most CONCURRENCY jobs, so this is already bounded and
  // needs no extra pool.
  await Promise.all(jobs.map(processJob));
  return jobs.length;
}

async function main(): Promise<void> {
  console.log(`BetterHacker agent "${AGENT_ID}" -> ${WORKER_URL}`);
  console.log(`concurrency=${CONCURRENCY} channel=${DEFAULT_RENDER.channel}`);

  if (RUN_ONCE) {
    const n = await tick();
    console.log(`processed ${n} job(s)`);
    await renderer.close();
    return;
  }

  while (running) {
    try {
      const n = await tick();
      consecutiveErrors = 0;
      if (n > 0) {
        await sleep(BUSY_POLL_MS);
      } else {
        // Nothing to do: let Chrome go so an idle laptop is not holding a
        // browser process open, then back off to the slow poll.
        await renderer.closeIfIdle(BROWSER_IDLE_MS);
        await sleep(IDLE_POLL_MS);
      }
    } catch (err) {
      consecutiveErrors++;
      const message = err instanceof Error ? err.message : String(err);
      // Sleep/network loss shows up here. Back off instead of hot-looping, and
      // cap so recovery after a lid-open is still quick.
      const backoff = Math.min(IDLE_POLL_MS * 2 ** Math.min(consecutiveErrors, 5), 60_000);
      console.error(`tick failed (${consecutiveErrors}): ${message}; retrying in ${backoff}ms`);
      await sleep(backoff);
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!running) process.exit(1);
    console.log(`\n${signal} received, finishing up...`);
    running = false;
    renderer.close().finally(() => process.exit(0));
  });
}

main().catch(async (err) => {
  console.error(err);
  await renderer.close();
  process.exit(1);
});
