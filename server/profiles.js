const express = require("express");
const crypto = require("crypto");
const pool = require("./database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function requireUser(req, res, next) {
  try {
    const token = (req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
    if (!token) return res.status(401).json({ error: "Please log in first." });
    const result = await pool.query(
      `SELECT id, username, display_name FROM users
       WHERE id = (SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > NOW())
         AND is_active = TRUE LIMIT 1`,
      [hashToken(token)]
    );
    if (!result.rows[0]) return res.status(401).json({ error: "Your session has expired." });
    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("Profile authentication failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}

const profileFields = `
  u.id, u.username, u.display_name, u.bio, u.avatar_url, u.created_at,
  (SELECT COUNT(*)::int FROM videos v WHERE v.user_id = u.id) AS video_count,
  (SELECT COUNT(*)::int FROM user_follows f WHERE f.following_id = u.id) AS follower_count,
  (SELECT COUNT(*)::int FROM user_follows f WHERE f.follower_id = u.id) AS following_count`;

router.use(requireUser);

router.get("/me", async (req, res) => {
  try {
    const result = await pool.query(`SELECT ${profileFields} FROM users u WHERE u.id = $1 AND u.is_active = TRUE`, [req.user.id]);
    res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Load own profile failed:", error.message);
    res.status(500).json({ error: "Could not load profile." });
  }
});

router.patch("/me", async (req, res) => {
  const displayName = String(req.body.display_name ?? "").trim();
  const bio = String(req.body.bio ?? "").trim();
  const avatarUrl = String(req.body.avatar_url ?? "").trim();
  if (!displayName || displayName.length > 80) return res.status(400).json({ error: "Display name must be 1–80 characters." });
  if (bio.length > 300) return res.status(400).json({ error: "Bio must be 300 characters or fewer." });
  if (avatarUrl.length > 2048 || (avatarUrl && !/^https:\/\//i.test(avatarUrl))) return res.status(400).json({ error: "Avatar URL must be a valid HTTPS URL." });
  try {
    const result = await pool.query(
      `UPDATE users SET display_name = $2, bio = $3, avatar_url = NULLIF($4, ''), updated_at = NOW()
       WHERE id = $1 AND is_active = TRUE
       RETURNING id, username, display_name, bio, avatar_url`,
      [req.user.id, displayName, bio, avatarUrl]
    );
    res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Update profile failed:", error.message);
    res.status(500).json({ error: "Could not update profile." });
  }
});

router.get("/search", async (req, res) => {
  const query = String(req.query.q || "").trim().replace(/[\\%_]/g, "\\$&");
  if (query.length < 2) return res.json({ users: [] });
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_url,
         (SELECT COUNT(*)::int FROM user_follows f WHERE f.following_id = u.id) AS follower_count,
         EXISTS(SELECT 1 FROM user_follows f WHERE f.follower_id = $2 AND f.following_id = u.id) AS is_following
       FROM users u WHERE u.is_active = TRUE AND u.id <> $2
         AND (u.username ILIKE $1 ESCAPE '\\' OR u.display_name ILIKE $1 ESCAPE '\\')
       ORDER BY u.username LIMIT 25`,
      [`%${query}%`, req.user.id]
    );
    res.json({ users: result.rows });
  } catch (error) {
    console.error("Search users failed:", error.message);
    res.status(500).json({ error: "Could not search users." });
  }
});

router.get("/:username", async (req, res) => {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const result = await pool.query(
      `SELECT ${profileFields},
         EXISTS(SELECT 1 FROM user_follows f WHERE f.follower_id = $2 AND f.following_id = u.id) AS is_following,
         (u.id = $2) AS is_own
       FROM users u WHERE u.username = $1 AND u.is_active = TRUE LIMIT 1`,
      [username, req.user.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "User not found." });
    res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Load public profile failed:", error.message);
    res.status(500).json({ error: "Could not load profile." });
  }
});

router.post("/:username/follow", async (req, res) => {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const result = await pool.query(
      `INSERT INTO user_follows (follower_id, following_id)
       SELECT $1, id FROM users WHERE username = $2 AND is_active = TRUE AND id <> $1
       ON CONFLICT (follower_id, following_id) DO NOTHING
       RETURNING following_id`,
      [req.user.id, username]
    );
    if (!result.rowCount) {
      const target = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE AND id <> $2", [username, req.user.id]);
      if (!target.rowCount) return res.status(404).json({ error: "User not found." });
    }
    res.json({ following: true });
  } catch (error) {
    console.error("Follow user failed:", error.message);
    res.status(500).json({ error: "Could not follow user." });
  }
});

router.delete("/:username/follow", async (req, res) => {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const result = await pool.query(
      `DELETE FROM user_follows f USING users u
       WHERE f.follower_id = $1 AND f.following_id = u.id AND u.username = $2
       RETURNING f.following_id`,
      [req.user.id, username]
    );
    if (!result.rowCount) {
      const target = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE AND id <> $2", [username, req.user.id]);
      if (!target.rowCount) return res.status(404).json({ error: "User not found." });
    }
    res.json({ following: false });
  } catch (error) {
    console.error("Unfollow user failed:", error.message);
    res.status(500).json({ error: "Could not unfollow user." });
  }
});

module.exports = router;
