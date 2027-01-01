import {
  getFeedStoryIds,
  getStories,
  refreshTimeAgo,
  toFrontendStory,
  type FrontendStory,
  type HNFeedType,
} from './hn-api';
import { captureUrl, normalizeUrl, r2KeyFor, r2ObjectKey, urlKey } from '../../shared/url-key';
import { CAPTURE_RESERVATION_MS, CaptureError, DEFAULT_CAPTURE, capture, type BrowserRunBinding } from './screenshot';
import {
  reserveBudget,
  settleBudget,
  claimJobs,
  countAgentShotsSince,
  enqueuePriority,
  getBudget,
  getKnownStories,
  getTelemetrySummary,
  lastAgentSeen,
  markFailed,
  markOk,
  nowSec,
  prioritizeTop,
  pruneExpiredShots,
  pruneStories,
  pruneAgents,
  putStories,
  queueStats,
  reclaimExpiredLeases,
  recordRumBatch,
  staleJobs,
  touchAgent,
  utcDay,
  type RumBucketUpdate,
  type RumSource,
  type RumViewport,
  type StoryRow,
} from './store';
import type { StoryHint } from '../../shared/fallback-card';

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  BROWSER: BrowserRunBinding;
  SCREENSHOTS: R2Bucket;
  DB: D1Database;
  RL_REQUEST?: RateLimitBinding;
  RL_VIEWS?: RateLimitBinding;
  RL_READ?: RateLimitBinding;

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
    // Ranking is one request. Hydrate missing items over successive ticks.
    storyDepth: 500,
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
    agentAliveSec: Number.parseInt(env.AGENT_ALIVE_SEC ?? '180', 10),
    backstopDelaySec: Number.parseInt(env.BACKSTOP_DELAY_SEC ?? '30', 10),
    backstopStuckSec: Number.parseInt(env.BACKSTOP_STUCK_SEC ?? '300', 10),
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

