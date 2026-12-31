// Galaxy monetization reporting. Revenue is counted only from provider-confirmed events.
const express = require("express");
const fs = require("fs");
const path = require("path");
const core = require("./core");
const { db } = core;
const router = express.Router();

const ready = (async () => {
  await core.ready;
  await db.query(fs.readFileSync(path.join(__dirname, "../database/galaxy_monetization.sql"), "utf8"));
})();

router.get("/monetization/summary", core.requirePermission("finance.read"), core.asyncRoute(async (req, res) => {
  await ready;
  const days = Math.min(365, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
  const [totals, daily, settings, creators, payouts] = await Promise.all([
    db.query(`SELECT currency,
      COALESCE(SUM(gross_amount_minor),0)::text AS gross_minor,
      COALESCE(SUM(creator_share_minor),0)::text AS creator_minor,
      COALESCE(SUM(platform_share_minor),0)::text AS platform_minor,
      COUNT(*)::int AS confirmed_events
      FROM galaxy_video_ad_revenue
      WHERE status='confirmed' AND provider_occurred_at >= NOW() - ($1::int * INTERVAL '1 day')
      GROUP BY currency ORDER BY currency`, [days]),
    db.query(`SELECT DATE(provider_occurred_at) AS date, currency,
      SUM(gross_amount_minor)::text AS gross_minor,
      SUM(creator_share_minor)::text AS creator_minor,
      SUM(platform_share_minor)::text AS platform_minor,
      COUNT(*)::int AS confirmed_events
      FROM galaxy_video_ad_revenue
      WHERE status='confirmed' AND provider_occurred_at >= NOW() - ($1::int * INTERVAL '1 day')
      GROUP BY DATE(provider_occurred_at), currency ORDER BY date`, [days]),
    db.query("SELECT creator_share_percent, platform_share_percent, currency_policy, updated_at FROM galaxy_monetization_settings WHERE id=1"),
    db.query(`SELECT l.creator_id, u.username, u.display_name, l.currency,
      SUM(CASE WHEN l.entry_type IN ('earning','adjustment') THEN l.amount_minor ELSE 0 END)::text AS earned_minor,
      SUM(CASE WHEN l.entry_type IN ('payout','reversal') THEN ABS(l.amount_minor) ELSE 0 END)::text AS paid_minor,
      SUM(l.amount_minor)::text AS balance_minor
      FROM galaxy_creator_ledger l JOIN users u ON u.id=l.creator_id
      GROUP BY l.creator_id,u.username,u.display_name,l.currency
      ORDER BY SUM(l.amount_minor) DESC LIMIT 50`),
    db.query(`SELECT currency,
      COALESCE(SUM(CASE WHEN entry_type='payout' THEN ABS(amount_minor) ELSE 0 END),0)::text AS paid_minor,
      COUNT(*) FILTER (WHERE entry_type='payout')::int AS payout_entries
      FROM galaxy_creator_ledger GROUP BY currency ORDER BY currency`)
  ]);
  res.json({
    generatedAt: new Date().toISOString(), days,
    totals: totals.rows, daily: daily.rows, creators: creators.rows, payouts: payouts.rows,
    settings: settings.rows[0] || { creator_share_percent: "55.00", platform_share_percent: "45.00", currency_policy: "provider" },
    revenueSource: "provider_confirmed_only",
    providerConnected: false
  });
}));

router.get("/monetization/events", core.requirePermission("finance.read"), core.asyncRoute(async (req, res) => {
  await ready;
  const { page, limit, offset } = core.pageParams(req.query, { defaultLimit: 25, maxLimit: 100 });
  const result = await db.query(`SELECT r.id, r.provider, r.provider_event_id, r.video_id, r.creator_id,
    u.username, r.currency, r.gross_amount_minor::text, r.creator_share_minor::text,
    r.platform_share_minor::text, r.status, r.provider_occurred_at, r.received_at
    FROM galaxy_video_ad_revenue r LEFT JOIN users u ON u.id=r.creator_id
    ORDER BY r.provider_occurred_at DESC LIMIT $1 OFFSET $2`, [limit, offset]);
  const count = await db.query("SELECT COUNT(*)::int AS total FROM galaxy_video_ad_revenue");
  res.json({ events: result.rows, pagination: core.pagination(page, limit, count.rows[0].total) });
}));

module.exports = router;
