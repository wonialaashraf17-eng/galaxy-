
const express = require("express");
const router = express.Router();
const db = require("../database/db");
const requireUser = require("../chat").requireUser;
const notificationPreferences = require("../notification-preferences");

router.use(requireUser);
router.use(async (_req, res, next) => {
  try {
    await notificationPreferences.ready;
    next();
  } catch {
    res.status(503).json({ error: "Notification preferences are temporarily unavailable." });
  }
});

// =====================================
// GET NOTIFICATIONS
// =====================================

// Lightweight check the bell polls, so it only shows up when something new arrives.
router.get("/unread-count", async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS unread_count
       FROM notifications
       WHERE user_id = $1 AND is_read = FALSE`,
      [req.user.id]
    );
    res.json({ unread_count: rows[0]?.unread_count || 0 });
  } catch (error) {
    console.error("Could not count notifications:", error.message);
    res.status(500).json({ error: "Could not load notifications." });
  }
});

router.get("/", async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT
         id,
         user_id,
         actor_id,
         type,
         data,
         is_read,
         created_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.user.id]
    );

    const unreadResult = await db.query(
      `SELECT COUNT(*)::int AS unread_count
       FROM notifications
       WHERE user_id = $1
         AND is_read = FALSE`,
      [req.user.id]
    );

    res.json({
      notifications: rows,
      unread_count: unreadResult.rows[0].unread_count
    });

  } catch (error) {
    console.error("Notifications error:", error.message);

    res.status(500).json({
      error: "Could not load notifications."
    });
  }
});

// =====================================
// MARK ONE NOTIFICATION AS READ
// =====================================

router.post("/:id/read", async (req, res) => {
  try {
    const result = await db.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE id = $1
         AND user_id = $2
       RETURNING id`,
      [req.params.id, req.user.id]
    );

    if (!result.rowCount) {
      return res.status(404).json({
        error: "Notification not found."
      });
    }

    res.json({
      success: true
    });

  } catch (error) {
    console.error("Mark notification read failed:", error.message);

    res.status(500).json({
      error: "Could not update notification."
    });
  }
});

// =====================================
// MARK ALL NOTIFICATIONS AS READ
// =====================================

router.post("/read-all", async (req, res) => {
  try {
    await db.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE user_id = $1
         AND is_read = FALSE`,
      [req.user.id]
    );

    res.json({
      success: true
    });

  } catch (error) {
    console.error("Mark all notifications read failed:", error.message);

    res.status(500).json({
      error: "Could not update notifications."
    });
  }
});

// =====================================
// NOTIFICATION PREFERENCES
// =====================================

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

router.get("/preferences", async (req, res) => {
  try {
    const result = await db.query(
      `SELECT messages_enabled, likes_enabled, comments_enabled, follows_enabled,
              push_enabled, quiet_hours_start, quiet_hours_end
       FROM notification_preferences
       WHERE user_id = $1`,
      [req.user.id]
    );
    res.json({
      preferences: result.rows[0] || {
        messages_enabled: true,
        likes_enabled: true,
        comments_enabled: true,
        follows_enabled: true,
        push_enabled: true,
        quiet_hours_start: null,
        quiet_hours_end: null
      }
    });
  } catch (error) {
    console.error("Load notification preferences failed:", error.message);
    res.status(500).json({ error: "Could not load notification preferences." });
  }
});

router.put("/preferences", async (req, res) => {
  const b = req.body || {};
  const quietStart = b.quiet_hours_start ? String(b.quiet_hours_start).trim() : null;
  const quietEnd = b.quiet_hours_end ? String(b.quiet_hours_end).trim() : null;
  if ((quietStart && !TIME_RE.test(quietStart)) || (quietEnd && !TIME_RE.test(quietEnd))) {
    return res.status(400).json({ error: "Quiet hours must use HH:MM (24-hour) format." });
  }

  try {
    const result = await db.query(
      `INSERT INTO notification_preferences
         (user_id, messages_enabled, likes_enabled, comments_enabled, follows_enabled, push_enabled, quiet_hours_start, quiet_hours_end, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         messages_enabled = EXCLUDED.messages_enabled,
         likes_enabled = EXCLUDED.likes_enabled,
         comments_enabled = EXCLUDED.comments_enabled,
         follows_enabled = EXCLUDED.follows_enabled,
         push_enabled = EXCLUDED.push_enabled,
         quiet_hours_start = EXCLUDED.quiet_hours_start,
         quiet_hours_end = EXCLUDED.quiet_hours_end,
         updated_at = NOW()
       RETURNING messages_enabled, likes_enabled, comments_enabled, follows_enabled,
                 push_enabled, quiet_hours_start, quiet_hours_end`,
      [
        req.user.id,
        b.messages_enabled !== false,
        b.likes_enabled !== false,
        b.comments_enabled !== false,
        b.follows_enabled !== false,
        b.push_enabled !== false,
        quietStart,
        quietEnd
      ]
    );
    res.json({ ok: true, preferences: result.rows[0] });
  } catch (error) {
    console.error("Save notification preferences failed:", error.message);
    res.status(500).json({ error: "Could not save notification preferences." });
  }
});

module.exports = router;

