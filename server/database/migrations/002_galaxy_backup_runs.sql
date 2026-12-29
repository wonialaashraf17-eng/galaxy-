-- Persistent status records for encrypted GitHub Actions database backups.
CREATE TABLE IF NOT EXISTS galaxy_backup_runs (
  workflow_run_id BIGINT PRIMARY KEY,
  run_number INTEGER NOT NULL CHECK (run_number > 0),
  status TEXT NOT NULL CHECK (status IN ('success','failure','cancelled','in_progress')),
  artifact_name TEXT,
  backup_file TEXT,
  run_url TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (artifact_name IS NULL OR length(artifact_name) <= 255),
  CHECK (backup_file IS NULL OR length(backup_file) <= 255)
);
CREATE INDEX IF NOT EXISTS idx_galaxy_backup_runs_completed
  ON galaxy_backup_runs (completed_at DESC NULLS LAST);
