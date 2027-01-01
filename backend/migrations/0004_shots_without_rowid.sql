-- Apply as a single migration so claims cannot interleave with the table copy.
CREATE TABLE shots_new (
  url_key TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  enqueued_at INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  captured_at INTEGER,
  bytes INTEGER,
  source TEXT
) WITHOUT ROWID;

INSERT INTO shots_new (url_key, url, status, attempts, last_error, enqueued_at, priority,
  next_retry_at, lease_until, claimed_by, captured_at, bytes, source)
SELECT url_key, url, status, attempts, last_error, enqueued_at, priority,
  next_retry_at, lease_until, claimed_by, captured_at, bytes, source FROM shots;
DROP TABLE shots;
ALTER TABLE shots_new RENAME TO shots;

CREATE INDEX idx_shots_priority ON shots (priority DESC, enqueued_at)
  WHERE status IN ('pending', 'retry');
CREATE INDEX idx_shots_lease ON shots (lease_until) WHERE status = 'claimed';
CREATE INDEX idx_shots_expiry ON shots (captured_at) WHERE status = 'ok';
CREATE INDEX idx_shots_unfinished_expiry ON shots (enqueued_at) WHERE status != 'ok';
