-- Bound the hourly sweeps to expired candidates, even as the archive grows.
CREATE INDEX IF NOT EXISTS idx_shots_expiry ON shots (captured_at)
  WHERE status = 'ok';
CREATE INDEX IF NOT EXISTS idx_shots_unfinished_expiry ON shots (enqueued_at)
  WHERE status != 'ok';
