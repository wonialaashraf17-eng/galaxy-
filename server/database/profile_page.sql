-- Galaxy profile page: who viewed a profile.
-- Safe to run repeatedly. The server also creates this table on startup.
CREATE TABLE IF NOT EXISTS profile_views (
  profile_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  view_count INTEGER NOT NULL DEFAULT 1,
  first_viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, viewer_id),
  CHECK (profile_id <> viewer_id)
);

CREATE INDEX IF NOT EXISTS idx_profile_views_recent
  ON profile_views(profile_id, last_viewed_at DESC);
