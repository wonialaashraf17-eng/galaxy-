-- Store independent GitHub Actions artifact verification metadata.
ALTER TABLE galaxy_backup_runs
  ADD COLUMN IF NOT EXISTS artifact_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS artifact_id BIGINT,
  ADD COLUMN IF NOT EXISTS artifact_size_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS artifact_verified_at TIMESTAMPTZ;
