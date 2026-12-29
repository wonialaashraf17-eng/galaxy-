-- Galaxy Control Center, phase 1: roles and permissions, moderation cases,
-- tamper-evident audit log, invitations, sign-in history and two-factor
-- sign-in challenges. Safe to run repeatedly; runs after admin-schema.sql.

CREATE TABLE IF NOT EXISTS admin_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(50) NOT NULL UNIQUE,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS admin_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL UNIQUE,
  description TEXT
);
CREATE TABLE IF NOT EXISTS admin_account_roles (
  admin_id UUID NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES admin_roles(id) ON DELETE CASCADE,
  PRIMARY KEY (admin_id, role_id)
);
CREATE TABLE IF NOT EXISTS admin_role_permissions (
  role_id UUID NOT NULL REFERENCES admin_roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES admin_permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  action VARCHAR(100) NOT NULL,
  target_type VARCHAR(100),
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS admin_two_factor_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Administrator account lifecycle and pending two-factor setup.
ALTER TABLE admin_accounts ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
ALTER TABLE admin_accounts ADD COLUMN IF NOT EXISTS suspended_reason VARCHAR(500);
ALTER TABLE admin_accounts ADD COLUMN IF NOT EXISTS two_factor_pending_secret_encrypted TEXT;
ALTER TABLE admin_accounts ADD COLUMN IF NOT EXISTS invited_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL;

-- Session details for the audit trail and session list.
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS ip_address INET;
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS user_agent VARCHAR(300);

-- Audit log: outcome, reason, session and a hash chain that exposes edits.
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS session_id UUID;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS outcome VARCHAR(20) NOT NULL DEFAULT 'success';
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS reason VARCHAR(500);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS chain_seq BIGINT;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS prev_hash CHAR(64);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS entry_hash CHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_audit_chain_seq ON admin_audit_logs(chain_seq) WHERE chain_seq IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_audit_action ON admin_audit_logs(action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_target ON admin_audit_logs(target_type, target_id);

-- Administrator invitations (single-use link, stored hashed).
CREATE TABLE IF NOT EXISTS admin_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL,
  display_name VARCHAR(100) NOT NULL,
  role_names TEXT[] NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  invited_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_invitations_open
  ON admin_invitations(LOWER(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- Sign-in history (successes, failures, lockouts).
CREATE TABLE IF NOT EXISTS admin_login_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255),
  admin_id UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  outcome VARCHAR(30) NOT NULL,
  ip_address INET,
  user_agent VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_login_events_created ON admin_login_events(created_at DESC);

-- Short-lived step between password and authenticator code.
CREATE TABLE IF NOT EXISTS admin_login_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Moderation reports (same as safety_and_admin.sql), extended into cases.
CREATE TABLE IF NOT EXISTS user_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type VARCHAR(30) NOT NULL
    CHECK (target_type IN ('video', 'comment', 'user', 'message', 'business', 'business_post')),
  target_id TEXT NOT NULL,
  reason VARCHAR(60) NOT NULL,
  details VARCHAR(1000) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  resolution_note VARCHAR(500),
  reviewed_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_reports_status ON user_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_reports_target ON user_reports(target_type, target_id);

ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS priority VARCHAR(10) NOT NULL DEFAULT 'normal';
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES admin_accounts(id) ON DELETE SET NULL;
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS resolution_action VARCHAR(40);
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE c record;
BEGIN
  -- Replace the old 4-status check with the full case lifecycle.
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'user_reports'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%status%' AND conname <> 'user_reports_status_lifecycle'
  LOOP
    EXECUTE format('ALTER TABLE user_reports DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_reports_status_lifecycle') THEN
    ALTER TABLE user_reports ADD CONSTRAINT user_reports_status_lifecycle
      CHECK (status IN ('open', 'reviewing', 'awaiting_info', 'escalated', 'resolved', 'closed', 'dismissed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_reports_priority_check') THEN
    ALTER TABLE user_reports ADD CONSTRAINT user_reports_priority_check
      CHECK (priority IN ('low', 'normal', 'high', 'urgent'));
  END IF;
END $$;

-- Every moderation decision, linked to its case where there is one.
CREATE TABLE IF NOT EXISTS moderation_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID REFERENCES user_reports(id) ON DELETE SET NULL,
  target_type VARCHAR(30) NOT NULL,
  target_id TEXT NOT NULL,
  action VARCHAR(40) NOT NULL,
  reason VARCHAR(500),
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  previous_status VARCHAR(30),
  new_status VARCHAR(30),
  actor_id UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_moderation_actions_target ON moderation_actions(target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_moderation_actions_created ON moderation_actions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_moderation_actions_report ON moderation_actions(report_id);

-- Roles (spec's 11 default roles; older 'moderator' and 'support' kept).
INSERT INTO admin_roles (name, description) VALUES
  ('super_admin', 'Super Administrator — overall platform control'),
  ('platform_admin', 'Platform Administrator — general platform operations'),
  ('user_manager', 'User Manager — user accounts and verification'),
  ('content_moderator', 'Content Moderator — video reviews and enforcement'),
  ('business_manager', 'Business Manager — business verification and complaints'),
  ('advertising_manager', 'Advertising Manager — campaigns, advertisements and pricing'),
  ('finance_manager', 'Finance Manager — revenue and transactions'),
  ('support_agent', 'Support Agent — customer support'),
  ('technical_admin', 'Technical Administrator — infrastructure and monitoring'),
  ('security_admin', 'Security Administrator — security investigations and auditing'),
  ('analyst', 'Analyst — read-only reporting and analytics'),
  ('moderator', 'Content and report moderation (legacy)'),
  ('support', 'Customer support operations (legacy)')
ON CONFLICT (name) DO NOTHING;

INSERT INTO admin_permissions (name, description) VALUES
  ('overview.read', 'View the overview dashboard'),
  ('analytics.read', 'View analytics'),
  ('users.read', 'View user accounts'),
  ('users.pii.read', 'See unmasked email addresses'),
  ('users.suspend', 'Restrict or suspend user accounts'),
  ('users.reinstate', 'Reinstate user accounts'),
  ('users.verify', 'Grant or revoke verification'),
  ('videos.read', 'View videos'),
  ('videos.remove', 'Restrict or remove videos'),
  ('videos.restore', 'Restore removed or restricted videos'),
  ('moderation.read', 'View reports and moderation history'),
  ('moderation.resolve', 'Work on and resolve reports'),
  ('moderation.appeals.review', 'Review appeals'),
  ('businesses.read', 'View businesses'),
  ('businesses.verify', 'Verify businesses'),
  ('businesses.suspend', 'Suspend businesses'),
  ('advertising.read', 'View advertising'),
  ('advertising.approve', 'Approve advertising'),
  ('advertising.pricing.update', 'Change advertising prices'),
  ('finance.read', 'View revenue and payments'),
  ('finance.export', 'Export financial data'),
  ('finance.refund.approve', 'Approve refunds'),
  ('notifications.create', 'Create notifications'),
  ('notifications.send', 'Send notifications'),
  ('support.read', 'View support tickets'),
  ('support.reply', 'Reply to support tickets'),
  ('support.assign', 'Assign support tickets'),
  ('admins.read', 'View administrators'),
  ('admins.invite', 'Invite administrators'),
  ('admins.manage', 'Suspend and reactivate administrators'),
  ('admins.delete', 'Permanently delete administrator accounts'),
  ('admins.roles.manage', 'Change administrator roles'),
  ('monitoring.read', 'View technical health'),
  ('security.read', 'View security dashboard and audit log'),
  ('security.investigate', 'Revoke sessions and verify the audit log'),
  ('settings.read', 'View platform settings'),
  ('settings.update', 'Change platform settings')
ON CONFLICT (name) DO NOTHING;

-- Default permission matrix. Adds missing grants; never removes any.
INSERT INTO admin_role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('platform_admin', ARRAY['overview.read','analytics.read','users.read','users.pii.read','users.suspend','users.reinstate','users.verify','videos.read','videos.remove','videos.restore','moderation.read','moderation.resolve','moderation.appeals.review','businesses.read','businesses.verify','businesses.suspend','advertising.read','finance.read','notifications.create','support.read','admins.read','monitoring.read','security.read','settings.read','settings.update']),
  ('user_manager', ARRAY['overview.read','users.read','users.pii.read','users.suspend','users.reinstate','users.verify','moderation.read']),
  ('content_moderator', ARRAY['overview.read','users.read','videos.read','videos.remove','videos.restore','moderation.read','moderation.resolve']),
  ('moderator', ARRAY['overview.read','users.read','videos.read','videos.remove','videos.restore','moderation.read','moderation.resolve']),
  ('business_manager', ARRAY['overview.read','users.read','businesses.read','businesses.verify','businesses.suspend']),
  ('advertising_manager', ARRAY['overview.read','businesses.read','advertising.read','advertising.approve','advertising.pricing.update']),
  ('finance_manager', ARRAY['overview.read','analytics.read','finance.read','finance.export','finance.refund.approve']),
  ('support_agent', ARRAY['overview.read','users.read','support.read','support.reply','support.assign']),
  ('support', ARRAY['overview.read','users.read','support.read','support.reply']),
  ('technical_admin', ARRAY['overview.read','monitoring.read','settings.read']),
  ('security_admin', ARRAY['overview.read','admins.read','security.read','security.investigate','monitoring.read']),
  ('analyst', ARRAY['overview.read','analytics.read','users.read','videos.read','moderation.read','businesses.read'])
) AS m(role_name, perms)
JOIN admin_roles r ON r.name = m.role_name
JOIN admin_permissions p ON p.name = ANY(m.perms)
ON CONFLICT DO NOTHING;

-- Super Administrator holds every permission.
INSERT INTO admin_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM admin_roles r CROSS JOIN admin_permissions p
WHERE r.name = 'super_admin'
ON CONFLICT DO NOTHING;


-- Administrator Web Push devices and alert transition state.
CREATE TABLE IF NOT EXISTS admin_push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  notify_warnings BOOLEAN NOT NULL DEFAULT TRUE,
  notify_critical BOOLEAN NOT NULL DEFAULT TRUE,
  user_agent VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_push_subscriptions_admin ON admin_push_subscriptions(admin_id);
CREATE TABLE IF NOT EXISTS admin_push_alert_state (
  alert_id VARCHAR(80) PRIMARY KEY,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  last_sent_at TIMESTAMPTZ,
  last_observed BIGINT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Persistent operational incident timeline. Each alert transition is retained.
CREATE TABLE IF NOT EXISTS admin_operational_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id VARCHAR(80) NOT NULL,
  severity VARCHAR(20) NOT NULL CHECK (severity IN ('warning','critical')),
  title VARCHAR(160) NOT NULL,
  detail TEXT NOT NULL,
  observed BIGINT,
  threshold BIGINT,
  unit VARCHAR(30),
  status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_admin_operational_incidents_status
  ON admin_operational_incidents(status, last_seen DESC);
CREATE INDEX IF NOT EXISTS idx_admin_operational_incidents_history
  ON admin_operational_incidents(first_seen DESC);


-- Phase Six Step 8: incident response workflow and immutable action timeline.
ALTER TABLE admin_operational_incidents
  ADD COLUMN IF NOT EXISTS acknowledged_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL;
ALTER TABLE admin_operational_incidents
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;
ALTER TABLE admin_operational_incidents
  ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES admin_accounts(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS admin_incident_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES admin_operational_incidents(id) ON DELETE CASCADE,
  admin_id UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  action VARCHAR(30) NOT NULL CHECK (action IN ('acknowledged','assigned','unassigned','note')),
  note VARCHAR(2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_incident_actions_timeline
  ON admin_incident_actions(incident_id, created_at DESC);
INSERT INTO admin_permissions (name, description)
VALUES ('monitoring.respond', 'Acknowledge, assign and document operational incidents')
ON CONFLICT (name) DO NOTHING;
INSERT INTO admin_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM admin_roles r CROSS JOIN admin_permissions p
WHERE r.name IN ('technical_admin','platform_admin','super_admin')
  AND p.name = 'monitoring.respond'
ON CONFLICT DO NOTHING;


-- Reopen operational incidents without losing their original recovery history.
ALTER TABLE admin_operational_incidents ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ;
ALTER TABLE admin_operational_incidents ADD COLUMN IF NOT EXISTS escalation_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE admin_operational_incidents ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;
ALTER TABLE admin_incident_actions DROP CONSTRAINT IF EXISTS admin_incident_actions_action_check;
ALTER TABLE admin_incident_actions DROP CONSTRAINT IF EXISTS admin_incident_actions_action_allowed;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_incident_actions_action_allowed') THEN
    ALTER TABLE admin_incident_actions ADD CONSTRAINT admin_incident_actions_action_allowed
      CHECK (action IN ('acknowledged','assigned','unassigned','note','reopened','escalated'));
  END IF;
END $$;
