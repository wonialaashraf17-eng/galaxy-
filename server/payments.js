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

function isStripeConfigured(res) {
  if (!stripe) {
    res.status(503).json({ error: "Payments are not configured yet." });
    return false;
  }
  if (!process.env.STRIPE_SUBSCRIPTION_PRICE_ID) {
    res.status(503).json({ error: "The subscription price is not configured yet." });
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

router.post("/checkout", async (req, res) => {
  if (!isStripeConfigured(res) || !checkRequestOrigin(req, res)) return;

  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: "Please log in before starting checkout." });

    const appUrl = new URL(process.env.PUBLIC_APP_URL);
    const successUrl = new URL("/", appUrl);
    successUrl.searchParams.set("subscription", "success");
    successUrl.searchParams.set("session_id", "{CHECKOUT_SESSION_ID}");
    const cancelUrl = new URL("/", appUrl);
    cancelUrl.searchParams.set("subscription", "cancelled");

    const requestKey = req.get("idempotency-key");
    const idempotencyKey = requestKey && /^[A-Za-z0-9._:-]{8,180}$/.test(requestKey)
      ? `subscription_${user.id}_${requestKey}`
      : `subscription_${user.id}_${crypto.randomUUID()}`;

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: process.env.STRIPE_SUBSCRIPTION_PRICE_ID, quantity: 1 }],
      customer_email: user.email,
      client_reference_id: user.id,
      metadata: { galaxy_user_id: user.id, galaxy_checkout_kind: "creator_subscription" },
      subscription_data: {
        metadata: { galaxy_user_id: user.id, galaxy_checkout_kind: "creator_subscription" }
      },
      success_url: successUrl.toString(),
      cancel_url: cancelUrl.toString()
    }, { idempotencyKey });

    await pool.query(
      `INSERT INTO payment_orders (user_id, checkout_session_id, status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT (checkout_session_id) DO NOTHING`,
      [user.id, session.id]
    );

    return res.status(201).json({ checkout_url: session.url });
  } catch (error) {
    console.error("Create Stripe subscription checkout failed:", error.message);
    return res.status(500).json({ error: "Could not start subscription checkout." });
  }
});

router.get("/status", async (req, res) => {
  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: "Please log in to view subscription status." });

    const result = await pool.query(
      `SELECT checkout_session_id, subscription_id, status, created_at, updated_at
       FROM payment_orders
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [user.id]
    );
    return res.json({ subscriptions: result.rows });
  } catch (error) {
    console.error("Load subscription status failed:", error.message);
    return res.status(500).json({ error: "Could not load subscription status." });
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

    const checkoutStatuses = {
      "checkout.session.completed": "active",
      "checkout.session.async_payment_succeeded": "active",
      "checkout.session.async_payment_failed": "payment_failed",
      "checkout.session.expired": "expired"
    };
    const checkoutStatus = checkoutStatuses[event.type];
    if (checkoutStatus && event.data.object?.metadata?.galaxy_checkout_kind === "business_boost") {
      // One-time Discover boost payments live in business_boosts, not payment_orders.
      await require("./business").applyBoostCheckout(client, event.data.object, checkoutStatus);
    } else if (checkoutStatus) {
      const session = event.data.object;
      const status = checkoutStatus === "active"
        ? (session.payment_status === "paid" || session.payment_status === "no_payment_required" ? "active" : "pending")
        : checkoutStatus;
      await client.query(
        `UPDATE payment_orders
         SET status = $1,
             subscription_id = COALESCE($2, subscription_id),
             updated_at = NOW()
         WHERE checkout_session_id = $3`,
        [status, session.subscription || null, session.id]
      );
    } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
      const subscription = event.data.object;
      const status = event.type === "customer.subscription.deleted" ? "cancelled" : subscription.status;
      await client.query(
        `UPDATE payment_orders SET status = $1, updated_at = NOW()
         WHERE subscription_id = $2`,
        [status, subscription.id]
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
