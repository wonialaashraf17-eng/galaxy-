-- Track GitHub Actions encrypted backup artifact expiration.
ALTER TABLE galaxy_backup_runs
  ADD COLUMN IF NOT EXISTS artifact_expires_at TIMESTAMPTZ;
