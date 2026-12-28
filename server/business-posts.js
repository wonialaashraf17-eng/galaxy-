// Galaxy Discover posts: businesses share photos and videos of what they sell.
// A Facebook-style feed with likes, comments, saves and contact buttons.
const express = require("express");
const controls = require("./platform-controls");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const multer = require("multer");
const { v2: cloudinary } = require("cloudinary");
const pool = require("./database/db");
const business = require("./business");
const { createNotification } = require("./utils/notifications");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const FOLDER = "galaxy/business-posts";
const MAX_FILES = 10;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});
const cloudinaryReady = () => Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);

const tmpDir = path.join(os.tmpdir(), "galaxy-business-posts");
fs.mkdirSync(tmpDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, tmpDir),
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID())
  }),
  limits: { fileSize: MAX_VIDEO_BYTES, files: MAX_FILES, fields: 10, fieldSize: 8 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^(image|video)\//.test(file.mimetype || "")) return cb(null, true);
    cb(Object.assign(new Error("Only photos and videos can be posted."), { code: "BAD_TYPE" }));
  }
});

const ready = (async () => {
  try {
    await business.ready;
    await pool.query(fs.readFileSync(path.join(__dirname, "database/business_posts.sql"), "utf8"));
  } catch (error) {
    console.error("Business posts table setup failed:", error.message);
  }
})();
router.use(async (_req, _res, next) => { await ready; next(); });

