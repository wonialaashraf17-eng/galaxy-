

const express = require("express");
const router = express.Router();
const db = require("../database/db");
const requireUser = require("../chat").requireUser;

// All notification routes require a valid Galaxy session.
router.use(requireUser);

// Get the signed-in user's notifications.
router.get("/", async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT *
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.user.id]
    );

    res.json(rows);
  } catch (error) {
    console.error("Notifications error:", error.message);

    res.status(500).json({
      error: "Could not load notifications."
    });
  }
});

// Mark one of the signed-in user's notifications as read.
router.post("/:id/read", async (req, res) => {
  try {
    await db.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE id = $1
       AND user_id = $2`,
      [req.params.id, req.user.id]
    );

    res.json({ success: true });
  } catch (error) {
    console.error("Mark notification read failed:", error.message);

    res.status(500).json({
      error: "Could not update notification."
    });
  }
});

module.exports = router;

