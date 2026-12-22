const express = require("express");
const crypto = require("crypto");
const multer = require("multer");
const pool = require("./database/db");
const privacy = require("./privacy");
const { v2: cloudinary } = require("cloudinary");
const { Readable } = require("stream");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!file.mimetype || !file.mimetype.startsWith("video/")) {
      return callback(new Error("Choose a valid video file."));
    }
    callback(null, true);
  }
});

function uploadVideoToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { resource_type: "video", folder: "galaxy/videos" },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );

    Readable.from(buffer).pipe(stream);
  });
}

function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function getCookie(req, name) {
  for (const cookie of (req.headers.cookie || "").split(";")) {
    const separator = cookie.indexOf("=");
    if (separator >= 0 && cookie.slice(0, separator).trim() === name) return cookie.slice(separator + 1).trim();
  }
  return null;
}
async function findUser(req) {
  const token = getCookie(req, COOKIE_NAME);
  if (!token) return null;
  const result = await pool.query(
    `SELECT u.id, u.username, u.display_name
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}
async function requireUser(req, res, next) {
  try {
    req.user = await findUser(req);
    if (!req.user) return res.status(401).json({ error: "Please log in first." });
    next();
  } catch (error) {
    console.error("Video authentication failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}
// A video the viewer may see under its creator's privacy settings, or null.
async function findVisibleVideo(id, viewerId) {
  await privacy.ready;
  const result = await pool.query(
    `SELECT v.id, v.user_id FROM videos v WHERE v.id = $1 AND ${privacy.canSeeSql("videos", "v.user_id", "$2::uuid")}`,
    [id, viewerId || null]
  );
  return result.rows[0] || null;
}
function validId(id) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id); }

router.get("/", async (req, res) => {
  try {
    const user = await findUser(req);
    const requestedMode = String(req.query.mode || "recent").toLowerCase();
    const mode = ["following", "popular", "recent"].includes(requestedMode) ? requestedMode : "recent";
    await privacy.ready;
    const visible = privacy.canSeeSql("videos", "v.user_id", "$1::uuid");
    const where = mode === "following"
      ? user
        ? `WHERE EXISTS (SELECT 1 FROM user_follows uf WHERE uf.follower_id = $1 AND uf.following_id = v.user_id) AND ${visible}`
        : "WHERE FALSE"
      : `WHERE ${visible}`;
    const orderBy = mode === "popular"
      ? `(
          COUNT(DISTINCT l.user_id) * 3.0
          + COUNT(DISTINCT c.id) * 2.0
          - EXTRACT(EPOCH FROM (NOW() - v.created_at)) / 3600.0 * 0.02
        ) DESC, v.created_at DESC`
      : "v.created_at DESC";
    const result = await pool.query(
      `SELECT v.id, v.caption, v.video_url, v.created_at,
              u.id AS user_id, u.username, u.display_name,
              COUNT(DISTINCT l.user_id)::int AS like_count,
              COUNT(DISTINCT c.id)::int AS comment_count,
              COALESCE(BOOL_OR(l.user_id = $1), FALSE) AS liked_by_me,
              ${user ? `EXISTS (SELECT 1 FROM user_follows uf WHERE uf.follower_id = $1 AND uf.following_id = u.id)` : "FALSE"} AS is_following
       FROM videos v
       JOIN users u ON u.id = v.user_id
       LEFT JOIN video_likes l ON l.video_id = v.id
       LEFT JOIN video_comments c ON c.video_id = v.id
       ${where}
       GROUP BY v.id, u.id
       ORDER BY ${orderBy}
       LIMIT 50`,
      [user?.id || null]
    );
    res.json({ mode, signed_in: Boolean(user), videos: result.rows });
  } catch (error) {
    console.error("Load videos failed:", error.message);
    res.status(500).json({ error: "Could not load videos." });
  }
});

router.post("/", requireUser, (req, res, next) => {
  upload.single("video")(req, res, (error) => {
    if (!error) return next();

    return res.status(400).json({
      error: error.code === "LIMIT_FILE_SIZE"
        ? "Video must be 100 MB or smaller."
        : error.message
    });
  });
}, async (req, res) => {
  const caption = String(req.body.caption || "").trim();

  if (!req.file) {
    return res.status(400).json({ error: "Choose a video to upload." });
  }

  if (caption.length > 500) {
    return res.status(400).json({
      error: "Caption must be 500 characters or fewer."
    });
  }

  try {
    const uploaded = await uploadVideoToCloudinary(req.file.buffer);
    const videoUrl = uploaded.secure_url;

    const result = await pool.query(
      `INSERT INTO videos (user_id, video_url, caption)
       VALUES ($1, $2, $3)
       RETURNING id, user_id, video_url, caption, created_at`,
      [req.user.id, videoUrl, caption]
    );

    res.status(201).json({
      video: {
        ...result.rows[0],
        username: req.user.username,
        display_name: req.user.display_name,
        like_count: 0,
        comment_count: 0,
        liked_by_me: false,
        is_following: false
      }
    });
  } catch (error) {
    console.error("Upload video failed:", error.message);
    res.status(500).json({ error: "Could not publish video." });
  }
});


router.post("/:id/like", requireUser, async (req, res) => {
  if (!validId(req.params.id)) {
    return res.status(400).json({ error: "Invalid video." });
  }

  try {
    const found = await findVisibleVideo(req.params.id, req.user.id);
    if (!found) {
      return res.status(404).json({ error: "Video not found." });
    }
    const video = { rows: [found] };

    const removed = await pool.query(
      `DELETE FROM video_likes
       WHERE video_id = $1 AND user_id = $2
       RETURNING user_id`,
      [req.params.id, req.user.id]
    );

    const liked = !removed.rowCount;

    if (liked) {
      await pool.query(
        `INSERT INTO video_likes (video_id, user_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [req.params.id, req.user.id]
      );

      // Notify the video creator, but not the creator themselves.
      if (video.rows[0].user_id !== req.user.id) {
        try {
          await createNotification(
            video.rows[0].user_id,
            req.user.id,
            "video_like",
            {
              videoId: req.params.id,
              message: `${req.user.username} liked your video.`
            }
          );
        } catch (notificationError) {
          console.error("Like notification failed:", notificationError.message);
        }
      }
    }

    const countResult = await pool.query(
      "SELECT COUNT(*)::int AS count FROM video_likes WHERE video_id = $1",
      [req.params.id]
    );

    res.json({
      liked,
      like_count: countResult.rows[0].count
    });
  } catch (error) {
    console.error("Toggle video like failed:", error.message);
    res.status(500).json({ error: "Could not update like." });
  }
});