// ---------- Auth ----------
const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");
async function findUser(req) {
  const token = (req.headers.cookie || "").split(";").map((p) => p.trim())
    .find((p) => p.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
  if (!token) return null;
  const result = await pool.query(
    `SELECT u.id, u.username, u.display_name, u.avatar_url
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}
async function optionalUser(req, _res, next) {
  try { req.user = await findUser(req); } catch (_e) { req.user = null; }
  next();
}
async function requireUser(req, res, next) {
  try {
    req.user = await findUser(req);
    if (!req.user) return res.status(401).json({ error: "Please log in first." });
    next();
  } catch (error) {
    console.error("Business posts authentication failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}

// ---------- Helpers ----------
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const line = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const para = (value, max) => String(value ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
function sendError(res, error, fallback) {
  if (error.status) return res.status(error.status).json({ error: error.message });
  console.error(`${fallback}:`, error.message);
  return res.status(500).json({ error: `${fallback}.` });
}
function coordinate(value, min, max) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

const ACTIVE_BOOST = `EXISTS (SELECT 1 FROM business_boosts bb WHERE bb.business_id = b.user_id AND bb.status = 'active'
  AND bb.starts_at <= NOW() AND bb.ends_at > NOW())`;

function distanceSql(lat, lng) {
  return `CASE WHEN b.latitude IS NULL THEN NULL ELSE 6371 * 2 * ASIN(LEAST(1, SQRT(
    POWER(SIN(RADIANS(b.latitude - ${lat}) / 2), 2)
    + COS(RADIANS(${lat})) * COS(RADIANS(b.latitude)) * POWER(SIN(RADIANS(b.longitude - ${lng}) / 2), 2)
  ))) END`;
}

// $1 is always the viewer id (or NULL).
function postSelect(distance = "NULL::float") {
  return `SELECT p.id, p.caption, p.price, p.created_at, p.updated_at,
      b.user_id AS business_id, b.name, b.category, b.phone, b.whatsapp, b.website, b.address,
      b.city, b.country, b.latitude, b.longitude, b.is_listed, b.is_verified,
      u.username, u.avatar_url,
      ${distance} AS distance_km,
      ${ACTIVE_BOOST} AS is_promoted,
      COALESCE(b.user_id = $1::uuid, FALSE) AS is_own,
      COALESCE(EXISTS (SELECT 1 FROM business_saves s WHERE s.business_id = b.user_id AND s.user_id = $1::uuid), FALSE) AS is_saved,
      (SELECT COUNT(*) FROM business_post_likes l WHERE l.post_id = p.id)::int AS like_count,
      (SELECT COUNT(*) FROM business_post_comments c WHERE c.post_id = p.id)::int AS comment_count,
      COALESCE(EXISTS (SELECT 1 FROM business_post_likes l WHERE l.post_id = p.id AND l.user_id = $1::uuid), FALSE) AS liked,
      COALESCE((SELECT json_agg(json_build_object('id', m.id, 'type', m.media_type, 'url', m.url,
          'width', m.width, 'height', m.height, 'duration', m.duration) ORDER BY m.position)
        FROM business_post_media m WHERE m.post_id = p.id), '[]'::json) AS media
    FROM business_posts p
    JOIN business_profiles b ON b.user_id = p.business_id
    JOIN users u ON u.id = b.user_id`;
}
// Visible to the viewer: a listed, active business, or the viewer's own.
const VISIBLE = "u.is_active = TRUE AND ((b.is_listed = TRUE AND b.status = 'active') OR b.user_id = $1::uuid)";

async function loadPost(id, viewerId) {
  if (!UUID_RE.test(String(id))) return null;
  const result = await pool.query(`${postSelect()} WHERE p.id = $2 AND ${VISIBLE}`, [viewerId || null, id]);
  return result.rows[0] || null;
}
async function requirePost(req) {
  const post = await loadPost(req.params.id, req.user?.id);
  if (!post) throw bad("This post isn't available anymore.", 404);
  return post;
}

// ---------- Feed ----------
router.get("/", optionalUser, async (req, res) => {
  try {
    const params = [req.user?.id || null];
    const add = (v) => { params.push(v); return `$${params.length}`; };
    const where = [VISIBLE];
    const category = business.CATEGORIES.some((c) => c.id === req.query.category) ? req.query.category : null;
    if (category) where.push(`b.category = ${add(category)}`);
    const username = line(req.query.username, 40);
    if (username) where.push(`LOWER(u.username) = LOWER(${add(username)})`);
    const q = line(req.query.q, 60).replace(/[\\%_]/g, "\\$&");
    if (q) {
      const p = add(`%${q}%`);
      where.push(`(p.caption ILIKE ${p} OR b.name ILIKE ${p} OR b.city ILIKE ${p} OR u.username ILIKE ${p})`);
    }
    const lat = coordinate(req.query.lat, -90, 90);
    const lng = coordinate(req.query.lng, -180, 180);
    let distance = "NULL::float";
    if (lat !== null && lng !== null) {
      distance = distanceSql(`${add(lat)}::float`, `${add(lng)}::float`);
      const radius = Math.min(Math.max(Number(req.query.radius_km) || 0, 0), 20000);
      if (radius > 0) where.push(`b.latitude IS NOT NULL AND ${distance} <= ${add(radius)}`);
    }
    // Cursor: posts older than (before, before_id).
    const before = req.query.before ? new Date(String(req.query.before)) : null;
    if (before && !Number.isNaN(before.getTime()) && UUID_RE.test(String(req.query.before_id || ""))) {
      where.push(`(p.created_at, p.id) < (${add(before.toISOString())}::timestamptz, ${add(req.query.before_id)}::uuid)`);
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 30);
    const result = await pool.query(
      `${postSelect(distance)} WHERE ${where.join(" AND ")} ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit + 1}`,
      params
    );
    const posts = result.rows.slice(0, limit);
    const last = posts[posts.length - 1];
    res.json({
      posts,
      next: result.rows.length > limit && last ? { before: new Date(last.created_at).toISOString(), before_id: last.id } : null
    });
  } catch (error) { sendError(res, error, "Could not load posts"); }
});

router.get("/:id", optionalUser, async (req, res) => {
  try { res.json({ post: await requirePost(req) }); } catch (error) { sendError(res, error, "Could not load this post"); }
});

// ---------- Create ----------
function removeTemp(files) {
  for (const f of files || []) fs.promises.unlink(f.path).catch(() => {});
}
function uploadOne(file) {
  const resourceType = file.mimetype.startsWith("video/") ? "video" : "image";
  const options = { resource_type: resourceType, folder: FOLDER, timeout: 180000 };
  if (resourceType === "video") {
    return new Promise((resolve, reject) => cloudinary.uploader.upload_large(
      file.path, { ...options, chunk_size: 6 * 1024 * 1024 },
      (error, result) => (error || !result?.secure_url ? reject(error || new Error("Upload returned no result")) : resolve({ ...result, resource_type: "video" }))
    ));
  }
  return cloudinary.uploader.upload(file.path, options).then((r) => ({ ...r, resource_type: "image" }));
}
const destroy = (publicId, type) => cloudinary.uploader.destroy(publicId, { resource_type: type }).catch(() => {});

router.post("/", requireUser, controls.requireNotRestricted, (req, res, next) => {
  if (!cloudinaryReady()) return res.status(503).json({ error: "Photo and video uploads aren't set up on the server yet." });
  upload.array("media", MAX_FILES)(req, res, (error) => {
    if (!error) return next();
    removeTemp(req.files);
    const message = error.code === "LIMIT_FILE_SIZE" ? "Videos must be 100 MB or smaller."
      : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" ? `You can add up to ${MAX_FILES} photos and videos.`
      : error.code === "BAD_TYPE" ? error.message
      : "The upload was interrupted. Please try again.";
    res.status(400).json({ error: message });
  });
}, async (req, res) => {
  const files = req.files || [];
  const uploaded = [];
  try {
    const owner = await pool.query("SELECT user_id, is_listed, status FROM business_profiles WHERE user_id = $1", [req.user.id]);
    if (!owner.rows[0]) throw bad("Set up your business on Discover before posting.", 403);
    if (owner.rows[0].status === "suspended") throw bad("Your business is suspended, so it can't post right now.", 403);
    const body = req.body || {};
    const caption = para(body.caption, 2000);
    const price = line(body.price, 40);
    if (!files.length) throw bad("Add at least one photo or video of what you sell.");
    const tooBig = files.find((f) => f.mimetype.startsWith("image/") && f.size > MAX_IMAGE_BYTES);
    if (tooBig) throw bad("Photos must be 15 MB or smaller.");

    for (const file of files) uploaded.push(await uploadOne(file));

    const client = await pool.connect();
    let id;
    try {
      await client.query("BEGIN");
      id = (await client.query(
        "INSERT INTO business_posts (business_id, caption, price) VALUES ($1, $2, $3) RETURNING id",
        [req.user.id, caption, price]
      )).rows[0].id;
      for (const [i, m] of uploaded.entries()) {
        await client.query(
          `INSERT INTO business_post_media (post_id, position, media_type, url, public_id, width, height, duration)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, i, m.resource_type, m.secure_url, m.public_id || null,
            Number.isFinite(m.width) ? Math.round(m.width) : null,
            Number.isFinite(m.height) ? Math.round(m.height) : null,
            Number.isFinite(m.duration) ? m.duration : null]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
    res.status(201).json({ post: await loadPost(id, req.user.id) });
  } catch (error) {
    uploaded.forEach((m) => m.public_id && destroy(m.public_id, m.resource_type));
    if (!error.status && error.http_code) error = bad("We couldn't upload your media. Please try again.", 502);
    sendError(res, error, "Could not create your post");
  } finally { removeTemp(files); }
});

