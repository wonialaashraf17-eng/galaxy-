-- Galaxy Discover posts: businesses share photos and videos of what they sell,
-- in a Facebook-style feed with likes and comments.
-- Safe to run repeatedly; the server runs it automatically at startup.

CREATE TABLE IF NOT EXISTS business_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES business_profiles(user_id) ON DELETE CASCADE,
  caption VARCHAR(2000) NOT NULL DEFAULT '',
  price VARCHAR(40) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS business_post_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES business_posts(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL DEFAULT 0,
  media_type VARCHAR(10) NOT NULL CHECK (media_type IN ('image', 'video')),
  url TEXT NOT NULL,
  public_id TEXT,
  width INTEGER,
  height INTEGER,
  duration REAL
);

CREATE TABLE IF NOT EXISTS business_post_likes (
  post_id UUID NOT NULL REFERENCES business_posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS business_post_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES business_posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content VARCHAR(1000) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_business_posts_feed ON business_posts(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_business_posts_business ON business_posts(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_post_media_post ON business_post_media(post_id, position);
CREATE INDEX IF NOT EXISTS idx_business_post_comments_post ON business_post_comments(post_id, created_at);
