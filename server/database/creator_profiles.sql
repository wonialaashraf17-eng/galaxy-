-- Galaxy creator profile feature migration
-- Safe to run repeatedly in Neon

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS bio VARCHAR(300) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS user_follows (
  follower_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (follower_id, following_id),
  CHECK (follower_id <> following_id)
);

CREATE INDEX IF NOT EXISTS idx_user_follows_following
  ON user_follows(following_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_follows_follower
  ON user_follows(follower_id, created_at DESC);

CREATE TABLE IF NOT EXISTS video_pins (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 3),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, video_id),
  UNIQUE (user_id, position)
);

CREATE INDEX IF NOT EXISTS idx_video_pins_video
  ON video_pins(video_id);
