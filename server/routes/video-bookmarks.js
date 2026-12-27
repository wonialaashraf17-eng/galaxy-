const express = require("express");
const crypto = require("crypto");
const pool = require("../database/db");
const privacy = require("../privacy");

const router = express.Router();

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Authenticate using Galaxy's existing cookie system.
async function requireUser(req, res, next) {
  try {
    const cookies = (req.headers.cookie || "").split(";");

    const sessionCookie = cookies.find(cookie =>
      cookie.trim().startsWith("galaxy_session=")
    );

    const token = sessionCookie
      ? sessionCookie.trim().slice("galaxy_session=".length)
      : null;

    if (!token) {
      return res.status(401).json({
        error: "Please log in first."
      });
    }

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const result = await pool.query(
      `
      SELECT u.id
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > NOW()
        AND u.is_active = TRUE
      LIMIT 1
      `,
      [tokenHash]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: "Session expired."
      });
    }

    req.user = result.rows[0];
    next();

  } catch (error) {
    console.error("Bookmark auth failed:", error.message);
    res.status(500).json({
      error: "Authentication failed."
    });
  }
}

router.use(requireUser);
router.use(privacy.waitReady);
// Get saved videos with video details
router.get("/bookmarks", async (req, res) => {
  try {
    const result = await pool.query(
      `
      SELECT
        b.video_id,
        b.created_at,
        v.video_url,
        v.caption,
        u.username,
        u.display_name
      FROM video_bookmarks b
      JOIN videos v
        ON v.id = b.video_id
      JOIN users u
        ON u.id = v.user_id
      WHERE b.user_id = $1
        AND v.moderation_status <> 'removed'
        AND ${privacy.canSeeSql("videos", "v.user_id", "$1")}
      ORDER BY b.created_at DESC
      LIMIT 100
      `,
      [req.user.id]
    );

    res.json({
      bookmarks: result.rows
    });

  } catch (error) {
    console.error("Load bookmarks failed:", error.message);

    res.status(500).json({
      error: "Could not load saved videos."
    });
  }
});



// Save video
router.post("/:id/bookmark", async (req, res) => {
  if (!uuidPattern.test(req.params.id)) {
    return res.status(400).json({
      error: "Invalid video ID."
    });
  }

  try {
    await pool.query(
      `
      INSERT INTO video_bookmarks (user_id, video_id)
      VALUES ($1, $2)
      ON CONFLICT (user_id, video_id)
      DO NOTHING
      `,
      [req.user.id, req.params.id]
    );

    res.json({
      saved: true
    });

  } catch (error) {
    console.error("Save bookmark failed:", error.message);

    if (error.code === "23503") {
      return res.status(404).json({
        error: "Video not found."
      });
    }

    res.status(500).json({
      error: "Could not save video."
    });
  }
});

// Remove saved video
router.delete("/:id/bookmark", async (req, res) => {
  if (!uuidPattern.test(req.params.id)) {
    return res.status(400).json({
      error: "Invalid video ID."
    });
  }

  try {
    await pool.query(
      `
      DELETE FROM video_bookmarks
      WHERE user_id = $1
        AND video_id = $2
      `,
      [req.user.id, req.params.id]
    );

    res.json({
      saved: false
    });

  } catch (error) {
    console.error("Remove bookmark failed:", error.message);

    res.status(500).json({
      error: "Could not remove saved video."
    });
  }
});

module.exports = router;
