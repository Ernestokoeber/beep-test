BEGIN;
CREATE TABLE IF NOT EXISTS auth_rate_limit (
  subject_hash TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS auth_rate_limit_window_idx ON auth_rate_limit(window_start);
ALTER TABLE checkin_submissions ADD COLUMN IF NOT EXISTS submitted_by UUID REFERENCES users(id) ON DELETE SET NULL;
INSERT INTO schema_migrations(version) VALUES ('20261203_0001_auth_rate_limit') ON CONFLICT DO NOTHING;
COMMIT;
