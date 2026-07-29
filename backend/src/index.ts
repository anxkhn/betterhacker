import {
  getStories,
  getTopStoryIds,
  refreshTimeAgo,
  toFrontendStory,
  type FrontendStory,
} from './hn-api';
import { normalizeUrl, r2KeyFor, urlKey } from './url-key';
import {
  DEFAULT_CAPTURE,
  capture,
  type BrowserRunBinding,
  type CaptureConfig,
} from './screenshot';
import {
  addBudget,
  getBudget,
  getKnownStories,
  getShots,
  markFailed,
  markOk,
  putStories,
  recentStories,
  utcDay,
} from './store';

export interface Env {
  BROWSER: BrowserRunBinding;
  SCREENSHOTS: R2Bucket;
  DB: D1Database;

  /** "free" or "paid". Drives pacing and per-run limits. */
  PLAN?: string;
  /** Daily browser-time ceiling in ms. Hard stop, independent of plan. */
  DAILY_BROWSER_MS?: string;
  /** Give up on a URL after this many failed attempts. */
  MAX_ATTEMPTS?: string;
}

interface Tuning {
  /** Front-page depth to track. */
  storyDepth: number;
  /** Max external HN item fetches per run (Free caps external subrequests at 50). */
  hnFetchBudget: number;
  /** Max screenshots per run. */
  shotsPerRun: number;
  /** Minimum gap between Quick Actions (Free: 1 per 10s, Paid: 10 per second). */
  paceMs: number;
  dailyBrowserMs: number;
  maxAttempts: number;
  capture: CaptureConfig;
}

