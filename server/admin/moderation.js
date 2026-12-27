// Moderation Centre: report cases with a defined lifecycle, assignment,
// priority, resolution (optionally with an enforcement) and full history.
const express = require("express");
const core = require("./core");
const { moderateVideo } = require("./videos");

const { db, can } = core;
const router = express.Router();

const OPEN = ["open", "reviewing", "awaiting_info", "escalated"];
const LABELS = { open: "New", reviewing: "Under review", awaiting_info: "Awaiting information", escalated: "Escalated", resolved: "Resolved", closed: "Closed", dismissed: "Closed" };
// Status moves allowed without reopening. Closed or resolved cases need "reopen".
const TRANSITIONS = {
  open: ["reviewing", "awaiting_info", "escalated", "closed"],
  reviewing: ["awaiting_info", "escalated", "closed"],
  awaiting_info: ["reviewing", "escalated", "closed"],
  escalated: ["reviewing", "awaiting_info", "closed"],
  resolved: ["closed"],
  closed: [],
  dismissed: []
};
const PRIORITY_ORDER = "CASE r.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END";

function buildFilter(query) {
  const params = [];
  const where = [];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  const status = String(query.status || "open_all");
  if (status === "open_all") where.push(`r.status = ANY(${add(OPEN)})`);
  else if (status === "closed") where.push("r.status IN ('closed','dismissed')");
  else if (LABELS[status]) where.push(`r.status = ${add(status)}`);
  else if (status !== "all") throw core.fail(400, "Unknown status filter.");
  if (["video", "comment", "user", "message", "business", "business_post"].includes(query.target_type)) where.push(`r.target_type = ${add(query.target_type)}`);
  if (["low", "normal", "high", "urgent"].includes(query.priority)) where.push(`r.priority = ${add(query.priority)}`);
  if (query.assigned === "me") where.push(`r.assigned_to = ${add(query.adminId)}`);
  else if (query.assigned === "none") where.push("r.assigned_to IS NULL");
  if (query.reason) where.push(`r.reason = ${add(String(query.reason).slice(0, 60))}`);
  if (core.isUuid(query.q)) where.push(`(r.id = ${add(query.q)} OR r.target_id = ${add(query.q)})`);
  return { params, add, where: where.length ? `WHERE ${where.join(" AND ")}` : "" };
}

const COLUMNS = `r.id, r.reporter_id, r.target_type, r.target_id, r.reason, r.details, r.status, r.priority,
  r.resolution_note, r.resolution_action, r.created_at, r.updated_at, r.reviewed_at,
  u.username AS reporter_username, a.display_name AS assignee_name, r.assigned_to,
  (SELECT COUNT(*)::int FROM user_reports o WHERE o.target_type = r.target_type AND o.target_id = r.target_id) AS target_report_count`;

router.get("/moderation/reports", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query);
  const { params, add, where } = buildFilter({ ...req.query, adminId: req.admin.id });
  const order = req.query.sort === "oldest" ? "r.created_at ASC" : req.query.sort === "newest" ? "r.created_at DESC" : `${PRIORITY_ORDER}, r.created_at ASC`;
  const [rows, count] = await Promise.all([
    db.query(`SELECT ${COLUMNS} FROM user_reports r JOIN users u ON u.id = r.reporter_id
              LEFT JOIN admin_accounts a ON a.id = r.assigned_to ${where}
              ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add(offset)}`, params),
    db.query(`SELECT COUNT(*)::int AS total FROM user_reports r ${where}`, params.slice(0, params.length - 2))
  ]);
  return res.json({ reports: rows.rows, labels: LABELS, pagination: core.pagination(page, limit, count.rows[0].total) });
}));

