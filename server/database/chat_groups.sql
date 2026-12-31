-- Galaxy group management schema. Safe to apply on every server start.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS description VARCHAR(500) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS avatar_url TEXT;

ALTER TABLE conversation_members
  ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'member';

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


-- One active pinned message per group conversation.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pinned_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_group_pin
  ON messages(conversation_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;
