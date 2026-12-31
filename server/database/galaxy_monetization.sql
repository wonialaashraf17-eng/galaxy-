-- Galaxy video monetization foundation. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS galaxy_monetization_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  creator_share_percent NUMERIC(5,2) NOT NULL DEFAULT 55.00 CHECK (creator_share_percent >= 0 AND creator_share_percent <= 100),
  platform_share_percent NUMERIC(5,2) NOT NULL DEFAULT 45.00 CHECK (platform_share_percent >= 0 AND platform_share_percent <= 100),
  currency_policy VARCHAR(20) NOT NULL DEFAULT 'provider',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (creator_share_percent + platform_share_percent = 100)
);
INSERT INTO galaxy_monetization_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- One row represents provider-confirmed ad revenue, not estimated views.
CREATE TABLE IF NOT EXISTS galaxy_video_ad_revenue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(60) NOT NULL,
  provider_event_id VARCHAR(200) NOT NULL,
  video_id UUID REFERENCES videos(id) ON DELETE SET NULL,
  creator_id UUID REFERENCES users(id) ON DELETE SET NULL,
  currency CHAR(3) NOT NULL,
  gross_amount_minor BIGINT NOT NULL CHECK (gross_amount_minor > 0),
  creator_share_minor BIGINT NOT NULL CHECK (creator_share_minor >= 0),
  platform_share_minor BIGINT NOT NULL CHECK (platform_share_minor >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','voided','reversed')),
  provider_occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (provider, provider_event_id),
  CHECK (creator_share_minor + platform_share_minor = gross_amount_minor)
);
CREATE INDEX IF NOT EXISTS idx_galaxy_video_ad_revenue_date
  ON galaxy_video_ad_revenue(provider_occurred_at DESC) WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS idx_galaxy_video_ad_revenue_creator
  ON galaxy_video_ad_revenue(creator_id, provider_occurred_at DESC) WHERE status = 'confirmed';

-- Immutable creator earning and payout ledger. Amounts are minor currency units.
CREATE TABLE IF NOT EXISTS galaxy_creator_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revenue_id UUID REFERENCES galaxy_video_ad_revenue(id) ON DELETE RESTRICT,
  entry_type VARCHAR(20) NOT NULL CHECK (entry_type IN ('earning','payout','adjustment','reversal')),
  currency CHAR(3) NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  idempotency_key VARCHAR(220) NOT NULL UNIQUE,
  note VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_galaxy_creator_ledger_creator
  ON galaxy_creator_ledger(creator_id, currency, created_at DESC);

-- Verified view events are separate from ad receipts; views alone never create revenue.
CREATE TABLE IF NOT EXISTS galaxy_video_view_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  viewer_id UUID REFERENCES users(id) ON DELETE SET NULL,
  session_hash CHAR(64) NOT NULL,
  qualified_seconds SMALLINT NOT NULL CHECK (qualified_seconds BETWEEN 0 AND 86400),
  is_creator_view BOOLEAN NOT NULL DEFAULT FALSE,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (video_id, session_hash, occurred_at)
);
CREATE INDEX IF NOT EXISTS idx_galaxy_video_view_events_video_date
  ON galaxy_video_view_events(video_id, occurred_at DESC);
