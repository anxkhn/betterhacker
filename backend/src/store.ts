/**
 * D1 access layer. Lookups are batched because D1 allows 100 bound parameters
 * per query and 50 queries per Worker invocation on the free plan.
 */

import { captureUrl } from './url-key.ts';

export type ShotStatus = 'pending' | 'claimed' | 'ok' | 'retry' | 'dead';

export interface StoryRow {
  story_id: number;
  url_key: string | null;
  payload: string;
  seen_at: number;
  status: ShotStatus | null;
  priority: number | null;
  captured_at: number | null;
  source: 'agent' | 'backstop' | null;
}

export interface Job {
  urlKey: string;
  url: string;
  attempts: number;
}

/** D1 caps bound parameters at 100 per query. */
const PARAM_CHUNK = 100;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* Stories                                                                     */
/* -------------------------------------------------------------------------- */

export async function getKnownStories(
  db: D1Database,
  ids: number[]
): Promise<Map<number, StoryRow>> {
  const found = new Map<number, StoryRow>();
  for (const part of chunk(ids, PARAM_CHUNK)) {
    const placeholders = part.map(() => '?').join(',');
    const { results } = await db
      .prepare(
        `SELECT s.story_id, s.url_key, s.payload, s.seen_at,
                q.status, q.priority, q.captured_at, q.source
           FROM stories s LEFT JOIN shots q ON q.url_key = s.url_key
          WHERE s.story_id IN (${placeholders})`
      )
      .bind(...part)
      .all<StoryRow>();
    for (const row of results ?? []) found.set(row.story_id, row);
  }
  return found;
}

export async function putStories(
  db: D1Database,
  rows: { storyId: number; urlKey: string | null; payload: unknown; urlKeyUnchanged?: boolean }[]
): Promise<void> {
  if (rows.length === 0) return;
  const now = nowSec();
  // Omitting url_key from UPDATE avoids rewriting idx_stories_url in SQLite,
  // cutting each unchanged-key refresh from 2 rows_written to 1.
  const updateSameKeyStmt = db.prepare(
    `UPDATE stories SET payload = ?, seen_at = ? WHERE story_id = ?`
  );
  const upsertStmt = db.prepare(
    `INSERT INTO stories (story_id, url_key, payload, seen_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(story_id) DO UPDATE SET
       url_key = excluded.url_key,
       payload = excluded.payload,
       seen_at = excluded.seen_at`
  );
  await db.batch(
    rows.map((r) =>
      r.urlKeyUnchanged
        ? updateSameKeyStmt.bind(JSON.stringify(r.payload), now, r.storyId)
        : upsertStmt.bind(r.storyId, r.urlKey, JSON.stringify(r.payload), now)
    )
  );
}

/** Keep the table bounded so stories lookups stay cheap. */
export async function pruneStories(db: D1Database, keep: number): Promise<number> {
  const res = await db
    .prepare(
      `DELETE FROM stories WHERE story_id NOT IN (
         SELECT story_id FROM stories ORDER BY seen_at DESC LIMIT ?
       )`
    )
    .bind(keep)
    .run();
  return res.meta?.changes ?? 0;
}

/* -------------------------------------------------------------------------- */
/* Queue                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Never reset an 'ok' row or retry the same dead URL. The www and slash variants
 * share a key, so a dead variant must not block a story with another address.
 */
export async function enqueue(
  db: D1Database,
  items: { urlKey: string; url: string }[]
): Promise<void> {
  if (items.length === 0) return;
  const now = nowSec();
  const stmt = db.prepare(
    `INSERT INTO shots (url_key, url, status, enqueued_at, next_retry_at)
     VALUES (?, ?, 'pending', ?, 0)
     ON CONFLICT(url_key) DO UPDATE SET
       url = excluded.url, status = 'pending', attempts = 0,
       enqueued_at = excluded.enqueued_at, next_retry_at = 0
     WHERE shots.status = 'dead' AND shots.url != excluded.url`
  );
  await db.batch(items.map((i) => stmt.bind(i.urlKey, i.url, now)));
}