// ---------- Edit / delete (owner) ----------
router.patch("/:id", requireUser, async (req, res) => {
  try {
    const post = await requirePost(req);
    if (!post.is_own) throw bad("You can only edit your own posts.", 403);
    const caption = (req.body || {}).caption !== undefined ? para((req.body || {}).caption, 2000) : post.caption;
    const price = (req.body || {}).price !== undefined ? line((req.body || {}).price, 40) : post.price;
    await pool.query("UPDATE business_posts SET caption = $2, price = $3, updated_at = NOW() WHERE id = $1", [post.id, caption, price]);
    res.json({ post: await loadPost(post.id, req.user.id) });
  } catch (error) { sendError(res, error, "Could not update your post"); }
});

router.delete("/:id", requireUser, async (req, res) => {
  try {
    const post = await requirePost(req);
    if (!post.is_own) throw bad("You can only delete your own posts.", 403);
    const media = await pool.query("DELETE FROM business_post_media WHERE post_id = $1 RETURNING public_id, media_type", [post.id]);
    await pool.query("DELETE FROM business_posts WHERE id = $1", [post.id]);
    media.rows.forEach((m) => m.public_id && destroy(m.public_id, m.media_type));
    res.json({ ok: true });
  } catch (error) { sendError(res, error, "Could not delete your post"); }
});

