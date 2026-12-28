// Existing Financial view, behind the new permissions. Businesses moved to businesses.js.
const express = require("express");
const core = require("./core");

const { db } = core;
const router = express.Router();

router.get("/payments", core.requirePermission("finance.read"), core.asyncRoute(async (_req, res) => {
  const [boosts, momo] = await Promise.all([
    db.query(`SELECT id, business_id, plan, amount_cents, currency, status, starts_at, ends_at, created_at
              FROM business_boosts ORDER BY created_at DESC LIMIT 50`).catch(() => ({ rows: [] })),
    db.query(`SELECT id, tx_ref, purpose, user_id, plan, amount, currency, network, status, created_at
              FROM mobile_money_payments ORDER BY created_at DESC LIMIT 50`).catch(() => ({ rows: [] }))
  ]);
  return res.json({ boosts: boosts.rows, mobile_money: momo.rows });
}));

module.exports = router;
