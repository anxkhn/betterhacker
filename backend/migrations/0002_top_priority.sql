-- Apply once to existing databases before deploying the Top 500 worker.
ALTER TABLE shots ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_shots_priority ON shots (priority DESC, enqueued_at)
  WHERE status IN ('pending', 'retry');
DROP INDEX IF EXISTS idx_shots_queue;
