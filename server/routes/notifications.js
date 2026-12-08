const requireAuth =
  require("../middleware/auth");
const express = require('express');
const router = express.Router();
const db = require('../database/db');

// Get latest notifications
router.get('/', requireAuth, async (req, res) => {
  try {
    if (!req.session?.user?.id) {
      return res.status(401).json({
        error: 'Not authenticated'
      });
    }

    const userId = req.user.id;

    const { rows } = await db.query(
      `
      SELECT *
      FROM notifications
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 50
      `,
      [userId]
    );

    res.json(rows);

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: 'Failed to fetch notifications'
    });
  }
});

// Mark notification as read
router.post('/:id/read', async (req, res) => {
  try {
    const userId = req.session.user.id;

    await db.query(
      `
      UPDATE notifications
      SET is_read = true
      WHERE id = $1
      AND user_id = $2
      `,
      [req.params.id, userId]
    );

    res.json({ success: true });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: 'Failed to update notification'
    });
  }
});

module.exports = router;
