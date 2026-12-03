-- Reduce D1 rows_written by replacing full secondary indexes with partial or
-- narrower indexes and dropping low-value indexes on small tables.
--
-- Apply to production with:
--   npx wrangler d1 execute betterhacker --remote --file=./migrations/0001_optimize_d1_indexes.sql

DROP INDEX IF EXISTS idx_shots_queue;
DROP INDEX IF EXISTS idx_shots_lease;
DROP INDEX IF EXISTS idx_shots_captured;
DROP INDEX IF EXISTS idx_stories_seen;
DROP INDEX IF EXISTS idx_stories_url_seen;
DROP INDEX IF EXISTS idx_agents_seen;

CREATE INDEX IF NOT EXISTS idx_shots_queue
  ON shots (status, next_retry_at, enqueued_at)
  WHERE status IN ('pending', 'retry');

CREATE INDEX IF NOT EXISTS idx_shots_lease
  ON shots (lease_until)
  WHERE status = 'claimed';

CREATE INDEX IF NOT EXISTS idx_stories_url
  ON stories (url_key);
