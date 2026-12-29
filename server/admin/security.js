// Security & Audit Centre: sign-in activity, sessions, privileged changes,
// searchable audit log with export, and audit-chain verification.
const express = require("express");
const core = require("./core");

const { db } = core;
const router = express.Router();
const PRIVILEGED = ["admin.roles.changed", "admin.invited", "admin.suspended", "admin.activated", "admin.2fa.reset", "admin.2fa.disabled", "setting.updated"];

router.get("/security/overview", core.requirePermission("security.read"), core.asyncRoute(async (_req, res) => {
  const [logins, sessions, privileged, denied, recentFailures] = await Promise.all([
    db.query(
      `SELECT COUNT(*) FILTER (WHERE outcome IN ('bad_password','two_factor_failed'))::int AS failed_24h,
              COUNT(*) FILTER (WHERE outcome = 'locked')::int AS lockouts_24h,
              COUNT(*) FILTER (WHERE outcome = 'success')::int AS successful_24h,
              COUNT(DISTINCT ip_address) FILTER (WHERE outcome IN ('bad_password','locked'))::int AS failing_ips_24h
       FROM admin_login_events WHERE created_at > NOW() - INTERVAL '24 hours'`),
    db.query(
      `SELECT COUNT(*)::int AS active,
              COUNT(*) FILTER (WHERE (SELECT COUNT(DISTINCT s2.ip_address) FROM admin_sessions s2
                                      WHERE s2.admin_id = s.admin_id AND s2.revoked_at IS NULL AND s2.expires_at > NOW()) > 1)::int AS multi_ip
       FROM admin_sessions s WHERE s.revoked_at IS NULL AND s.expires_at > NOW()`),
    db.query(`SELECT COUNT(*)::int AS n FROM admin_audit_logs WHERE action = ANY($1) AND created_at > NOW() - INTERVAL '7 days'`, [PRIVILEGED]),
    db.query(`SELECT COUNT(*)::int AS n FROM admin_audit_logs WHERE outcome = 'denied' AND created_at > NOW() - INTERVAL '7 days'`),
    db.query(
      `SELECT email, outcome, ip_address, user_agent, created_at FROM admin_login_events
       WHERE outcome <> 'success' AND outcome <> 'password_ok_2fa_pending' ORDER BY created_at DESC LIMIT 15`)
  ]);
  const twoFactor = await db.query("SELECT COUNT(*) FILTER (WHERE two_factor_enabled)::int AS on, COUNT(*)::int AS total FROM admin_accounts WHERE is_active");
  return res.json({
    logins: logins.rows[0],
    sessions: sessions.rows[0],
    privilegedChanges7d: privileged.rows[0].n,
    deniedActions7d: denied.rows[0].n,
    twoFactor: twoFactor.rows[0],
    recentFailures: recentFailures.rows
  });
}));

router.get("/security/sessions", core.requirePermission("security.read"), core.asyncRoute(async (req, res) => {
  const result = await db.query(
    `SELECT s.id, s.created_at, s.last_seen_at, s.expires_at, s.ip_address, s.user_agent, a.id AS admin_id, a.display_name, a.email,
            (s.id = $1) AS is_current
     FROM admin_sessions s JOIN admin_accounts a ON a.id = s.admin_id
     WHERE s.revoked_at IS NULL AND s.expires_at > NOW() ORDER BY s.last_seen_at DESC NULLS LAST LIMIT 200`,
    [req.admin.session_id]
  );
  return res.json({ sessions: result.rows });
}));

router.post("/security/sessions/:id/revoke", core.requireAllowedOrigin, core.requirePermission("security.investigate"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid session." });
  const target = await db.query(
    `SELECT s.admin_id, bool_or(r.name = 'super_admin') AS is_super FROM admin_sessions s
     LEFT JOIN admin_account_roles ar ON ar.admin_id = s.admin_id LEFT JOIN admin_roles r ON r.id = ar.role_id
     WHERE s.id = $1 GROUP BY s.admin_id`, [req.params.id]);
  if (!target.rowCount) return res.status(404).json({ error: "Session not found." });
  if (target.rows[0].is_super && !req.admin.roles.includes("super_admin") && target.rows[0].admin_id !== req.admin.id) {
    return res.status(403).json({ error: "Only a Super Administrator can end a Super Administrator's session." });
  }
  await db.query("UPDATE admin_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL", [req.params.id]);
  await core.audit(req, { action: "admin.session.revoked", targetType: "admin_session", targetId: req.params.id, details: { admin: target.rows[0].admin_id } });
  return res.json({ ok: true });
}));

