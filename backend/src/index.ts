import {
  getStories,
  getTopStoryIds,
  refreshTimeAgo,
  toFrontendStory,
  type FrontendStory,
} from './hn-api';
import { normalizeUrl, r2KeyFor, urlKey } from './url-key';
import { DEFAULT_CAPTURE, capture, type BrowserRunBinding } from './screenshot';
import {
  addBudget,
  claimJobs,
  enqueue,
  getBudget,
  getKnownStories,
  getShots,
  markFailed,
  markOk,
  nowSec,
  pruneStories,
  putStories,
  queueStats,
  recentStories,
  reclaimExpiredLeases,
  staleJobs,
  utcDay,
} from './store';

export interface Env {
  BROWSER: BrowserRunBinding;
  SCREENSHOTS: R2Bucket;
  DB: D1Database;

  /** Shared secret for the local agent. Set with `wrangler secret put AGENT_TOKEN`. */
  AGENT_TOKEN?: string;

  PLAN?: string;
  DAILY_BROWSER_MS?: string;
  MAX_ATTEMPTS?: string;
  /** Seconds a job waits for a local agent before the metered backstop takes it. */
  BACKSTOP_DELAY_SEC?: string;
}

interface Tuning {
  storyDepth: number;
  hnFetchBudget: number;
  backstopPerRun: number;
  paceMs: number;
  dailyBrowserMs: number;
  maxAttempts: number;
  backstopDelaySec: number;
}

