-- Galaxy reliability phase 1. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS api_rate_limit_buckets (
  bucket_key CHAR(64) PRIMARY KEY,
  window_id BIGINT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_rate_limit_expiry ON api_rate_limit_buckets (expires_at);

CREATE TABLE IF NOT EXISTS system_error_logs (
  id BIGSERIAL PRIMARY KEY,
  request_id VARCHAR(80) NOT NULL,
  method VARCHAR(12) NOT NULL,
  route VARCHAR(300) NOT NULL,
  status_code INTEGER NOT NULL CHECK (status_code BETWEEN 400 AND 599),
  message VARCHAR(1000) NOT NULL,
  stack TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_system_error_logs_created ON system_error_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_error_logs_status_created ON system_error_logs (status_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_error_logs_request ON system_error_logs (request_id);