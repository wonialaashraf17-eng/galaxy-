const express = require("express");
const pool = require("../database/db");
const { requireUser } = require("../chat");
const controls = require("../platform-controls");

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_TARGET_TYPES = new Set([
  "video",
  "comment",
  "user",
  "message",
  "business",
  "business_post"
]);
const VALID_REASONS = new Set([
  "spam",
  "harassment",
  "hate_speech",
  "nudity",
  "violence",
  "scam",
  "impersonation",
  "other"
]);

// Priority for new reports, set in Control Center (Platform Settings).
async function reportPriority() {
  await require("../routes/admin").ready;
  const value = await controls.getSetting("moderation.default_priority");
  return ["low", "normal", "high", "urgent"].includes(value) ? value : "normal";
}

router.use(requireUser);

// Submit a moderation report for content or an account.
router.post("/reports", async (req, res) => {
  const targetType = String(req.body.targetType || req.body.target_type || "").trim().toLowerCase();
  const targetId = String(req.body.targetId || req.body.target_id || "").trim();
  const reason = String(req.body.reason || "other").trim().toLowerCase();
  const details = String(req.body.details || "").trim().slice(0, 1000);

  if (!VALID_TARGET_TYPES.has(targetType)) {
    return res.status(400).json({ error: "Invalid report target type." });
  }
  if (!targetId || targetId.length > 120) {
    return res.status(400).json({ error: "Invalid report target." });
  }
  if (!VALID_REASONS.has(reason)) {
    return res.status(400).json({ error: "Choose a valid report reason." });
  }

  try {
    const duplicate = await pool.query(
      `SELECT id FROM user_reports
       WHERE reporter_id = $1 AND target_type = $2 AND target_id = $3 AND status = 'open'
       LIMIT 1`,
      [req.user.id, targetType, targetId]
    );
    if (duplicate.rows[0]) {
      return res.json({ ok: true, reportId: duplicate.rows[0].id, alreadyReported: true });
    }

    const result = await pool.query(
      `INSERT INTO user_reports (reporter_id, target_type, target_id, reason, details, priority)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, status, created_at`,
      [req.user.id, targetType, targetId, reason, details, await reportPriority()]
    );

    return res.status(201).json({ ok: true, report: result.rows[0] });
  } catch (error) {
    console.error("Create report failed:", error.message);
    return res.status(500).json({ error: "Could not submit report." });
  }
});

// List users blocked by the current user.
router.get("/blocks", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT b.blocked_id AS id, u.username, u.display_name, u.avatar_url, b.created_at
       FROM user_blocks b
       JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = $1
       ORDER BY b.created_at DESC
       LIMIT 200`,
      [req.user.id]
    );
    return res.json({ blocks: result.rows });
  } catch (error) {
    console.error("List blocks failed:", error.message);
    return res.status(500).json({ error: "Could not load blocked users." });
  }
});

// Block a user.
router.post("/blocks/:userId", async (req, res) => {
  const blockedId = String(req.params.userId || "").trim();
  if (!UUID_RE.test(blockedId)) {
    return res.status(400).json({ error: "Invalid user ID." });
  }
  if (blockedId === req.user.id) {
    return res.status(400).json({ error: "You cannot block yourself." });
  }

  try {
    await pool.query(
      `INSERT INTO user_blocks (blocker_id, blocked_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [req.user.id, blockedId]
    );
    return res.json({ ok: true, blocked: true });
  } catch (error) {
    console.error("Block user failed:", error.message);
    return res.status(500).json({ error: "Could not block user." });
  }
});

// Unblock a user.
router.delete("/blocks/:userId", async (req, res) => {
  const blockedId = String(req.params.userId || "").trim();
  if (!UUID_RE.test(blockedId)) {
    return res.status(400).json({ error: "Invalid user ID." });
  }

  try {
    await pool.query(
      `DELETE FROM user_blocks
       WHERE blocker_id = $1 AND blocked_id = $2`,
      [req.user.id, blockedId]
    );
    return res.json({ ok: true, blocked: false });
  } catch (error) {
    console.error("Unblock user failed:", error.message);
    return res.status(500).json({ error: "Could not unblock user." });
  }
});

module.exports = router;
