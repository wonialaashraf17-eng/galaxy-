-- Persist ImageKit secondary encrypted-backup destination metadata.
ALTER TABLE galaxy_backup_runs
  ADD COLUMN IF NOT EXISTS imagekit_status TEXT NOT NULL DEFAULT 'skipped'
    CHECK (imagekit_status IN ('uploaded','failed','skipped')),
  ADD COLUMN IF NOT EXISTS imagekit_file_id TEXT,
  ADD COLUMN IF NOT EXISTS imagekit_file_path TEXT,
  ADD COLUMN IF NOT EXISTS imagekit_size_bytes BIGINT CHECK (imagekit_size_bytes IS NULL OR imagekit_size_bytes >= 0),
  ADD COLUMN IF NOT EXISTS imagekit_uploaded_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_galaxy_backup_runs_imagekit
  ON galaxy_backup_runs (imagekit_status, imagekit_uploaded_at DESC);
