-- Chat reliability + online presence. Safe to run repeatedly; runs at server startup.
CREATE TABLE IF NOT EXISTS chat_presence (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Set when the app goes to the background or closes, so the green dot clears right away.
ALTER TABLE chat_presence ADD COLUMN IF NOT EXISTS signed_off_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_chat_presence_last_seen ON chat_presence (last_seen DESC);

-- Duplicate protection for text and attachment sends (retries reuse the same id).
ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_message_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS messages_sender_client_message_uniq
  ON messages (sender_id, client_message_id);
