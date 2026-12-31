const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const multer = require("multer");
const { v2: cloudinary } = require("cloudinary");
const pool = require("./database/db");
const groupSchemaReady = require("./chat").groupSchemaReady;
const { sendPushNotification } = require("./push");
const presence = require("./presence");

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
// Phones often send HEIC, MOV or MKV as "" or application/octet-stream; trust the extension then.
const MIME_BY_EXT = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
  ".heic": "image/heic", ".heif": "image/heif", ".avif": "image/avif",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
  ".3gp": "video/3gpp", ".ogv": "video/ogg",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav", ".aac": "audio/aac",
  ".pdf": "application/pdf", ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json", ".zip": "application/zip",
  ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation"
};
const MIME_ALIASES = { "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "audio/x-m4a": "audio/mp4", "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "video/x-m4v": "video/mp4", "audio/aacp": "audio/aac", "audio/x-aac": "audio/aac" };
function resolveMime(file) {
  const raw = String(file.mimetype || "").toLowerCase().split(";")[0].trim();
  const mime = MIME_ALIASES[raw] || raw;
  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const byExt = MIME_BY_EXT[ext];
  // A .mov/.heic/.m4a labelled as plain text or a generic file is still a video/photo/audio clip.
  if (byExt && /^(image|video|audio)\//.test(byExt) && !/^(image|video|audio)\//.test(mime)) return byExt;
  if (allowedMime.has(mime)) return mime;
  if ((!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") && MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  return null;
}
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
    const mime = resolveMime(file);
    if (!mime) return callback(new Error("UNSUPPORTED_FILE_TYPE"));
    file.mimetype = mime;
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
    await groupSchemaReady;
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
// Group polls. Every group member can create polls and change their vote.
async function loadGroupPolls(conversationId, userId) {
  const result = await pool.query(
    `SELECT p.id, p.question, p.created_at, p.closed_at, u.display_name AS creator_name,
      COALESCE((SELECT json_agg(json_build_object('id', o.id, 'text', o.option_text,
        'votes', (SELECT COUNT(*)::int FROM chat_poll_votes v WHERE v.option_id = o.id),
        'voted_by_me', EXISTS (SELECT 1 FROM chat_poll_votes mine WHERE mine.option_id = o.id AND mine.user_id = $2)
      ) ORDER BY o.position) FROM chat_poll_options o WHERE o.poll_id = p.id), '[]'::json) AS options,
      (SELECT COUNT(*)::int FROM chat_poll_votes v WHERE v.poll_id = p.id) AS total_votes,
      (SELECT mine.option_id FROM chat_poll_votes mine WHERE mine.poll_id = p.id AND mine.user_id = $2 LIMIT 1) AS my_vote_option_id
     FROM chat_polls p JOIN conversations c ON c.id = p.conversation_id AND c.is_group = TRUE
     JOIN users u ON u.id = p.created_by WHERE p.conversation_id = $1
     ORDER BY p.created_at DESC LIMIT 20`, [conversationId, userId]);
  return result.rows;
}

router.get('/:id/polls', requireMember, async (req, res) => {
  try {
    const group = await pool.query('SELECT is_group FROM conversations WHERE id = $1', [req.params.id]);
    if (!group.rows[0]?.is_group) return res.status(400).json({ error: 'Polls are only available in group chats.' });
    return res.json({ polls: await loadGroupPolls(req.params.id, req.user.id) });
  } catch (error) { console.error('Load group polls failed:', error.message); return res.status(500).json({ error: 'Could not load group polls.' }); }
});

router.post('/:id/polls', requireMember, async (req, res) => {
  const question = String(req.body?.question || '').trim();
  const rawOptions = Array.isArray(req.body?.options) ? req.body.options : [];
  const options = [...new Set(rawOptions.map((item) => String(item || '').trim()).filter(Boolean))];
  if (question.length < 3 || question.length > 300) return res.status(400).json({ error: 'Poll question must be 3–300 characters.' });
  if (options.length < 2 || options.length > 8) return res.status(400).json({ error: 'Add between 2 and 8 different poll options.' });
  if (options.some((item) => item.length > 160)) return res.status(400).json({ error: 'Each poll option must be 160 characters or fewer.' });
  let client;
  try {
    const group = await pool.query('SELECT is_group FROM conversations WHERE id = $1', [req.params.id]);
    if (!group.rows[0]?.is_group) return res.status(400).json({ error: 'Polls are only available in group chats.' });
    client = await pool.connect(); await client.query('BEGIN');
    const created = await client.query('INSERT INTO chat_polls (conversation_id, created_by, question) VALUES ($1, $2, $3) RETURNING id', [req.params.id, req.user.id, question]);
    for (let index = 0; index < options.length; index += 1) await client.query('INSERT INTO chat_poll_options (poll_id, option_text, position) VALUES ($1, $2, $3)', [created.rows[0].id, options[index], index]);
    await client.query('COMMIT');
    const polls = await loadGroupPolls(req.params.id, req.user.id);
    return res.status(201).json({ poll: polls.find((poll) => poll.id === created.rows[0].id) || null });
  } catch (error) { if (client) await client.query('ROLLBACK').catch(() => {}); console.error('Create group poll failed:', error.message); return res.status(500).json({ error: 'Could not create this poll.' }); }
  finally { client?.release(); }
});

router.post('/:id/polls/:pollId/vote', requireMember, async (req, res) => {
  const pollId = req.params.pollId; const optionId = String(req.body?.option_id || '');
  if (!validId(pollId) || !validId(optionId)) return res.status(400).json({ error: 'Choose a valid poll option.' });
  try {
    const group = await pool.query('SELECT is_group FROM conversations WHERE id = $1', [req.params.id]);
    if (!group.rows[0]?.is_group) return res.status(400).json({ error: 'Polls are only available in group chats.' });
    const option = await pool.query(`SELECT o.id FROM chat_poll_options o JOIN chat_polls p ON p.id = o.poll_id WHERE p.id = $1 AND p.conversation_id = $2 AND p.closed_at IS NULL AND o.id = $3`, [pollId, req.params.id, optionId]);
    if (!option.rowCount) return res.status(404).json({ error: 'Poll option not found or poll is closed.' });
    await pool.query(`INSERT INTO chat_poll_votes (poll_id, option_id, user_id) VALUES ($1, $2, $3) ON CONFLICT (poll_id, user_id) DO UPDATE SET option_id = EXCLUDED.option_id, created_at = NOW()`, [pollId, optionId, req.user.id]);
    const polls = await loadGroupPolls(req.params.id, req.user.id);
    return res.json({ poll: polls.find((poll) => poll.id === pollId) || null });
  } catch (error) { console.error('Vote in group poll failed:', error.message); return res.status(500).json({ error: 'Could not record your vote.' }); }
});

// Group announcements: only group owners and admins may publish or archive notices.
router.get('/:id/announcements', requireMember, async (req, res) => {
  try {
    const permission = await getGroupPinPermission(req.params.id, req.user.id);
    if (!permission?.is_group) return res.status(400).json({ error: 'Announcements are only available in group chats.' });
    const result = await pool.query(`SELECT a.id, a.title, a.body, a.created_at, u.display_name AS author_name, u.username AS author_username FROM chat_group_announcements a JOIN users u ON u.id = a.created_by WHERE a.conversation_id = $1 AND a.archived_at IS NULL ORDER BY a.created_at DESC LIMIT 10`, [req.params.id]);
    return res.json({ announcements: result.rows, can_manage: ['owner', 'admin'].includes(permission.role) });
  } catch (error) { console.error('Load group announcements failed:', error.message); return res.status(500).json({ error: 'Could not load group announcements.' }); }
});

router.post('/:id/announcements', requireMember, async (req, res) => {
  const title = String(req.body?.title || '').trim();
  const body = String(req.body?.body || '').trim();
  if (title.length < 3 || title.length > 120) return res.status(400).json({ error: 'Announcement title must be 3–120 characters.' });
  if (body.length < 3 || body.length > 2000) return res.status(400).json({ error: 'Announcement must be 3–2,000 characters.' });
  try {
    const permission = await getGroupPinPermission(req.params.id, req.user.id);
    if (!permission?.is_group) return res.status(400).json({ error: 'Announcements are only available in group chats.' });
    if (!['owner', 'admin'].includes(permission.role)) return res.status(403).json({ error: 'Only group owners and admins can publish announcements.' });
    const result = await pool.query('INSERT INTO chat_group_announcements (conversation_id, created_by, title, body) VALUES ($1, $2, $3, $4) RETURNING id, title, body, created_at', [req.params.id, req.user.id, title, body]);
    return res.status(201).json({ announcement: { ...result.rows[0], author_name: req.user.display_name, author_username: req.user.username } });
  } catch (error) { console.error('Create group announcement failed:', error.message); return res.status(500).json({ error: 'Could not publish this announcement.' }); }
});

router.delete('/:id/announcements/:announcementId', requireMember, async (req, res) => {
  if (!validId(req.params.announcementId)) return res.status(400).json({ error: 'Invalid announcement.' });
  try {
    const permission = await getGroupPinPermission(req.params.id, req.user.id);
    if (!permission?.is_group) return res.status(400).json({ error: 'Announcements are only available in group chats.' });
    if (!['owner', 'admin'].includes(permission.role)) return res.status(403).json({ error: 'Only group owners and admins can archive announcements.' });
    const result = await pool.query('UPDATE chat_group_announcements SET archived_at = NOW() WHERE id = $1 AND conversation_id = $2 AND archived_at IS NULL RETURNING id', [req.params.announcementId, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Announcement not found.' });
    return res.json({ ok: true });
  } catch (error) { console.error('Archive group announcement failed:', error.message); return res.status(500).json({ error: 'Could not archive announcement.' }); }
});

// Search messages within the current group. Membership is checked before any message data is returned.
router.get('/:id/messages/search', requireMember, async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (query.length < 2) return res.status(400).json({ error: 'Enter at least 2 characters to search.' });
  if (query.length > 100) return res.status(400).json({ error: 'Search text must be 100 characters or fewer.' });
  try {
    const group = await pool.query('SELECT is_group FROM conversations WHERE id = $1', [req.params.id]);
    if (!group.rows[0]?.is_group) return res.status(400).json({ error: 'Message search is only available in group chats.' });
    const sql = 'SELECT m.id, m.conversation_id, m.sender_id, u.username AS sender_username, u.display_name AS sender_display_name, m.message_type, m.content, m.media_url, m.created_at, m.pinned_at, (m.sender_id = $3) AS is_own, (SELECT COUNT(*)::int FROM chat_message_replies r WHERE r.message_id = m.id) AS reply_count FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = $1 AND m.deleted_at IS NULL AND COALESCE(m.content, \'\') ILIKE $2 ORDER BY m.created_at DESC LIMIT 50';
    const result = await pool.query(sql, [req.params.id, '%' + query.replace(/[\\%_]/g, '\\$&') + '%', req.user.id]);
    return res.json({ messages: result.rows });
  } catch (error) {
    console.error('Search group messages failed:', error.message);
    return res.status(500).json({ error: 'Could not search this group.' });
  }
});

// Edit or soft-delete group messages with server-enforced role and ownership checks.
router.patch('/:id/messages/:messageId', requireMember, async (req, res) => {
  if (!validId(req.params.messageId)) return res.status(400).json({ error: 'Invalid message.' });
  const content = String(req.body?.content || '').trim();
  if (!content || content.length > 4000) return res.status(400).json({ error: 'Message must be between 1 and 4,000 characters.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const target = await client.query(
      `SELECT m.id, m.sender_id, m.created_at, m.message_type, m.deleted_at, c.is_group, cm.role
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $3
       WHERE m.id = $1 AND m.conversation_id = $2 FOR UPDATE OF m`,
      [req.params.messageId, req.params.id, req.user.id]
    );
    const message = target.rows[0];
    if (!message || !message.is_group || message.deleted_at) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Group message not found.' });
    }
    if (message.sender_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only edit your own messages.' });
    }
    if (message.message_type !== 'text') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Only text messages can be edited.' });
    }
    if (Date.now() - new Date(message.created_at).getTime() > 15 * 60 * 1000) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Messages can only be edited within 15 minutes.' });
    }
    const updated = await client.query(
      'UPDATE messages SET content = $3, edited_at = NOW() WHERE id = $1 AND conversation_id = $2 RETURNING id, content, edited_at',
      [req.params.messageId, req.params.id, content]
    );
    await client.query('COMMIT');
    return res.json({ ok: true, message: updated.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Edit group message failed:', error.message);
    return res.status(500).json({ error: 'Could not edit this message.' });
  } finally { client.release(); }
});

router.delete('/:id/messages/:messageId', requireMember, async (req, res) => {
  if (!validId(req.params.messageId)) return res.status(400).json({ error: 'Invalid message.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const target = await client.query(
      `SELECT m.id, m.sender_id, m.deleted_at, c.is_group, cm.role
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $3
       WHERE m.id = $1 AND m.conversation_id = $2 FOR UPDATE OF m`,
      [req.params.messageId, req.params.id, req.user.id]
    );
    const message = target.rows[0];
    if (!message || !message.is_group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Group message not found.' });
    }
    const privileged = ['owner', 'admin'].includes(message.role);
    if (message.sender_id !== req.user.id && !privileged) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Only the sender or a group admin can delete this message.' });
    }
    if (message.deleted_at) {
      await client.query('COMMIT');
      return res.json({ ok: true, deleted: true });
    }
    await client.query(
      "UPDATE messages SET deleted_at = NOW(), content = NULL, media_url = NULL, message_type = 'text', pinned_at = NULL, pinned_by = NULL WHERE id = $1 AND conversation_id = $2",
      [req.params.messageId, req.params.id]
    );
    await client.query('COMMIT');
    return res.json({ ok: true, deleted: true });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Delete group message failed:', error.message);
    return res.status(500).json({ error: 'Could not delete this message.' });
  } finally { client.release(); }
});

// Forward a message to another conversation the sender belongs to.
router.post('/:id/messages/:messageId/forward', requireMember, async (req, res) => {
  const destinationId = String(req.body?.destination_id || '');
  if (!validId(req.params.messageId) || !validId(destinationId)) return res.status(400).json({ error: 'Choose a valid message and destination chat.' });
  try {
    const source = await pool.query(
      `SELECT m.id, m.content, m.message_type, m.media_url, m.deleted_at,
              u.username AS original_username, u.display_name AS original_display_name
       FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE m.id = $1 AND m.conversation_id = $2`,
      [req.params.messageId, req.params.id]
    );
    const message = source.rows[0];
    if (!message || message.deleted_at) return res.status(404).json({ error: 'Message not found or deleted.' });
    if (String(destinationId) === String(req.params.id)) return res.status(400).json({ error: 'Choose a different conversation.' });
    const destination = await pool.query(
      'SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2',
      [destinationId, req.user.id]
    );
    if (!destination.rowCount) return res.status(404).json({ error: 'Destination chat not found.' });
    const inserted = await pool.query(
      `INSERT INTO messages
         (conversation_id, sender_id, message_type, content, media_url, client_message_id,
          forwarded_from_name, forwarded_from_username, forwarded_from_message_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, conversation_id, message_type, content, media_url, created_at`,
      [destinationId, req.user.id, message.message_type, message.content, message.media_url,
       crypto.randomUUID(), message.original_display_name || message.original_username || 'Galaxy member',
       message.original_username, message.id]
    );
    await pool.query(
      `UPDATE conversation_user_settings SET archived_at = NULL, trashed_at = NULL, updated_at = NOW()
       WHERE conversation_id = $1 AND user_id <> $2`,
      [destinationId, req.user.id]
    ).catch(() => {});
    return res.status(201).json({ ok: true, message: inserted.rows[0] });
  } catch (error) {
    console.error('Forward chat message failed:', error.message);
    return res.status(500).json({ error: 'Could not forward this message.' });
  }
});

// Group message threads: replies stay attached to their parent message.
router.get('/:id/messages/:messageId/thread', requireMember, async (req, res) => {
  if (!validId(req.params.messageId)) return res.status(400).json({ error: 'Invalid message.' });
  try {
    const parent = await pool.query(`SELECT m.id, CASE WHEN m.deleted_at IS NOT NULL THEN 'This message was deleted' ELSE m.content END AS content, m.message_type, m.created_at, (m.deleted_at IS NOT NULL) AS is_deleted, u.display_name AS sender_name, u.username AS sender_username FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.is_group = TRUE JOIN users u ON u.id = m.sender_id WHERE m.id = $1 AND m.conversation_id = $2`, [req.params.messageId, req.params.id]);
    if (!parent.rowCount) return res.status(404).json({ error: 'Group message not found.' });
    const replies = await pool.query(`SELECT r.id, r.body, r.created_at, r.user_id, u.display_name AS sender_name, u.username AS sender_username FROM chat_message_replies r JOIN users u ON u.id = r.user_id WHERE r.message_id = $1 AND r.conversation_id = $2 ORDER BY r.created_at ASC LIMIT 200`, [req.params.messageId, req.params.id]);
    return res.json({ parent: parent.rows[0], replies: replies.rows });
  } catch (error) { console.error('Load group message thread failed:', error.message); return res.status(500).json({ error: 'Could not load this thread.' }); }
});
router.post('/:id/messages/:messageId/thread', requireMember, async (req, res) => {
  if (!validId(req.params.messageId)) return res.status(400).json({ error: 'Invalid message.' });
  const body = String(req.body?.body || '').trim();
  if (!body || body.length > 2000) return res.status(400).json({ error: 'Reply must be between 1 and 2,000 characters.' });
  try {
    const parent = await pool.query('SELECT m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.is_group = TRUE WHERE m.id = $1 AND m.conversation_id = $2 AND m.deleted_at IS NULL', [req.params.messageId, req.params.id]);
    if (!parent.rowCount) return res.status(404).json({ error: 'Group message not found.' });
    const result = await pool.query('INSERT INTO chat_message_replies (conversation_id, message_id, user_id, body) VALUES ($1, $2, $3, $4) RETURNING id, body, created_at', [req.params.id, req.params.messageId, req.user.id, body]);
    return res.status(201).json({ reply: { ...result.rows[0], user_id: req.user.id, sender_name: req.user.display_name, sender_username: req.user.username } });
  } catch (error) { console.error('Create group message reply failed:', error.message); return res.status(500).json({ error: 'Could not send your reply.' }); }
});

// Group message pins: only group owners and admins may change the active pin.
async function getGroupPinPermission(conversationId, userId) {
  const result = await pool.query(
    `SELECT c.is_group, cm.role
     FROM conversations c
     JOIN conversation_members cm ON cm.conversation_id = c.id
     WHERE c.id = $1 AND cm.user_id = $2 LIMIT 1`,
    [conversationId, userId]
  );
  return result.rows[0] || null;
}

router.get("/:id/pinned-message", requireMember, async (req, res) => {
  try {
    const group = await pool.query("SELECT is_group FROM conversations WHERE id = $1", [req.params.id]);
    if (!group.rows[0]?.is_group) return res.json({ message: null });
    const result = await pool.query(
      `SELECT m.id, m.conversation_id, m.sender_id, m.message_type, m.content,
              m.media_url, m.created_at, m.pinned_at, m.pinned_by,
              u.username AS sender_username, u.display_name AS sender_display_name
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = $1 AND m.pinned_at IS NOT NULL AND m.deleted_at IS NULL
       ORDER BY m.pinned_at DESC LIMIT 1`,
      [req.params.id]
    );
    return res.json({ message: result.rows[0] || null });
  } catch (error) {
    console.error("Load pinned group message failed:", error.message);
    return res.status(500).json({ error: "Could not load the pinned message." });
  }
});

router.put("/:id/messages/:messageId/pin", requireMember, async (req, res) => {
  if (!validId(req.params.messageId)) return res.status(400).json({ error: "Invalid message." });
  let client;
  try {
    const permission = await getGroupPinPermission(req.params.id, req.user.id);
    if (!permission?.is_group) return res.status(400).json({ error: "Messages can only be pinned in groups." });
    if (!["owner", "admin"].includes(permission.role)) return res.status(403).json({ error: "Only group owners and admins can pin messages." });
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT id FROM conversations WHERE id = $1 FOR UPDATE", [req.params.id]);
    const target = await client.query(
      "SELECT id FROM messages WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL FOR UPDATE",
      [req.params.messageId, req.params.id]
    );
    if (!target.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Message not found." });
    }
    await client.query("UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE conversation_id = $1 AND pinned_at IS NOT NULL", [req.params.id]);
    await client.query("UPDATE messages SET pinned_at = NOW(), pinned_by = $3 WHERE id = $1 AND conversation_id = $2", [req.params.messageId, req.params.id, req.user.id]);
    await client.query("COMMIT");
    return res.json({ ok: true, message_id: req.params.messageId });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Pin group message failed:", error.message);
    return res.status(500).json({ error: "Could not pin this message." });
  } finally {
    client?.release();
  }
});

router.delete("/:id/messages/:messageId/pin", requireMember, async (req, res) => {
  if (!validId(req.params.messageId)) return res.status(400).json({ error: "Invalid message." });
  try {
    const permission = await getGroupPinPermission(req.params.id, req.user.id);
    if (!permission?.is_group) return res.status(400).json({ error: "Messages can only be unpinned in groups." });
    if (!["owner", "admin"].includes(permission.role)) return res.status(403).json({ error: "Only group owners and admins can unpin messages." });
    const result = await pool.query(
      "UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE id = $1 AND conversation_id = $2 AND pinned_at IS NOT NULL RETURNING id",
      [req.params.messageId, req.params.id]
    );
    return res.json({ ok: true, unpinned: Boolean(result.rowCount) });
  } catch (error) {
    console.error("Unpin group message failed:", error.message);
    return res.status(500).json({ error: "Could not unpin this message." });
  }
});

router.post("/:id/presence", requireMember, async (req, res) => {
  try {
    await presence.touch(req.user.id);
    res.json({ ok: true });
  } catch (error) { console.error("Update presence failed:", error.message); res.status(500).json({ error: "Could not update online status." }); }
});
router.get("/:id/presence", requireMember, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, u.avatar_url, p.last_seen,
         ${presence.ONLINE_SQL("p")} AS online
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
    const result = await pool.query(
      `SELECT u.id AS user_id, u.username, u.display_name, r.read_at
       FROM conversation_members cm
       JOIN users u ON u.id = cm.user_id
       JOIN chat_reads r ON r.conversation_id = cm.conversation_id AND r.user_id = cm.user_id
       WHERE cm.conversation_id = $1 AND cm.user_id <> $2
       ORDER BY r.read_at DESC`,
      [req.params.id, req.user.id]
    );
    const readers = result.rows;
    res.json({ readers, receipt: readers[0] || null });
  } catch (error) { console.error("Load read receipts failed:", error.message); res.status(500).json({ error: "Could not load read receipts." }); }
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
router.get("/:id/messages/:messageId/reactions/details", requireMember, async (req, res) => {
  try {
    const message = await pool.query("SELECT id FROM messages WHERE id = $1 AND conversation_id = $2", [req.params.messageId, req.params.id]);
    if (!message.rowCount) return res.status(404).json({ error: "Message not found." });
    const result = await pool.query(
      `SELECT r.emoji, u.id AS user_id, u.username, u.display_name, u.avatar_url
       FROM chat_reactions r JOIN users u ON u.id = r.user_id
       WHERE r.message_id = $1
       ORDER BY r.emoji, COALESCE(u.display_name, u.username)`,
      [req.params.messageId]
    );
    res.json({ reactors: result.rows });
  } catch (error) {
    console.error("Load reaction details failed:", error.message);
    res.status(500).json({ error: "Could not load reaction details." });
  }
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

function isTransientUploadError(error) {
  const code = Number(error?.http_code || error?.error?.http_code || 0);
  const text = String(error?.message || error?.error?.message || error?.code || "");
  return code >= 500 || code === 420 || code === 429 || code === 499 ||
    /ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|socket hang up|timeout|Request Timeout/i.test(text);
}

async function uploadChatMediaToCloudinary(filePath, opts) {
  // Up to 3 attempts with backoff: the storage provider occasionally drops large uploads.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await uploadChatMediaOnce(filePath, opts);
    } catch (error) {
      if (attempt >= 3 || !isTransientUploadError(error)) throw error;
      console.warn(`Chat media upload attempt ${attempt} failed, retrying:`, error?.message || error?.error?.message);
      await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
    }
  }
}

function uploadChatMediaOnce(filePath, { resourceType, publicId }) {
  const options = {
    timeout: 180000,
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
          if (!result?.public_id) return reject(new Error("Upload returned no result"));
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
        : error.code === "LIMIT_UNEXPECTED_FILE" || error.message === "UNSUPPORTED_FILE_TYPE"
          ? "Unsupported file type. Choose a photo, video, audio clip, PDF, text, ZIP, or Office document."
          : "The upload was interrupted. Tap retry to send it again.";
      const retryable = !(error.code === "LIMIT_FILE_SIZE" || error.message === "UNSUPPORTED_FILE_TYPE");
      return res.status(retryable ? 408 : 400).json({ error: msg, retryable });
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a supported photo, video, or file." });

  let uploaded = null;
  let resourceType = "raw";
  const clientMessageId = String(req.body?.client_message_id || "").trim().slice(0, 80) || null;
  const messageColumns = "id, conversation_id, sender_id, message_type, content, media_url, client_message_id, created_at";
  const asOwn = (row) => ({ ...row, sender_username: req.user.username, sender_display_name: req.user.display_name || req.user.username, is_own: true });

  try {
    await presence.ready;
    // A retry of an upload that already went through: hand back the original message.
    if (clientMessageId) {
      const existing = await pool.query(
        `SELECT ${messageColumns} FROM messages WHERE sender_id = $1 AND client_message_id = $2 AND conversation_id = $3 LIMIT 1`,
        [req.user.id, clientMessageId, req.params.id]
      );
      if (existing.rows[0]) return res.json({ message: asOwn(existing.rows[0]), duplicate: true });
    }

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
      `INSERT INTO messages (conversation_id, sender_id, message_type, content, media_url, client_message_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (sender_id, client_message_id) DO NOTHING
       RETURNING ${messageColumns}`,
      [req.params.id, req.user.id, messageType, content, mediaUrl, clientMessageId]
    );
    if (!result.rows[0]) {
      // Two copies of the same upload raced; keep the first and drop this file.
      cloudinary.uploader.destroy(uploaded.public_id, { resource_type: resourceType, type: "authenticated" }).catch(() => {});
      uploaded = null;
      const existing = await pool.query(`SELECT ${messageColumns} FROM messages WHERE sender_id = $1 AND client_message_id = $2 LIMIT 1`, [req.user.id, clientMessageId]);
      return res.json({ message: asOwn(existing.rows[0]), duplicate: true });
    }
    const message = asOwn(result.rows[0]);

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
    const reason = error?.message || error?.error?.message || String(error);
    console.error("Upload chat attachment failed:", reason);
    const transient = isTransientUploadError(error);
    res.status(transient ? 503 : 500).json({
      error: transient ? "Media storage didn't respond. Tap retry to send it again." : "Could not share this attachment.",
      retryable: true
    });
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
