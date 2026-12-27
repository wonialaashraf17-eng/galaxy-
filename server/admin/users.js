// User Management: directory, account details, restrictions, suspensions,
// reinstatement and verification. Emails are masked without users.pii.read.
const express = require("express");
const core = require("./core");

const { db, can } = core;
const router = express.Router();

const STATUS_SQL = `CASE
  WHEN NOT u.is_active THEN 'suspended'
  WHEN EXISTS (SELECT 1 FROM user_enforcements e WHERE e.user_id = u.id AND e.lifted_at IS NULL
               AND e.action_type = 'restriction' AND (e.ends_at IS NULL OR e.ends_at > NOW())) THEN 'restricted'
  ELSE 'active' END`;

// Latest qualifying activity we can see for an account.
const LAST_ACTIVE_SQL = `GREATEST(
  (SELECT MAX(created_at) FROM sessions s WHERE s.user_id = u.id),
  (SELECT MAX(created_at) FROM videos v WHERE v.user_id = u.id),
  (SELECT MAX(created_at) FROM video_comments c WHERE c.user_id = u.id),
  (SELECT MAX(created_at) FROM messages m WHERE m.sender_id = u.id)
)`;

const SORTS = {
  newest: "u.created_at DESC",
  oldest: "u.created_at ASC",
  username: "u.username ASC",
  last_active: "last_active DESC NULLS LAST"
};

function buildFilter(query, admin) {
  const params = [];
  const where = [];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  const q = String(query.q || "").trim().slice(0, 100);
  if (q) {
    const exact = add(q);
    const like = add(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
    where.push(`(u.id::text = ${exact} OR u.username ILIKE ${like} OR u.display_name ILIKE ${like} OR ${can(admin, "users.pii.read") ? `u.email ILIKE ${like}` : `LOWER(u.email) = LOWER(${exact})`})`);
  }
  const status = String(query.status || "all");
  if (status === "verified") where.push("u.is_verified");
  else if (["active", "restricted", "suspended"].includes(status)) where.push(`${STATUS_SQL} = ${add(status)}`);
  else if (status !== "all") throw core.fail(400, "Unknown status filter.");
  const from = query.from ? new Date(query.from) : null;
  const to = query.to ? new Date(query.to) : null;
  if (from && !isNaN(from)) where.push(`u.created_at >= ${add(from)}`);
  if (to && !isNaN(to)) where.push(`u.created_at < ${add(new Date(to.getTime() + 86400000))}`);
  return { params, where: where.length ? `WHERE ${where.join(" AND ")}` : "", add };
}

function present(row, admin) {
  return { ...row, email: can(admin, "users.pii.read") ? row.email : core.maskEmail(row.email), email_masked: !can(admin, "users.pii.read") };
}

router.get("/users", core.requirePermission("users.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query);
  const { params, where, add } = buildFilter(req.query, req.admin);
  const order = SORTS[req.query.sort] || SORTS.newest;
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT u.id, u.username, u.display_name, u.email, u.avatar_url, u.is_verified, u.created_at,
              ${STATUS_SQL} AS status, ${LAST_ACTIVE_SQL} AS last_active,
              (SELECT COUNT(*)::int FROM videos v WHERE v.user_id = u.id) AS video_count
       FROM users u ${where} ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add(offset)}`,
      params
    ),
    db.query(`SELECT COUNT(*)::int AS total FROM users u ${where}`, params.slice(0, params.length - 2))
  ]);
  return res.json({ users: rows.rows.map((r) => present(r, req.admin)), pagination: core.pagination(page, limit, count.rows[0].total) });
}));

router.get("/users/export.csv", core.requirePermission("users.read"), core.asyncRoute(async (req, res) => {
  const { params, where } = buildFilter(req.query, req.admin);
  const rows = await db.query(
    `SELECT u.id, u.username, u.display_name, u.email, u.is_verified, u.created_at, ${STATUS_SQL} AS status, ${LAST_ACTIVE_SQL} AS last_active
     FROM users u ${where} ORDER BY u.created_at DESC LIMIT 10000`, params
  );
  await core.audit(req, { action: "users.exported", targetType: "user", details: { filters: req.query, rows: rows.rowCount } });
  core.sendCsv(res, `galaxy-users-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: "User ID", key: "id" }, { label: "Username", key: "username" }, { label: "Display name", key: "display_name" },
    { label: "Email", value: (r) => present(r, req.admin).email }, { label: "Verified", value: (r) => (r.is_verified ? "yes" : "no") },
    { label: "Status", key: "status" }, { label: "Registered", key: "created_at" }, { label: "Last active", key: "last_active" }
  ], rows.rows);
}));