// ---------- Likes ----------
router.put("/:id/like", requireUser, async (req, res) => {
  try {
    const post = await requirePost(req);
    const added = await pool.query(
      "INSERT INTO business_post_likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING post_id",
      [post.id, req.user.id]
    );
    if (added.rowCount && !post.is_own) {
      createNotification(post.business_id, req.user.id, "business_post_like", {
        message: `${req.user.display_name || req.user.username} liked your post on Discover`,
        post_id: post.id, url: `/?post=${post.id}`
      }).catch(() => {});
    }
    const count = await pool.query("SELECT COUNT(*)::int AS n FROM business_post_likes WHERE post_id = $1", [post.id]);
    res.json({ liked: true, like_count: count.rows[0].n });
  } catch (error) { sendError(res, error, "Could not like this post"); }
});

router.delete("/:id/like", requireUser, async (req, res) => {
  try {
    const post = await requirePost(req);
    await pool.query("DELETE FROM business_post_likes WHERE post_id = $1 AND user_id = $2", [post.id, req.user.id]);
    const count = await pool.query("SELECT COUNT(*)::int AS n FROM business_post_likes WHERE post_id = $1", [post.id]);
    res.json({ liked: false, like_count: count.rows[0].n });
  } catch (error) { sendError(res, error, "Could not update your like"); }
});

// ---------- Comments ----------
const COMMENT_SELECT = `SELECT c.id, c.content, c.created_at, u.username, u.display_name, u.avatar_url,
    (c.user_id = $2::uuid OR p.business_id = $2::uuid) AS can_delete
  FROM business_post_comments c JOIN users u ON u.id = c.user_id JOIN business_posts p ON p.id = c.post_id`;

router.get("/:id/comments", optionalUser, async (req, res) => {
  try {
    const post = await requirePost(req);
    const result = await pool.query(
      `${COMMENT_SELECT} WHERE c.post_id = $1 AND u.is_active = TRUE ORDER BY c.created_at ASC LIMIT 200`,
      [post.id, req.user?.id || null]
    );
    res.json({ comments: result.rows, comment_count: post.comment_count });
  } catch (error) { sendError(res, error, "Could not load comments"); }
});

router.post("/:id/comments", requireUser, controls.requireNotRestricted, async (req, res) => {
  try {
    const post = await requirePost(req);
    const content = para((req.body || {}).content, 1000);
    if (!content) throw bad("Write a comment first.");
    const id = (await pool.query(
      "INSERT INTO business_post_comments (post_id, user_id, content) VALUES ($1, $2, $3) RETURNING id",
      [post.id, req.user.id, content]
    )).rows[0].id;
    if (!post.is_own) {
      createNotification(post.business_id, req.user.id, "business_post_comment", {
        message: `${req.user.display_name || req.user.username} commented on your post: ${content.length > 80 ? `${content.slice(0, 77)}...` : content}`,
        post_id: post.id, url: `/?post=${post.id}`
      }).catch(() => {});
    }
    const comment = (await pool.query(`${COMMENT_SELECT} WHERE c.id = $1`, [id, req.user.id])).rows[0];
    res.status(201).json({ comment, comment_count: post.comment_count + 1 });
  } catch (error) { sendError(res, error, "Could not post your comment"); }
});

router.delete("/:id/comments/:commentId", requireUser, async (req, res) => {
  try {
    const post = await requirePost(req);
    if (!UUID_RE.test(req.params.commentId)) throw bad("Comment not found.", 404);
    const removed = await pool.query(
      `DELETE FROM business_post_comments c USING business_posts p
       WHERE c.id = $1 AND c.post_id = $2 AND p.id = c.post_id AND (c.user_id = $3 OR p.business_id = $3)
       RETURNING c.id`,
      [req.params.commentId, post.id, req.user.id]
    );
    if (!removed.rowCount) throw bad("You can't delete this comment.", 403);
    const count = await pool.query("SELECT COUNT(*)::int AS n FROM business_post_comments WHERE post_id = $1", [post.id]);
    res.json({ ok: true, comment_count: count.rows[0].n });
  } catch (error) { sendError(res, error, "Could not delete the comment"); }
});

module.exports = { router, ready };
