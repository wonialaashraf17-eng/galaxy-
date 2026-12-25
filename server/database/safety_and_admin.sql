-- Galaxy: Safety (reports & blocks), notification preferences,
-- business catalog, shoppable video fields, hashtags, and admin 2FA recovery codes.
-- Safe to run repeatedly on an existing PostgreSQL/Neon database.

-- 1. User reports (moderation queue)
CREATE TABLE IF NOT EXISTS user_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type VARCHAR(30) NOT NULL
    CHECK (target_type IN ('video', 'comment', 'user', 'message', 'business', 'business_post')),
  target_id TEXT NOT NULL,
  reason VARCHAR(60) NOT NULL,
  details VARCHAR(1000) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  resolution_note VARCHAR(500),
  reviewed_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_reports_status
  ON user_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_reports_target
  ON user_reports(target_type, target_id);

-- 2. User blocks
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked
  ON user_blocks(blocked_id);

-- 3. Notification preferences
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  messages_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  likes_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  comments_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  follows_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_hours_start VARCHAR(5), -- e.g. "22:00"
  quiet_hours_end VARCHAR(5),   -- e.g. "07:00"
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Business verification flag
ALTER TABLE IF EXISTS business_profiles
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;

-- 5. Business product / menu catalog
CREATE TABLE IF NOT EXISTS business_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES business_profiles(user_id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(600) NOT NULL DEFAULT '',
  price_amount NUMERIC(12, 2) NOT NULL CHECK (price_amount >= 0),
  currency VARCHAR(3) NOT NULL DEFAULT 'UGX',
  image_url TEXT,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_business_products_business
  ON business_products(business_id, is_available, sort_order, created_at DESC);

-- 6. Shoppable video metadata, cover frames, and extracted hashtags
ALTER TABLE IF EXISTS videos
  ADD COLUMN IF NOT EXISTS cover_url TEXT;
ALTER TABLE IF EXISTS videos
  ADD COLUMN IF NOT EXISTS hashtags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE IF EXISTS videos
  ADD COLUMN IF NOT EXISTS business_id UUID REFERENCES business_profiles(user_id) ON DELETE SET NULL;
ALTER TABLE IF EXISTS videos
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES business_products(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_videos_hashtags
  ON videos USING GIN (hashtags);
CREATE INDEX IF NOT EXISTS idx_videos_business
  ON videos(business_id) WHERE business_id IS NOT NULL;

-- 7. Mobile Money payment transactions (Flutterwave / MTN MoMo / Airtel Money)
CREATE TABLE IF NOT EXISTS mobile_money_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_ref VARCHAR(120) NOT NULL UNIQUE,
  provider VARCHAR(40) NOT NULL DEFAULT 'flutterwave',
  purpose VARCHAR(30) NOT NULL CHECK (purpose IN ('subscription', 'business_boost')),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id UUID REFERENCES business_profiles(user_id) ON DELETE SET NULL,
  plan VARCHAR(20) NOT NULL,
  phone_number VARCHAR(30) NOT NULL,
  network VARCHAR(30),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  currency VARCHAR(3) NOT NULL DEFAULT 'UGX',
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'successful', 'failed', 'cancelled')),
  provider_tx_id TEXT,
  raw_event JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_momo_payments_user
  ON mobile_money_payments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_momo_payments_status
  ON mobile_money_payments(status, created_at DESC);

-- 8. Admin TOTP 2FA recovery codes
CREATE TABLE IF NOT EXISTS admin_two_factor_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_recovery_admin
  ON admin_two_factor_recovery_codes(admin_id) WHERE used_at IS NULL;