async function loadUser(id) {
  if (!core.isUuid(id)) throw core.fail(400, "Invalid user ID.");
  const result = await db.query(
    `SELECT u.id, u.username, u.display_name, u.email, u.bio, u.avatar_url, u.is_active, u.is_verified, u.verified_at,
            u.created_at, u.updated_at, ${STATUS_SQL} AS status, ${LAST_ACTIVE_SQL} AS last_active
     FROM users u WHERE u.id = $1`, [id]
  );
  if (!result.rowCount) throw core.fail(404, "User not found.");
  return result.rows[0];
}

router.get("/users/:id", core.requirePermission("users.read"), core.asyncRoute(async (req, res) => {
  const user = await loadUser(req.params.id);
  const id = user.id;
  const [stats, videos, enforcements, verifications, reportsAgainst, history] = await Promise.all([
    db.query(
      `SELECT (SELECT COUNT(*)::int FROM videos WHERE user_id = $1) AS videos,
              (SELECT COUNT(*)::int FROM video_likes l JOIN videos v ON v.id = l.video_id WHERE v.user_id = $1) AS likes_received,
              (SELECT COUNT(*)::int FROM video_comments WHERE user_id = $1) AS comments_written,
              (SELECT COUNT(*)::int FROM user_follows WHERE following_id = $1) AS followers,
              (SELECT COUNT(*)::int FROM user_follows WHERE follower_id = $1) AS following,
              (SELECT COUNT(*)::int FROM user_reports WHERE reporter_id = $1) AS reports_filed`, [id]
    ).catch(() => ({ rows: [{}] })),
    can(req.admin, "videos.read")
      ? db.query(
          `SELECT v.id, v.caption, v.video_url, v.cover_url, v.created_at, v.moderation_status,
                  (SELECT COUNT(*)::int FROM video_likes l WHERE l.video_id = v.id) AS like_count
           FROM videos v WHERE v.user_id = $1 ORDER BY v.created_at DESC LIMIT 24`, [id])
      : { rows: [] },
    db.query(
      `SELECT e.id, e.action_type, e.reason, e.starts_at, e.ends_at, e.created_at, e.lifted_at, e.lift_reason, e.appeal_eligible,
              a.display_name AS created_by_name, l.display_name AS lifted_by_name,
              (e.lifted_at IS NULL AND (e.ends_at IS NULL OR e.ends_at > NOW())) AS is_active
       FROM user_enforcements e
       LEFT JOIN admin_accounts a ON a.id = e.created_by
       LEFT JOIN admin_accounts l ON l.id = e.lifted_by
       WHERE e.user_id = $1 ORDER BY e.created_at DESC LIMIT 50`, [id]),
    db.query(
      `SELECT v.status, v.reason, v.created_at, a.display_name AS reviewer
       FROM user_verifications v LEFT JOIN admin_accounts a ON a.id = v.reviewer_id
       WHERE v.user_id = $1 ORDER BY v.created_at DESC LIMIT 20`, [id]),
    can(req.admin, "moderation.read")
      ? db.query(
          `SELECT id, target_type, reason, status, created_at FROM user_reports
           WHERE (target_type = 'user' AND target_id = $1::uuid::text)
              OR (target_type = 'video' AND target_id IN (SELECT id::text FROM videos WHERE user_id = $1))
           ORDER BY created_at DESC LIMIT 30`, [id])
      : { rows: [] },
    can(req.admin, "moderation.read")
      ? db.query(
          `SELECT m.action, m.target_type, m.target_id, m.reason, m.previous_status, m.new_status, m.created_at, a.display_name AS actor
           FROM moderation_actions m LEFT JOIN admin_accounts a ON a.id = m.actor_id
           WHERE (m.target_type = 'user' AND m.target_id = $1::uuid::text)
              OR (m.target_type = 'video' AND m.target_id IN (SELECT id::text FROM videos WHERE user_id = $1))
           ORDER BY m.created_at DESC LIMIT 50`, [id])
      : { rows: [] }
  ]);
  return res.json({
    user: present(user, req.admin),
    stats: stats.rows[0],
    videos: videos.rows,
    enforcements: enforcements.rows,
    verifications: verifications.rows,
    reports: reportsAgainst.rows,
    moderationHistory: history.rows
  });
}));

