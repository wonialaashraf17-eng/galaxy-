const express = require("express");
const crypto = require("crypto");
const Stripe = require("stripe");
const pool = require("./database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCookie(req, name) {
  for (const cookie of (req.headers.cookie || "").split(";")) {
    const separator = cookie.indexOf("=");
    if (separator >= 0 && cookie.slice(0, separator).trim() === name) {
      return cookie.slice(separator + 1).trim();
    }
  }
  return null;
}

async function getUser(req) {
  const token = getCookie(req, COOKIE_NAME);
  if (!token) return null;
  const result = await pool.query(
    `SELECT u.id, u.email
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE
     LIMIT 1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}

function requireConfiguredStripe(res) {
  if (!stripe) {
    res.status(503).json({ error: "Payments are not configured yet." });
    return false;
  }
  return true;
}

function checkRequestOrigin(req, res) {
  const configuredUrl = process.env.PUBLIC_APP_URL;
  if (!configuredUrl) {
    res.status(503).json({ error: "Payment return URLs are not configured." });
    return false;
  }

  let expectedOrigin;
  try {
    expectedOrigin = new URL(configuredUrl).origin;
  } catch (_error) {
    res.status(503).json({ error: "PUBLIC_APP_URL must be a valid absolute URL." });
    return false;
  }

  const origin = req.get("origin");
  if (origin && origin !== expectedOrigin) {
    res.status(403).json({ error: "Request origin is not allowed." });
    return false;
  }
  return true;
}

const checkoutOptions = {
  creator_subscription: {
    mode: "subscription",
    priceEnv: "STRIPE_SUBSCRIPTION_PRICE_ID"
  },
  tip: {
    mode: "payment",
    priceEnv: "STRIPE_TIP_PRICE_ID"
  }
};

router.post("/checkout", async (req, res) => {
  if (!requireConfiguredStripe(res) || !checkRequestOrigin(req, res)) return;

  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: "Please log in before starting checkout." });

    const kind = String(req.body.kind || "");
    const offer = checkoutOptions[kind];
    if (!offer) {
      return res.status(400).json({ error: "Choose a supported payment option." });
    }

    const price = process.env[offer.priceEnv];
    if (!price) {
      return res.status(503).json({ error: `Payment option '${kind}' is not configured yet.` });
    }

    const appUrl = new URL(process.env.PUBLIC_APP_URL);
    const successUrl = new URL("/", appUrl);
    successUrl.searchParams.set("payment", "success");
    successUrl.searchParams.set("session_id", "{CHECKOUT_SESSION_ID}");
    const cancelUrl = new URL("/", appUrl);
    cancelUrl.searchParams.set("payment", "cancelled");

    const idempotencyInput = req.get("idempotency-key");
    const idempotencyKey = idempotencyInput && /^[A-Za-z0-9._:-]{8,180}$/.test(idempotencyInput)
      ? `checkout_${user.id}_${idempotencyInput}`
      : `checkout_${user.id}_${crypto.randomUUID()}`;

    const session = await stripe.checkout.sessions.create({
      mode: offer.mode,
      line_items: [{ price, quantity: 1 }],
      customer_email: user.email,
      client_reference_id: user.id,
      metadata: { galaxy_user_id: user.id, galaxy_checkout_kind: kind },
      ...(offer.mode === "subscription"
        ? { subscription_data: { metadata: { galaxy_user_id: user.id, galaxy_checkout_kind: kind } } }
        : { payment_intent_data: { metadata: { galaxy_user_id: user.id, galaxy_checkout_kind: kind } } }),
      success_url: successUrl.toString(),
      cancel_url: cancelUrl.toString()
    }, { idempotencyKey });

    await pool.query(
      `INSERT INTO payment_orders
         (user_id, checkout_session_id, checkout_kind, checkout_mode, status)
       VALUES ($1, $2, $3, $4, 'pending')
       ON CONFLICT (checkout_session_id) DO NOTHING`,
      [user.id, session.id, kind, offer.mode]
    );

    return res.status(201).json({ checkout_url: session.url });
  } catch (error) {
    console.error("Create Stripe checkout failed:", error.message);
    return res.status(500).json({ error: "Could not start checkout." });
  }
});

router.get("/status", async (req, res) => {
  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: "Please log in to view payment status." });

    const result = await pool.query(
      `SELECT checkout_session_id, checkout_kind, checkout_mode, status, created_at, updated_at
       FROM payment_orders
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [user.id]
    );
    return res.json({ payments: result.rows });
  } catch (error) {
    console.error("Load payment status failed:", error.message);
    return res.status(500).json({ error: "Could not load payment status." });
  }
});

async function webhookHandler(req, res) {
  if (!stripe) return res.status(503).send("Payments are not configured.");
  if (!process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).send("Webhook verification is not configured.");

  const signature = req.get("stripe-signature");
  if (!signature || !Buffer.isBuffer(req.body)) {
    return res.status(400).send("Invalid webhook request.");
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (error) {
    console.warn("Stripe webhook signature verification failed:", error.message);
    return res.status(400).send("Invalid webhook signature.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO stripe_events (event_id, event_type)
       VALUES ($1, $2)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [event.id, event.type]
    );

    if (!inserted.rowCount) {
      await client.query("COMMIT");
      return res.json({ received: true, duplicate: true });
    }

    const checkoutEvents = {
      "checkout.session.completed": "completed",
      "checkout.session.async_payment_succeeded": "completed",
      "checkout.session.async_payment_failed": "failed",
      "checkout.session.expired": "expired"
    };
    const nextStatus = checkoutEvents[event.type];
    if (nextStatus) {
      const session = event.data.object;
      const status = nextStatus === "completed"
        ? (session.payment_status === "paid" || session.payment_status === "no_payment_required" ? "paid" : "pending")
        : nextStatus;
      await client.query(
        `UPDATE payment_orders
         SET status = $1,
             payment_intent_id = COALESCE($2, payment_intent_id),
             subscription_id = COALESCE($3, subscription_id),
             updated_at = NOW()
         WHERE checkout_session_id = $4`,
        [status, session.payment_intent || null, session.subscription || null, session.id]
      );
    }

    await client.query("COMMIT");
    return res.json({ received: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Process Stripe webhook failed:", error.message);
    return res.status(500).send("Webhook processing failed.");
  } finally {
    client.release();
  }
}

module.exports = { router, webhookHandler };
