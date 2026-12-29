-- GalaxyDB Phase 1: low-volume database health history.
-- Safe to apply to the existing PostgreSQL/Neon database; no application data
-- is changed. The API records at most one sample per process per minute.

CREATE TABLE IF NOT EXISTS galaxy_database_health_samples (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
  pool_total INTEGER NOT NULL CHECK (pool_total >= 0),
  pool_idle INTEGER NOT NULL CHECK (pool_idle >= 0),
  pool_waiting INTEGER NOT NULL CHECK (pool_waiting >= 0),
  process_uptime_seconds INTEGER NOT NULL CHECK (process_uptime_seconds >= 0)
);

CREATE INDEX IF NOT EXISTS idx_galaxy_database_health_samples_checked_at
  ON galaxy_database_health_samples (checked_at DESC);
