const express = require('express');
const router = express.Router();
const db = require('../database/db');

router.get('/', async (req, res) => {
  try {
    const userId =
      '3283b45b-5556-4264-b04d-b728d97a3125';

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
    console.error('Notifications Error:', err);

    res.status(500).json({
      error: err.message
    });
  }
});

router.post('/:id/read', async (req, res) => {
  try {
    const userId =
      '3283b45b-5556-4264-b04d-b728d97a3125';

    await db.query(
      `
      UPDATE notifications
      SET is_read = true
      WHERE id = $1
      AND user_id = $2
      `,
      [req.params.id, userId]
    );

    res.json({
      success: true
    });

  } catch (err) {
    console.error('Read Error:', err);

    res.status(500).json({
      error: err.message
    });
  }
});

module.exports = router;