router.get("/security/login-events", core.requirePermission("security.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query, { defaultLimit: 50 });
  const outcome = String(req.query.outcome || "");
  const where = outcome ? "WHERE outcome = $3" : "";
  const params = outcome ? [limit, offset, outcome] : [limit, offset];
  const [rows, count] = await Promise.all([
    db.query(`SELECT email, outcome, ip_address, user_agent, created_at FROM admin_login_events ${where}
              ORDER BY created_at DESC LIMIT $1 OFFSET $2`, params),
    db.query(`SELECT COUNT(*)::int AS total FROM admin_login_events ${outcome ? "WHERE outcome = $1" : ""}`, outcome ? [outcome] : [])
  ]);
  return res.json({ events: rows.rows, pagination: core.pagination(page, limit, count.rows[0].total) });
}));

function auditFilter(query) {
  const params = [];
  const where = [];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  if (query.action) where.push(`l.action ILIKE ${add(`${String(query.action).slice(0, 100)}%`)}`);
  if (core.isUuid(query.actor)) where.push(`l.admin_id = ${add(query.actor)}`);
  if (query.target) where.push(`l.target_id = ${add(String(query.target).slice(0, 300))}`);
  if (["success", "denied", "failed"].includes(query.outcome)) where.push(`l.outcome = ${add(query.outcome)}`);
  const from = query.from ? new Date(query.from) : null;
  const to = query.to ? new Date(query.to) : null;
  if (from && !isNaN(from)) where.push(`l.created_at >= ${add(from)}`);
  if (to && !isNaN(to)) where.push(`l.created_at < ${add(new Date(to.getTime() + 86400000))}`);
  return { params, add, where: where.length ? `WHERE ${where.join(" AND ")}` : "" };
}

const AUDIT_COLUMNS = `l.id, l.chain_seq, l.action, l.target_type, l.target_id, l.details, l.outcome, l.reason, l.ip_address,
  l.session_id, l.created_at, a.email AS admin_email, a.display_name AS admin_name, l.admin_id`;

router.get("/security/audit-logs", core.requirePermission("security.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query, { defaultLimit: 50, maxLimit: 200 });
  const { params, add, where } = auditFilter(req.query);
  const [rows, count] = await Promise.all([
    db.query(`SELECT ${AUDIT_COLUMNS} FROM admin_audit_logs l LEFT JOIN admin_accounts a ON a.id = l.admin_id ${where}
              ORDER BY l.created_at DESC LIMIT ${add(limit)} OFFSET ${add(offset)}`, params),
    db.query(`SELECT COUNT(*)::int AS total FROM admin_audit_logs l ${where}`, params.slice(0, params.length - 2))
  ]);
  return res.json({ logs: rows.rows, pagination: core.pagination(page, limit, count.rows[0].total) });
}));

