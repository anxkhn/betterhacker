-- BetterHacker screenshot state.
-- Apply with:
--   npx wrangler d1 execute betterhacker --remote --file=./schema.sql

-- One row per unique *URL* (not per story). Two HN stories pointing at the
-- same article share a row, so the page is only ever rendered once.
CREATE TABLE IF NOT EXISTS shots (
  url_key       TEXT PRIMARY KEY,          -- sha256(normalized url), 20 hex chars
  url           TEXT NOT NULL,             -- normalized url
  status        TEXT NOT NULL,             -- 'ok' | 'retry' | 'dead'
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  next_retry_at INTEGER NOT NULL DEFAULT 0,-- unix seconds; 0 = eligible now
  captured_at   INTEGER,
  bytes         INTEGER
);

-- Drives the "what still needs work" query. Without this index the delta
-- lookup degenerates into a full table scan and burns D1 rows-read quota.
CREATE INDEX IF NOT EXISTS idx_shots_pending ON shots (status, next_retry_at);

-- Cache of HN item metadata so we do not re-fetch item/{id}.json every run.
-- This is what keeps us under the 50 external-subrequest cap on Workers Free.
CREATE TABLE IF NOT EXISTS stories (
  story_id INTEGER PRIMARY KEY,
  url_key  TEXT,                           -- null for text-only / Ask HN posts
  payload  TEXT NOT NULL,                  -- JSON, frontend story shape
  seen_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stories_seen ON stories (seen_at);

-- Hard spend guard. One row per UTC day.
CREATE TABLE IF NOT EXISTS budget (
  day        TEXT PRIMARY KEY,             -- YYYY-MM-DD (UTC)
  browser_ms INTEGER NOT NULL DEFAULT 0,
  shots      INTEGER NOT NULL DEFAULT 0
);
