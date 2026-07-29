/**
 * D1 access layer.
 *
 * Every lookup here is *batched*. The previous implementation issued one R2
 * `head()` per story per run; at 100 stories that is 100 sequential round trips
 * and there is nowhere to record a failure, so dead URLs were retried forever.
 *
 * D1 limits that shape this file (Workers Free / Paid):
 *   - Bound parameters per query: 100          -> IN clauses are chunked at 100
 *   - Queries per Worker invocation: 50 / 1000 -> we use roughly 6 per run
 *   - Rows read: 5M/day free                   -> indexed lookups only
 *   - Rows written: 100k/day free              -> we write only on change
 */

export type ShotStatus = 'ok' | 'retry' | 'dead';

export interface ShotRow {
  url_key: string;
  url: string;
  status: ShotStatus;
  attempts: number;
  next_retry_at: number;
}

export interface StoryRow {
  story_id: number;
  url_key: string | null;
  payload: string;
}

/** D1 caps bound parameters at 100 per query. */
const PARAM_CHUNK = 100;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Which of these story ids do we already have metadata for? */
export async function getKnownStories(
  db: D1Database,
  ids: number[]
): Promise<Map<number, StoryRow>> {
  const found = new Map<number, StoryRow>();
  for (const part of chunk(ids, PARAM_CHUNK)) {
    const placeholders = part.map(() => '?').join(',');
    const { results } = await db
      .prepare(
        `SELECT story_id, url_key, payload FROM stories WHERE story_id IN (${placeholders})`
      )
      .bind(...part)
      .all<StoryRow>();
    for (const row of results ?? []) found.set(row.story_id, row);
  }
  return found;
}

export async function putStories(
  db: D1Database,
  rows: { storyId: number; urlKey: string | null; payload: unknown }[]
): Promise<void> {
  if (rows.length === 0) return;
  const now = Math.floor(Date.now() / 1000);
  const stmt = db.prepare(
    `INSERT INTO stories (story_id, url_key, payload, seen_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(story_id) DO UPDATE SET
       url_key = excluded.url_key,
       payload = excluded.payload,
       seen_at = excluded.seen_at`
  );
  await db.batch(
    rows.map((r) =>
      stmt.bind(r.storyId, r.urlKey, JSON.stringify(r.payload), now)
    )
  );
}

/** Current state for a set of URL keys. Absent key == never attempted. */
export async function getShots(
  db: D1Database,
  keys: string[]
): Promise<Map<string, ShotRow>> {
  const found = new Map<string, ShotRow>();
  for (const part of chunk(keys, PARAM_CHUNK)) {
    const placeholders = part.map(() => '?').join(',');
    const { results } = await db
      .prepare(
        `SELECT url_key, url, status, attempts, next_retry_at
         FROM shots WHERE url_key IN (${placeholders})`
      )
      .bind(...part)
      .all<ShotRow>();
    for (const row of results ?? []) found.set(row.url_key, row);
  }
  return found;
}

export async function markOk(
  db: D1Database,
  urlKey: string,
  url: string,
  bytes: number
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO shots (url_key, url, status, attempts, next_retry_at, captured_at, bytes)
       VALUES (?, ?, 'ok', 1, 0, ?, ?)
       ON CONFLICT(url_key) DO UPDATE SET
         status = 'ok', last_error = NULL, next_retry_at = 0,
         captured_at = excluded.captured_at, bytes = excluded.bytes`
    )
    .bind(urlKey, url, now, bytes)
    .run();
}

/**
 * Record a failure with exponential backoff, and tombstone permanently after
 * MAX_ATTEMPTS.
 *
 * This is the single most important cost control in the project. A story sits
 * on the HN front page for 12-24h. Without a tombstone, one permanently dead
 * URL is retried on every cron tick for that entire window. At a 1-minute cron
 * and an 8s navigation timeout that is over 1.5 hours of billed browser time
 * for a page that will never render.
 */
export async function markFailed(
  db: D1Database,
  urlKey: string,
  url: string,
  error: string,
  maxAttempts: number
): Promise<ShotStatus> {
  const now = Math.floor(Date.now() / 1000);
  const prev = await db
    .prepare(`SELECT attempts FROM shots WHERE url_key = ?`)
    .bind(urlKey)
    .first<{ attempts: number }>();

  const attempts = (prev?.attempts ?? 0) + 1;
  const dead = attempts >= maxAttempts;
  const status: ShotStatus = dead ? 'dead' : 'retry';
  // 5m, 20m, 80m, 320m ... capped at 24h.
  const backoff = dead ? 0 : Math.min(300 * 4 ** (attempts - 1), 86_400);

  await db
    .prepare(
      `INSERT INTO shots (url_key, url, status, attempts, last_error, next_retry_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(url_key) DO UPDATE SET
         status = excluded.status,
         attempts = excluded.attempts,
         last_error = excluded.last_error,
         next_retry_at = excluded.next_retry_at`
    )
    .bind(urlKey, url, status, attempts, error.slice(0, 500), now + backoff)
    .run();

  return status;
}

export interface DayBudget {
  browserMs: number;
  shots: number;
}

export async function getBudget(db: D1Database, day: string): Promise<DayBudget> {
  const row = await db
    .prepare(`SELECT browser_ms, shots FROM budget WHERE day = ?`)
    .bind(day)
    .first<{ browser_ms: number; shots: number }>();
  return { browserMs: row?.browser_ms ?? 0, shots: row?.shots ?? 0 };
}

export async function addBudget(
  db: D1Database,
  day: string,
  browserMs: number,
  shots: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO budget (day, browser_ms, shots) VALUES (?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET
         browser_ms = budget.browser_ms + excluded.browser_ms,
         shots = budget.shots + excluded.shots`
    )
    .bind(day, browserMs, shots)
    .run();
}

/** Most recent story payloads, for rebuilding stories.json. */
export async function recentStories(
  db: D1Database,
  limit: number
): Promise<StoryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT story_id, url_key, payload FROM stories
       ORDER BY seen_at DESC LIMIT ?`
    )
    .bind(limit)
    .all<StoryRow>();
  return results ?? [];
}
