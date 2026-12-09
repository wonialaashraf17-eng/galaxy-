const crypto = require("crypto");
const db = require("../database/db");

const COOKIE_NAME = "galaxy_session";

function hashToken(token) {
  return crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");
}

function readCookie(req, name) {
  const cookies = (req.headers.cookie || "").split(";");

  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");

    if (separator < 0) continue;

    const key = cookie.slice(0, separator).trim();
    const value = cookie.slice(separator + 1).trim();

    if (key === name) return value;
  }

  return null;
}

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
