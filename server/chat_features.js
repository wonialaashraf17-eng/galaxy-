const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const multer = require("multer");
const { v2: cloudinary } = require("cloudinary");
const pool = require("./database/db");
const { sendPushNotification } = require("./push");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const CLOUDINARY_FOLDER = "galaxy/chat-media";
const legacyUploadDirectory = path.join(__dirname, "private_chat_uploads");
const CLD_KEY_PATTERN = /^cld_(image|video|raw)_([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(\.[a-z0-9]+)?$/i;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

function isCloudinaryConfigured() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  );
}

const allowedMime = new Set([
  // Photos
  "image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif", "image/avif",
  // Videos
  "video/mp4", "video/webm", "video/quicktime", "video/x-matroska", "video/3gpp", "video/ogg",
  // Audio
  "audio/mpeg", "audio/mp4", "audio/ogg", "audio/webm", "audio/wav", "audio/aac",
  // Documents & files
  "application/pdf", "text/plain", "text/csv", "application/json",
  "application/zip", "application/x-zip-compressed",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation"
]);
const INLINE_MEDIA_EXTS = new Set([
  ".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif", ".avif",
  ".mp4", ".webm", ".mov", ".mkv", ".3gp", ".ogv",
  ".mp3", ".m4a", ".ogg", ".wav", ".aac"
]);
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, os.tmpdir()),
    filename: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 10);
      callback(null, `galaxy-chat-${crypto.randomUUID()}${extension}`);
    }
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, callback) => {
    if (!allowedMime.has(file.mimetype)) {
      return callback(new Error("UNSUPPORTED_FILE_TYPE"));
    }
    callback(null, true);
  }
});

function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function getCookie(req) {
  const item = (req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`));
  return item ? item.slice(COOKIE_NAME.length + 1) : null;
}
function validId(id) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id); }

async function requireUser(req, res, next) {
  try {
    const token = getCookie(req);
    if (!token) return res.status(401).json({ error: "Please log in first." });
    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
      [hashToken(token)]
    );
    if (!result.rows[0]) return res.status(401).json({ error: "Your session has expired." });
    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("Chat feature auth failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}
async function requireMember(req, res, next) {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid conversation." });
  try {
    const result = await pool.query("SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2", [req.params.id, req.user.id]);
    if (!result.rowCount) return res.status(404).json({ error: "Conversation not found." });
    next();
  } catch (error) {
    console.error("Check chat membership failed:", error.message);
    res.status(500).json({ error: "Could not verify conversation access." });
  }
}

router.use(requireUser);
router.post("/:id/presence", requireMember, async (req, res) => {
  try {
    await pool.query(`INSERT INTO chat_presence (user_id, last_seen) VALUES ($1, NOW()) ON CONFLICT (user_id) DO UPDATE SET last_seen = NOW()`, [req.user.id]);
    res.json({ ok: true });
  } catch (error) { console.error("Update presence failed:", error.message); res.status(500).json({ error: "Could not update online status." }); }
});
router.get("/:id/presence", requireMember, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, COALESCE(p.last_seen, '-infinity'::timestamptz) AS last_seen,
         COALESCE(p.last_seen > NOW() - INTERVAL '45 seconds', FALSE) AS online
       FROM conversation_members cm JOIN users u ON u.id = cm.user_id
       LEFT JOIN chat_presence p ON p.user_id = u.id
       WHERE cm.conversation_id = $1 AND u.id <> $2 LIMIT 1`, [req.params.id, req.user.id]);
    res.json({ peer: result.rows[0] || null });
  } catch (error) { console.error("Load presence failed:", error.message); res.status(500).json({ error: "Could not load online status." }); }
});

router.post("/:id/typing", requireMember, async (req, res) => {
  try {
    if (req.body.typing === true) {
      await pool.query(`INSERT INTO chat_typing (conversation_id, user_id, typing_at) VALUES ($1, $2, NOW()) ON CONFLICT (conversation_id, user_id) DO UPDATE SET typing_at = NOW()`, [req.params.id, req.user.id]);
    } else {
      await pool.query("DELETE FROM chat_typing WHERE conversation_id = $1 AND user_id = $2", [req.params.id, req.user.id]);
    }
    res.json({ ok: true });
  } catch (error) { console.error("Update typing status failed:", error.message); res.status(500).json({ error: "Could not update typing status." }); }
});
router.get("/:id/typing", requireMember, async (req, res) => {
  try {
    const result = await pool.query(`SELECT u.username FROM chat_typing t JOIN users u ON u.id = t.user_id WHERE t.conversation_id = $1 AND t.user_id <> $2 AND t.typing_at > NOW() - INTERVAL '6 seconds' LIMIT 1`, [req.params.id, req.user.id]);
    res.json({ typing: Boolean(result.rowCount), username: result.rows[0]?.username || null });
  } catch (error) { console.error("Load typing status failed:", error.message); res.status(500).json({ error: "Could not load typing status." }); }
});

