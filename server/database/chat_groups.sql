-- Galaxy group management schema. Safe to apply on every server start.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS description VARCHAR(500) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS avatar_url TEXT;

ALTER TABLE conversation_members
  ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'member',
  ADD COLUMN IF NOT EXISTS muted_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;

ALTER TABLE conversation_members
  DROP CONSTRAINT IF EXISTS conversation_members_role_check;

ALTER TABLE conversation_members
  ADD CONSTRAINT conversation_members_role_check
  CHECK (role IN ('owner', 'admin', 'member'));

UPDATE conversation_members cm
SET role = 'owner'
FROM conversations c
WHERE c.id = cm.conversation_id
  AND c.is_group = TRUE
  AND c.created_by = cm.user_id
  AND cm.role <> 'owner';

CREATE INDEX IF NOT EXISTS idx_conversation_members_group_role
  ON conversation_members(conversation_id, role);

CREATE TABLE IF NOT EXISTS chat_group_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(40) NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chat_group_audit_recent ON chat_group_audit_log(conversation_id, created_at DESC);


-- One active pinned message per group conversation.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pinned_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_group_pin
  ON messages(conversation_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;

-- Group polls: one selectable option per member per poll.
CREATE TABLE IF NOT EXISTS chat_polls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question VARCHAR(300) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS chat_poll_options (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id UUID NOT NULL REFERENCES chat_polls(id) ON DELETE CASCADE,
  option_text VARCHAR(160) NOT NULL,
  position SMALLINT NOT NULL DEFAULT 0,
  UNIQUE (poll_id, position)
);
CREATE TABLE IF NOT EXISTS chat_poll_votes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id UUID NOT NULL REFERENCES chat_polls(id) ON DELETE CASCADE,
  option_id UUID NOT NULL REFERENCES chat_poll_options(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (poll_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_polls_conversation_created ON chat_polls(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_poll_votes_option ON chat_poll_votes(option_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_one_group_pin ON messages(conversation_id) WHERE pinned_at IS NOT NULL;

-- Group announcements published by owners and admins.
CREATE TABLE IF NOT EXISTS chat_group_announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(120) NOT NULL,
  body VARCHAR(2000) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_chat_group_announcements_active ON chat_group_announcements(conversation_id, created_at DESC) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS chat_message_replies (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, body VARCHAR(2000) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE INDEX IF NOT EXISTS idx_chat_message_replies_thread ON chat_message_replies(message_id, created_at ASC);


-- Track when a group text message was last edited.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;


-- Preserve the original sender when a message is forwarded to another chat.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS forwarded_from_name VARCHAR(160),
  ADD COLUMN IF NOT EXISTS forwarded_from_username VARCHAR(80),
  ADD COLUMN IF NOT EXISTS forwarded_from_message_id UUID;

-- Read positions power unread counts and the "new messages" divider in group chats.
CREATE TABLE IF NOT EXISTS chat_reads (
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, user_id)
);


-- Group invitation links and member join requests.
CREATE TABLE IF NOT EXISTS chat_group_invites (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 token_hash CHAR(64) NOT NULL UNIQUE,
 created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 expires_at TIMESTAMPTZ NOT NULL,
 revoked_at TIMESTAMPTZ,
 use_count INTEGER NOT NULL DEFAULT 0,
 max_uses INTEGER NOT NULL DEFAULT 100
);
CREATE INDEX IF NOT EXISTS idx_chat_group_invites_active ON chat_group_invites(conversation_id,expires_at DESC) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS chat_group_join_requests (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 invite_id UUID REFERENCES chat_group_invites(id) ON DELETE SET NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 reviewed_at TIMESTAMPTZ,
 reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_group_join_requests_pending ON chat_group_join_requests(conversation_id,user_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_chat_group_join_requests_group_status ON chat_group_join_requests(conversation_id,status,created_at DESC);
