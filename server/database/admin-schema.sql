
-- GALAXY CONTROL CENTER
-- Separate administrator database structure

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Administrator accounts
CREATE TABLE IF NOT EXISTS admin_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  display_name VARCHAR(100) NOT NULL,
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  two_factor_secret_encrypted TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

-- 2. Administrator roles
CREATE TABLE IF NOT EXISTS admin_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(50) NOT NULL UNIQUE,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Administrator permissions
CREATE TABLE IF NOT EXISTS admin_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL UNIQUE,
  description TEXT
);

-- 4. Assign roles to administrators
CREATE TABLE IF NOT EXISTS admin_account_roles (
  admin_id UUID NOT NULL REFERENCES admin_accounts(id)
    ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES admin_roles(id)
    ON DELETE CASCADE,
  PRIMARY KEY (admin_id, role_id)
);

-- 5. Assign permissions to roles
CREATE TABLE IF NOT EXISTS admin_role_permissions (
  role_id UUID NOT NULL REFERENCES admin_roles(id)
    ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES admin_permissions(id)
    ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

-- 6. Independent administrator sessions
CREATE TABLE IF NOT EXISTS admin_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admin_accounts(id)
    ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ
);

-- 7. Administrator audit logs
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID REFERENCES admin_accounts(id)
    ON DELETE SET NULL,
  action VARCHAR(100) NOT NULL,
  target_type VARCHAR(100),
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Default roles
INSERT INTO admin_roles (name, description)
VALUES
  ('super_admin', 'Full platform administration'),
  ('moderator', 'Content and report moderation'),
  ('support', 'Customer support operations')
ON CONFLICT (name) DO NOTHING;

-- Default permissions
INSERT INTO admin_permissions (name, description)
VALUES
  ('dashboard.view', 'View administration dashboard'),
  ('users.view', 'View Galaxy users'),
  ('users.manage', 'Manage Galaxy user accounts'),
  ('videos.view', 'View uploaded videos'),
  ('videos.moderate', 'Moderate uploaded videos'),
  ('reports.view', 'View user reports'),
  ('reports.manage', 'Resolve user reports'),
  ('payments.view', 'View payment records'),
  ('analytics.view', 'View platform analytics'),
  ('admins.view', 'View administrators'),
  ('admins.manage', 'Manage administrator accounts'),
  ('security.view', 'View security information'),
  ('settings.manage', 'Manage platform settings'),
  ('audit.view', 'View administrative audit logs')
ON CONFLICT (name) DO NOTHING;

-- Indexes
CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin
  ON admin_sessions(admin_id);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expiry
  ON admin_sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_admin_audit_admin
  ON admin_audit_logs(admin_id);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created
  ON admin_audit_logs(created_at DESC);
