const express = require("express");
const fs = require("fs");
const path = require("path");
const core = require("./core");

const { db } = core;
const router = express.Router();
const ready = core.ready.then(() =>
  db.query(fs.readFileSync(path.join(__dirname, "../database/social_ecosystem.sql"), "utf8"))
);

router.get("/social/overview", core.requirePermission("moderation.read"), core.asyncRoute(async (_req, res) => {
  await ready;
  const [groups, communities, hashtags, discovery, recommendations, reports] = await Promise.all([
    db.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='active')::int AS active FROM community_groups"),
    db.query("SELECT COUNT(*)::int AS total FROM community_groups"),
    db.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='muted')::int AS muted FROM galaxy_hashtags"),
    db.query("SELECT COUNT(*)::int AS items FROM galaxy_discovery_items WHERE status='active'"),
    db.query("SELECT COUNT(*)::int AS recommendations, COUNT(*) FILTER (WHERE status='paused')::int AS paused FROM galaxy_recommendation_rules"),
    db.query("SELECT COUNT(*)::int AS open FROM safety_reports WHERE status IN ('open','reviewing','awaiting_info','escalated')")
      .catch(() => ({ rows: [{ open: 0 }] }))
  ]);
  res.json({
    social: {
      groups: { total: groups.rows[0].total, active_in_period: groups.rows[0].active },
      communities: { total: communities.rows[0].total, open_reports: reports.rows[0].open },
      hashtags: { total: hashtags.rows[0].total, trending: 0, muted: hashtags.rows[0].muted },
      discovery: { items: discovery.rows[0].items },
      health: {
        recommendations: recommendations.rows[0].recommendations,
        paused_recommendations: recommendations.rows[0].paused,
        restricted_groups: 0,
        restricted_communities: 0,
        muted_hashtags: hashtags.rows[0].muted
      },
      recent_activity: []
    }
  });
}));

router.get("/social/groups", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  await ready;
  const result = await db.query(
    `SELECT c.id,c.name,c.description,c.status,c.updated_at,
      u.username AS owner_name,(SELECT COUNT(*)::int FROM community_members m WHERE m.community_id=c.id AND m.status='active') AS member_count
     FROM community_groups c JOIN users u ON u.id=c.owner_id
     ORDER BY c.updated_at DESC LIMIT $1`,
    [Math.min(100, Math.max(1, Number(req.query.limit) || 50))]
  );
  res.json({ groups: result.rows });
}));

router.get("/social/communities", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  await ready;
  const result = await db.query(
    `SELECT c.id,c.name,c.description,c.status,c.visibility AS category,c.updated_at,
      (SELECT COUNT(*)::int FROM community_members m WHERE m.community_id=c.id AND m.status='active') AS member_count,
      0 AS open_report_count
     FROM community_groups c ORDER BY c.updated_at DESC LIMIT $1`,
    [Math.min(100, Math.max(1, Number(req.query.limit) || 50))]
  );
  res.json({ communities: result.rows });
}));

router.get("/social/discovery", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  await ready;
  const result = await db.query(
    "SELECT id,target_type AS type,title,score,reason,status,updated_at FROM galaxy_discovery_items ORDER BY updated_at DESC LIMIT $1",
    [Math.min(100, Math.max(1, Number(req.query.limit) || 50))]
  );
  res.json({ items: result.rows });
}));

router.get("/social/hashtags", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  await ready;
  const result = await db.query(
    "SELECT id,name,status,updated_at,0::int AS post_count,NULL::text AS trend_direction FROM galaxy_hashtags ORDER BY updated_at DESC LIMIT $1",
    [Math.min(100, Math.max(1, Number(req.query.limit) || 50))]
  );
  res.json({ hashtags: result.rows });
}));

router.get("/social/recommendations", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  await ready;
  const result = await db.query(
    "SELECT id,target_id,target_name AS name,surface,weight,status,updated_at FROM galaxy_recommendation_rules ORDER BY updated_at DESC LIMIT $1",
    [Math.min(100, Math.max(1, Number(req.query.limit) || 50))]
  );
  res.json({ recommendations: result.rows });
}));

router.post("/social/action", core.requireAllowedOrigin, core.requirePermission("moderation.update"), core.asyncRoute(async (req, res) => {
  await ready;
  const action = String(req.body?.action || "");
  const id = String(req.body?.target_id || "").trim();
  const reason = String(req.body?.reason || "").trim();
  if (!reason) return res.status(400).json({ error: "Provide a reason for this social ecosystem action." });

  let changed = false;
  if (["restrict-group", "restore-group", "restrict-community", "restore-community"].includes(action)) {
    const status = action.startsWith("restrict") ? "restricted" : "active";
    const result = await db.query("UPDATE community_groups SET status=$2,updated_at=NOW() WHERE id=$1 RETURNING id", [id, status]);
    changed = Boolean(result.rows[0]);
  } else if (["mute-hashtag", "unmute-hashtag"].includes(action)) {
    const status = action === "mute-hashtag" ? "muted" : "active";
    let result = await db.query("UPDATE galaxy_hashtags SET status=$2,updated_at=NOW() WHERE id=$1 RETURNING id", [id, status]);
    if (!result.rows[0] && !/^[0-9a-f-]{36}$/i.test(id)) {
      result = await db.query(
        `INSERT INTO galaxy_hashtags(name,status) VALUES($1,$2)
         ON CONFLICT(name) DO UPDATE SET status=EXCLUDED.status,updated_at=NOW() RETURNING id`,
        [id.replace(/^#/, "").slice(0, 100), status]
      );
    }
    changed = Boolean(result.rows[0]);
  } else if (["remove-discovery"].includes(action)) {
    const result = await db.query("UPDATE galaxy_discovery_items SET status='removed',updated_at=NOW() WHERE id=$1 RETURNING id", [id]);
    changed = Boolean(result.rows[0]);
  } else if (["pause-recommendation", "resume-recommendation"].includes(action)) {
    const status = action === "pause-recommendation" ? "paused" : "active";
    const result = await db.query("UPDATE galaxy_recommendation_rules SET status=$2,updated_at=NOW() WHERE id=$1 RETURNING id", [id, status]);
    changed = Boolean(result.rows[0]);
  } else {
    return res.status(400).json({ error: "Unsupported social ecosystem action." });
  }

  if (!changed) return res.status(404).json({ error: "The target social ecosystem item was not found." });
  await core.audit(req, {
    action: `social.${action}`,
    targetType: action.includes("community") || action.includes("group") ? "community" : action.includes("hashtag") ? "hashtag" : "discovery",
    targetId: id,
    reason,
    details: { action }
  });
  res.json({ updated: true, action });
}));

module.exports = router;
