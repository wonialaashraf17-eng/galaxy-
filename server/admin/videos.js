// Video Management: directory, preview, reports per video, and moderation
// (restrict, remove, restore). Removal hides a video without deleting it.
const express = require("express");
const core = require("./core");

const { db, can } = core;
const router = express.Router();

const REPORT_COUNT = `(SELECT COUNT(*)::int FROM user_reports r WHERE r.target_type = 'video' AND r.target_id = v.id::text)`;
const OPEN_REPORTS = `(SELECT COUNT(*)::int FROM user_reports r WHERE r.target_type = 'video' AND r.target_id = v.id::text
                       AND r.status IN ('open','reviewing','awaiting_info','escalated'))`;
const SORTS = {
  newest: "v.created_at DESC",
  oldest: "v.created_at ASC",
  likes: "like_count DESC, v.created_at DESC",
  comments: "comment_count DESC, v.created_at DESC",
  reports: "report_count DESC, v.created_at DESC"
};

function buildFilter(query) {
  const params = [];
  const where = [];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  const q = String(query.q || "").trim().slice(0, 100);
  if (q) {
    const exact = add(q);
    const like = add(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
    where.push(`(v.id::text = ${exact} OR v.caption ILIKE ${like} OR u.username ILIKE ${like})`);
  }
  const status = String(query.status || "all");
  if (["active", "restricted", "removed"].includes(status)) where.push(`v.moderation_status = ${add(status)}`);
  else if (status === "reported") where.push(`${OPEN_REPORTS} > 0`);
  else if (status !== "all") throw core.fail(400, "Unknown status filter.");
  if (core.isUuid(query.creator)) where.push(`v.user_id = ${add(query.creator)}`);
  return { params, add, where: where.length ? `WHERE ${where.join(" AND ")}` : "" };
}

const LIST_COLUMNS = `v.id, v.caption, v.video_url, v.cover_url, v.created_at, v.moderation_status, v.moderation_reason, v.moderated_at,
  u.id AS creator_id, u.username, u.display_name,
  (SELECT COUNT(*)::int FROM video_likes l WHERE l.video_id = v.id) AS like_count,
  (SELECT COUNT(*)::int FROM video_comments c WHERE c.video_id = v.id) AS comment_count,
  ${REPORT_COUNT} AS report_count, ${OPEN_REPORTS} AS open_report_count`;

router.get("/videos", core.requirePermission("videos.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query, { defaultLimit: 24 });
  const { params, add, where } = buildFilter(req.query);
  const order = SORTS[req.query.sort] || SORTS.newest;
  const [rows, count] = await Promise.all([
    db.query(`SELECT ${LIST_COLUMNS} FROM videos v JOIN users u ON u.id = v.user_id ${where}
              ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add(offset)}`, params),
    db.query(`SELECT COUNT(*)::int AS total FROM videos v JOIN users u ON u.id = v.user_id ${where}`, params.slice(0, params.length - 2))
  ]);
  return res.json({ videos: rows.rows, pagination: core.pagination(page, limit, count.rows[0].total) });
}));