router.get("/:id/comments", async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid video." });
  try {
    const viewer = await findUser(req);
    if (!(await findVisibleVideo(req.params.id, viewer?.id))) return res.status(404).json({ error: "Video not found." });
    const result = await pool.query(
      `SELECT c.id, c.content, c.created_at, u.username, u.display_name
       FROM video_comments c JOIN users u ON u.id = c.user_id
       WHERE c.video_id = $1 ORDER BY c.created_at ASC LIMIT 100`, [req.params.id]);
    res.json({ comments: result.rows });
  } catch (error) {
    console.error("Load video comments failed:", error.message);
    res.status(500).json({ error: "Could not load comments." });
  }
});


router.post("/:id/comments", requireUser, async (req, res) => {
  if (!validId(req.params.id)) {
    return res.status(400).json({ error: "Invalid video." });
  }

  const content = String(req.body.content || "").trim();

  if (!content || content.length > 1000) {
    return res.status(400).json({
      error: "Comment must be between 1 and 1000 characters."
    });
  }

  try {
    const found = await findVisibleVideo(req.params.id, req.user.id);
    if (!found) {
      return res.status(404).json({ error: "Video not found." });
    }
    const video = { rows: [found] };

    const result = await pool.query(
      `INSERT INTO video_comments (video_id, user_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, video_id, content, created_at`,
      [req.params.id, req.user.id, content]
    );

    // Notify the creator, but not when they comment on their own video.
    if (video.rows[0].user_id !== req.user.id) {
      try {
        await createNotification(
          video.rows[0].user_id,
          req.user.id,
          "video_comment",
          {
            videoId: req.params.id,
            commentId: result.rows[0].id,
            message: `${req.user.username} commented on your video.`
          }
        );
      } catch (notificationError) {
        console.error("Comment notification failed:", notificationError.message);
      }
    }

    res.status(201).json({
      comment: {
        ...result.rows[0],
        username: req.user.username,
        display_name: req.user.display_name
      }
    });
  } catch (error) {
    console.error("Post video comment failed:", error.message);
    res.status(500).json({ error: "Could not post comment." });
  }
});

module.exports = router;