router.post("/:id/read", requireMember, async (req, res) => {
  try {
    await pool.query(`INSERT INTO chat_reads (conversation_id, user_id, read_at) VALUES ($1, $2, NOW()) ON CONFLICT (conversation_id, user_id) DO UPDATE SET read_at = NOW()`, [req.params.id, req.user.id]);
    res.json({ ok: true });
  } catch (error) { console.error("Update read receipt failed:", error.message); res.status(500).json({ error: "Could not update read receipt." }); }
});
router.get("/:id/read", requireMember, async (req, res) => {
  try {
    const result = await pool.query(`SELECT u.username, r.read_at FROM chat_reads r JOIN users u ON u.id = r.user_id WHERE r.conversation_id = $1 AND r.user_id <> $2 LIMIT 1`, [req.params.id, req.user.id]);
    res.json({ receipt: result.rows[0] || null });
  } catch (error) { console.error("Load read receipt failed:", error.message); res.status(500).json({ error: "Could not load read receipt." }); }
});

router.get("/:id/reactions", requireMember, async (req, res) => {
  const ids = String(req.query.messages || "").split(",").filter(validId).slice(0, 100);
  if (!ids.length) return res.json({ reactions: [] });
  try {
    const result = await pool.query(
      `SELECT r.message_id, r.emoji, COUNT(*)::int AS count, BOOL_OR(r.user_id = $2) AS mine
       FROM chat_reactions r JOIN messages m ON m.id = r.message_id
       WHERE m.conversation_id = $1 AND r.message_id = ANY($3::uuid[])
       GROUP BY r.message_id, r.emoji ORDER BY r.emoji`, [req.params.id, req.user.id, ids]);
    res.json({ reactions: result.rows });
  } catch (error) { console.error("Load reactions failed:", error.message); res.status(500).json({ error: "Could not load reactions." }); }
});
router.post("/:id/messages/:messageId/reactions", requireMember, async (req, res) => {
  const emoji = String(req.body.emoji || "");
  if (!["❤️", "😂", "👍", "😮", "😢", "🔥"].includes(emoji)) return res.status(400).json({ error: "Choose a supported reaction." });
  try {
    const message = await pool.query("SELECT id FROM messages WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL", [req.params.messageId, req.params.id]);
    if (!message.rowCount) return res.status(404).json({ error: "Message not found." });
    const removed = await pool.query("DELETE FROM chat_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3 RETURNING message_id", [req.params.messageId, req.user.id, emoji]);
    if (!removed.rowCount) await pool.query("INSERT INTO chat_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [req.params.messageId, req.user.id, emoji]);
    res.json({ reacted: !removed.rowCount });
  } catch (error) { console.error("Toggle message reaction failed:", error.message); res.status(500).json({ error: "Could not update reaction." }); }
});

function detectMessageType(mime) {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

function mediaPushLabel(type, name) {
  if (type === "image") return "📷 Sent a photo";
  if (type === "video") return "🎥 Sent a video";
  if (type === "audio") return "🎵 Sent an audio clip";
  return `📎 Sent a file: ${name}`;
}

function detectCloudinaryResourceType(mime) {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/") || mime.startsWith("audio/")) return "video";
  return "raw";
}

function uploadChatMediaToCloudinary(filePath, { resourceType, publicId }) {
  const options = {
    resource_type: resourceType,
    type: "authenticated",
    folder: CLOUDINARY_FOLDER,
    public_id: publicId,
    overwrite: false,
    use_filename: false,
    unique_filename: false
  };

  if (resourceType === "video") {
    return new Promise((resolve, reject) => {
      cloudinary.uploader.upload_large(
        filePath,
        { ...options, chunk_size: 6 * 1024 * 1024 },
        (error, result) => {
          if (error) return reject(error);
          resolve(result);
        }
      );
    });
  }

  return cloudinary.uploader.upload(filePath, options);
}

function buildSignedMediaUrl(mediaKey, forceDownload) {
  const match = mediaKey.match(CLD_KEY_PATTERN);
  if (!match) return null;

  const resourceType = match[1].toLowerCase();
  const id = match[2];
  const ext = (match[3] || "").toLowerCase();
  const format = ext.startsWith(".") ? ext.slice(1) : ext;

  if (resourceType === "raw") {
    const fullPublicId = `${CLOUDINARY_FOLDER}/${id}${ext}`;
    return cloudinary.utils.private_download_url(fullPublicId, "", {
      resource_type: "raw",
      type: "authenticated",
      attachment: true,
      expires_at: Math.floor(Date.now() / 1000) + 3600
    });
  }

  const fullPublicId = `${CLOUDINARY_FOLDER}/${id}`;
  const urlOptions = {
    resource_type: resourceType,
    type: "authenticated",
    sign_url: true,
    secure: true,
    ...(format ? { format } : {})
  };

  if (forceDownload) {
    urlOptions.flags = "attachment";
  } else if (resourceType === "image" && (format === "heic" || format === "heif")) {
    urlOptions.fetch_format = "auto";
  }

  return cloudinary.url(fullPublicId, urlOptions);
}

router.post("/:id/media", requireMember, (req, res, next) => {
  if (!isCloudinaryConfigured()) {
    return res.status(503).json({
      error: "Cloud media storage is not configured on the server."
    });
  }
  upload.single("file")(req, res, (error) => {
    if (error) {
      const msg = error.code === "LIMIT_FILE_SIZE"
        ? "Attachments must be 50 MB or smaller."
        : "Unsupported file type. Choose a photo, video, audio clip, PDF, text, ZIP, or Office document.";
      return res.status(400).json({ error: msg });
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a supported photo, video, or file." });

  let uploaded = null;
  let resourceType = "raw";

  try {
    const messageType = detectMessageType(req.file.mimetype);
    resourceType = detectCloudinaryResourceType(req.file.mimetype);
    const id = crypto.randomUUID();
    const origExt = path.extname(req.file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 10);
    const publicId = resourceType === "raw" ? `${id}${origExt}` : id;

    uploaded = await uploadChatMediaToCloudinary(req.file.path, {
      resourceType,
      publicId
    });

    const cleanFormat = uploaded.format
      ? `.${String(uploaded.format).toLowerCase().replace(/[^a-z0-9]/g, "")}`
      : origExt;
    const mediaKey = resourceType === "raw"
      ? `cld_raw_${id}${origExt}`
      : `cld_${resourceType}_${id}${cleanFormat}`;
    const mediaUrl = `/api/chat-features/media/${mediaKey}`;

    const caption = String(req.body?.caption || "").trim().slice(0, 1000);
    const fallbackName = path.basename(req.file.originalname).slice(0, 180);
    const content = caption || fallbackName;
    const result = await pool.query(
      `INSERT INTO messages (conversation_id, sender_id, message_type, content, media_url)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, conversation_id, sender_id, message_type, content, media_url, created_at`,
      [req.params.id, req.user.id, messageType, content, mediaUrl]
    );
    const message = {
      ...result.rows[0],
      sender_username: req.user.username,
      sender_display_name: req.user.display_name || req.user.username,
      is_own: true
    };

    // Restore archived/trashed threads for recipients on new media activity.
    pool.query(
      `UPDATE conversation_user_settings
       SET archived_at = NULL, trashed_at = NULL, updated_at = NOW()
       WHERE conversation_id = $1 AND user_id <> $2`,
      [req.params.id, req.user.id]
    ).catch((err) => console.error("Restore thread on media failed:", err.message));

    // Fire-and-forget push notification to other members.
    pool.query(
      `SELECT u.id FROM conversation_members cm JOIN users u ON u.id = cm.user_id
       WHERE cm.conversation_id = $1 AND cm.user_id <> $2`,
      [req.params.id, req.user.id]
    ).then((recipients) => {
      for (const recipient of recipients.rows) {
        sendPushNotification(recipient.id, {
          title: `New message from ${req.user.display_name || req.user.username}`,
          body: caption || mediaPushLabel(messageType, fallbackName),
          tag: `galaxy-chat-${req.params.id}`,
          url: "/"
        }).catch((err) => console.error("Media push delivery failed:", err.message));
      }
    }).catch((err) => console.error("Media push lookup failed:", err.message));

    res.status(201).json({ message });
  } catch (error) {
    if (uploaded?.public_id) {
      cloudinary.uploader
        .destroy(uploaded.public_id, { resource_type: resourceType, type: "authenticated" })
        .catch(() => {});
    }
    console.error("Upload chat attachment failed:", error.message);
    res.status(500).json({ error: "Could not share this attachment." });
  } finally {
    fs.unlink(req.file.path, () => {});
  }
});

router.get("/media/:filename", async (req, res) => {
  const filename = path.basename(req.params.filename);
  try {
    const result = await pool.query(
      `SELECT m.media_url, m.content FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
       WHERE m.media_url = $1 AND cm.user_id = $2 AND m.deleted_at IS NULL LIMIT 1`,
      [`/api/chat-features/media/${filename}`, req.user.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Attachment not found." });

    const forceDownload = req.query.download === "1";

    // Cloudinary-backed authenticated media
    if (CLD_KEY_PATTERN.test(filename)) {
      if (!isCloudinaryConfigured()) {
        return res.status(503).json({ error: "Cloud media storage is unavailable." });
      }
      const signedUrl = buildSignedMediaUrl(filename, forceDownload);
      if (!signedUrl) return res.status(404).json({ error: "Attachment not found." });
      res.setHeader("Cache-Control", "private, no-store");
      return res.redirect(302, signedUrl);
    }

    // Legacy local disk fallback for attachments uploaded before Cloudinary migration
    const ext = path.extname(filename).toLowerCase();
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    if (!INLINE_MEDIA_EXTS.has(ext) || forceDownload) {
      const safeName = path.basename(result.rows[0].content || filename).replace(/[\r\n"]/g, "_") || filename;
      res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    }
    res.sendFile(path.join(legacyUploadDirectory, filename), (error) => {
      if (error && !res.headersSent) res.status(404).json({ error: "Attachment not found." });
    });
  } catch (error) { console.error("Download chat attachment failed:", error.message); res.status(500).json({ error: "Could not load attachment." }); }
});

module.exports = router;
