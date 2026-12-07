-- Galaxy Stripe payment ledger. Apply after schema.sql and videos.sql.
-- Stripe events are persisted for webhook idempotency; order state is driven only by
-- signature-verified Stripe webhook events, never by a browser redirect.

CREATE TABLE IF NOT EXISTS payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkout_session_id TEXT NOT NULL UNIQUE,
  checkout_kind VARCHAR(40) NOT NULL CHECK (checkout_kind IN ('creator_subscription', 'tip')),
  checkout_mode VARCHAR(20) NOT NULL CHECK (checkout_mode IN ('subscription', 'payment')),
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'failed', 'expired')),
  payment_intent_id TEXT,
  subscription_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stripe_events (
  event_id TEXT PRIMARY KEY,
  event_type VARCHAR(120) NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created
  ON payment_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status
  ON payment_orders(status, updated_at DESC);
