-- Galaxy social media attachments and 24-hour Stories.
-- Apply after the existing base schema and social_feed.sql migration.

CREATE TABLE IF NOT EXISTS social_post_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  media_url TEXT NOT NULL,
  media_type VARCHAR(10) NOT NULL CHECK (media_type IN ('image','video')),
  position SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_social_post_media_post
  ON social_post_media(post_id, position);

CREATE TABLE IF NOT EXISTS social_stories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_url TEXT NOT NULL,
  media_type VARCHAR(10) NOT NULL CHECK (media_type IN ('image','video')),
  caption VARCHAR(240) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours')
);
CREATE INDEX IF NOT EXISTS idx_social_stories_expiry
  ON social_stories(expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_stories_user
  ON social_stories(user_id, expires_at DESC);

-- Story views, reactions and private replies.
CREATE TABLE IF NOT EXISTS social_story_views (
  story_id UUID NOT NULL REFERENCES social_stories(id) ON DELETE CASCADE,
  viewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (story_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS idx_social_story_views_story
  ON social_story_views(story_id, viewed_at DESC);

CREATE TABLE IF NOT EXISTS social_story_reactions (
  story_id UUID NOT NULL REFERENCES social_stories(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction VARCHAR(8) NOT NULL CHECK (reaction IN ('❤️','😂','😮','🔥','😢')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (story_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_social_story_reactions_story
  ON social_story_reactions(story_id, created_at DESC);

CREATE TABLE IF NOT EXISTS social_story_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  story_id UUID NOT NULL REFERENCES social_stories(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body VARCHAR(1000) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (sender_id <> owner_id)
);
CREATE INDEX IF NOT EXISTS idx_social_story_replies_owner
  ON social_story_replies(owner_id, created_at DESC);