/** Derive tiers from the feed lookup. Only touch the queue for actual rank changes. */
export async function prioritizeTop(
  db: D1Database, ids: number[], stories: Map<number, StoryRow>, frontOnly = false
): Promise<void> {
  if (!ids.length) return;
  const ranked = new Set<string>();
  const changes = new Map<string, number>();
  for (const [i, id] of ids.entries()) {
    const row = stories.get(id);
    if (!row?.url_key || ranked.has(row.url_key)) continue;
    ranked.add(row.url_key); // First appearance wins for reposts.
    const tier = i < 30 ? 3 : i < 200 ? 2 : 1;
    if ((row.status === 'pending' || row.status === 'retry') && row.priority !== tier) {
      changes.set(row.url_key, tier);
    }
  }
  if (!frontOnly) {
    // idx_shots_priority restricts this to previously promoted, waiting jobs.
    const { results } = await db.prepare(
      `SELECT url_key FROM shots WHERE status IN ('pending', 'retry') AND priority > 0`
    ).all<{ url_key: string }>();
    for (const { url_key } of results) if (!ranked.has(url_key)) changes.set(url_key, 0);
  }
  if (!changes.size) return;
  await db.prepare(
    `UPDATE shots SET priority = delta.value FROM json_each(?) AS delta
      WHERE shots.url_key = delta.key AND status IN ('pending', 'retry') AND priority != delta.value`
  ).bind(JSON.stringify(Object.fromEntries(changes))).run();
}

/**
 * Atomically lease a batch of jobs. D1 is single-threaded per database, so this
 * cannot interleave with another claim.
 */
export async function claimJobs(
  db: D1Database,
  agentId: string,
  max: number,
  leaseSec: number
): Promise<Job[]> {
  const now = nowSec();
  const { results } = await db
    .prepare(
      `UPDATE shots
         SET status = 'claimed', lease_until = ?, claimed_by = ?
       WHERE url_key IN (
         SELECT url_key FROM shots
          WHERE status IN ('pending', 'retry')
            AND next_retry_at <= ?
          ORDER BY priority DESC, enqueued_at ASC
          LIMIT ?
       )
       RETURNING url_key, url, attempts`
    )
    .bind(now + leaseSec, agentId, now, max)
    .all<{ url_key: string; url: string; attempts: number }>();

  return (results ?? []).map((r) => ({
    urlKey: r.url_key,
    url: r.url,
    attempts: r.attempts,
  }));
}

/** Jobs nobody claimed in time, for the metered backstop to pick up. */
export async function staleJobs(
  db: D1Database,
  olderThanSec: number,
  max: number
): Promise<Job[]> {
  const now = nowSec();
  const { results } = await db
    .prepare(
      `SELECT s.url_key, s.url, s.attempts
         FROM shots s
        WHERE s.status IN ('pending', 'retry')
          AND s.next_retry_at <= ?
          AND s.enqueued_at <= ?
        ORDER BY s.priority DESC, s.enqueued_at ASC
        LIMIT ?`
    )
    .bind(now, now - olderThanSec, max)
    .all<{ url_key: string; url: string; attempts: number }>();

  return (results ?? []).map((r) => ({
    urlKey: r.url_key,
    url: r.url,
    attempts: r.attempts,
  }));
}

/**
 * An expired lease counts as an attempt: a page that stops its renderer cannot
 * report the failure. The random delay separates that page from the other jobs
 * of the same batch.
 */
export async function reclaimExpiredLeases(db: D1Database, maxAttempts: number): Promise<number> {
  const now = nowSec();
  const res = await db
    .prepare(
      `UPDATE shots SET attempts = attempts + 1, last_error = 'lease expired',
          status = CASE WHEN attempts + 1 >= ? THEN 'dead' ELSE 'retry' END,
          next_retry_at = ? + MIN(300 << (2 * MIN(attempts, 5)), 86400) + ABS(RANDOM() % 300),
          claimed_by = NULL, lease_until = 0
        WHERE status = 'claimed' AND lease_until < ?`
    )
    .bind(maxAttempts, now, now)
    .run();
  return res.meta?.changes ?? 0;
}

/** Give a lease back without an attempt, when the renderer and not the page is at fault. */
export async function releaseJob(db: D1Database, urlKey: string): Promise<void> {
  await db
    .prepare(
      `UPDATE shots SET status = 'pending', claimed_by = NULL, lease_until = 0
        WHERE url_key = ? AND status = 'claimed'`
    )
    .bind(urlKey)
    .run();
}

