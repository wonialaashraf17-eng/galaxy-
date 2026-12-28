-- Private bookmarks for social feed posts.
CREATE TABLE IF NOT EXISTS social_post_bookmarks (
  post_id UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_social_post_bookmarks_user_created
  ON social_post_bookmarks (user_id, created_at DESC);
