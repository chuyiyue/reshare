-- Reshare D1 initial schema (Phase 1).
-- Timestamps are Unix milliseconds.
-- shares.resume_id has no foreign key: a deleted resume may leave a dangling share.

CREATE TABLE IF NOT EXISTS resumes (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL DEFAULT 1,
  resume_json TEXT NOT NULL CHECK (json_valid(resume_json)),
  presentation_json TEXT NOT NULL CHECK (json_valid(presentation_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_resumes_updated_at ON resumes(updated_at DESC);

CREATE TABLE IF NOT EXISTS shares (
  token TEXT PRIMARY KEY,
  resume_id TEXT NOT NULL,
  password_hash TEXT,
  expires_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1)),
  presentation_json TEXT NOT NULL CHECK (json_valid(presentation_json)),
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  legacy_json TEXT CHECK (legacy_json IS NULL OR json_valid(legacy_json))
);
CREATE INDEX IF NOT EXISTS idx_shares_resume_id ON shares(resume_id);
CREATE INDEX IF NOT EXISTS idx_shares_created_at ON shares(created_at DESC);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS migration_imports (
  source_key TEXT PRIMARY KEY,
  source_sha256 TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  result TEXT NOT NULL
);