export async function markOk(
  db: D1Database,
  urlKey: string,
  bytes: number,
  source: 'agent' | 'backstop',
  url?: string
): Promise<void> {
  const now = nowSec();
  if (url) {
    await db
      .prepare(
        `INSERT INTO shots (
           url_key, url, status, enqueued_at, next_retry_at,
           lease_until, claimed_by, captured_at, bytes, source, attempts
         )
         VALUES (?, ?, 'ok', ?, 0, 0, NULL, ?, ?, ?, 1)
         ON CONFLICT(url_key) DO UPDATE SET
           status = 'ok',
           last_error = NULL,
           next_retry_at = 0,
           lease_until = 0,
           claimed_by = NULL,
           captured_at = excluded.captured_at,
           bytes = excluded.bytes,
           source = excluded.source,
           attempts = shots.attempts + 1`
      )
      .bind(urlKey, url, now, now, bytes, source)
      .run();
    return;
  }
  await db
    .prepare(
      `UPDATE shots
          SET status = 'ok', last_error = NULL, next_retry_at = 0,
              lease_until = 0, claimed_by = NULL,
              captured_at = ?, bytes = ?, source = ?,
              attempts = attempts + 1
        WHERE url_key = ?`
    )
    .bind(now, bytes, source, urlKey)
    .run();
}

/**
 * Record a failure with exponential backoff, tombstoning after maxAttempts.
 * Without the tombstone a dead URL is retried on every tick for the 12-24h it
 * sits on the front page.
 */
export async function markFailed(
  db: D1Database,
  urlKey: string,
  error: string,
  maxAttempts: number
): Promise<ShotStatus> {
  const now = nowSec();
  const prev = await db
    .prepare(`SELECT status, attempts FROM shots WHERE url_key = ?`)
    .bind(urlKey)
    .first<{ status: ShotStatus; attempts: number }>();

  if (prev?.status === 'ok') return 'ok';

  const attempts = (prev?.attempts ?? 0) + 1;
  const dead = attempts >= maxAttempts;
  const status: ShotStatus = dead ? 'dead' : 'retry';
  // 5m, 20m, 80m, 320m ... capped at 24h.
  const backoff = dead ? 0 : Math.min(300 * 4 ** (attempts - 1), 86_400);

  await db
    .prepare(
      `UPDATE shots
          SET status = ?, attempts = ?, last_error = ?, next_retry_at = ?,
              lease_until = 0, claimed_by = NULL
        WHERE url_key = ? AND status != 'ok'`
    )
    .bind(status, attempts, error.slice(0, 500), now + backoff, urlKey)
    .run();

  return status;
}

export interface QueueStats {
  pending: number;
  claimed: number;
  ok: number;
  retry: number;
  dead: number;
}

export async function queueStats(db: D1Database): Promise<QueueStats> {
  const { results } = await db
    .prepare(`SELECT status, COUNT(*) AS n FROM shots GROUP BY status`)
    .all<{ status: ShotStatus; n: number }>();
  const stats: QueueStats = { pending: 0, claimed: 0, ok: 0, retry: 0, dead: 0 };
  for (const row of results ?? []) stats[row.status] = row.n;
  return stats;
}

/* -------------------------------------------------------------------------- */
/* Budget                                                                      */
/* -------------------------------------------------------------------------- */

export interface DayBudget {
  browserMs: number;
  shots: number;
  agentShots: number;
}

export async function getBudget(db: D1Database, day: string): Promise<DayBudget> {
  const row = await db
    .prepare(`SELECT browser_ms, shots, agent_shots FROM budget WHERE day = ?`)
    .bind(day)
    .first<{ browser_ms: number; shots: number; agent_shots: number }>();
  return {
    browserMs: row?.browser_ms ?? 0,
    shots: row?.shots ?? 0,
    agentShots: row?.agent_shots ?? 0,
  };
}

export async function reserveBudget(db: D1Database, day: string, ms: number, limit: number): Promise<boolean> {
  if (ms > limit) return false;
  const result = await db.prepare(
    `INSERT INTO budget (day, browser_ms) VALUES (?, ?)
     ON CONFLICT(day) DO UPDATE SET browser_ms = budget.browser_ms + excluded.browser_ms
     WHERE budget.browser_ms + excluded.browser_ms <= ?`
  ).bind(day, ms, limit).run();
  return result.meta.changes === 1;
}

export async function settleBudget(db: D1Database, day: string, adjustment: number, captured: boolean) {
  await db.prepare(`UPDATE budget SET browser_ms = browser_ms + ?, shots = shots + ? WHERE day = ?`)
    .bind(adjustment, Number(captured), day).run();
}