async function recordAction(client, req, { targetId, action, reason, previous, next, reportId = null }) {
  await client.query(
    `INSERT INTO moderation_actions (report_id, target_type, target_id, action, reason, previous_status, new_status, actor_id)
     VALUES ($1, 'user', $2, $3, $4, $5, $6, $7)`,
    [reportId, targetId, action, reason, previous, next, req.admin.id]
  );
}

const ENFORCEMENTS = {
  restriction: { label: "restricted", message: (until) => `Your Galaxy account has been restricted${until}. You can still watch and chat, but you can't post videos or comments.` },
  temporary_suspension: { label: "suspended", message: (until) => `Your Galaxy account has been suspended${until}.` },
  permanent_suspension: { label: "suspended", message: () => "Your Galaxy account has been permanently suspended." }
};

// Restrict or suspend an account.
router.post("/users/:id/enforcements", core.requireAllowedOrigin, core.requirePermission("users.suspend"), core.asyncRoute(async (req, res) => {
  const user = await loadUser(req.params.id);
  const type = String(req.body?.type || "");
  if (!ENFORCEMENTS[type]) return res.status(400).json({ error: "Choose restriction, temporary suspension or permanent suspension." });
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  let endsAt = null;
  const days = Number(req.body?.duration_days);
  if (type === "temporary_suspension" || (type === "restriction" && req.body?.duration_days)) {
    if (!Number.isInteger(days) || days < 1 || days > 365) return res.status(400).json({ error: "Choose a duration from 1 to 365 days." });
    endsAt = new Date(Date.now() + days * 86400000);
  }
  const reportId = core.isUuid(req.body?.report_id) ? req.body.report_id : null;
  if (user.status === "suspended" && type !== "permanent_suspension") {
    return res.status(409).json({ error: "This account is already suspended. Reinstate it first, or make the suspension permanent." });
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE user_enforcements SET lifted_at = NOW(), lifted_by = $2, lift_reason = 'Replaced by a newer action'
       WHERE user_id = $1 AND lifted_at IS NULL`, [user.id, req.admin.id]
    );
    await client.query(
      `INSERT INTO user_enforcements (user_id, action_type, reason, report_id, ends_at, created_by, appeal_eligible)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [user.id, type, reason, reportId, endsAt, req.admin.id, req.body?.appeal_eligible !== false]
    );
    if (type !== "restriction") {
      await client.query("UPDATE users SET is_active = FALSE, updated_at = NOW() WHERE id = $1", [user.id]);
      await client.query("DELETE FROM sessions WHERE user_id = $1", [user.id]);
    }
    const next = type === "restriction" ? "restricted" : "suspended";
    await recordAction(client, req, { targetId: user.id, action: type, reason, previous: user.status, next, reportId });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const until = endsAt ? ` until ${endsAt.toUTCString()}` : "";
  await core.notifyUser(user.id, `${ENFORCEMENTS[type].message(until)} Reason: ${reason}`, { kind: type });
  await core.audit(req, {
    action: `user.${type}`, targetType: "user", targetId: user.id, reason,
    details: { previous: user.status, endsAt, reportId }
  });
  return res.json({ user: present(await loadUser(user.id), req.admin) });
}));

