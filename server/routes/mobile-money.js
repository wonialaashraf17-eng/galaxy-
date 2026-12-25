const express = require("express");
const crypto = require("crypto");
const pool = require("../database/db");
const { requireUser } = require("../chat");

const router = express.Router();

const SUPPORTED_CURRENCIES = new Set(["UGX", "KES", "TZS", "RWF", "GHS", "ZMW"]);
const DEFAULT_BOOST_PRICES_UGX = {
  "3d": { days: 3, amount: 18000 },
  "7d": { days: 7, amount: 35000 },
  "30d": { days: 30, amount: 105000 }
};

function getBoostPlans() {
  try {
    if (process.env.MOMO_BOOST_PLANS) return JSON.parse(process.env.MOMO_BOOST_PLANS);
  } catch {
    console.error("MOMO_BOOST_PLANS is not valid JSON; using defaults.");
  }
  return DEFAULT_BOOST_PRICES_UGX;
}

function getFlwSecret() {
  return (process.env.FLUTTERWAVE_SECRET_KEY || "").trim();
}

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ""));
  const bufB = Buffer.from(String(b || ""));
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Public status so clients can show Mobile Money only when configured.
router.get("/config", (_req, res) => {
  res.json({
    enabled: Boolean(getFlwSecret()),
    provider: "flutterwave",
    currencies: [...SUPPORTED_CURRENCIES],
    networks: ["MTN", "AIRTEL"],
    boostPlans: getBoostPlans()
  });
});

// Initiate a Mobile Money payment (MTN MoMo / Airtel Money via Flutterwave).
router.post("/initiate", requireUser, async (req, res) => {
  const secretKey = getFlwSecret();
  if (!secretKey) {
    return res.status(503).json({
      error: "Mobile Money payments are not configured yet. Add FLUTTERWAVE_SECRET_KEY and FLUTTERWAVE_WEBHOOK_HASH."
    });
  }

  const purpose = String(req.body.purpose || "business_boost").trim();
  const plan = String(req.body.plan || "7d").trim();
  const currency = String(req.body.currency || "UGX").trim().toUpperCase();
  const network = String(req.body.network || "MTN").trim().toUpperCase();
  const phoneNumber = String(req.body.phone_number || req.body.phoneNumber || "").replace(/[^\d+]/g, "");

  if (!["business_boost", "subscription"].includes(purpose)) {
    return res.status(400).json({ error: "Invalid payment purpose." });
  }
  if (!SUPPORTED_CURRENCIES.has(currency)) {
    return res.status(400).json({ error: "Unsupported Mobile Money currency." });
  }
  if (!phoneNumber || phoneNumber.length < 9 || phoneNumber.length > 16) {
    return res.status(400).json({ error: "Enter a valid Mobile Money phone number." });
  }

  let amount = Number(process.env.MOMO_SUBSCRIPTION_AMOUNT_UGX || 15000);
  if (purpose === "business_boost") {
    const planInfo = getBoostPlans()[plan];
    if (!planInfo) return res.status(400).json({ error: "Invalid boost plan." });
    amount = Number(planInfo.amount);
  }

  const txRef = `galaxy-${purpose}-${crypto.randomUUID()}`;
  const publicUrl = (process.env.PUBLIC_APP_URL || "https://galaxy-i262.onrender.com").replace(/\/$/, "");

  try {
    const userRes = await pool.query("SELECT email, display_name FROM users WHERE id = $1", [req.user.id]);
    const userRow = userRes.rows[0];
    if (!userRow?.email) return res.status(404).json({ error: "Account email not found." });

    await pool.query(
      `INSERT INTO mobile_money_payments
         (tx_ref, provider, purpose, user_id, business_id, plan, phone_number, network, amount, currency, status)
       VALUES ($1, 'flutterwave', $2, $3, $4, $5, $6, $7, $8, $9, 'pending')`,
      [
        txRef,
        purpose,
        req.user.id,
        purpose === "business_boost" ? req.user.id : null,
        plan,
        phoneNumber,
        network,
        amount,
        currency
      ]
    );

    const response = await fetch("https://api.flutterwave.com/v3/payments", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        tx_ref: txRef,
        amount,
        currency,
        redirect_url: `${publicUrl}/?payment=complete`,
        payment_options: "mobilemoneyuganda,mobilemoneykenya,mobilemoneyrwanda,mobilemoneyghana,mobilemoneytanzania",
        customer: {
          email: userRow.email,
          phonenumber: phoneNumber,
          name: userRow.display_name || req.user.username
        },
        customizations: {
          title: "Galaxy",
          description: purpose === "business_boost" ? `Discover boost (${plan})` : "Galaxy subscription"
        },
        meta: { purpose, plan, network, userId: req.user.id }
      })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.status !== "success" || !data.data?.link) {
      await pool.query(
        "UPDATE mobile_money_payments SET status = 'failed', raw_event = $2, updated_at = NOW() WHERE tx_ref = $1",
        [txRef, JSON.stringify(data)]
      );
      return res.status(502).json({ error: data.message || "Could not start Mobile Money checkout." });
    }

    return res.status(201).json({
      tx_ref: txRef,
      checkout_url: data.data.link,
      amount,
      currency
    });
  } catch (error) {
    console.error("Mobile Money initiate failed:", error.message);
    return res.status(500).json({ error: "Could not start Mobile Money payment." });
  }
});

// Verify Flutterwave webhook signature and activate business boosts idempotently.
router.post("/webhook", async (req, res) => {
  const expectedHash = (process.env.FLUTTERWAVE_WEBHOOK_HASH || "").trim();
  const signature = req.headers["verif-hash"];
  if (!expectedHash || !safeCompare(signature, expectedHash)) {
    return res.status(401).json({ error: "Invalid webhook signature." });
  }

  const payload = req.body || {};
  const eventData = payload.data || {};
  const txRef = String(eventData.tx_ref || "").trim();
  const rawStatus = String(eventData.status || "").toLowerCase();
  if (!txRef) return res.status(400).json({ error: "Missing tx_ref." });

  const status = rawStatus === "successful" ? "successful" : rawStatus === "cancelled" ? "cancelled" : "failed";

  try {
    const updated = await pool.query(
      `UPDATE mobile_money_payments
       SET status = $2,
           provider_tx_id = $3,
           raw_event = $4,
           updated_at = NOW()
       WHERE tx_ref = $1
         AND status <> 'successful'
       RETURNING id, purpose, user_id, business_id, plan, amount, currency`,
      [txRef, status, eventData.id ? String(eventData.id) : null, JSON.stringify(payload)]
    );

    const payment = updated.rows[0];
    if (payment && status === "successful" && payment.purpose === "business_boost" && payment.business_id) {
      const planInfo = getBoostPlans()[payment.plan];
      const days = Number(planInfo?.days) || 7;
      await pool.query(
        `INSERT INTO business_boosts
           (business_id, plan, days, amount_cents, currency, checkout_session_id, status, starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', NOW(), NOW() + ($3 || ' days')::interval)
         ON CONFLICT (checkout_session_id) DO NOTHING`,
        [
          payment.business_id,
          payment.plan,
          days,
          Math.round(Number(payment.amount) * 100),
          payment.currency.toLowerCase(),
          txRef
        ]
      );
    }

    return res.json({ ok: true });
  } catch (error) {
    console.error("Mobile Money webhook failed:", error.message);
    return res.status(500).json({ error: "Webhook processing failed." });
  }
});

module.exports = router;