export async function countAgentShotsSince(db: D1Database, sinceSec: number): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM shots
        WHERE status = 'ok'
          AND source = 'agent'
          AND captured_at >= ?`
    )
    .bind(sinceSec)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/* -------------------------------------------------------------------------- */
/* Agent liveness                                                              */
/* -------------------------------------------------------------------------- */

export interface AgentPresence {
  agentId: string | null;
  lastSeen: number | null;
  /** Seconds since the most recent poll, or null if no agent has ever polled. */
  ageSec: number | null;
}

/**
 * Stamp agent liveness. Always writes when jobs were claimed; throttles idle
 * heartbeat writes to once per heartbeatIntervalSec to save D1 rows_written.
 */
export async function touchAgent(
  db: D1Database,
  agentId: string,
  claimed: number,
  heartbeatIntervalSec = 60
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO agents (agent_id, last_seen, claimed) VALUES (?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET
         last_seen = excluded.last_seen,
         claimed   = agents.claimed + excluded.claimed
       WHERE excluded.claimed > 0 OR excluded.last_seen - agents.last_seen >= ?`
    )
    .bind(agentId, nowSec(), claimed, heartbeatIntervalSec)
    .run();
}

export async function lastAgentSeen(db: D1Database): Promise<AgentPresence> {
  const row = await db
    .prepare(`SELECT agent_id, last_seen FROM agents ORDER BY last_seen DESC LIMIT 1`)
    .first<{ agent_id: string; last_seen: number }>();
  if (!row) return { agentId: null, lastSeen: null, ageSec: null };
  return {
    agentId: row.agent_id,
    lastSeen: row.last_seen,
    ageSec: nowSec() - row.last_seen,
  };
}

/** Drop long-gone agents so /status stays readable. */
export async function pruneAgents(db: D1Database, olderThanSec: number): Promise<number> {
  const res = await db
    .prepare(`DELETE FROM agents WHERE last_seen < ?`)
    .bind(nowSec() - olderThanSec)
    .run();
  return res.meta?.changes ?? 0;
}

/* -------------------------------------------------------------------------- */
/* 7-day recycling & on-demand priority queue                                  */
/* -------------------------------------------------------------------------- */

/**
 * Find captured shots older than `maxAgeSec` (default 7 days) that are not
 * currently referenced by any cached story, delete them from D1, and return
 * their url_keys so the caller can delete the corresponding R2 objects.
 */
export async function pruneExpiredShots(
  db: D1Database,
  maxAgeSec: number,
  limit = 200
): Promise<string[]> {
  const cutoff = nowSec() - maxAgeSec;
  const { results } = await db
    .prepare(
      `DELETE FROM shots
        WHERE url_key IN (
          SELECT s.url_key
            FROM shots s
           WHERE s.status = 'ok'
             AND s.captured_at IS NOT NULL
             AND s.captured_at < ?
             AND NOT EXISTS (SELECT 1 FROM stories st WHERE st.url_key = s.url_key)
           ORDER BY s.captured_at ASC
           LIMIT ?
        )
        RETURNING url_key`
    )
    .bind(cutoff, limit)
    .all<{ url_key: string }>();

  // Also drop old unreferenced non-ok rows so dead/retry entries cannot grow unboundedly.
  await db
    .prepare(
      `DELETE FROM shots
        WHERE url_key IN (
          SELECT s.url_key
            FROM shots s
           WHERE s.status != 'ok' AND s.status != 'claimed'
             AND s.enqueued_at < ?
             AND NOT EXISTS (SELECT 1 FROM stories st WHERE st.url_key = s.url_key)
           LIMIT ?
        )`
    )
    .bind(cutoff, limit)
    .run();

  return (results ?? []).map((r) => r.url_key);
}

/**
 * Enqueue a recycled or missing HN story URL if it belongs to a known story in
 * D1 and is not already queued, claimed, completed, or dead. The URL comes from
 * the story, because the caller is an anonymous visitor. Uses current
 * timestamp so active-passive failover (Azure Hermes first, Cloudflare backstop
 * only when Azure is offline) is preserved.
 */
export async function enqueuePriority(
  db: D1Database,
  urlKey: string
): Promise<'queued' | 'exists' | 'unknown_story'> {
  const known = await db
    .prepare(`SELECT payload FROM stories WHERE url_key = ? LIMIT 1`)
    .bind(urlKey)
    .first<{ payload: string }>();
  const url = known && captureUrl(JSON.parse(known.payload).url);
  if (!url) return 'unknown_story';

  const res = await db
    .prepare(
      `INSERT INTO shots (url_key, url, status, enqueued_at, next_retry_at, attempts)
       VALUES (?, ?, 'pending', ?, 0, 0)
       ON CONFLICT(url_key) DO NOTHING`
    )
    .bind(urlKey, url, nowSec())
    .run();
  return (res.meta?.changes ?? 0) > 0 ? 'queued' : 'exists';
}

