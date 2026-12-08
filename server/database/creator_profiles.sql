-- Creator profile pinned-video support. Apply once after the videos table exists.
CREATE TABLE IF NOT EXISTS video_pins (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 3),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, video_id),
  UNIQUE (user_id, position)
);
CREATE INDEX IF NOT EXISTS idx_video_pins_video ON video_pins(video_id);
