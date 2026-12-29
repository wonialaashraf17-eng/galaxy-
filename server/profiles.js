const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { v2: cloudinary } = require("cloudinary");
const { Readable } = require("stream");
const pool = require("./database/db");
const privacy = require("./privacy");
const notificationPreferences = require("./notification-preferences");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

// Profile photos: images only, up to 8 MB (the app shrinks them before upload).
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!/^image\/(jpeg|png|webp|gif|heic|heif)$/i.test(file.mimetype || "")) {
      return callback(new Error("Choose a JPG, PNG, WebP, GIF or HEIC photo."));
    }
    callback(null, true);
  }
});

function uploadAvatarToCloudinary(buffer, userId) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: "image",
        folder: "galaxy/avatars",
        public_id: String(userId),
        overwrite: true,
        invalidate: true,
        transformation: [{ width: 512, height: 512, crop: "fill", gravity: "face", quality: "auto", fetch_format: "auto" }]
      },
      (error, result) => (error ? reject(error) : resolve(result))
    );
    Readable.from(buffer).pipe(stream);
  });
}

// Create the profile viewers table if the migration has not been run yet.
const ready = (async () => {
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, "database/profile_page.sql"), "utf8"));
  } catch (error) {
    console.error("Profile views table setup failed:", error.message);
  }
})();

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
  (SELECT COUNT(*)::int FROM videos v WHERE v.user_id = u.id AND v.moderation_status <> 'removed') AS video_count,
  (SELECT COUNT(*)::int FROM user_follows f WHERE f.following_id = u.id) AS follower_count,
  (SELECT COUNT(*)::int FROM user_follows f WHERE f.follower_id = u.id) AS following_count,
  (SELECT COUNT(*)::int FROM video_likes l JOIN videos v ON v.id = l.video_id WHERE v.user_id = u.id AND v.moderation_status <> 'removed') AS like_count,
  (SELECT COUNT(*)::int FROM video_comments c JOIN videos v ON v.id = c.video_id WHERE v.user_id = u.id AND v.moderation_status <> 'removed') AS comment_count,
  (SELECT COUNT(*)::int FROM profile_views pv WHERE pv.profile_id = u.id) AS viewer_count`;

router.use(requireUser);
router.use(async (_req, _res, next) => { await ready; await privacy.ready; await notificationPreferences.ready; next(); });

router.get("/me", async (req, res) => {
  try {
    const result = await pool.query(`SELECT ${profileFields} FROM users u WHERE u.id = $1 AND u.is_active = TRUE`, [req.user.id]);
    if (!result.rows[0]) return res.status(404).json({ error: "Profile not found." });
    const profile = result.rows[0];
    profile.privacy = await privacy.getSettings(req.user.id);
    res.json({ profile });
  } catch (error) {
    console.error("Load own profile failed:", error.message);
    res.status(500).json({ error: "Could not load profile." });
  }
});

router.patch("/me", async (req, res) => {
  const displayName = String(req.body.display_name ?? "").trim();
  const bio = String(req.body.bio ?? "").trim();
  const keepAvatar = req.body.avatar_url === undefined;
  const avatarUrl = String(req.body.avatar_url ?? "").trim();
  if (!displayName || displayName.length > 80) return res.status(400).json({ error: "Display name must be 1–80 characters." });
  if (bio.length > 300) return res.status(400).json({ error: "Bio must be 300 characters or fewer." });
  if (avatarUrl.length > 2048 || (avatarUrl && !/^https:\/\//i.test(avatarUrl))) return res.status(400).json({ error: "Profile photo URL must be a valid HTTPS URL." });
  try {
    const result = await pool.query(
      `UPDATE users SET display_name = $2, bio = $3,
         avatar_url = CASE WHEN $5::boolean THEN avatar_url ELSE NULLIF($4, '') END, updated_at = NOW()
       WHERE id = $1 AND is_active = TRUE
       RETURNING id, username, display_name, bio, avatar_url`,
      [req.user.id, displayName, bio, avatarUrl, keepAvatar]
    );
    res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Update profile failed:", error.message);
    res.status(500).json({ error: "Could not update profile." });
  }
});

router.post("/me/avatar", (req, res) => {
  avatarUpload.single("avatar")(req, res, async (uploadError) => {
    if (uploadError) {
      const message = uploadError.code === "LIMIT_FILE_SIZE" ? "That photo is too large. Choose one under 8 MB." : uploadError.message;
      return res.status(400).json({ error: message });
    }
    if (!req.file) return res.status(400).json({ error: "Choose a photo to upload." });
    try {
      const uploaded = await uploadAvatarToCloudinary(req.file.buffer, req.user.id);
      const avatarUrl = `${uploaded.secure_url}${uploaded.secure_url.includes("?") ? "&" : "?"}v=${uploaded.version || Date.now()}`;
      const result = await pool.query(
        `UPDATE users SET avatar_url = $2, updated_at = NOW() WHERE id = $1 AND is_active = TRUE
         RETURNING id, username, display_name, bio, avatar_url`,
        [req.user.id, avatarUrl]
      );
      res.json({ profile: result.rows[0] });
    } catch (error) {
      console.error("Upload profile photo failed:", error.message);
      res.status(500).json({ error: "Could not upload your photo. Please try again." });
    }
  });
});

router.delete("/me/avatar", async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE users SET avatar_url = NULL, updated_at = NOW() WHERE id = $1 AND is_active = TRUE
       RETURNING id, username, display_name, bio, avatar_url`,
      [req.user.id]
    );
    res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Remove profile photo failed:", error.message);
    res.status(500).json({ error: "Could not remove your photo." });
  }
});

