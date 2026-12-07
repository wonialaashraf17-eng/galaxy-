-- Galaxy subscription payment ledger. Apply after schema.sql and videos.sql.
-- Stripe events are persisted for webhook idempotency. Subscription state is driven
-- only by signature-verified Stripe webhook events, never by browser redirects.

CREATE TABLE IF NOT EXISTS payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkout_session_id TEXT NOT NULL UNIQUE,
  status VARCHAR(30) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'payment_failed', 'expired', 'cancelled', 'past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired', 'trialing')),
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
CREATE INDEX IF NOT EXISTS idx_payment_orders_subscription
  ON payment_orders(subscription_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status
  ON payment_orders(status, updated_at DESC);