router.post("/users/:id/reinstate", core.requireAllowedOrigin, core.requirePermission("users.reinstate"), core.asyncRoute(async (req, res) => {
  const user = await loadUser(req.params.id);
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  if (user.status === "active") return res.status(409).json({ error: "This account isn't restricted or suspended." });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE user_enforcements SET lifted_at = NOW(), lifted_by = $2, lift_reason = $3 WHERE user_id = $1 AND lifted_at IS NULL",
      [user.id, req.admin.id, reason]
    );
    await client.query("UPDATE users SET is_active = TRUE, updated_at = NOW() WHERE id = $1", [user.id]);
    await recordAction(client, req, { targetId: user.id, action: "reinstate", reason, previous: user.status, next: "active" });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await core.notifyUser(user.id, "Your Galaxy account has been fully restored.", { kind: "reinstated" });
  await core.audit(req, { action: "user.reinstated", targetType: "user", targetId: user.id, reason, details: { previous: user.status } });
  return res.json({ user: present(await loadUser(user.id), req.admin) });
}));

router.post("/users/:id/verification", core.requireAllowedOrigin, core.requirePermission("users.verify"), core.asyncRoute(async (req, res) => {
  const user = await loadUser(req.params.id);
  const decision = String(req.body?.decision || "");
  if (!["approve", "revoke"].includes(decision)) return res.status(400).json({ error: "Choose approve or revoke." });
  const { reason, error } = core.readReason(req.body, { required: decision === "revoke" });
  if (error) return res.status(400).json({ error });
  if (decision === "approve" && user.is_verified) return res.status(409).json({ error: "This account is already verified." });
  if (decision === "revoke" && !user.is_verified) return res.status(409).json({ error: "This account isn't verified." });
  const verified = decision === "approve";
  await db.query(
    "UPDATE users SET is_verified = $2, verified_at = CASE WHEN $2 THEN NOW() ELSE NULL END, updated_at = NOW() WHERE id = $1",
    [user.id, verified]
  );
  await db.query(
    "INSERT INTO user_verifications (user_id, status, reason, reviewer_id, decided_at) VALUES ($1, $2, $3, $4, NOW())",
    [user.id, verified ? "approved" : "revoked", reason || null, req.admin.id]
  );
  await core.notifyUser(user.id, verified ? "Your Galaxy account is now verified." : `Your Galaxy verification was removed. Reason: ${reason}`, { kind: "verification" });
  await core.audit(req, { action: verified ? "user.verified" : "user.verification_revoked", targetType: "user", targetId: user.id, reason: reason || null });
  return res.json({ user: present(await loadUser(user.id), req.admin) });
}));

// Temporary suspensions and restrictions end on their own.
async function liftExpired() {
  try {
    await core.ready;
    const expired = await db.query(
      `UPDATE user_enforcements SET lifted_at = NOW(), lift_reason = 'Ended automatically'
       WHERE lifted_at IS NULL AND ends_at IS NOT NULL AND ends_at <= NOW()
       RETURNING user_id, action_type`
    );
    for (const row of expired.rows) {
      if (row.action_type !== "temporary_suspension") continue;
      const still = await db.query(
        `SELECT 1 FROM user_enforcements WHERE user_id = $1 AND lifted_at IS NULL
         AND action_type IN ('temporary_suspension', 'permanent_suspension')`, [row.user_id]
      );
      if (!still.rowCount) await db.query("UPDATE users SET is_active = TRUE, updated_at = NOW() WHERE id = $1", [row.user_id]);
    }
  } catch (error) {
    console.error("Lift expired suspensions failed:", error.message);
  }
}
setTimeout(liftExpired, 15000).unref();
setInterval(liftExpired, 5 * 60 * 1000).unref();

module.exports = router;
module.exports.liftExpired = liftExpired;