// Who can see my videos, follower/following lists and profile viewers.
router.get("/me/privacy", async (req, res) => {
  try {
    res.json({ privacy: await privacy.getSettings(req.user.id) });
  } catch (error) {
    console.error("Load privacy settings failed:", error.message);
    res.status(500).json({ error: "Could not load privacy settings." });
  }
});

router.patch("/me/privacy", async (req, res) => {
  try {
    res.json({ privacy: await privacy.saveSettings(req.user.id, req.body || {}) });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error("Save privacy settings failed:", error.message);
    res.status(500).json({ error: "Could not save privacy settings." });
  }
});

async function listViewers(ownerId, viewerId) {
  const result = await pool.query(
    `SELECT u.id, u.username, u.display_name, u.avatar_url, pv.view_count, pv.last_viewed_at,
       EXISTS(SELECT 1 FROM user_follows mine WHERE mine.follower_id = $2 AND mine.following_id = u.id) AS is_following
     FROM profile_views pv JOIN users u ON u.id = pv.viewer_id
     WHERE pv.profile_id = $1 AND u.is_active = TRUE
     ORDER BY pv.last_viewed_at DESC LIMIT 200`,
    [ownerId, viewerId]
  );
  return result.rows;
}

// The owner always sees their own viewers.
router.get("/me/viewers", async (req, res) => {
  try {
    const { settings } = await privacy.access(req.user.id, req.user.id);
    res.json({ users: await listViewers(req.user.id, req.user.id), type: "viewers", visibility: settings.viewers });
  } catch (error) {
    console.error("Load profile viewers failed:", error.message);
    res.status(500).json({ error: "Could not load viewers." });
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

// Suggested creators: prioritize shared connections, then established active creators.
router.get("/suggestions", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_url,
         (SELECT COUNT(*)::int FROM user_follows followers WHERE followers.following_id = u.id) AS follower_count,
         (SELECT COUNT(*)::int FROM user_follows mutual
           WHERE mutual.following_id = u.id
             AND mutual.follower_id IN (SELECT mine.following_id FROM user_follows mine WHERE mine.follower_id = $1)
         ) AS mutual_count,
         FALSE AS is_following
       FROM users u
       WHERE u.is_active = TRUE AND u.id <> $1
         AND NOT EXISTS (SELECT 1 FROM user_follows f WHERE f.follower_id = $1 AND f.following_id = u.id)
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = $1)
         )
       ORDER BY mutual_count DESC, follower_count DESC, u.created_at DESC
       LIMIT 12`,
      [req.user.id]
    );
    res.json({ users: result.rows });
  } catch (error) {
    console.error("Load creator suggestions failed:", error.message);
    res.status(500).json({ error: "Could not load creator suggestions." });
  }
});

router.get("/:username/videos", async (req, res) => {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const owner = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE", [username]);
    if (!owner.rowCount) return res.status(404).json({ error: "User not found." });
    const allowed = await privacy.access(owner.rows[0].id, req.user.id);
    if (!allowed.videos) {
      return res.status(403).json({ locked: true, visibility: allowed.settings.videos, error: privacy.lockedMessage(allowed.settings.videos, "their videos") });
    }
    const result = await pool.query(
      `SELECT v.id, v.user_id, v.video_url, v.caption, v.created_at,
         EXISTS(SELECT 1 FROM video_pins p WHERE p.video_id = v.id AND p.user_id = v.user_id) AS is_pinned,
         (SELECT COUNT(*)::int FROM video_likes l WHERE l.video_id = v.id) AS like_count,
         (SELECT COUNT(*)::int FROM video_comments c WHERE c.video_id = v.id) AS comment_count
       FROM videos v JOIN users u ON u.id = v.user_id
       WHERE u.username = $1 AND u.is_active = TRUE AND v.moderation_status <> 'removed'
       ORDER BY EXISTS(SELECT 1 FROM video_pins p WHERE p.video_id = v.id AND p.user_id = v.user_id) DESC,
         v.created_at DESC LIMIT 100`,
      [username]
    );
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
    const allowed = await privacy.access(owner.rows[0].id, req.user.id);
    if (!allowed.connections) {
      return res.status(403).json({ locked: true, visibility: allowed.settings.connections, error: privacy.lockedMessage(allowed.settings.connections, "who they follow and who follows them") });
    }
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

router.get("/:username/viewers", async (req, res) => {
  const username = String(req.params.username || "").toLowerCase();
  try {
    const owner = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE", [username]);
    if (!owner.rowCount) return res.status(404).json({ error: "User not found." });
    const allowed = await privacy.access(owner.rows[0].id, req.user.id);
    if (!allowed.viewers) {
      return res.status(403).json({ locked: true, visibility: allowed.settings.viewers, error: privacy.lockedMessage(allowed.settings.viewers, "their profile viewers") });
    }
    res.json({ users: await listViewers(owner.rows[0].id, req.user.id), type: "viewers", visibility: allowed.settings.viewers });
  } catch (error) {
    console.error("Load profile viewers failed:", error.message);
    res.status(500).json({ error: "Could not load viewers." });
  }
});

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
    const profile = result.rows[0];
    if (!profile) return res.status(404).json({ error: "User not found." });
    if (!profile.is_own) {
      pool.query(
        `INSERT INTO profile_views (profile_id, viewer_id) VALUES ($1, $2)
         ON CONFLICT (profile_id, viewer_id) DO UPDATE
           SET view_count = profile_views.view_count + 1, last_viewed_at = NOW()
           WHERE profile_views.last_viewed_at < NOW() - INTERVAL '30 minutes'
         RETURNING profile_id`,
        [profile.id, req.user.id]
      ).then(async (view) => {
        if (!view.rowCount) return;
        const { notifyUser } = require("./utils/activity-notifications");
        const viewerName = req.user.display_name || req.user.username || "Someone";
        await notifyUser({
          userId: profile.id, actorId: req.user.id, type: "profile_view",
          title: "Someone viewed your profile",
          body: viewerName + " viewed your profile.",
          url: "/?open=profile",
          tag: "galaxy-profile-view-" + req.user.id
        });
      }).catch((error) => console.error("Record profile view failed:", error.message));
    }
    const allowed = await privacy.access(profile.id, req.user.id);
    if (profile.is_own) profile.privacy = allowed.settings;
    profile.can_see = { videos: allowed.videos, connections: allowed.connections, viewers: allowed.viewers };
    profile.visibility = allowed.settings;
    if (!allowed.viewers) delete profile.viewer_count;
    res.json({ profile });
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
    const followed = await pool.query(
      "INSERT INTO user_follows (follower_id, following_id) VALUES ($1, $2) ON CONFLICT (follower_id, following_id) DO NOTHING RETURNING following_id",
      [req.user.id, target.rows[0].id]
    );

    // Notify only for a newly-created follow; never notify on an idempotent repeat.
    if (followed.rowCount) {
      try {
        const preferences = await pool.query(
          `SELECT COALESCE(follows_enabled, TRUE) AS follows_enabled,
                  COALESCE(push_enabled, TRUE) AS push_enabled
           FROM notification_preferences WHERE user_id = $1`,
          [target.rows[0].id]
        );
        const prefs = preferences.rows[0] || { follows_enabled: true, push_enabled: true };
        if (prefs.follows_enabled) {
          const actorName = req.user.display_name || req.user.username || "Someone";
          const { createNotification } = require("./utils/notifications");
          await createNotification(target.rows[0].id, req.user.id, "follow", {
            message: `${actorName} started following you.`,
            username: req.user.username
          });
          if (prefs.push_enabled) {
            try {
              const { sendPushNotification } = require("./push");
              await sendPushNotification(target.rows[0].id, {
                title: "New follower",
                body: `${actorName} started following you.`,
                url: "/?open=profile",
                tag: `galaxy-follow-${req.user.id}`,
                type: "follow"
              });
            } catch (pushError) {
              console.error("Follow push notification failed:", pushError.message);
            }
          }
        }
      } catch (notificationError) {
        // A notification outage must not undo a successful follow.
        console.error("Follow notification failed:", notificationError.message);
      }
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
    const target = await pool.query("SELECT id FROM users WHERE username = $1 AND is_active = TRUE AND id <> $2", [username, req.user.id]);
    if (!target.rowCount) return res.status(404).json({ error: "User not found." });
    const removed = await pool.query(
      "DELETE FROM user_follows WHERE follower_id = $1 AND following_id = $2 RETURNING following_id",
      [req.user.id, target.rows[0].id]
    );
    if (removed.rowCount) {
      const { notifyUser } = require("./utils/activity-notifications");
      const actorName = req.user.display_name || req.user.username || "Someone";
      await notifyUser({
        userId: target.rows[0].id, actorId: req.user.id, type: "unfollow",
        title: "Someone unfollowed you",
        body: actorName + " unfollowed you.",
        url: "/?open=profile",
        tag: "galaxy-unfollow-" + req.user.id,
        preference: "follows_enabled"
      });
    }
    res.json({ following: false });
  } catch (error) {
    console.error("Unfollow user failed:", error.message);
    res.status(500).json({ error: "Could not unfollow user." });
  }
});

module.exports = router;
