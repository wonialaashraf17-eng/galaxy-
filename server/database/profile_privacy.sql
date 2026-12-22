-- Galaxy profile privacy: who can see a user's videos, follower/following lists and profile viewers.
-- Values: 'everyone', 'followers' (people who follow the user), 'only_me'.
-- Safe to run repeatedly. The server also creates this table on startup.
CREATE TABLE IF NOT EXISTS profile_privacy (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  videos TEXT NOT NULL DEFAULT 'everyone' CHECK (videos IN ('everyone', 'followers', 'only_me')),
  connections TEXT NOT NULL DEFAULT 'everyone' CHECK (connections IN ('everyone', 'followers', 'only_me')),
  viewers TEXT NOT NULL DEFAULT 'only_me' CHECK (viewers IN ('everyone', 'followers', 'only_me')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
