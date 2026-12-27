-- Galaxy Control Center: platform-side controls that the app itself reads.
-- Video moderation state, account enforcement, verification and platform
-- settings. Safe to run repeatedly on an existing database.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Administrator tables (same as admin-schema.sql) so the references below work
-- on databases where that file was never run by hand.
CREATE TABLE IF NOT EXISTS admin_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  display_name VARCHAR(100) NOT NULL,
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  two_factor_secret_encrypted TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

-- 1. Video moderation state: active, restricted (kept off feeds and search)
-- or removed (hidden from everyone except administrators).
ALTER TABLE videos ADD COLUMN IF NOT EXISTS moderation_status VARCHAR(20) NOT NULL DEFAULT 'active';
ALTER TABLE videos ADD COLUMN IF NOT EXISTS moderation_reason VARCHAR(500);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS moderated_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'videos_moderation_status_check') THEN
    ALTER TABLE videos ADD CONSTRAINT videos_moderation_status_check
      CHECK (moderation_status IN ('active', 'restricted', 'removed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_videos_moderation_status
  ON videos(moderation_status) WHERE moderation_status <> 'active';

-- 2. Account verification flag.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

-- 3. Account enforcement: restriction (can't upload or comment),
-- temporary suspension (signed out until ends_at) or permanent suspension.
CREATE TABLE IF NOT EXISTS user_enforcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action_type VARCHAR(30) NOT NULL
    CHECK (action_type IN ('restriction', 'temporary_suspension', 'permanent_suspension')),
  reason VARCHAR(500) NOT NULL,
  report_id UUID,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ends_at TIMESTAMPTZ,
  appeal_eligible BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lifted_at TIMESTAMPTZ,
  lifted_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  lift_reason VARCHAR(500),
  CHECK (action_type <> 'temporary_suspension' OR ends_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_user_enforcements_active
  ON user_enforcements(user_id, created_at DESC) WHERE lifted_at IS NULL;

-- 4. Verification decisions (history of grants and revocations).
CREATE TABLE IF NOT EXISTS user_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
  reason VARCHAR(500),
  reviewer_id UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_user_verifications_user
  ON user_verifications(user_id, created_at DESC);

-- 5. Platform settings with version history.
CREATE TABLE IF NOT EXISTS platform_settings (
  key VARCHAR(80) PRIMARY KEY,
  value JSONB NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_settings_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key VARCHAR(80) NOT NULL,
  old_value JSONB,
  new_value JSONB NOT NULL,
  version INTEGER NOT NULL,
  reason VARCHAR(500),
  changed_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_settings_history_key
  ON platform_settings_history(key, changed_at DESC);