const SECONDARY_FEEDS = ['new', 'best', 'ask', 'show', 'jobs'] as const;
const SECONDARY_FEED_DEPTH = 90;
const CRON_INTERVAL_SEC = 180;
const REFRESH_PER_TICK = 18;
const FRONT_PAGE_RESERVE = 6;
const FRONT_PAGE_REFRESH_SEC = 600;
const SECONDARY_REFRESH_RESERVE = 4;
const TOP_REFRESH_MIN_AGE_SEC = 1800;
const SECONDARY_REFRESH_MIN_AGE_SEC = 7200;
const AGENT_RETENTION_SEC = 7 * 86_400;
const SHOT_TTL_SEC = 7 * 86_400;
const URL_KEY_RE = /^[0-9a-f]{20}$/;
const MAX_SHOT_BYTES = 5 * 1024 * 1024;
const FEED_HTTP_METADATA = {
  contentType: 'application/json',
  cacheControl: 'public, max-age=60',
};
const SHOT_HTTP_METADATA = {
  contentType: 'image/webp',
  cacheControl: 'public, max-age=300, s-maxage=3600',
};
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};
const ALLOWED_ORIGINS = new Set([
  'https://labs.anaskhan.me',
  'https://anaskhan.me',
  'https://www.anaskhan.me',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

async function clientKey(request: Request, scope: string): Promise<string> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${scope}:${ip}`)
  );
  return [...new Uint8Array(digest).slice(0, 12)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function readCapped(request: Request, maxBytes: number): Promise<string | null> {
  const cl = request.headers.get('Content-Length');
  if (cl !== null && (!/^\d+$/.test(cl) || Number(cl) > maxBytes)) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 0) return '';
  if (chunks.length === 1) return new TextDecoder().decode(chunks[0]);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}
const BOT_UA_RE = /bot|crawl|spider|headless|preview|curl|wget|python|lighthouse|uptime/i;

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') ?? '';
  if (!ALLOWED_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function storyHintFromJob(url: string, storyPayload?: string | null): StoryHint | undefined {
  if (!storyPayload) return undefined;
  try {
    const parsed = JSON.parse(storyPayload) as Partial<FrontendStory>;
    return {
      url,
      domain: parsed.domain,
      title: parsed.title,
      points: parsed.points,
      user: parsed.user,
      comments: parsed.comments_count,
    };
  } catch {
    return undefined;
  }
}

function isWebP(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const b = new Uint8Array(buf, 0, 12);
  return (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50   // WEBP
  );
}

function utcDayStartSec(now = new Date()): number {
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000);
}

/* -------------------------------------------------------------------------- */
/* Cron tick                                                                   */
/* -------------------------------------------------------------------------- */

export interface RunReport {
  secondaryFeed: HNFeedType;
  scanned: number;
  newStories: number;
  refreshed: number;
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

async function readTopSnapshot(bucket: R2Bucket, frontOnly: boolean) {
  const key = r2ObjectKey('stories.json');
  if (!frontOnly) return { etag: (await bucket.head(key))?.etag, cached: null };
  const object = await bucket.get(key);
  const cached = object ? await object.json<FrontendStory[]>().catch(() => null) : null;
  return { etag: object?.etag, cached };
}

/** Full sweep every three minutes. In between, refresh only the front page. */
export async function runOnce(env: Env, scheduledTimeMs?: number): Promise<RunReport> {
  const cfg = tuning(env);
  const day = utcDay();
  const tickSec = Math.floor((scheduledTimeMs ?? Date.now()) / 1000);
  const frontOnly = scheduledTimeMs !== undefined && tickSec % CRON_INTERVAL_SEC >= 60;
  const shouldPrune = Math.floor(tickSec / 60) % 60 < Math.floor(CRON_INTERVAL_SEC / 60);
  const secondaryFeed =
    SECONDARY_FEEDS[Math.floor(tickSec / CRON_INTERVAL_SEC) % SECONDARY_FEEDS.length];
  const report: RunReport = {
    secondaryFeed,
    scanned: 0,
    newStories: 0,
    refreshed: 0,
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

  if (!frontOnly) report.reclaimed = await reclaimExpiredLeases(env.DB);

  const [topIds, secondaryIds, previous] = await Promise.all([
    getFeedStoryIds('top', cfg.storyDepth),
    frontOnly ? [] : getFeedStoryIds(secondaryFeed, SECONDARY_FEED_DEPTH).catch(() => {
      console.warn(`Could not refresh ${secondaryFeed}; keeping its last snapshot`);
      return [];
    }),
    readTopSnapshot(env.SCREENSHOTS, frontOnly),
  ]);
  const frontPage = topIds.slice(0, 30);
  const ids = frontOnly ? frontPage : [...new Set([...topIds, ...secondaryIds])];
  report.scanned = ids.length;

  const known = await getKnownStories(env.DB, ids);
  // Don't let a cold or partially unavailable tail starve front-page updates.
  const frontDue = frontOnly ? [] : frontPage
    .filter(id => known.has(id) && tickSec - known.get(id)!.seen_at >= FRONT_PAGE_REFRESH_SEC)
    .sort((a, b) => known.get(a)!.seen_at - known.get(b)!.seen_at)
    .slice(0, FRONT_PAGE_RESERVE);
  const unknownIds = ids.filter((id) => !known.has(id)).slice(0, cfg.hnFetchBudget - frontDue.length);
  const refreshLimit = frontOnly ? 0 : Math.min(
    cfg.hnFetchBudget - unknownIds.length - frontDue.length,
    REFRESH_PER_TICK - frontDue.length
  );

  let refreshIds: number[] = [];
  const knownIds = ids.filter((id) => known.has(id));
  if (refreshLimit > 0 && knownIds.length > 0) {
    const now = nowSec();
    const topIdSet = new Set(topIds);
    const rank = new Map(ids.map((id, i) => [id, i]));
    const byOldest = (a: number, b: number) => {
      const diff = (known.get(a)?.seen_at ?? 0) - (known.get(b)?.seen_at ?? 0);
      return diff !== 0 ? diff : (rank.get(a) ?? 0) - (rank.get(b) ?? 0);
    };
    // Prioritize top stories so long-lived secondary tabs cannot starve front-page
    // scores, while reserving a small slice for secondary feeds when eligible.
    const topEligible = knownIds
      .filter((id) => topIdSet.has(id) && !frontDue.includes(id) && now - (known.get(id)?.seen_at ?? 0) >= TOP_REFRESH_MIN_AGE_SEC)
      .sort(byOldest);
    const secondaryEligible = knownIds
      .filter(
        (id) => !topIdSet.has(id) && now - (known.get(id)?.seen_at ?? 0) >= SECONDARY_REFRESH_MIN_AGE_SEC
      )
      .sort(byOldest);
    const secondaryQuota = Math.min(secondaryEligible.length, SECONDARY_REFRESH_RESERVE);
    const topTake = topEligible.slice(0, Math.max(0, refreshLimit - secondaryQuota));
    const secondaryTake = secondaryEligible.slice(0, Math.max(0, refreshLimit - topTake.length));
    refreshIds = [...topTake, ...secondaryTake];
  }

  const fetchIds = [...unknownIds, ...frontDue, ...refreshIds];
  const fetched = fetchIds.length > 0 ? await getStories(fetchIds) : [];

  const inserts: { storyId: number; urlKey: string | null; payload: unknown; urlKeyUnchanged?: boolean }[] = [];
  const pending = new Map<string, string>();

  for (const story of fetched) {
    const normalized = story.url ? normalizeUrl(story.url) : null;
    const key = normalized ? await urlKey(normalized) : null;
    const next = toFrontendStory(story);
    const prevRow = known.get(story.id);

    if (!prevRow) report.newStories++;
    else report.refreshed++;
    if (key && story.url && (key !== prevRow?.url_key || !prevRow?.status)) {
      pending.set(key, captureUrl(story.url)!);
    }
    inserts.push({
      storyId: story.id,
      urlKey: key,
      payload: next,
      urlKeyUnchanged: prevRow !== undefined && prevRow.url_key === key,
    });
  }
  const changedIds = new Set<number>();
  const recover = new Set<string>();
  for (const item of inserts) {
    const row = known.get(item.storyId);
    if (row && item.urlKeyUnchanged) row.payload = JSON.stringify(item.payload);
    else changedIds.add(item.storyId);
  }
  for (const id of frontOnly ? frontPage : topIds) {
    const row = known.get(id);
    if (!row?.url_key || changedIds.has(id)) continue;
    const retry = row.status === 'dead' && row.attempts === cfg.maxAttempts && (row.next_retry_at ?? 0) <= tickSec;
    if (row.status && !retry) continue;
    try {
      const url = JSON.parse(row.payload)?.url;
      const target = typeof url === 'string' ? captureUrl(url) : null;
      if (!target) continue;
      if (retry && !recover.has(row.url_key)) {
        pending.set(row.url_key, target);
        recover.add(row.url_key);
      } else if (!pending.has(row.url_key)) pending.set(row.url_key, target);
      changedIds.add(id);
    } catch { /* Skip malformed cached stories until the next metadata refresh. */ }
  }
  report.enqueued = await putStories(env.DB, inserts, pending, cfg.maxAttempts, recover);
  for (const [id, row] of await getKnownStories(env.DB, [...changedIds])) known.set(id, row);
  await prioritizeTop(env.DB, frontOnly ? frontPage : topIds, known, frontOnly);
  if (frontOnly) {
    // Never replace a missing or corrupt snapshot with a 30-story fragment.
    // The next full sweep will restore it without an extra 500-story read.
    const { cached } = previous;
    if (!Array.isArray(cached) || !cached.length || !cached.every(s => Number.isInteger(s?.id))) return report;
    const available = new Set([...known.keys(), ...cached.map(s => s.id)]);
    const ordered = topIds.filter(id => available.has(id));
    // A new tail entry has no metadata until the full sweep. Keep the displaced story meanwhile.
    if (ordered.length < cached.length) {
      const included = new Set(ordered);
      for (const story of cached) {
        if (ordered.length >= cached.length) break;
        if (!included.has(story.id)) ordered.push(story.id);
      }
    }
    await publishFeed(env, 'top', ordered, known, previous.etag, cached);
    return report;
  }

  // Publish before slow fallback captures can overlap the next front-page tick.
  // Like agent uploads, fallback results appear on the next scheduled pass.
  await publishFeed(env, 'top', topIds, known, previous.etag);
  await publishFeed(env, secondaryFeed, secondaryIds, known);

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
  // Allow six preflight hops and one capture per job after the two HN rankings.
  const backstopLimit = (env.PLAN ?? 'free').toLowerCase() === 'paid' ? cfg.backstopPerRun
    : Math.min(cfg.backstopPerRun, Math.floor((50 - 2 - fetchIds.length) / 7));
  if (remaining >= CAPTURE_RESERVATION_MS && backstopLimit > 0) {
    const stale = await staleJobs(env.DB, waitSec, backstopLimit);
    let attempted = 0;
    for (const job of stale) {
      if (remaining < CAPTURE_RESERVATION_MS) break;

      const now = nowSec();
      const claimed = await env.DB.prepare(
        `UPDATE shots
            SET status = 'claimed', lease_until = ?, claimed_by = 'backstop'
          WHERE url_key = ?
            AND status IN ('pending', 'retry')
            AND next_retry_at <= ? RETURNING attempts, url`
      )
        .bind(now + LEASE_SEC, job.urlKey, now)
        .first<{ attempts: number; url: string }>();
      if (!claimed) continue;

      if (attempted > 0) await sleep(cfg.paceMs);
      attempted++;

      if (!await reserveBudget(env.DB, day, CAPTURE_RESERVATION_MS, cfg.dailyBrowserMs)) {
        await env.DB.prepare(`UPDATE shots SET status = 'pending', claimed_by = NULL, lease_until = 0
          WHERE url_key = ? AND status = 'claimed' AND claimed_by = 'backstop'`).bind(job.urlKey).run();
        break;
      }
      let billed = CAPTURE_RESERVATION_MS;
      let captured = false;
      try {
        const hint = storyHintFromJob(claimed.url, job.storyPayload);
        const result = await capture(env.BROWSER, claimed.url, DEFAULT_CAPTURE, claimed.attempts > cfg.maxAttempts, hint);
        billed = result.browserMs;
        await env.SCREENSHOTS.put(r2ObjectKey(r2KeyFor(job.urlKey)), result.body, {
          httpMetadata: SHOT_HTTP_METADATA,
        });
        await markOk(env.DB, job.urlKey, result.body.byteLength, 'backstop', claimed.url);
        captured = true;
        report.backstopped++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof CaptureError) {
          billed = err.browserMs;
          if (err.throttled) {
            await env.DB.prepare(`UPDATE shots SET status = 'retry', next_retry_at = ?,
              claimed_by = NULL, lease_until = 0 WHERE url_key = ? AND claimed_by = 'backstop'`)
              .bind(nowSec() + 60, job.urlKey).run();
            break;
          }
        }
        const status = await markFailed(env.DB, job.urlKey, message, cfg.maxAttempts);
        if (status === 'dead') report.tombstoned++;
        report.failed++;
        console.error(`backstop failed ${job.url}: ${message}`);
      } finally {
        await settleBudget(env.DB, day, billed - CAPTURE_RESERVATION_MS, captured);
        remaining -= billed;
        spentThisRun += billed;
      }
    }
  }

  report.browserMsUsed = spentThisRun;
  report.browserMsRemaining = Math.max(0, remaining);

  if (shouldPrune) {
    await Promise.all([
      pruneStories(env.DB, 1500),
      pruneAgents(env.DB, AGENT_RETENTION_SEC),
    ]);
    const expiredKeys = await pruneExpiredShots(env.DB, SHOT_TTL_SEC, 200);
    if (expiredKeys.length > 0) {
      await env.SCREENSHOTS.delete(expiredKeys.map((key) => r2ObjectKey(r2KeyFor(key))));
    }
  }

  return report;
}

/**
 * Rebuild a feed's JSON in HN order, annotating each story with the R2 key of
 * its screenshot so the frontend never has to derive keys itself.
 * For 'top', publishes both stories.json and feeds/top.json.
 */
async function publishFeed(
  env: Env,
  feed: HNFeedType,
  orderedIds: number[],
  snapshot?: Map<number, StoryRow>,
  previousEtag?: string,
  cached?: FrontendStory[]
): Promise<number> {
  const bucket = env.SCREENSHOTS;
  const primary = r2ObjectKey('stories.json');
  if (feed === 'top' && !snapshot) previousEtag = (await bucket.head(primary))?.etag;
  const byId = snapshot ?? await getKnownStories(env.DB, orderedIds);
  // The one-minute pass refreshes the first 30. Keep the published tail
  // instead of fetching another 470 stories and screenshots from D1.
  const existing = new Map(cached?.map(story => [story.id, story]));

  const out: FrontendStory[] = [];
  for (const id of orderedIds) {
    const row = byId.get(id);
    if (!row) {
      const story = existing.get(id);
      if (story) out.push(story);
      continue;
    }
    try {
      const story = JSON.parse(row.payload) as FrontendStory;
      const done = row.url_key && row.status === 'ok';
      const version = row.captured_at ? `?v=${row.captured_at}` : '';
      out.push(
        refreshTimeAgo({
          ...story,
          shot: done ? `${r2KeyFor(row.url_key!)}${version}` : null,
          ...(done && row.source ? { shot_source: row.source } : {}),
        })
      );
    } catch {
      /* malformed payload, skip */
    }
  }

  if (out.length === 0) return 0;
  if (cached && cached.length === out.length && out.every((story, i) =>
    story.id === cached[i].id && story.shot === cached[i].shot)) return out.length;
  const body = JSON.stringify(out);
  if (feed === 'top') {
    const mirror = r2ObjectKey('feeds/top.json');
    const options = {
      httpMetadata: FEED_HTTP_METADATA,
      onlyIf: previousEtag ? { etagMatches: previousEtag } : new Headers({ 'If-None-Match': '*' }),
    };
    if (!await bucket.put(primary, body, options)) {
      console.warn('Skipped overlapping Top feed publication');
      return 0;
    }
    // Both objects normally have the same ETag. On a race or missed write,
    // repair the mirror from the current primary, never from a stale body.
    if (!await bucket.put(mirror, body, options)) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const alias = await bucket.head(mirror);
        const current = await bucket.get(primary);
        if (!current || current.etag === alias?.etag) break;
        const repaired = await bucket.put(mirror, current.body, {
          httpMetadata: FEED_HTTP_METADATA,
          onlyIf: alias ? { etagMatches: alias.etag } : new Headers({ 'If-None-Match': '*' }),
        });
        if (repaired) break;
      }
    }
  } else {
    await env.SCREENSHOTS.put(r2ObjectKey(`feeds/${feed}.json`), body, {
      httpMetadata: FEED_HTTP_METADATA,
    });
  }
  return out.length;
}

/**
 * Publish after agent completions so a fresh capture appears on
 * the site within one poll cycle.
 */
async function republish(env: Env): Promise<void> {
  const cfg = tuning(env);
  const ids = await getFeedStoryIds('top', cfg.storyDepth);
  await publishFeed(env, 'top', ids);
}

/* -------------------------------------------------------------------------- */
/* HTTP                                                                        */
/* -------------------------------------------------------------------------- */

const LEASE_SEC = 120;
const MAX_CLAIM = 12;

const LEGACY_WORKERS_HOST = 'betterhacker-screenshot-worker.anaskhaaan-28.workers.dev';

export default {
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    // Awaited rather than passed to ctx.waitUntil(): waitUntil lets the cron
    // report success even when the job threw.
    const report = await runOnce(env, controller.scheduledTime);
    if (Math.floor(controller.scheduledTime / 1000) % CRON_INTERVAL_SEC >= 60) {
      console.log(`front page: ${report.scanned} scanned, ${report.newStories} new`);
    } else {
      console.log(`cron ${JSON.stringify(report)}`);
    }
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      let normalizedPathname = url.pathname.replace(/\/{2,}/g, '/');

      if (url.hostname === LEGACY_WORKERS_HOST) {
        const alreadyPrefixed =
          normalizedPathname === '/betterhacker' || normalizedPathname.startsWith('/betterhacker/');
        const targetPath = alreadyPrefixed
          ? normalizedPathname
          : `/betterhacker${normalizedPathname === '/' ? '/' : normalizedPathname}`;
        const method = request.method.toUpperCase();
        // 301-redirect unauthenticated GET/HEAD requests to the canonical custom domain.
        // Serve OPTIONS (CORS preflight), POSTs, and authenticated calls in-process so
        // old cached tabs and legacy agents do not drop bodies or Authorization headers.
        if ((method === 'GET' || method === 'HEAD') && !request.headers.has('authorization')) {
          return Response.redirect(`https://api.anaskhan.me${targetPath}${url.search}`, 301);
        }
        normalizedPathname = targetPath;
      }

      if (normalizedPathname !== '/betterhacker' && !normalizedPathname.startsWith('/betterhacker/')) {
        return new Response('not found', { status: 404, headers: SEC_HEADERS });
      }
      const path = normalizedPathname.replace(/^\/betterhacker(?=\/|$)/, '') || '/';

      /* ---- retired view counter (analytics handled by Microsoft Clarity) ---- */

      if (path === '/views') {
        const cors = corsHeaders(request);
        if (request.method === 'OPTIONS' || request.method === 'POST') {
          return new Response(null, { status: 204, headers: { ...cors, ...SEC_HEADERS } });
        }
        if (request.method === 'GET') {
          return new Response(null, {
            status: 410,
            headers: {
              ...cors,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'public, max-age=3600, s-maxage=3600',
            },
          });
        }
        return new Response('method not allowed', { status: 405, headers: { ...cors, ...SEC_HEADERS } });
      }

      if (path === '/telemetry') {
        const cors = corsHeaders(request);
        if (request.method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: cors });
        }
        if (request.method === 'POST') {
          const origin = request.headers.get('Origin') ?? '';
          const ua = (request.headers.get('User-Agent') ?? '').trim();
          const secFetchSite = request.headers.get('Sec-Fetch-Site');
          const cfBot =
            (request as Request & { cf?: { botManagement?: { verifiedBot?: boolean }; verifiedBotCategory?: string } }).cf
              ?.botManagement?.verifiedBot ||
            Boolean(
              (request as Request & { cf?: { verifiedBotCategory?: string } }).cf?.verifiedBotCategory
            );
          if (
            !ALLOWED_ORIGINS.has(origin) ||
            !secFetchSite ||
            !ua ||
            cfBot ||
            request.headers.has('signature-agent') ||
            BOT_UA_RE.test(ua)
          ) {
            return new Response(null, { status: 204, headers: { ...cors, ...SEC_HEADERS } });
          }
          if (env.RL_VIEWS) {
            const { success } = await env.RL_VIEWS.limit({ key: await clientKey(request, 'rum') });
            if (!success) {
              return new Response(null, { status: 204, headers: { ...cors, ...SEC_HEADERS } });
            }
          }
          const text = await readCapped(request, 1024);
          if (text !== null) {
            try {
              const parsed = JSON.parse(text) as {
                v?: unknown;
                s?: unknown;
                b?: unknown;
              };
              const validViewports = new Set<RumViewport>(['mobile', 'tablet', 'desktop']);
              const validSources = new Set<RumSource>(['agent', 'backstop', 'derived']);
              const viewport =
                typeof parsed.v === 'string' && validViewports.has(parsed.v as RumViewport)
                  ? (parsed.v as RumViewport)
                  : null;
              const isNewSession = parsed.s === 1 ? 1 : 0;
              const buckets =
                parsed.b && typeof parsed.b === 'object'
                  ? (parsed.b as Record<string, unknown>)
                  : null;
              if (viewport && buckets) {
                const clamp = (val: unknown, max: number) =>
                  typeof val === 'number' && Number.isFinite(val) && val > 0
                    ? Math.min(max, Math.floor(val))
                    : 0;
                const updates: RumBucketUpdate[] = [];
                let sessionAssigned = false;
                let totalBatchCount = 0;
                for (const [src, raw] of Object.entries(buckets)) {
                  if (!validSources.has(src as RumSource) || !Array.isArray(raw) || raw.length < 6) {
                    continue;
                  }
                  const b0 = clamp(raw[0], 40);
                  const b1 = clamp(raw[1], 40);
                  const b2 = clamp(raw[2], 40);
                  const b3 = clamp(raw[3], 40);
                  const err = clamp(raw[4], 40);
                  const loaded = b0 + b1 + b2 + b3;
                  const count = loaded + err;
                  if (count === 0 || totalBatchCount + count > 40) continue;
                  totalBatchCount += count;
                  const minMs = b1 * 32 + b2 * 150 + b3 * 400;
                  const maxMs = b0 * 31 + b1 * 149 + b2 * 399 + b3 * 10_000;
                  const rawSum = clamp(raw[5], maxMs);
                  const sumMs = loaded > 0 ? Math.max(minMs, Math.min(maxMs, rawSum)) : 0;
                  updates.push({
                    viewport,
                    source: src as RumSource,
                    sessions: !sessionAssigned ? isNewSession : 0,
                    b0,
                    b1,
                    b2,
                    b3,
                    err,
                    sumMs,
                  });
                  sessionAssigned = true;
                }
                if (updates.length > 0) {
                  ctx.waitUntil(
                    recordRumBatch(env.DB, utcDay(), updates).catch((e) =>
                      console.error(`rum_daily write failed: ${e instanceof Error ? e.message : String(e)}`)
                    )
                  );
                }
              }
            } catch {
              // Ignore malformed telemetry payloads quietly.
            }
          }
          return new Response(null, { status: 204, headers: { ...cors, ...SEC_HEADERS } });
        }
        if (request.method === 'GET') {
          if (!authorized(request, env)) {
            return new Response('unauthorized', { status: 401, headers: SEC_HEADERS });
          }
          const since = utcDay(new Date(Date.now() - 6 * 86_400_000));
          const { shotsBySource, rows } = await getTelemetrySummary(env.DB, since);
          let sessions = 0;
          let b0 = 0;
          let b1 = 0;
          let b2 = 0;
          let b3 = 0;
          let err = 0;
          let sumMs = 0;
          for (const r of rows) {
            sessions += r.sessions;
            b0 += r.b0;
            b1 += r.b1;
            b2 += r.b2;
            b3 += r.b3;
            err += r.err;
            sumMs += r.sum_ms;
          }
          const loaded = b0 + b1 + b2 + b3;
          const total = loaded + err;
          const percentileBucket = (p: number) => {
            if (loaded === 0) return null;
            const target = loaded * p;
            if (b0 >= target) return '<32ms (instant)';
            if (b0 + b1 >= target) return '32-150ms (fast)';
            if (b0 + b1 + b2 >= target) return '150-400ms (noticeable)';
            return '>=400ms (slow)';
          };
          return Response.json(
            {
              since,
              shotsBySource,
              summary: {
                sessions,
                totalEvents: total,
                loaded,
                errors: err,
                instantPct: loaded > 0 ? Number(((b0 / loaded) * 100).toFixed(1)) : null,
                smoothPct: loaded > 0 ? Number((((b0 + b1) / loaded) * 100).toFixed(1)) : null,
                errorPct: total > 0 ? Number(((err / total) * 100).toFixed(1)) : null,
                meanMs: loaded > 0 ? Math.round(sumMs / loaded) : null,
                p50: percentileBucket(0.5),
                p95: percentileBucket(0.95),
                p99: percentileBucket(0.99),
              },
              rows,
            },
            { headers: SEC_HEADERS }
          );
        }
        return new Response('method not allowed', { status: 405, headers: { ...cors, ...SEC_HEADERS } });
      }

      if (path === '/jobs/request') {
        const cors = corsHeaders(request);
        if (request.method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: cors });
        }
        if (request.method === 'POST') {
          const origin = request.headers.get('Origin') ?? '';
          const ua = (request.headers.get('User-Agent') ?? '').trim();
          const secFetchSite = request.headers.get('Sec-Fetch-Site');
          const cfBot =
            (request as Request & { cf?: { botManagement?: { verifiedBot?: boolean }; verifiedBotCategory?: string } }).cf
              ?.botManagement?.verifiedBot ||
            Boolean(
              (request as Request & { cf?: { verifiedBotCategory?: string } }).cf?.verifiedBotCategory
            );
          if (
            !ALLOWED_ORIGINS.has(origin) ||
            !secFetchSite ||
            !ua ||
            cfBot ||
            request.headers.has('signature-agent') ||
            BOT_UA_RE.test(ua)
          ) {
            return new Response(null, { status: 204, headers: { ...cors, ...SEC_HEADERS } });
          }
          if (env.RL_REQUEST) {
            const { success } = await env.RL_REQUEST.limit({
              key: await clientKey(request, 'req'),
            });
            if (!success) {
              return new Response(null, {
                status: 429,
                headers: { ...cors, ...SEC_HEADERS, 'Retry-After': '60' },
              });
            }
          }
          const text = await readCapped(request, 4096);
          if (text === null) {
            return new Response('payload too large', {
              status: 413,
              headers: { ...cors, ...SEC_HEADERS },
            });
          }
          try {
            const parsed = JSON.parse(text) as { url?: unknown };
            const rawUrl = typeof parsed.url === 'string' ? parsed.url : '';
            if (!rawUrl || rawUrl.length > 2048) {
              return Response.json(
                { ok: false },
                { status: 400, headers: { ...cors, ...SEC_HEADERS } }
              );
            }
            const normalized = normalizeUrl(rawUrl);
            if (!normalized) {
              return Response.json(
                { ok: false },
                { status: 400, headers: { ...cors, ...SEC_HEADERS } }
              );
            }
            const key = await urlKey(normalized);
            await enqueuePriority(env.DB, key, captureUrl(rawUrl)!);
            return new Response(null, { status: 202, headers: { ...cors, ...SEC_HEADERS } });
          } catch {
            return Response.json(
              { ok: false },
              { status: 400, headers: { ...cors, ...SEC_HEADERS } }
            );
          }
        }
        return new Response('method not allowed', { status: 405, headers: { ...cors, ...SEC_HEADERS } });
      }

      /* ---- agent job queue (authenticated) ---- */

      if (path.startsWith('/jobs/')) {
        if (!authorized(request, env)) {
          return new Response('unauthorized', { status: 401, headers: SEC_HEADERS });
        }

        if (path === '/jobs/claim' && request.method === 'POST') {
          const text = await readCapped(request, 8192);
          if (text === null) return new Response('payload too large', { status: 413, headers: SEC_HEADERS });
          const body = (text ? JSON.parse(text) : {}) as { agent?: unknown; max?: unknown };
          const agent = typeof body.agent === 'string' && body.agent ? body.agent.slice(0, 64) : 'unknown';
          const rawMax = typeof body.max === 'number' && Number.isInteger(body.max) ? body.max : 4;
          const max = Math.min(Math.max(1, rawMax), MAX_CLAIM);
          const cfg = tuning(env);
          const claimed = await claimJobs(env.DB, agent, max, LEASE_SEC, cfg.maxAttempts);
          const jobs = claimed.map(({ storyPayload, ...job }) => job.attempts > cfg.maxAttempts
            ? { ...job, cardOnly: true, hint: storyHintFromJob(job.url, storyPayload) } : job);
          // Stamped even on an empty queue: an idle poll keeps the backstop down,
          // while throttling D1 writes to half of AGENT_ALIVE_SEC.
          const heartbeatIntervalSec = Math.max(10, Math.min(60, Math.floor(cfg.agentAliveSec / 2)));
          await touchAgent(env.DB, agent, jobs.length, heartbeatIntervalSec);
          return Response.json({ jobs, leaseSeconds: LEASE_SEC }, { headers: SEC_HEADERS });
        }

        // Body is the raw image; going straight to R2 keeps Worker CPU near zero.
        if (path === '/jobs/complete' && request.method === 'POST') {
          const key = url.searchParams.get('key');
          if (!key || !URL_KEY_RE.test(key)) {
            return new Response('invalid key', { status: 400, headers: SEC_HEADERS });
          }
          const clHeader = request.headers.get('Content-Length');
          if (clHeader !== null && (!/^\d+$/.test(clHeader) || Number(clHeader) > MAX_SHOT_BYTES)) {
            return new Response('payload too large', { status: 413, headers: SEC_HEADERS });
          }
          const body = await request.arrayBuffer();
          if (body.byteLength === 0) return new Response('empty body', { status: 400, headers: SEC_HEADERS });
          if (body.byteLength > MAX_SHOT_BYTES) {
            return new Response('payload too large', { status: 413, headers: SEC_HEADERS });
          }
          if (!isWebP(body)) {
            return new Response('invalid webp', { status: 400, headers: SEC_HEADERS });
          }

          const rawUrl = url.searchParams.get('url');
          const normalizedUrl = rawUrl !== null ? normalizeUrl(rawUrl) : null;
          if (rawUrl !== null) {
            if (!normalizedUrl) {
              return new Response('invalid url', { status: 400, headers: SEC_HEADERS });
            }
            const expectedKey = await urlKey(normalizedUrl);
            if (expectedKey !== key) {
              return new Response('key does not match url', { status: 400, headers: SEC_HEADERS });
            }
          }
          const skipRepublish = url.searchParams.get('skipRepublish') === '1';

          await env.SCREENSHOTS.put(r2ObjectKey(r2KeyFor(key)), body, {
            httpMetadata: SHOT_HTTP_METADATA,
          });
          await markOk(env.DB, key, body.byteLength, 'agent', normalizedUrl ?? undefined);

          // Out of band so the agent is not blocked on it.
          if (!skipRepublish) {
            ctx.waitUntil(republish(env).catch(() => undefined));
          }
          return Response.json({ ok: true, bytes: body.byteLength }, { headers: SEC_HEADERS });
        }

        if (path === '/jobs/publish-feeds' && request.method === 'POST') {
          const text = await readCapped(request, 8192);
          if (text === null) return new Response('payload too large', { status: 413, headers: SEC_HEADERS });
          const body = (text ? JSON.parse(text) : {}) as { feed?: HNFeedType };
          const allowedFeeds: HNFeedType[] = ['top', 'new', 'best', 'ask', 'show', 'jobs'];
          const feed: HNFeedType =
            body.feed && allowedFeeds.includes(body.feed) ? body.feed : 'top';
          const cfg = tuning(env);
          const depth = feed === 'top' ? cfg.storyDepth : SECONDARY_FEED_DEPTH;
          const ids = await getFeedStoryIds(feed, depth);
          const count = await publishFeed(env, feed, ids);
          if (count === 0) {
            return Response.json({ ok: true, feed, count: 0, skipped: true }, { headers: SEC_HEADERS });
          }
          return Response.json({ ok: true, feed, count }, { headers: SEC_HEADERS });
        }

        if (path === '/jobs/fail' && request.method === 'POST') {
          const text = await readCapped(request, 8192);
          if (text === null) return new Response('payload too large', { status: 413, headers: SEC_HEADERS });
          const body = (text ? JSON.parse(text) : {}) as { key?: unknown; error?: unknown };
          if (typeof body.key !== 'string' || !URL_KEY_RE.test(body.key)) {
            return new Response('invalid key', { status: 400, headers: SEC_HEADERS });
          }
          const errMsg = typeof body.error === 'string' && body.error ? body.error : 'agent reported failure';
          const cfg = tuning(env);
          const status = await markFailed(env.DB, body.key, errMsg, cfg.maxAttempts);
          return Response.json({ ok: true, status }, { headers: SEC_HEADERS });
        }

        return new Response('not found', { status: 404, headers: SEC_HEADERS });
      }

      /* ---- public & admin ---- */

      if (path === '/trigger' && request.method === 'POST') {
        if (!authorized(request, env)) return new Response('unauthorized', { status: 401, headers: SEC_HEADERS });
        return Response.json(await runOnce(env), { headers: SEC_HEADERS });
      }

      if (path === '/status') {
        const day = utcDay();
        if (!authorized(request, env)) {
          if (env.RL_READ) {
            const { success } = await env.RL_READ.limit({ key: await clientKey(request, 'status') });
            if (!success) {
              return new Response(null, { status: 429, headers: { ...SEC_HEADERS, 'Retry-After': '60' } });
            }
          }
          return Response.json(
            { ok: true, day },
            {
              headers: {
                'Cache-Control': 'public, max-age=30, s-maxage=30',
                'X-Content-Type-Options': 'nosniff',
              },
            }
          );
        }
        const [spent, stats, presence, todayAgentShots] = await Promise.all([
          getBudget(env.DB, day),
          queueStats(env.DB),
          lastAgentSeen(env.DB),
          countAgentShotsSince(env.DB, utcDayStartSec()),
        ]);
        const cfg = tuning(env);
        const online = presence.ageSec !== null && presence.ageSec <= cfg.agentAliveSec;
        return Response.json(
          {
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
            agentShots: todayAgentShots,
          },
          { headers: SEC_HEADERS }
        );
      }

      if (path === '/health') return new Response('OK', { headers: SEC_HEADERS });

      return new Response('not found', { status: 404, headers: SEC_HEADERS });
    } catch (err) {
      console.error(`fetch error: ${err instanceof Error ? err.message : String(err)}`);
      return new Response('error', { status: 500, headers: SEC_HEADERS });
    }
  },
} satisfies ExportedHandler<Env>;

/** Exported for maintenance use. */
export { pruneStories, pruneAgents, nowSec };
