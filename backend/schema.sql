-- BetterHacker screenshot state.
-- Apply with:
--   npx wrangler d1 execute betterhacker --remote --file=./schema.sql
--
-- This schema is a small work queue. Two very different renderers draw from it:
--
--   1. The local agent (agent/), running Playwright on a real machine. Free,
--      fast, unlimited, but only available while that machine is awake.
--   2. The Worker itself, via Browser Run. Always available, but metered
--      (10 minutes/day on the Workers Free plan), so it is a backstop only.
--
-- The agent claims jobs under a lease. Anything still unclaimed after
-- BACKSTOP_DELAY_SEC is assumed to have no agent online and is rendered by the
-- Worker instead. Leases that expire without a result return to the pool.

-- One row per unique *URL* (not per story). Two HN stories pointing at the
-- same article share a row, so the page is only ever rendered once.
CREATE TABLE IF NOT EXISTS shots (
  url_key       TEXT PRIMARY KEY,          -- sha256(normalized url), 20 hex chars
  url           TEXT NOT NULL,             -- normalized url
  status        TEXT NOT NULL,             -- 'pending' | 'claimed' | 'ok' | 'retry' | 'dead'
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  enqueued_at   INTEGER NOT NULL DEFAULT 0,-- unix seconds, first time we wanted it
  priority      INTEGER NOT NULL DEFAULT 0,-- Top 30, 200, 500, then other feeds
  next_retry_at INTEGER NOT NULL DEFAULT 0,-- unix seconds; 0 = eligible now
  lease_until   INTEGER NOT NULL DEFAULT 0,-- unix seconds; >now means claimed
  claimed_by    TEXT,                      -- agent id holding the lease
  captured_at   INTEGER,
  bytes         INTEGER,
  source        TEXT                       -- 'agent' | 'backstop'
);

-- Partial indexes keep D1 rows_written low: completed ('ok') and tombstoned
-- ('dead') rows stay out of the queue and lease indexes entirely.
CREATE INDEX IF NOT EXISTS idx_shots_priority
  ON shots (priority DESC, enqueued_at)
  WHERE status IN ('pending', 'retry');
CREATE INDEX IF NOT EXISTS idx_shots_lease
  ON shots (lease_until)
  WHERE status = 'claimed';
CREATE INDEX IF NOT EXISTS idx_shots_expiry ON shots (captured_at)
  WHERE status = 'ok';
CREATE INDEX IF NOT EXISTS idx_shots_unfinished_expiry ON shots (enqueued_at)
  WHERE status != 'ok';

-- Cache of HN item metadata so we do not re-fetch item/{id}.json every run.
-- This is what keeps us under the 50 external-subrequest cap on Workers Free.
CREATE TABLE IF NOT EXISTS stories (
  story_id INTEGER PRIMARY KEY,
  url_key  TEXT,                           -- null for text-only / Ask HN posts
  payload  TEXT NOT NULL,                  -- JSON, frontend story shape
  seen_at  INTEGER NOT NULL
);

-- Omit seen_at from the index so refreshing story metadata/seen_at costs 1 row
-- written instead of 3. The table is pruned hourly.
CREATE INDEX IF NOT EXISTS idx_stories_url ON stories (url_key);

-- Hard spend guard for the metered backstop path only. Agent renders are free
-- and are no longer written here on upload (agent_shots is legacy; /status
-- counts today's agent-captured URLs directly from shots). One row per UTC day.
CREATE TABLE IF NOT EXISTS budget (
  day        TEXT PRIMARY KEY,             -- YYYY-MM-DD (UTC)
  browser_ms INTEGER NOT NULL DEFAULT 0,   -- billed Browser Run time
  shots      INTEGER NOT NULL DEFAULT 0,   -- backstop captures
  agent_shots INTEGER NOT NULL DEFAULT 0   -- free local captures
);

-- Liveness. Every /jobs/claim stamps the calling agent here, which is how the
-- cron decides whether to spend metered browser time at all: if a local agent
-- polled recently it is handling the queue, and the backstop stays out of the
-- way entirely rather than racing it on a fixed timer.
CREATE TABLE IF NOT EXISTS agents (
  agent_id  TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL,
  claimed   INTEGER NOT NULL DEFAULT 0
);

-- Privacy-respecting view counters (no IPs, no user agents, no cookies).
CREATE TABLE IF NOT EXISTS views_daily (
  day   TEXT NOT NULL,                     -- YYYY-MM-DD (UTC)
  path  TEXT NOT NULL,                     -- allowlisted route ('/', '/new', etc.)
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS views_total (
  id    INTEGER PRIMARY KEY CHECK (id = 1),
  views INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO views_total (id, views) VALUES (1, 0);

-- Daily aggregated Real User Monitoring (RUM) histograms for hover & image smoothness.
-- At most 9 rows per UTC day (3 viewports x 3 sources); zero PII, zero cookies.
CREATE TABLE IF NOT EXISTS rum_daily (
  day      TEXT NOT NULL,                  -- YYYY-MM-DD (UTC)
  viewport TEXT NOT NULL,                  -- 'mobile' | 'tablet' | 'desktop'
  source   TEXT NOT NULL,                  -- 'agent' | 'backstop' | 'derived'
  sessions INTEGER NOT NULL DEFAULT 0,
  b0       INTEGER NOT NULL DEFAULT 0,     -- < 32ms (instant / browser cache hit)
  b1       INTEGER NOT NULL DEFAULT 0,     -- 32..149ms (fast CDN edge hit)
  b2       INTEGER NOT NULL DEFAULT 0,     -- 150..399ms (noticeable wait)
  b3       INTEGER NOT NULL DEFAULT 0,     -- >= 400ms (slow / cold miss)
  err      INTEGER NOT NULL DEFAULT 0,     -- missing / 404 / error
  sum_ms   INTEGER NOT NULL DEFAULT 0,     -- sum of observed load ms
  PRIMARY KEY (day, viewport, source)
) WITHOUT ROWID;
