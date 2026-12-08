const express = require("express");
const crypto = require("crypto");
const pool = require("./database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }

async function requireUser(req, res, next) {
  try {
    const token = (req.headers.cookie || "").split(";").map((part) => part.trim())
      .find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
    if (!token) return res.status(401).json({ error: "Please log in first." });
    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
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
    if (!result.rows[0]) return res.status(404).json({ error: "Profile not found." });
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
  if (avatarUrl.length > 2048 || (avatarUrl && !/^https:\/\//i.test(avatarUrl))) return res.status(400).json({ error: "Profile photo URL must be a valid HTTPS URL." });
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

router.get("/:username/videos", async (req, res) => {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const result = await pool.query(
      `SELECT v.id, v.user_id, v.video_url, v.caption, v.created_at,
         EXISTS(SELECT 1 FROM video_pins p WHERE p.video_id = v.id AND p.user_id = v.user_id) AS is_pinned,
         (SELECT COUNT(*)::int FROM video_likes l WHERE l.video_id = v.id) AS like_count,
         (SELECT COUNT(*)::int FROM video_comments c WHERE c.video_id = v.id) AS comment_count
       FROM videos v JOIN users u ON u.id = v.user_id
       WHERE u.username = $1 AND u.is_active = TRUE
       ORDER BY EXISTS(SELECT 1 FROM video_pins p WHERE p.video_id = v.id AND p.user_id = v.user_id) DESC,
         v.created_at DESC LIMIT 100`,
      [username]
    );
    const owner = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE", [username]);
    if (!owner.rowCount) return res.status(404).json({ error: "User not found." });
    res.json({ videos: result.rows, is_own: String(owner.rows[0].id) === String(req.user.id) });
  } catch (error) {
    console.error("Load creator videos failed:", error.message);
    res.status(500).json({ error: "Could not load creator videos." });
  }
});

async function listConnections(req, res, direction) {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const owner = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE", [username]);
    if (!owner.rowCount) return res.status(404).json({ error: "User not found." });
    const isFollowers = direction === "followers";
    const relation = isFollowers ? "f.follower_id" : "f.following_id";
    const ownerColumn = isFollowers ? "f.following_id" : "f.follower_id";
    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.avatar_url,
         EXISTS(SELECT 1 FROM user_follows mine WHERE mine.follower_id = $2 AND mine.following_id = u.id) AS is_following
       FROM user_follows f JOIN users u ON u.id = ${relation}
       WHERE ${ownerColumn} = $1 AND u.is_active = TRUE
       ORDER BY f.created_at DESC, u.username LIMIT 200`,
      [owner.rows[0].id, req.user.id]
    );
    res.json({ users: result.rows, type: direction });
  } catch (error) {
    console.error(`Load ${direction} failed:`, error.message);
    res.status(500).json({ error: `Could not load ${direction}.` });
  }
}
router.get("/:username/followers", (req, res) => listConnections(req, res, "followers"));
router.get("/:username/following", (req, res) => listConnections(req, res, "following"));

router.post("/me/videos/:videoId/pin", async (req, res) => {
  if (!UUID_RE.test(req.params.videoId)) return res.status(400).json({ error: "Invalid video." });
  try {
    const owned = await pool.query("SELECT id FROM videos WHERE id = $1 AND user_id = $2", [req.params.videoId, req.user.id]);
    if (!owned.rowCount) return res.status(404).json({ error: "Your video was not found." });
    const alreadyPinned = await pool.query("SELECT 1 FROM video_pins WHERE video_id = $1 AND user_id = $2", [req.params.videoId, req.user.id]);
    if (alreadyPinned.rowCount) return res.json({ pinned: true });
    const countResult = await pool.query("SELECT COUNT(*)::int AS count FROM video_pins WHERE user_id = $1", [req.user.id]);
    if (countResult.rows[0].count >= 3) return res.status(400).json({ error: "You can pin up to 3 videos. Unpin one before adding another." });
    await pool.query("INSERT INTO video_pins (user_id, video_id, position) VALUES ($1, $2, $3)", [req.user.id, req.params.videoId, countResult.rows[0].count + 1]);
    res.json({ pinned: true });
  } catch (error) {
    console.error("Pin creator video failed:", error.message);
    res.status(500).json({ error: "Could not pin video." });
  }
});

router.delete("/me/videos/:videoId/pin", async (req, res) => {
  if (!UUID_RE.test(req.params.videoId)) return res.status(400).json({ error: "Invalid video." });
  try {
    await pool.query("DELETE FROM video_pins WHERE user_id = $1 AND video_id = $2", [req.user.id, req.params.videoId]);
    res.json({ pinned: false });
  } catch (error) {
    console.error("Unpin creator video failed:", error.message);
    res.status(500).json({ error: "Could not unpin video." });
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
    const target = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE AND id <> $2", [username, req.user.id]);
    if (!target.rowCount) return res.status(404).json({ error: "User not found." });
    await pool.query("INSERT INTO user_follows (follower_id, following_id) VALUES ($1, $2) ON CONFLICT (follower_id, following_id) DO NOTHING", [req.user.id, target.rows[0].id]);
    res.json({ following: true });
  } catch (error) {
    console.error("Follow user failed:", error.message);
    res.status(500).json({ error: "Could not follow user." });
  }
});

router.delete("/:username/follow", async (req, res) => {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const target = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE AND id <> $2", [username, req.user.id]);
    if (!target.rowCount) return res.status(404).json({ error: "User not found." });
    await pool.query("DELETE FROM user_follows WHERE follower_id = $1 AND following_id = $2", [req.user.id, target.rows[0].id]);
    res.json({ following: false });
  } catch (error) {
    console.error("Unfollow user failed:", error.message);
    res.status(500).json({ error: "Could not unfollow user." });
  }
});

module.exports = router;
