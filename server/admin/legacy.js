// Existing Business and Financial views, now behind the new permissions.
const express = require("express");
const core = require("./core");

const { db } = core;
const router = express.Router();

router.get("/businesses", core.requirePermission("businesses.read"), core.asyncRoute(async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const result = await db.query(
    `SELECT b.user_id AS id, b.name, b.category, b.city, b.country, b.is_listed, b.is_verified, b.created_at, b.updated_at, u.username
     FROM business_profiles b JOIN users u ON u.id = b.user_id ORDER BY b.updated_at DESC LIMIT $1`, [limit]
  ).catch(() => ({ rows: [] }));
  return res.json({ businesses: result.rows });
}));

router.patch("/businesses/:id/verify", core.requireAllowedOrigin, core.requirePermission("businesses.verify"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid business ID." });
  const isVerified = Boolean(req.body?.is_verified);
  const result = await db.query(
    "UPDATE business_profiles SET is_verified = $2, updated_at = NOW() WHERE user_id = $1 RETURNING user_id AS id, name, is_verified",
    [req.params.id, isVerified]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Business not found." });
  await core.audit(req, { action: isVerified ? "business.verified" : "business.unverified", targetType: "business", targetId: req.params.id });
  return res.json({ business: result.rows[0] });
}));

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
