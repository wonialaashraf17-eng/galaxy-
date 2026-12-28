-- Galaxy Control Center: business verification requests, their documents,
-- and a per-business trail of every owner and administrator step.
-- Safe to run repeatedly; runs after business_discover.sql and
-- admin_control_center.sql.

CREATE TABLE IF NOT EXISTS business_verification_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES business_profiles(user_id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_review', 'needs_info', 'approved', 'rejected', 'withdrawn')),
  legal_name VARCHAR(160) NOT NULL,
  registration_number VARCHAR(80) NOT NULL DEFAULT '',
  registration_country VARCHAR(80) NOT NULL DEFAULT '',
  owner_note VARCHAR(1000) NOT NULL DEFAULT '',
  info_request VARCHAR(1000),
  decision_reason VARCHAR(1000),
  assigned_to UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  reviewed_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- A business has at most one open request at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bvr_one_open
  ON business_verification_requests(business_id) WHERE status IN ('pending', 'in_review', 'needs_info');
CREATE INDEX IF NOT EXISTS idx_bvr_status ON business_verification_requests(status, submitted_at);
CREATE INDEX IF NOT EXISTS idx_bvr_business ON business_verification_requests(business_id, submitted_at DESC);

-- Documents are stored in the database, never on a public URL, and are only
-- served to administrators who can verify businesses.
CREATE TABLE IF NOT EXISTS business_verification_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES business_verification_requests(id) ON DELETE CASCADE,
  business_id UUID NOT NULL,
  doc_type VARCHAR(20) NOT NULL
    CHECK (doc_type IN ('registration', 'tax', 'owner_id', 'address', 'license', 'other')),
  file_name VARCHAR(200) NOT NULL,
  mime_type VARCHAR(60) NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  sha256 CHAR(64) NOT NULL,
  content BYTEA NOT NULL,
  review_status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'accepted', 'rejected')),
  review_note VARCHAR(500),
  reviewed_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bvd_request ON business_verification_documents(request_id, uploaded_at);

-- Business trail: kept even after the business itself is deleted.
CREATE TABLE IF NOT EXISTS business_admin_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL,
  request_id UUID,
  document_id UUID,
  actor_type VARCHAR(10) NOT NULL CHECK (actor_type IN ('admin', 'owner', 'system')),
  actor_admin_id UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
  actor_user_id UUID,
  action VARCHAR(60) NOT NULL,
  previous_status VARCHAR(30),
  new_status VARCHAR(30),
  reason VARCHAR(1000),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bae_business ON business_admin_events(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bae_request ON business_admin_events(request_id, created_at DESC);