function tuning(env: Env): Tuning {
  const paid = (env.PLAN ?? 'free').toLowerCase() === 'paid';
  return {
    storyDepth: paid ? 100 : 60,
    // Free: 50 external subrequests per invocation, minus topstories.json and
    // headroom. Paid: 10,000, so the real limit is wall clock.
    hnFetchBudget: paid ? 120 : 40,
    shotsPerRun: paid ? 12 : 4,
    paceMs: paid ? 150 : 10_500,
    dailyBrowserMs: Number.parseInt(
      env.DAILY_BROWSER_MS ?? (paid ? '2400000' : '540000'),
      10
    ),
    maxAttempts: Number.parseInt(env.MAX_ATTEMPTS ?? '3', 10),
    capture: DEFAULT_CAPTURE,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RunReport {
  scanned: number;
  newStories: number;
  captured: number;
  failed: number;
  tombstoned: number;
  skipped: number;
  browserMsUsed: number;
  browserMsRemaining: number;
}

/**
 * One tick.
 *
 * Designed so that the common case (nothing new on the front page) costs about
 * two D1 queries and one cached fetch. That is what makes a 1-minute cron
 * affordable, and a 1-minute cron is what makes this near-realtime: a new story
 * is captured within roughly 60-90s of hitting the front page.
 */
export async function runOnce(env: Env): Promise<RunReport> {
  const cfg = tuning(env);
  const day = utcDay();
  const report: RunReport = {
    scanned: 0,
    newStories: 0,
    captured: 0,
    failed: 0,
    tombstoned: 0,
    skipped: 0,
    browserMsUsed: 0,
    browserMsRemaining: 0,
  };

  // 1. Front page. One external subrequest, edge-cached for 30s.
  const ids = (await getTopStoryIds()).slice(0, cfg.storyDepth);
  report.scanned = ids.length;

  // 2. Which stories are new to us? Only those cost an HN item fetch.
  const known = await getKnownStories(env.DB, ids);
  const unknownIds = ids.filter((id) => !known.has(id)).slice(0, cfg.hnFetchBudget);

  const fresh = unknownIds.length > 0 ? await getStories(unknownIds) : [];
  report.newStories = fresh.length;

  // 3. Resolve each new story to a URL key. Dedupe happens HERE: the key is a
  //    hash of the normalized URL, so a repost of an article we already have
  //    resolves to an existing key and never gets rendered again.
  const inserts: { storyId: number; urlKey: string | null; payload: unknown }[] = [];
  const urlByKey = new Map<string, string>();

  for (const story of fresh) {
    const normalized = story.url ? normalizeUrl(story.url) : null;
    const key = normalized ? await urlKey(normalized) : null;
    if (normalized && key) urlByKey.set(key, normalized);
    inserts.push({
      storyId: story.id,
      urlKey: key,
      payload: toFrontendStory(story),
    });
  }
  await putStories(env.DB, inserts);

  // Also consider keys we already knew about but may not have captured yet
  // (a previous run could have run out of budget mid-way).
  for (const row of known.values()) {
    if (row.url_key && !urlByKey.has(row.url_key)) {
      try {
        const parsed = JSON.parse(row.payload) as FrontendStory;
        const normalized = normalizeUrl(parsed.url);
        if (normalized) urlByKey.set(row.url_key, normalized);
      } catch {
        /* malformed payload, skip */
      }
    }
  }

  // 4. Delta: keys with no row, or a retry whose backoff has elapsed.
  //    'ok' and 'dead' rows are never revisited.
  const allKeys = [...urlByKey.keys()];
  const shots = await getShots(env.DB, allKeys);
  const now = Math.floor(Date.now() / 1000);

  const todo: { key: string; url: string; attempts: number }[] = [];
  for (const key of allKeys) {
    const row = shots.get(key);
    if (!row) {
      todo.push({ key, url: urlByKey.get(key)!, attempts: 0 });
    } else if (row.status === 'retry' && row.next_retry_at <= now) {
      todo.push({ key, url: row.url, attempts: row.attempts });
    } else {
      report.skipped++;
    }
  }

  // 5. Spend guard. Stop before the plan's browser-time allowance, not after.
  const spent = await getBudget(env.DB, day);
  let remaining = cfg.dailyBrowserMs - spent.browserMs;
  report.browserMsRemaining = Math.max(0, remaining);

  const batch = todo.slice(0, cfg.shotsPerRun);
  let spentThisRun = 0;
  let capturedThisRun = 0;

  for (let i = 0; i < batch.length; i++) {
    if (remaining <= cfg.capture.timeoutMs) {
      console.warn(`Daily browser budget exhausted for ${day}, stopping early`);
      break;
    }
    // Respect the Quick Actions rate limit (1 per 10s on Free).
    if (i > 0) await sleep(cfg.paceMs);

    const item = batch[i];
    // Escalate to the expensive session tier only on the last attempt, so a
    // transient failure never costs two renders.
    const lastChance = item.attempts >= cfg.maxAttempts - 1;

    try {
      const result = await capture(env.BROWSER, item.url, cfg.capture, lastChance);
      await env.SCREENSHOTS.put(r2KeyFor(item.key), result.body, {
        httpMetadata: {
          contentType: 'image/webp',
          cacheControl: 'public, max-age=2592000, immutable',
        },
      });
      await markOk(env.DB, item.key, item.url, result.body.byteLength);

      remaining -= result.browserMs;
      spentThisRun += result.browserMs;
      capturedThisRun++;
      report.captured++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = await markFailed(
        env.DB,
        item.key,
        item.url,
        message,
        cfg.maxAttempts
      );
      // Charge a conservative estimate so failures cannot silently blow the cap.
      remaining -= cfg.capture.timeoutMs;
      spentThisRun += cfg.capture.timeoutMs;
      report.failed++;
      if (status === 'dead') report.tombstoned++;
      console.error(`capture failed ${item.url}: ${message}`);
    }
  }

  if (spentThisRun > 0) {
    await addBudget(env.DB, day, spentThisRun, capturedThisRun);
  }
  report.browserMsUsed = spentThisRun;
  report.browserMsRemaining = Math.max(0, remaining);

  // 6. Republish stories.json only when something actually changed.
  if (report.newStories > 0 || report.captured > 0) {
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
  const rows = await recentStories(env.DB, Math.max(depth * 3, 200));
  const byId = new Map(rows.map((r) => [r.story_id, r]));

  const keys = [...new Set(rows.map((r) => r.url_key).filter((k): k is string => !!k))];
  const shots = await getShots(env.DB, keys);

  const out: FrontendStory[] = [];
  for (const id of orderedIds) {
    const row = byId.get(id);
    if (!row) continue;
    try {
      const story = JSON.parse(row.payload) as FrontendStory;
      const captured = row.url_key && shots.get(row.url_key)?.status === 'ok';
      out.push(refreshTimeAgo({ ...story, shot: captured ? r2KeyFor(row.url_key!) : null }));
    } catch {
      /* malformed payload, skip */
    }
  }

  await env.SCREENSHOTS.put('stories.json', JSON.stringify(out), {
    httpMetadata: {
      contentType: 'application/json',
      // Short TTL: this is the near-realtime surface.
      cacheControl: 'public, max-age=60',
    },
  });
}

export default {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    // Awaited, not fired through ctx.waitUntil(). waitUntil() lets the cron
    // report success even when the job threw, which hides failures.
    const report = await runOnce(env);
    console.log(`cron ${JSON.stringify(report)}`);
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/trigger' && request.method === 'POST') {
      const report = await runOnce(env);
      return Response.json(report);
    }

    if (url.pathname === '/status') {
      const day = utcDay();
      const spent = await getBudget(env.DB, day);
      const cfg = tuning(env);
      return Response.json({
        day,
        plan: env.PLAN ?? 'free',
        browserMsUsed: spent.browserMs,
        browserMsLimit: cfg.dailyBrowserMs,
        shotsToday: spent.shots,
      });
    }

    if (url.pathname === '/health') return new Response('OK');

    return new Response(
      'BetterHacker Screenshot Worker\n\n' +
        'POST /trigger - run one tick now\n' +
        'GET  /status  - today\'s browser-time budget\n' +
        'GET  /health  - health check\n',
      { headers: { 'Content-Type': 'text/plain' } }
    );
  },
} satisfies ExportedHandler<Env>;
