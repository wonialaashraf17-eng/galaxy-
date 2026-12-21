-- Galaxy Watch Later (video bookmarks) table. Safe to run on an existing database.

CREATE TABLE IF NOT EXISTS video_bookmarks (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, video_id)
);

CREATE INDEX IF NOT EXISTS idx_video_bookmarks_user_created
  ON video_bookmarks(user_id, created_at DESC);