router.get("/moderation/reports/export.csv", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  const { params, where } = buildFilter({ ...req.query, adminId: req.admin.id });
  const rows = await db.query(`SELECT ${COLUMNS} FROM user_reports r JOIN users u ON u.id = r.reporter_id
                               LEFT JOIN admin_accounts a ON a.id = r.assigned_to ${where} ORDER BY r.created_at DESC LIMIT 10000`, params);
  await core.audit(req, { action: "reports.exported", targetType: "report", details: { filters: req.query, rows: rows.rowCount } });
  core.sendCsv(res, `galaxy-reports-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: "Report ID", key: "id" }, { label: "Target type", key: "target_type" }, { label: "Target ID", key: "target_id" },
    { label: "Category", key: "reason" }, { label: "Description", key: "details" }, { label: "Status", value: (r) => LABELS[r.status] },
    { label: "Priority", key: "priority" }, { label: "Assigned to", key: "assignee_name" }, { label: "Reporter", value: (r) => `@${r.reporter_username}` },
    { label: "Submitted", key: "created_at" }, { label: "Resolution", key: "resolution_note" }
  ], rows.rows);
}));

// A preview of what was reported, so moderators don't need to leave the case.
async function targetPreview(type, id) {
  const q = (sql) => db.query(sql, [id]).then((r) => r.rows[0] || null).catch(() => null);
  switch (type) {
    case "video":
      return core.isUuid(id) ? q(`SELECT v.id, v.caption, v.video_url, v.cover_url, v.moderation_status AS status, v.created_at, u.id AS owner_id, u.username
                                 FROM videos v JOIN users u ON u.id = v.user_id WHERE v.id = $1`) : null;
    case "user":
      return core.isUuid(id) ? q(`SELECT id, username, display_name, avatar_url, is_active, created_at, id AS owner_id FROM users WHERE id = $1`) : null;
    case "comment":
      return core.isUuid(id) ? q(`SELECT c.id, c.content, c.video_id, c.created_at, u.id AS owner_id, u.username
                                 FROM video_comments c JOIN users u ON u.id = c.user_id WHERE c.id = $1`) : null;
    case "message":
      return core.isUuid(id) ? q(`SELECT m.id, m.content, m.message_type, m.media_url, m.created_at, u.id AS owner_id, u.username
                                 FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = $1`) : null;
    case "business":
      return core.isUuid(id) ? q(`SELECT b.user_id AS id, b.name, b.category, b.city, b.country, b.is_listed, b.user_id AS owner_id, u.username
                                 FROM business_profiles b JOIN users u ON u.id = b.user_id WHERE b.user_id = $1`) : null;
    case "business_post":
      return core.isUuid(id) ? q(`SELECT p.id, p.caption, p.created_at, p.business_id AS owner_id FROM business_posts p WHERE p.id = $1`) : null;
    default:
      return null;
  }
}

async function loadReport(id) {
  if (!core.isUuid(id)) throw core.fail(400, "Invalid report ID.");
  const result = await db.query(`SELECT ${COLUMNS} FROM user_reports r JOIN users u ON u.id = r.reporter_id
                                 LEFT JOIN admin_accounts a ON a.id = r.assigned_to WHERE r.id = $1`, [id]);
  if (!result.rowCount) throw core.fail(404, "Report not found.");
  return result.rows[0];
}

router.get("/moderation/reports/:id", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  const report = await loadReport(req.params.id);
  const [target, history, related] = await Promise.all([
    targetPreview(report.target_type, report.target_id),
    db.query(
      `SELECT m.action, m.reason, m.previous_status, m.new_status, m.created_at, a.display_name AS actor
       FROM moderation_actions m LEFT JOIN admin_accounts a ON a.id = m.actor_id
       WHERE m.report_id = $1 OR (m.target_type = $2 AND m.target_id = $3)
       ORDER BY m.created_at DESC LIMIT 50`, [report.id, report.target_type, report.target_id]),
    db.query(
      `SELECT r.id, r.reason, r.details, r.status, r.created_at, u.username AS reporter_username
       FROM user_reports r JOIN users u ON u.id = r.reporter_id
       WHERE r.target_type = $1 AND r.target_id = $2 AND r.id <> $3 ORDER BY r.created_at DESC LIMIT 20`,
      [report.target_type, report.target_id, report.id])
  ]);
  return res.json({ report, labels: LABELS, transitions: TRANSITIONS[report.status] || [], target, history: history.rows, related: related.rows });
}));

router.get("/moderation/assignees", core.requirePermission("moderation.read"), core.asyncRoute(async (_req, res) => {
  const result = await db.query(
    `SELECT DISTINCT a.id, a.display_name FROM admin_accounts a
     JOIN admin_account_roles ar ON ar.admin_id = a.id JOIN admin_roles r ON r.id = ar.role_id
     LEFT JOIN admin_role_permissions rp ON rp.role_id = r.id LEFT JOIN admin_permissions p ON p.id = rp.permission_id
     WHERE a.is_active AND (r.name = 'super_admin' OR p.name = 'moderation.resolve') ORDER BY a.display_name`
  );
  return res.json({ assignees: result.rows });
}));

async function logCase(client, req, report, action, reason, previous, next) {
  await client.query(
    `INSERT INTO moderation_actions (report_id, target_type, target_id, action, reason, previous_status, new_status, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [report.id, report.target_type, report.target_id, action, reason || null, previous, next, req.admin.id]
  );
}

// Change status, priority or assignee of an open case.
router.patch("/moderation/reports/:id", core.requireAllowedOrigin, core.requirePermission("moderation.resolve"), core.asyncRoute(async (req, res) => {
  const report = await loadReport(req.params.id);
  const body = req.body || {};
  const sets = [];
  const params = [report.id];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const changes = {};
  const note = String(body.note || "").trim().slice(0, 500);

  if (body.status !== undefined && body.status !== report.status) {
    if (!(TRANSITIONS[report.status] || []).includes(body.status)) {
      return res.status(409).json({ error: `A ${LABELS[report.status].toLowerCase()} case can't move to ${LABELS[body.status]?.toLowerCase() || "that status"}.${["resolved", "closed", "dismissed"].includes(report.status) ? " Reopen it first." : ""}` });
    }
    if (body.status === "closed" && note.length < 3) return res.status(400).json({ error: "Add a note saying why you're closing this case." });
    sets.push(`status = ${add(body.status)}`);
    changes.status = [report.status, body.status];
    if (body.status === "closed") sets.push(`resolution_note = ${add(note)}`, `reviewed_by = ${add(req.admin.id)}`, "reviewed_at = NOW()");
  }
  if (body.priority !== undefined && body.priority !== report.priority) {
    if (!["low", "normal", "high", "urgent"].includes(body.priority)) return res.status(400).json({ error: "Unknown priority." });
    sets.push(`priority = ${add(body.priority)}`);
    changes.priority = [report.priority, body.priority];
  }
  if (body.assigned_to !== undefined && (body.assigned_to || null) !== (report.assigned_to || null)) {
    if (body.assigned_to && !core.isUuid(body.assigned_to)) return res.status(400).json({ error: "Invalid assignee." });
    if (body.assigned_to) {
      const ok = await db.query("SELECT 1 FROM admin_accounts WHERE id = $1 AND is_active", [body.assigned_to]);
      if (!ok.rowCount) return res.status(400).json({ error: "That administrator isn't active." });
    }
    sets.push(`assigned_to = ${add(body.assigned_to || null)}`);
    changes.assigned_to = [report.assigned_to, body.assigned_to || null];
  }
  if (!sets.length) return res.json({ report });
  if (!OPEN.includes(report.status) && !changes.status) return res.status(409).json({ error: "Reopen this case before changing it." });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE user_reports SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1`, params);
    if (changes.status) await logCase(client, req, report, `case.${changes.status[1]}`, note, ...changes.status);
    if (changes.priority) await logCase(client, req, report, "case.priority", null, ...changes.priority);
    if (changes.assigned_to) await logCase(client, req, report, "case.assigned", null, report.status, report.status);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await core.audit(req, { action: "report.updated", targetType: "report", targetId: report.id, reason: note || null, details: changes });
  return res.json({ report: await loadReport(report.id) });
}));

// Resolve a case, optionally carrying out an action on what was reported.
router.post("/moderation/reports/:id/resolve", core.requireAllowedOrigin, core.requirePermission("moderation.resolve"), core.asyncRoute(async (req, res) => {
  const report = await loadReport(req.params.id);
  if (!OPEN.includes(report.status)) return res.status(409).json({ error: "This case is already closed. Reopen it first." });
  const { reason, error } = core.readReason({ reason: req.body?.resolution_note });
  if (error) return res.status(400).json({ error: "Add a resolution note (at least 3 characters)." });
  const action = String(req.body?.action || "none");
  const allowed = { none: true, video_restrict: report.target_type === "video", video_remove: report.target_type === "video" };
  if (!allowed[action]) return res.status(400).json({ error: "That action doesn't apply to this report." });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    if (action !== "none") {
      await moderateVideo(req, { videoId: report.target_id, action: action === "video_remove" ? "remove" : "restrict", reason, reportId: report.id, client });
    }
    await client.query(
      `UPDATE user_reports SET status = 'resolved', resolution_note = $2, resolution_action = $3,
              reviewed_by = $4, reviewed_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [report.id, reason, action, req.admin.id]
    );
    await logCase(client, req, report, "case.resolved", reason, report.status, "resolved");
    // Other open reports about the same thing are resolved with it.
    if (req.body?.include_related) {
      const related = await client.query(
        `UPDATE user_reports SET status = 'resolved', resolution_note = $3, resolution_action = $4, reviewed_by = $5, reviewed_at = NOW(), updated_at = NOW()
         WHERE target_type = $1 AND target_id = $2 AND status = ANY($6) AND id <> $7 RETURNING id, status`,
        [report.target_type, report.target_id, `Resolved with case ${report.id}: ${reason}`.slice(0, 500), action, req.admin.id, OPEN, report.id]
      );
      for (const row of related.rows) {
        await client.query(
          `INSERT INTO moderation_actions (report_id, target_type, target_id, action, reason, previous_status, new_status, actor_id)
           VALUES ($1, $2, $3, 'case.resolved', $4, 'open', 'resolved', $5)`,
          [row.id, report.target_type, report.target_id, `Resolved with case ${report.id}`, req.admin.id]
        );
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await core.audit(req, { action: "report.resolved", targetType: "report", targetId: report.id, reason, details: { action, includeRelated: Boolean(req.body?.include_related) } });
  return res.json({ report: await loadReport(report.id) });
}));

// Reopening is an explicit, recorded action.
router.post("/moderation/reports/:id/reopen", core.requireAllowedOrigin, core.requirePermission("moderation.resolve"), core.asyncRoute(async (req, res) => {
  const report = await loadReport(req.params.id);
  if (OPEN.includes(report.status)) return res.status(409).json({ error: "This case is already open." });
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE user_reports SET status = 'reviewing', assigned_to = $2, updated_at = NOW() WHERE id = $1", [report.id, req.admin.id]);
    await logCase(client, req, report, "case.reopened", reason, report.status, "reviewing");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await core.audit(req, { action: "report.reopened", targetType: "report", targetId: report.id, reason });
  return res.json({ report: await loadReport(report.id) });
}));

router.get("/moderation/history", core.requirePermission("moderation.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query, { defaultLimit: 50 });
  const params = [];
  const where = [];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  if (["video", "user", "comment", "message", "business", "business_post"].includes(req.query.target_type)) where.push(`m.target_type = ${add(req.query.target_type)}`);
  if (req.query.target_id) where.push(`m.target_id = ${add(String(req.query.target_id).slice(0, 100))}`);
  if (core.isUuid(req.query.actor)) where.push(`m.actor_id = ${add(req.query.actor)}`);
  const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [rows, count] = await Promise.all([
    db.query(`SELECT m.id, m.report_id, m.target_type, m.target_id, m.action, m.reason, m.previous_status, m.new_status, m.created_at,
                     a.display_name AS actor
              FROM moderation_actions m LEFT JOIN admin_accounts a ON a.id = m.actor_id ${filter}
              ORDER BY m.created_at DESC LIMIT ${add(limit)} OFFSET ${add(offset)}`, params),
    db.query(`SELECT COUNT(*)::int AS total FROM moderation_actions m ${filter}`, params.slice(0, params.length - 2))
  ]);
  return res.json({ history: rows.rows, pagination: core.pagination(page, limit, count.rows[0].total) });
}));

module.exports = router;
