BEGIN;
CREATE TABLE IF NOT EXISTS drill_sketches (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (id ~ '^[0-9a-f]{64}$'),
  image BYTEA NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 786432),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id)
);
INSERT INTO schema_migrations(version) VALUES ('20261215_0001_drill_sketches') ON CONFLICT DO NOTHING;
COMMIT;