function tuning(env: Env): Tuning {
  const paid = (env.PLAN ?? 'free').toLowerCase() === 'paid';
  return {
    storyDepth: paid ? 100 : 60,
    // Workers Free allows 50 *external* subrequests per invocation (internal
    // calls to R2/D1 have a separate 1,000 cap). HN item lookups are external,
    // so they are the scarce resource here.
    hnFetchBudget: paid ? 120 : 40,
    // Deliberately small. The backstop exists to stop the front page going
    // stale while the local agent is asleep, not to render everything.
    backstopPerRun: paid ? 8 : 2,
    // Quick Actions: 1 request / 10s on Free, 10 / second on Paid.
    paceMs: paid ? 150 : 10_500,
    dailyBrowserMs: Number.parseInt(
      env.DAILY_BROWSER_MS ?? (paid ? '2400000' : '540000'),
      10
    ),
    maxAttempts: Number.parseInt(env.MAX_ATTEMPTS ?? '3', 10),
    backstopDelaySec: Number.parseInt(env.BACKSTOP_DELAY_SEC ?? '180', 10),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Constant-time-ish comparison so the token is not learnable by timing. */
function tokenMatches(provided: string | null, expected: string | undefined): boolean {
  if (!expected || !provided) return false;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < provided.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function authorized(request: Request, env: Env): boolean {
  const header = request.headers.get('Authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
  return tokenMatches(token, env.AGENT_TOKEN);
}

/* -------------------------------------------------------------------------- */
/* Cron tick                                                                   */
/* -------------------------------------------------------------------------- */

export interface RunReport {
  scanned: number;
  newStories: number;
  enqueued: number;
  reclaimed: number;
  backstopped: number;
  failed: number;
  tombstoned: number;
  browserMsUsed: number;
  browserMsRemaining: number;
}

/**
 * One tick, once a minute.
 *
 * The common case (nothing new on the front page, agent online and keeping up)
 * costs a handful of D1 queries and one edge-cached fetch. That is what makes a
 * 1-minute cron affordable on the free plan, and a 1-minute cron is what makes
 * capture near-realtime.
 */
export async function runOnce(env: Env): Promise<RunReport> {
  const cfg = tuning(env);
  const day = utcDay();
  const report: RunReport = {
    scanned: 0,
    newStories: 0,
    enqueued: 0,
    reclaimed: 0,
    backstopped: 0,
    failed: 0,
    tombstoned: 0,
    browserMsUsed: 0,
    browserMsRemaining: 0,
  };

  // Agents that went to sleep mid-job release their work here.
  report.reclaimed = await reclaimExpiredLeases(env.DB);

  // 1. Front page. One external subrequest, edge-cached for 30s.
  const ids = (await getTopStoryIds()).slice(0, cfg.storyDepth);
  report.scanned = ids.length;

  // 2. Only unknown stories cost an HN item fetch.
  const known = await getKnownStories(env.DB, ids);
  const unknownIds = ids.filter((id) => !known.has(id)).slice(0, cfg.hnFetchBudget);
  const fresh = unknownIds.length > 0 ? await getStories(unknownIds) : [];
  report.newStories = fresh.length;

  // 3. Resolve each new story to a URL key. Dedupe happens here: a repost of an
  //    article we already hold collapses onto an existing key.
  const inserts: { storyId: number; urlKey: string | null; payload: unknown }[] = [];
  const pending = new Map<string, string>();

  for (const story of fresh) {
    const normalized = story.url ? normalizeUrl(story.url) : null;
    const key = normalized ? await urlKey(normalized) : null;
    if (normalized && key) pending.set(key, normalized);
    inserts.push({ storyId: story.id, urlKey: key, payload: toFrontendStory(story) });
  }
  await putStories(env.DB, inserts);

  // 4. Enqueue. ON CONFLICT DO NOTHING means 'ok' rows are never reset and
  //    'dead' rows are never resurrected.
  if (pending.size > 0) {
    const items = [...pending.entries()].map(([urlKey, url]) => ({ urlKey, url }));
    await enqueue(env.DB, items);
    report.enqueued = items.length;
  }

  // 5. Backstop. Anything unclaimed for BACKSTOP_DELAY_SEC means no agent is
  //    online, so spend metered Browser Run time to keep the page fresh.
  const spent = await getBudget(env.DB, day);
  let remaining = cfg.dailyBrowserMs - spent.browserMs;

  let spentThisRun = 0;
  let capturedThisRun = 0;

  if (remaining > DEFAULT_CAPTURE.timeoutMs) {
    const stale = await staleJobs(env.DB, cfg.backstopDelaySec, cfg.backstopPerRun);
    for (let i = 0; i < stale.length; i++) {
      if (remaining <= DEFAULT_CAPTURE.timeoutMs) break;
      if (i > 0) await sleep(cfg.paceMs);

      const job = stale[i];
      const lastChance = job.attempts >= cfg.maxAttempts - 1;
      try {
        const result = await capture(env.BROWSER, job.url, DEFAULT_CAPTURE, lastChance);
        await env.SCREENSHOTS.put(r2KeyFor(job.urlKey), result.body, {
          httpMetadata: {
            contentType: 'image/webp',
            cacheControl: 'public, max-age=2592000, immutable',
          },
        });
        await markOk(env.DB, job.urlKey, result.body.byteLength, 'backstop');
        remaining -= result.browserMs;
        spentThisRun += result.browserMs;
        capturedThisRun++;
        report.backstopped++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const status = await markFailed(env.DB, job.urlKey, message, cfg.maxAttempts);
        // Charge a conservative estimate so failures cannot silently overrun.
        remaining -= DEFAULT_CAPTURE.timeoutMs;
        spentThisRun += DEFAULT_CAPTURE.timeoutMs;
        report.failed++;
        if (status === 'dead') report.tombstoned++;
        console.error(`backstop failed ${job.url}: ${message}`);
      }
    }
  }

  if (spentThisRun > 0) {
    await addBudget(env.DB, day, spentThisRun, capturedThisRun, 0);
  }
  report.browserMsUsed = spentThisRun;
  report.browserMsRemaining = Math.max(0, remaining);

  // 6. Republish only when something changed.
  if (report.newStories > 0 || report.backstopped > 0) {
    await publishStories(env, ids, cfg.storyDepth);
  }

  return report;
}

/**
 * Rebuild stories.json in front-page order, annotating each story with the R2
 * key of its screenshot so the frontend never has to know how keys are derived.
 */
async function publishStories(
  env: Env,
  orderedIds: number[],
  depth: number
): Promise<void> {
  const rows = await recentStories(env.DB, Math.max(depth * 2, 150));
  const byId = new Map(rows.map((r) => [r.story_id, r]));

  const keys = [...new Set(rows.map((r) => r.url_key).filter((k): k is string => !!k))];
  const shots = await getShots(env.DB, keys);

  const out: FrontendStory[] = [];
  for (const id of orderedIds) {
    const row = byId.get(id);
    if (!row) continue;
    try {
      const story = JSON.parse(row.payload) as FrontendStory;
      const done = row.url_key && shots.get(row.url_key)?.status === 'ok';
      out.push(refreshTimeAgo({ ...story, shot: done ? r2KeyFor(row.url_key!) : null }));
    } catch {
      /* malformed payload, skip */
    }
  }

  await env.SCREENSHOTS.put('stories.json', JSON.stringify(out), {
    httpMetadata: {
      contentType: 'application/json',
      cacheControl: 'public, max-age=60',
    },
  });
}

/**
 * Publish + prune. Called after agent completions so a freshly captured
 * screenshot appears on the site within one poll cycle rather than waiting for
 * the next story to show up.
 */
async function republish(env: Env): Promise<void> {
  const cfg = tuning(env);
  const ids = (await getTopStoryIds()).slice(0, cfg.storyDepth);
  await publishStories(env, ids, cfg.storyDepth);
}

/* -------------------------------------------------------------------------- */
/* HTTP                                                                        */
/* -------------------------------------------------------------------------- */

const LEASE_SEC = 120;
const MAX_CLAIM = 12;

export default {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    // Awaited rather than passed to ctx.waitUntil(): waitUntil lets the cron
    // report success even when the job threw, which hides failures.
    const report = await runOnce(env);
    console.log(`cron ${JSON.stringify(report)}`);
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    /* ---- agent job queue (authenticated) ---- */

    if (path.startsWith('/jobs/')) {
      if (!authorized(request, env)) {
        return new Response('unauthorized', { status: 401 });
      }

      if (path === '/jobs/claim' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          agent?: string;
          max?: number;
        };
        const agent = (body.agent ?? 'unknown').slice(0, 64);
        const max = Math.min(Math.max(1, body.max ?? 4), MAX_CLAIM);
        const jobs = await claimJobs(env.DB, agent, max, LEASE_SEC);
        return Response.json({ jobs, leaseSeconds: LEASE_SEC });
      }

      // Body is the raw image. Streaming it straight into R2 keeps Worker CPU
      // near zero, which matters on the Free plan's 10ms budget.
      if (path === '/jobs/complete' && request.method === 'POST') {
        const key = url.searchParams.get('key');
        if (!key) return new Response('missing key', { status: 400 });
        const body = await request.arrayBuffer();
        if (body.byteLength === 0) return new Response('empty body', { status: 400 });

        await env.SCREENSHOTS.put(r2KeyFor(key), body, {
          httpMetadata: {
            contentType: 'image/webp',
            cacheControl: 'public, max-age=2592000, immutable',
          },
        });
        await markOk(env.DB, key, body.byteLength, 'agent');
        await addBudget(env.DB, utcDay(), 0, 0, 1);

        // Refresh stories.json out of band so the agent is not blocked on it.
        ctx.waitUntil(republish(env).catch(() => undefined));
        return Response.json({ ok: true, bytes: body.byteLength });
      }

      if (path === '/jobs/fail' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          key?: string;
          error?: string;
        };
        if (!body.key) return new Response('missing key', { status: 400 });
        const cfg = tuning(env);
        const status = await markFailed(
          env.DB,
          body.key,
          body.error ?? 'agent reported failure',
          cfg.maxAttempts
        );
        return Response.json({ ok: true, status });
      }

      return new Response('not found', { status: 404 });
    }

    /* ---- public ---- */

    if (path === '/trigger' && request.method === 'POST') {
      if (!authorized(request, env)) return new Response('unauthorized', { status: 401 });
      return Response.json(await runOnce(env));
    }

    if (path === '/status') {
      const day = utcDay();
      const [spent, stats] = await Promise.all([
        getBudget(env.DB, day),
        queueStats(env.DB),
      ]);
      const cfg = tuning(env);
      return Response.json({
        day,
        plan: env.PLAN ?? 'free',
        queue: stats,
        backstop: {
          browserMsUsed: spent.browserMs,
          browserMsLimit: cfg.dailyBrowserMs,
          shots: spent.shots,
        },
        agentShots: spent.agentShots,
      });
    }

    if (path === '/health') return new Response('OK');

    return new Response(
      'BetterHacker Screenshot Worker\n\n' +
        'GET  /status        - queue depth and daily backstop budget\n' +
        'GET  /health        - health check\n' +
        'POST /trigger       - run one tick now (auth)\n' +
        'POST /jobs/claim    - lease jobs (auth)\n' +
        'POST /jobs/complete - upload a capture (auth)\n' +
        'POST /jobs/fail     - report a failure (auth)\n',
      { headers: { 'Content-Type': 'text/plain' } }
    );
  },
} satisfies ExportedHandler<Env>;

/** Exported for maintenance use. */
export { pruneStories, nowSec };