router.get("/security/audit-logs/export.csv", core.requirePermission("security.read"), core.asyncRoute(async (req, res) => {
  const { params, where } = auditFilter(req.query);
  const rows = await db.query(`SELECT ${AUDIT_COLUMNS} FROM admin_audit_logs l LEFT JOIN admin_accounts a ON a.id = l.admin_id ${where}
                               ORDER BY l.created_at DESC LIMIT 20000`, params);
  await core.audit(req, { action: "audit.exported", targetType: "audit_log", details: { filters: req.query, rows: rows.rowCount } });
  core.sendCsv(res, `galaxy-audit-log-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: "Event ID", key: "id" }, { label: "Sequence", key: "chain_seq" }, { label: "Time", key: "created_at" },
    { label: "Administrator", key: "admin_email" }, { label: "Action", key: "action" }, { label: "Target type", key: "target_type" },
    { label: "Target", key: "target_id" }, { label: "Outcome", key: "outcome" }, { label: "Reason", key: "reason" },
    { label: "IP address", key: "ip_address" }, { label: "Session", key: "session_id" }, { label: "Details", key: "details" }
  ], rows.rows);
}));

// Recomputes the hash chain. A mismatch means an entry was edited or deleted.
router.get("/security/audit-logs/verify", core.requirePermission("security.investigate"), core.asyncRoute(async (req, res) => {
  const rows = await db.query(
    `SELECT admin_id, action, target_type, target_id, details, outcome, reason, session_id, chain_seq, prev_hash, entry_hash, created_at
     FROM admin_audit_logs WHERE chain_seq IS NOT NULL ORDER BY chain_seq ASC`
  );
  let prevHash = null;
  let expectedSeq = rows.rows.length ? Number(rows.rows[0].chain_seq) : 1;
  let problem = null;
  for (const row of rows.rows) {
    if (Number(row.chain_seq) !== expectedSeq) { problem = { seq: expectedSeq, issue: "An entry is missing." }; break; }
    if ((row.prev_hash || null) !== prevHash) { problem = { seq: Number(row.chain_seq), issue: "The link to the previous entry doesn't match." }; break; }
    if (core.auditHash(prevHash, core.auditPayload(row)) !== row.entry_hash) { problem = { seq: Number(row.chain_seq), issue: "This entry was changed after it was written." }; break; }
    prevHash = row.entry_hash;
    expectedSeq += 1;
  }
  const legacy = await db.query("SELECT COUNT(*)::int AS n FROM admin_audit_logs WHERE chain_seq IS NULL");
  await core.audit(req, { action: "audit.verified", targetType: "audit_log", outcome: problem ? "failed" : "success", details: { checked: rows.rowCount, problem } });
  return res.json({ ok: !problem, checked: rows.rowCount, olderUnchained: legacy.rows[0].n, problem });
}));


// Administrator activity intelligence. Uses the existing tamper-evident audit log.
router.get("/security/activity-monitoring", core.requirePermission("security.read"), core.asyncRoute(async (req, res) => {
  const requestedDays = Number.parseInt(req.query.days, 10);
  const days = [7, 30, 90].includes(requestedDays) ? requestedDays : 30;
  const [summary, daily, actors, actions] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total_actions,
              COUNT(DISTINCT admin_id)::int AS active_administrators,
              COUNT(*) FILTER (WHERE outcome = 'denied')::int AS denied_actions,
              COUNT(*) FILTER (WHERE outcome = 'failed')::int AS failed_actions,
              COUNT(*) FILTER (WHERE outcome = 'success')::int AS successful_actions
       FROM admin_audit_logs WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')`,
      [days]
    ),
    db.query(
      `SELECT d.day::date AS date,
              COUNT(l.id)::int AS total,
              COUNT(l.id) FILTER (WHERE l.outcome = 'denied')::int AS denied,
              COUNT(l.id) FILTER (WHERE l.outcome = 'failed')::int AS failed
       FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day') d(day)
       LEFT JOIN admin_audit_logs l ON l.created_at >= d.day
         AND l.created_at < d.day + INTERVAL '1 day'
       GROUP BY d.day ORDER BY d.day`,
      [days]
    ),
    db.query(
      `SELECT a.id AS admin_id, a.display_name, a.email,
              COUNT(l.id)::int AS actions,
              MAX(l.created_at) AS last_action,
              COUNT(l.id) FILTER (WHERE l.outcome = 'denied')::int AS denied
       FROM admin_audit_logs l
       LEFT JOIN admin_accounts a ON a.id = l.admin_id
       WHERE l.created_at >= NOW() - ($1::int * INTERVAL '1 day')
       GROUP BY a.id, a.display_name, a.email
       ORDER BY actions DESC, last_action DESC LIMIT 10`,
      [days]
    ),
    db.query(
      `SELECT action, COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE outcome <> 'success')::int AS unsuccessful,
              MAX(created_at) AS last_seen
       FROM admin_audit_logs
       WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')
       GROUP BY action ORDER BY total DESC, last_seen DESC LIMIT 12`,
      [days]
    )
  ]);
  res.set("Cache-Control", "no-store");
  return res.json({
    days,
    summary: summary.rows[0],
    daily: daily.rows,
    administrators: actors.rows,
    actions: actions.rows
  });
}));

module.exports = router;