router.get("/videos/export.csv", core.requirePermission("videos.read"), core.asyncRoute(async (req, res) => {
  const { params, where } = buildFilter(req.query);
  const rows = await db.query(`SELECT ${LIST_COLUMNS} FROM videos v JOIN users u ON u.id = v.user_id ${where} ORDER BY v.created_at DESC LIMIT 10000`, params);
  await core.audit(req, { action: "videos.exported", targetType: "video", details: { filters: req.query, rows: rows.rowCount } });
  core.sendCsv(res, `galaxy-videos-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: "Video ID", key: "id" }, { label: "Caption", key: "caption" }, { label: "Creator", value: (r) => `@${r.username}` },
    { label: "Uploaded", key: "created_at" }, { label: "Likes", key: "like_count" }, { label: "Comments", key: "comment_count" },
    { label: "Reports", key: "report_count" }, { label: "Status", key: "moderation_status" }, { label: "Moderation reason", key: "moderation_reason" }
  ], rows.rows);
}));

async function loadVideo(id) {
  if (!core.isUuid(id)) throw core.fail(400, "Invalid video ID.");
  const result = await db.query(`SELECT ${LIST_COLUMNS} FROM videos v JOIN users u ON u.id = v.user_id WHERE v.id = $1`, [id]);
  if (!result.rowCount) throw core.fail(404, "Video not found.");
  return result.rows[0];
}

router.get("/videos/:id", core.requirePermission("videos.read"), core.asyncRoute(async (req, res) => {
  const video = await loadVideo(req.params.id);
  const [reports, history] = await Promise.all([
    can(req.admin, "moderation.read")
      ? db.query(
          `SELECT r.id, r.reason, r.details, r.status, r.priority, r.created_at, u.username AS reporter
           FROM user_reports r JOIN users u ON u.id = r.reporter_id
           WHERE r.target_type = 'video' AND r.target_id = $1 ORDER BY r.created_at DESC LIMIT 50`, [video.id])
      : { rows: [] },
    db.query(
      `SELECT m.action, m.reason, m.previous_status, m.new_status, m.created_at, m.report_id, a.display_name AS actor
       FROM moderation_actions m LEFT JOIN admin_accounts a ON a.id = m.actor_id
       WHERE m.target_type = 'video' AND m.target_id = $1 ORDER BY m.created_at DESC LIMIT 50`, [video.id])
  ]);
  return res.json({ video, reports: reports.rows, history: history.rows });
}));

// Allowed moves between states, and the permission each needs.
const ACTIONS = {
  restrict: { to: "restricted", from: ["active"], permission: "videos.remove" },
  remove: { to: "removed", from: ["active", "restricted"], permission: "videos.remove" },
  restore: { to: "active", from: ["restricted", "removed"], permission: "videos.restore" }
};

// Shared with Moderation Centre so a report can carry out the same action.
async function moderateVideo(req, { videoId, action, reason, reportId = null, client = null }) {
  const rule = ACTIONS[action];
  if (!rule) throw core.fail(400, "Choose restrict, remove or restore.");
  if (!can(req.admin, rule.permission)) {
    await core.audit(req, { action: "access.denied", targetType: "video", targetId: videoId, outcome: "denied", details: { missing: [rule.permission], attempted: action } });
    throw core.fail(403, "Your role doesn't allow this.");
  }
  const conn = client || await db.connect();
  let video;
  try {
    if (!client) await conn.query("BEGIN");
    const found = await conn.query("SELECT id, user_id, caption, moderation_status FROM videos WHERE id = $1 FOR UPDATE", [videoId]);
    video = found.rows[0];
    if (!video) throw core.fail(404, "Video not found.");
    if (!rule.from.includes(video.moderation_status)) {
      throw core.fail(409, `This video is ${video.moderation_status}, so it can't be ${action === "restore" ? "restored" : `${action}ed`}.`);
    }
    await conn.query(
      `UPDATE videos SET moderation_status = $2, moderation_reason = $3, moderated_at = NOW(), moderated_by = $4 WHERE id = $1`,
      [videoId, rule.to, action === "restore" ? null : reason, req.admin.id]
    );
    await conn.query(
      `INSERT INTO moderation_actions (report_id, target_type, target_id, action, reason, previous_status, new_status, actor_id)
       VALUES ($1, 'video', $2, $3, $4, $5, $6, $7)`,
      [reportId, videoId, `video.${action}`, reason, video.moderation_status, rule.to, req.admin.id]
    );
    if (!client) await conn.query("COMMIT");
  } catch (error) {
    if (!client) await conn.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    if (!client) conn.release();
  }
  const caption = video.caption ? `"${video.caption.slice(0, 60)}"` : "Your video";
  const messages = {
    restrict: `${caption} won't be shown in feeds or search for now. Reason: ${reason}`,
    remove: `${caption} was removed for breaking Galaxy's rules. Reason: ${reason}`,
    restore: `${caption} has been restored.`
  };
  await core.notifyUser(video.user_id, messages[action], { kind: `video_${action}`, video_id: videoId });
  await core.audit(req, {
    action: `video.${action}`, targetType: "video", targetId: videoId, reason,
    details: { previous: video.moderation_status, next: rule.to, reportId }
  });
  return { previous: video.moderation_status, next: rule.to };
}

router.post("/videos/:id/moderation", core.requireAllowedOrigin, core.requirePermission("videos.read"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid video ID." });
  const action = String(req.body?.action || "");
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  const reportId = core.isUuid(req.body?.report_id) ? req.body.report_id : null;
  await moderateVideo(req, { videoId: req.params.id, action, reason, reportId });
  return res.json({ video: await loadVideo(req.params.id) });
}));

module.exports = router;
module.exports.moderateVideo = moderateVideo;
