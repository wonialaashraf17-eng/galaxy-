-- Galaxy Discover: business profiles, reviews, paid boosts and stats.
-- Safe to run repeatedly; the server runs it automatically at startup.

CREATE TABLE IF NOT EXISTS business_profiles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  category VARCHAR(30) NOT NULL,
  description VARCHAR(600) NOT NULL DEFAULT '',
  phone VARCHAR(30),
  whatsapp VARCHAR(30),
  website TEXT,
  address VARCHAR(200) NOT NULL DEFAULT '',
  city VARCHAR(80) NOT NULL DEFAULT '',
  country VARCHAR(80) NOT NULL DEFAULT '',
  latitude DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
  hours VARCHAR(200) NOT NULL DEFAULT '',
  is_listed BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS business_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES business_profiles(user_id) ON DELETE CASCADE,
  reviewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  content VARCHAR(600) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, reviewer_id),
  CHECK (business_id <> reviewer_id)
);

-- A paid boost puts a business (and optionally one of its videos) in the
-- Promoted row of Discover. Only a signature-verified Stripe webhook activates it.
CREATE TABLE IF NOT EXISTS business_boosts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES business_profiles(user_id) ON DELETE CASCADE,
  video_id UUID REFERENCES videos(id) ON DELETE SET NULL,
  plan VARCHAR(10) NOT NULL,
  days SMALLINT NOT NULL CHECK (days BETWEEN 1 AND 90),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency VARCHAR(3) NOT NULL DEFAULT 'usd',
  checkout_session_id TEXT UNIQUE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'expired', 'payment_failed', 'cancelled')),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Views, profile taps and contact clicks, for the business's own stats.
CREATE TABLE IF NOT EXISTS business_events (
  id BIGSERIAL PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES business_profiles(user_id) ON DELETE CASCADE,
  viewer_id UUID REFERENCES users(id) ON DELETE SET NULL,
  boost_id UUID REFERENCES business_boosts(id) ON DELETE SET NULL,
  event_type VARCHAR(20) NOT NULL
    CHECK (event_type IN ('impression', 'view', 'profile', 'call', 'whatsapp', 'website', 'message', 'directions')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_business_profiles_listed ON business_profiles(is_listed, category);
CREATE INDEX IF NOT EXISTS idx_business_profiles_geo ON business_profiles(latitude, longitude) WHERE is_listed;
CREATE INDEX IF NOT EXISTS idx_business_reviews_business ON business_reviews(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_boosts_active ON business_boosts(status, ends_at);
CREATE INDEX IF NOT EXISTS idx_business_boosts_business ON business_boosts(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_events_business ON business_events(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_events_boost ON business_events(boost_id, event_type);

-- Saved businesses: people bookmark listings to find them again from their profile.
CREATE TABLE IF NOT EXISTS business_saves (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES business_profiles(user_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, business_id)
);
CREATE INDEX IF NOT EXISTS idx_business_saves_user ON business_saves(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_saves_business ON business_saves(business_id);

-- Business status and verification badge, managed from the Control Center.
-- Only an 'active' business appears on Discover, in search and in the feed.
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS verified_by UUID;
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS status_reason VARCHAR(500);
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS status_changed_by UUID;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_profiles_status_check') THEN
    ALTER TABLE business_profiles ADD CONSTRAINT business_profiles_status_check
      CHECK (status IN ('active', 'restricted', 'suspended'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_business_profiles_status ON business_profiles(status, updated_at DESC);
