-- Reshare D1 schema v2 (admin panel P0).
-- Incremental only: new tables, plus resumes.status. Existing column meanings stay.
-- Timestamps are Unix milliseconds.
-- profile_entries.deleted_at is a soft delete (NULL = live). Resume links are not
-- foreign keys, matching shares: a removed resume or entry may leave a row behind.
-- resume_entry_links.mode is snapshot: the resume copied the entry at link time.

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  data_json TEXT NOT NULL CHECK (json_valid(data_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_entries (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content_json TEXT NOT NULL CHECK (json_valid(content_json)),
  lang TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
  sort INTEGER NOT NULL DEFAULT 0,
  agent_readable INTEGER NOT NULL DEFAULT 0 CHECK (agent_readable IN (0, 1)),
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profile_entries_type_sort ON profile_entries(type, sort);

CREATE TABLE IF NOT EXISTS resume_entry_links (
  resume_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'snapshot' CHECK (mode = 'snapshot'),
  sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (resume_id, entry_id)
);
CREATE INDEX IF NOT EXISTS idx_resume_entry_links_entry ON resume_entry_links(entry_id);

ALTER TABLE resumes ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'));
CREATE INDEX IF NOT EXISTS idx_resumes_status ON resumes(status);

INSERT INTO schema_migrations (version, applied_at)
SELECT 2, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 2);
