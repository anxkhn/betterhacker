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
  lastAgentSeen,
  markFailed,
  markOk,
  nowSec,
  pruneStories,
  pruneAgents,
  putStories,
  queueStats,
  recentStories,
  reclaimExpiredLeases,
  staleJobs,
  touchAgent,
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
  /** Seconds since an agent last polled before we consider it offline. */
  AGENT_ALIVE_SEC?: string;
  /** With no agent online, how long a job waits before the backstop takes it. */
  BACKSTOP_DELAY_SEC?: string;
  /** With an agent online, how stale a job must get before we assume it is stuck. */
  BACKSTOP_STUCK_SEC?: string;
}

interface Tuning {
  storyDepth: number;
  hnFetchBudget: number;
  backstopPerRun: number;
  paceMs: number;
  dailyBrowserMs: number;
  maxAttempts: number;
  agentAliveSec: number;
  backstopDelaySec: number;
  backstopStuckSec: number;
}

function tuning(env: Env): Tuning {
  const paid = (env.PLAN ?? 'free').toLowerCase() === 'paid';
  return {
    storyDepth: paid ? 150 : 100,
    // Workers Free allows 50 external subrequests per invocation; HN item
    // lookups are external.
    hnFetchBudget: paid ? 120 : 40,
    // Deliberately small: the backstop only covers the window where the local
    // agent is offline.
    backstopPerRun: paid ? 8 : 2,
    // Quick Actions: 1 request / 10s on Free, 10 / second on Paid.
    paceMs: paid ? 150 : 10_500,
    dailyBrowserMs: Number.parseInt(
      env.DAILY_BROWSER_MS ?? (paid ? '2400000' : '540000'),
      10
    ),
    maxAttempts: Number.parseInt(env.MAX_ATTEMPTS ?? '3', 10),
    agentAliveSec: Number.parseInt(env.AGENT_ALIVE_SEC ?? '90', 10),
    backstopDelaySec: Number.parseInt(env.BACKSTOP_DELAY_SEC ?? '60', 10),
    backstopStuckSec: Number.parseInt(env.BACKSTOP_STUCK_SEC ?? '900', 10),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Constant-time comparison so the token is not learnable by timing. */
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
  agentOnline: boolean;
  agentAgeSec: number | null;
}

/** One tick, once a minute. */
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
    agentOnline: false,
    agentAgeSec: null,
  };

  report.reclaimed = await reclaimExpiredLeases(env.DB);

  const ids = (await getTopStoryIds()).slice(0, cfg.storyDepth);
  report.scanned = ids.length;

  const known = await getKnownStories(env.DB, ids);
  const unknownIds = ids.filter((id) => !known.has(id)).slice(0, cfg.hnFetchBudget);
  const fresh = unknownIds.length > 0 ? await getStories(unknownIds) : [];
  report.newStories = fresh.length;

  const inserts: { storyId: number; urlKey: string | null; payload: unknown }[] = [];
  const pending = new Map<string, string>();

  for (const story of fresh) {
    const normalized = story.url ? normalizeUrl(story.url) : null;
    const key = normalized ? await urlKey(normalized) : null;
    if (normalized && key) pending.set(key, normalized);
    inserts.push({ storyId: story.id, urlKey: key, payload: toFrontendStory(story) });
  }
  await putStories(env.DB, inserts);

  if (pending.size > 0) {
    const items = [...pending.entries()].map(([urlKey, url]) => ({ urlKey, url }));
    await enqueue(env.DB, items);
    report.enqueued = items.length;
  }

  // Presence-based rather than a fixed timer: an agent that polled recently
  // owns the queue and we spend nothing. The exception is a job that stayed
  // stale while an agent was online, meaning the agent is up but not draining.
  const presence = await lastAgentSeen(env.DB);
  const agentOnline = presence.ageSec !== null && presence.ageSec <= cfg.agentAliveSec;
  const waitSec = agentOnline ? cfg.backstopStuckSec : cfg.backstopDelaySec;

  report.agentOnline = agentOnline;
  report.agentAgeSec = presence.ageSec;

  const spent = await getBudget(env.DB, day);
  let remaining = cfg.dailyBrowserMs - spent.browserMs;

  let spentThisRun = 0;
  let capturedThisRun = 0;

  if (remaining > DEFAULT_CAPTURE.timeoutMs) {
    const stale = await staleJobs(env.DB, waitSec, cfg.backstopPerRun);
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
        // Charge an estimate so failures cannot silently overrun the budget.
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

  if (report.newStories > 0 || report.backstopped > 0) {
    await publishStories(env, ids, cfg.storyDepth);
  }

  return report;
}

/**
 * Rebuild stories.json in front-page order, annotating each story with the R2
 * key of its screenshot so the frontend never has to derive keys itself.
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
 * Publish + prune. Called after agent completions so a fresh capture appears on
 * the site within one poll cycle.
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
    // report success even when the job threw.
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
        // Stamped even on an empty queue: an idle poll keeps the backstop down.
        await touchAgent(env.DB, agent, jobs.length);
        return Response.json({ jobs, leaseSeconds: LEASE_SEC });
      }

      // Body is the raw image; going straight to R2 keeps Worker CPU near zero.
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

        // Out of band so the agent is not blocked on it.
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
      const [spent, stats, presence] = await Promise.all([
        getBudget(env.DB, day),
        queueStats(env.DB),
        lastAgentSeen(env.DB),
      ]);
      const cfg = tuning(env);
      const online = presence.ageSec !== null && presence.ageSec <= cfg.agentAliveSec;
      return Response.json({
        day,
        plan: env.PLAN ?? 'free',
        agent: {
          online,
          id: presence.agentId,
          lastSeenSecAgo: presence.ageSec,
          renderer: online ? 'local agent' : 'cloudflare backstop',
        },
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
export { pruneStories, pruneAgents, nowSec };
