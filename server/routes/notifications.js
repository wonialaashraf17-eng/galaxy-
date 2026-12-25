
const express = require("express");
const router = express.Router();
const db = require("../database/db");
const requireUser = require("../chat").requireUser;

router.use(requireUser);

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

module.exports = router;

