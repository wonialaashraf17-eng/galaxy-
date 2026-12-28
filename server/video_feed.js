const express = require("express");
const crypto = require("crypto");
const pool = require("./database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function findUser(req) {
  const cookie = (req.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));
  if (!cookie) return null;

  const token = cookie.slice(COOKIE_NAME.length + 1);
  if (!token) return null;

  const result = await pool.query(
    `SELECT u.id, u.username, u.display_name
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND u.is_active = TRUE
     LIMIT 1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}

router.get("/", async (req, res) => {
  try {
    const user = await findUser(req);
    const mode = String(req.query.mode || "popular").toLowerCase();
    const following = mode === "following";

    const followingFilter = following && user
      ? `WHERE EXISTS (
           SELECT 1
           FROM user_follows uf
           WHERE uf.follower_id = $1
             AND uf.following_id = v.user_id
         )`
      : following
        ? "WHERE FALSE"
        : "";

    const orderBy = following
      ? "v.created_at DESC"
      : `(
          COUNT(DISTINCT l.user_id) * 3.0
          + COUNT(DISTINCT c.id) * 2.0
          - EXTRACT(EPOCH FROM (NOW() - v.created_at)) / 3600.0 * 0.02
        ) DESC, v.created_at DESC`;

    const result = await pool.query(
      `SELECT v.id,
              v.caption,
              v.video_url,
              v.created_at,
              u.id AS user_id,
              u.username,
              u.display_name,
              u.avatar_url,
              COUNT(DISTINCT l.user_id)::int AS like_count,
              COUNT(DISTINCT c.id)::int AS comment_count,
              COALESCE(BOOL_OR(l.user_id = $1), FALSE) AS liked_by_me,
              ${user ? `EXISTS (
                SELECT 1 FROM user_follows uf
                WHERE uf.follower_id = $1 AND uf.following_id = u.id
              )` : "FALSE"} AS is_following
       FROM videos v
       JOIN users u ON u.id = v.user_id
       LEFT JOIN video_likes l ON l.video_id = v.id
       LEFT JOIN video_comments c ON c.video_id = v.id
       ${followingFilter}
       GROUP BY v.id, u.id
       ORDER BY ${orderBy}
       LIMIT 50`,
      [user?.id || null]
    );

    res.json({
      mode: following ? "following" : "popular",
      personalized: following && Boolean(user),
      signed_in: Boolean(user),
      videos: result.rows
    });
  } catch (error) {
    console.error("Load personalized video feed failed:", error.message);
    res.status(500).json({ error: "Could not load the personalized video feed." });
  }
});

module.exports = router;