/* -------------------------------------------------------------------------- */
/* View counters                                                               */
/* -------------------------------------------------------------------------- */

export async function recordView(db: D1Database, day: string, path: string): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO views_daily (day, path, views) VALUES (?, ?, 1)
         ON CONFLICT(day, path) DO UPDATE SET views = views + 1`
      )
      .bind(day, path),
    db.prepare(`UPDATE views_total SET views = views + 1 WHERE id = 1`),
  ]);
}

export async function getViews(
  db: D1Database,
  day: string
): Promise<{ total: number; today: number }> {
  const [totalRow, todayRow] = await Promise.all([
    db.prepare(`SELECT views FROM views_total WHERE id = 1`).first<{ views: number }>(),
    db
      .prepare(`SELECT COALESCE(SUM(views), 0) AS views FROM views_daily WHERE day = ?`)
      .bind(day)
      .first<{ views: number }>(),
  ]);
  return {
    total: totalRow?.views ?? 0,
    today: todayRow?.views ?? 0,
  };
}

/* -------------------------------------------------------------------------- */
/* Real User Monitoring (RUM) hover & image smoothness telemetry               */
/* -------------------------------------------------------------------------- */

export type RumViewport = 'mobile' | 'tablet' | 'desktop';
export type RumSource = 'agent' | 'backstop' | 'derived';

export interface RumBucketUpdate {
  viewport: RumViewport;
  source: RumSource;
  sessions: number;
  b0: number;
  b1: number;
  b2: number;
  b3: number;
  err: number;
  sumMs: number;
}

/**
 * Anonymous clients cause these writes, and the queue uses the same daily D1
 * quota. Each write adds at least one event, so this also limits the writes:
 * 9 rows x 3000 = 27,000 of the 100,000 per day on the free plan.
 */
export const RUM_DAILY_EVENTS = 3_000;

export async function recordRumBatch(
  db: D1Database,
  day: string,
  updates: RumBucketUpdate[]
): Promise<void> {
  if (updates.length === 0) return;
  const stmt = db.prepare(
    `INSERT INTO rum_daily (day, viewport, source, sessions, b0, b1, b2, b3, err, sum_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(day, viewport, source) DO UPDATE SET
       sessions = rum_daily.sessions + excluded.sessions,
       b0       = rum_daily.b0 + excluded.b0,
       b1       = rum_daily.b1 + excluded.b1,
       b2       = rum_daily.b2 + excluded.b2,
       b3       = rum_daily.b3 + excluded.b3,
       err      = rum_daily.err + excluded.err,
       sum_ms   = rum_daily.sum_ms + excluded.sum_ms
     WHERE rum_daily.b0 + rum_daily.b1 + rum_daily.b2 + rum_daily.b3 + rum_daily.err < ${RUM_DAILY_EVENTS}`
  );
  await db.batch(
    updates.map((u) =>
      stmt.bind(day, u.viewport, u.source, u.sessions, u.b0, u.b1, u.b2, u.b3, u.err, u.sumMs)
    )
  );
}

export interface RumRow {
  day: string;
  viewport: RumViewport;
  source: RumSource;
  sessions: number;
  b0: number;
  b1: number;
  b2: number;
  b3: number;
  err: number;
  sum_ms: number;
}

export async function getTelemetrySummary(
  db: D1Database,
  sinceDay: string
): Promise<{
  shotsBySource: Record<string, number>;
  rows: RumRow[];
}> {
  const [shotsRes, rumRes] = await Promise.all([
    db
      .prepare(
        `SELECT COALESCE(source, 'unknown') AS source, COUNT(*) AS n
           FROM shots
          WHERE status = 'ok'
          GROUP BY source`
      )
      .all<{ source: string; n: number }>(),
    db
      .prepare(
        `SELECT day, viewport, source, sessions, b0, b1, b2, b3, err, sum_ms
           FROM rum_daily
          WHERE day >= ?
          ORDER BY day DESC, viewport, source`
      )
      .bind(sinceDay)
      .all<RumRow>(),
  ]);

  const shotsBySource: Record<string, number> = {};
  for (const r of shotsRes.results ?? []) shotsBySource[r.source] = r.n;
  return {
    shotsBySource,
    rows: rumRes.results ?? [],
  };
}
