// Administrator Management: directory, roles, invitations, role changes,
// suspension and session control. Nobody can grant more than they hold.
const express = require("express");
const core = require("./core");

const { db, can } = core;
const router = express.Router();
const INVITE_HOURS = 72;

async function rolesWithPermissions() {
  const result = await db.query(
    `SELECT r.id, r.name, r.description,
            COALESCE(array_agg(p.name ORDER BY p.name) FILTER (WHERE p.name IS NOT NULL), '{}') AS permissions,
            (SELECT COUNT(*)::int FROM admin_account_roles ar JOIN admin_accounts a ON a.id = ar.admin_id
             WHERE ar.role_id = r.id AND a.is_active) AS active_members
     FROM admin_roles r
     LEFT JOIN admin_role_permissions rp ON rp.role_id = r.id
     LEFT JOIN admin_permissions p ON p.id = rp.permission_id
     GROUP BY r.id ORDER BY CASE r.name WHEN 'super_admin' THEN 0 ELSE 1 END, r.name`
  );
  return result.rows;
}

// May `admin` hand out (or take away) these roles?
function grantProblem(admin, roleNames, roles) {
  const byName = Object.fromEntries(roles.map((r) => [r.name, r]));
  for (const name of roleNames) {
    const role = byName[name];
    if (!role) return `Unknown role: ${name}.`;
    if (name === "super_admin" && !admin.roles.includes("super_admin")) return "Only a Super Administrator can grant or remove Super Administrator.";
    const beyond = role.permissions.filter((p) => !can(admin, p));
    if (beyond.length) return `You can't grant or remove ${name.replace(/_/g, " ")}: it includes permissions you don't have (${beyond.slice(0, 3).join(", ")}${beyond.length > 3 ? "…" : ""}).`;
  }
  return null;
}

async function loadAdminAccount(id, queryable = db) {
  if (!core.isUuid(id)) throw core.fail(400, "Invalid administrator ID.");
  const result = await queryable.query(
    `SELECT a.id, a.email, a.display_name, a.is_active, a.two_factor_enabled, a.created_at, a.last_login_at,
            a.suspended_at, a.suspended_reason,
            COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles,
            COALESCE(array_agg(DISTINCT p.name) FILTER (WHERE p.name IS NOT NULL), '{}') AS permissions,
            (SELECT COUNT(*)::int FROM admin_sessions s WHERE s.admin_id = a.id AND s.revoked_at IS NULL AND s.expires_at > NOW()) AS active_sessions
     FROM admin_accounts a
     LEFT JOIN admin_account_roles ar ON ar.admin_id = a.id
     LEFT JOIN admin_roles r ON r.id = ar.role_id
     LEFT JOIN admin_role_permissions rp ON rp.role_id = r.id
     LEFT JOIN admin_permissions p ON p.id = rp.permission_id
     WHERE a.id = $1 GROUP BY a.id`, [id]
  );
  if (!result.rowCount) throw core.fail(404, "Administrator not found.");
  return result.rows[0];
}

// The acting admin may only manage accounts whose access they fully hold.
function manageProblem(actor, target) {
  if (actor.id === target.id) return "You can't change your own access. Ask another administrator.";
  if (target.roles.includes("super_admin") && !actor.roles.includes("super_admin")) return "Only a Super Administrator can manage a Super Administrator.";
  if (!actor.roles.includes("super_admin") && target.permissions.some((p) => !can(actor, p))) return "This administrator has permissions you don't have, so you can't manage them.";
  return null;
}

async function activeSuperAdmins(excludeId) {
  const result = await db.query(
    `SELECT COUNT(DISTINCT a.id)::int AS n FROM admin_accounts a
     JOIN admin_account_roles ar ON ar.admin_id = a.id JOIN admin_roles r ON r.id = ar.role_id
     WHERE r.name = 'super_admin' AND a.is_active AND a.id <> $1`, [excludeId]
  );
  return result.rows[0].n;
}

router.get("/roles", core.requirePermission("admins.read"), core.asyncRoute(async (_req, res) => {
  const [roles, perms] = await Promise.all([
    rolesWithPermissions(),
    db.query("SELECT name, description FROM admin_permissions ORDER BY name")
  ]);
  return res.json({ roles, permissions: perms.rows });
}));

router.get("/administrators", core.requirePermission("admins.read"), core.asyncRoute(async (_req, res) => {
  const result = await db.query(
    `SELECT a.id, a.email, a.display_name, a.is_active, a.two_factor_enabled, a.created_at, a.last_login_at, a.suspended_reason,
            COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles,
            (SELECT COUNT(*)::int FROM admin_sessions s WHERE s.admin_id = a.id AND s.revoked_at IS NULL AND s.expires_at > NOW()) AS active_sessions
     FROM admin_accounts a
     LEFT JOIN admin_account_roles ar ON ar.admin_id = a.id
     LEFT JOIN admin_roles r ON r.id = ar.role_id
     GROUP BY a.id ORDER BY a.is_active DESC, a.display_name`
  );
  return res.json({ administrators: result.rows });
}));

router.get("/administrators/invitations", core.requirePermission("admins.read"), core.asyncRoute(async (_req, res) => {
  const result = await db.query(
    `SELECT i.id, i.email, i.display_name, i.role_names, i.expires_at, i.created_at, a.display_name AS invited_by_name
     FROM admin_invitations i LEFT JOIN admin_accounts a ON a.id = i.invited_by
     WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > NOW()
     ORDER BY i.created_at DESC`
  );
  return res.json({ invitations: result.rows });
}));

router.get("/administrators/:id", core.requirePermission("admins.read"), core.asyncRoute(async (req, res) => {
  const admin = await loadAdminAccount(req.params.id);
  const [activity, sessions] = await Promise.all([
    db.query(
      `SELECT action, target_type, target_id, outcome, reason, created_at FROM admin_audit_logs
       WHERE admin_id = $1 ORDER BY created_at DESC LIMIT 50`, [admin.id]),
    db.query(
      `SELECT id, created_at, last_seen_at, expires_at, ip_address, user_agent FROM admin_sessions
       WHERE admin_id = $1 AND revoked_at IS NULL AND expires_at > NOW() ORDER BY created_at DESC`, [admin.id])
  ]);
  return res.json({ administrator: admin, activity: activity.rows, sessions: sessions.rows, manageProblem: manageProblem(req.admin, admin) });
}));

router.post("/administrators/invitations", core.requireAllowedOrigin, core.requirePermission("admins.invite"), core.asyncRoute(async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const displayName = String(req.body?.display_name || "").trim();
  const roleNames = [...new Set((Array.isArray(req.body?.roles) ? req.body.roles : []).map(String))];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) return res.status(400).json({ error: "Enter a valid email address." });
  if (displayName.length < 2 || displayName.length > 100) return res.status(400).json({ error: "Enter a name (2–100 characters)." });
  if (!roleNames.length) return res.status(400).json({ error: "Choose at least one role." });
  const problem = grantProblem(req.admin, roleNames, await rolesWithPermissions());
  if (problem) {
    await core.audit(req, { action: "admin.invitation.denied", targetType: "admin", targetId: email, outcome: "denied", reason: problem, details: { roles: roleNames } });
    return res.status(403).json({ error: problem });
  }
  const exists = await db.query("SELECT 1 FROM admin_accounts WHERE LOWER(email) = $1", [email]);
  if (exists.rowCount) return res.status(409).json({ error: "An administrator with this email already exists." });
  await db.query("UPDATE admin_invitations SET revoked_at = NOW() WHERE LOWER(email) = $1 AND accepted_at IS NULL AND revoked_at IS NULL", [email]);
  const token = core.newToken();
  const created = await db.query(
    `INSERT INTO admin_invitations (email, display_name, role_names, token_hash, invited_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + ($6::int * INTERVAL '1 hour')) RETURNING id, expires_at`,
    [email, displayName, roleNames, core.hashToken(token), req.admin.id, INVITE_HOURS]
  );
  await core.audit(req, { action: "admin.invited", targetType: "admin_invitation", targetId: created.rows[0].id, details: { email, roles: roleNames } });
  // The link is shown once; only its hash is stored.
  return res.status(201).json({ invitation: { id: created.rows[0].id, email, expiresAt: created.rows[0].expires_at }, inviteToken: token });
}));

router.delete("/administrators/invitations/:id", core.requireAllowedOrigin, core.requirePermission("admins.invite"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid invitation." });
  const result = await db.query("UPDATE admin_invitations SET revoked_at = NOW() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING email", [req.params.id]);
  if (!result.rowCount) return res.status(404).json({ error: "Invitation not found." });
  await core.audit(req, { action: "admin.invitation.revoked", targetType: "admin_invitation", targetId: req.params.id, details: { email: result.rows[0].email } });
  return res.json({ ok: true });
}));

router.put("/administrators/:id/roles", core.requireAllowedOrigin, core.requirePermission("admins.roles.manage"), core.asyncRoute(async (req, res) => {
  const target = await loadAdminAccount(req.params.id, client);
  const wanted = [...new Set((Array.isArray(req.body?.roles) ? req.body.roles : []).map(String))];
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  const deny = async (message) => {
    await core.audit(req, { action: "admin.roles.denied", targetType: "admin", targetId: target.id, outcome: "denied", reason: message, details: { wanted } });
    return res.status(403).json({ error: message });
  };
  const blocked = manageProblem(req.admin, target);
  if (blocked) return deny(blocked);
  if (!wanted.length) return res.status(400).json({ error: "Keep at least one role, or suspend the account instead." });
  const roles = await rolesWithPermissions();
  const added = wanted.filter((r) => !target.roles.includes(r));
  const removed = target.roles.filter((r) => !wanted.includes(r));
  const problem = grantProblem(req.admin, [...added, ...removed], roles);
  if (problem) return deny(problem);
  if (removed.includes("super_admin") && (await activeSuperAdmins(target.id)) === 0) return res.status(409).json({ error: "Galaxy needs at least one active Super Administrator." });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM admin_account_roles WHERE admin_id = $1", [target.id]);
    await client.query(
      "INSERT INTO admin_account_roles (admin_id, role_id) SELECT $1, id FROM admin_roles WHERE name = ANY($2::text[])",
      [target.id, wanted]
    );
    // Sessions restart so new permissions apply at once.
    await client.query("UPDATE admin_sessions SET revoked_at = NOW() WHERE admin_id = $1 AND revoked_at IS NULL", [target.id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await core.audit(req, { action: "admin.roles.changed", targetType: "admin", targetId: target.id, reason, details: { before: target.roles, after: wanted } });
  return res.json({ administrator: await loadAdminAccount(target.id) });
}));

// Permanent account removal is a Super Administrator-only operation.
router.delete("/administrators/:id", core.requireAllowedOrigin, core.requirePermission("admins.delete"), core.asyncRoute(async (req, res) => {
  if (!req.admin.roles.includes("super_admin")) {
    await core.audit(req, { action: "admin.delete.denied", targetType: "admin", targetId: req.params.id, outcome: "denied", reason: "Only a Super Administrator can delete administrator accounts." });
    return res.status(403).json({ error: "Only a Super Administrator can delete administrator accounts." });
  }
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid administrator ID." });
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });

  const client = await db.connect();
  let target;
  try {
    await client.query("BEGIN");
    // Serialize deletions so two concurrent requests cannot remove the final
    // Super Administrators at the same time.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('galaxy-admin-delete-super-admin'))");
    const locked = await client.query("SELECT id FROM admin_accounts WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!locked.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Administrator not found." });
    }
    target = await loadAdminAccount(req.params.id, client);
    const blocked = manageProblem(req.admin, target);
    if (blocked) {
      await client.query("ROLLBACK");
      await core.audit(req, { action: "admin.delete.denied", targetType: "admin", targetId: target.id, outcome: "denied", reason: blocked });
      return res.status(403).json({ error: blocked });
    }
    if (target.roles.includes("super_admin")) {
      const remaining = await client.query(
        `SELECT COUNT(DISTINCT a.id)::int AS n
         FROM admin_accounts a
         JOIN admin_account_roles ar ON ar.admin_id = a.id
         JOIN admin_roles r ON r.id = ar.role_id
         WHERE r.name = 'super_admin' AND a.is_active AND a.id <> $1`,
        [target.id]
      );
      if (remaining.rows[0].n < 1) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Galaxy needs at least one other active Super Administrator before this account can be deleted." });
      }
    }
    await client.query("DELETE FROM admin_accounts WHERE id = $1", [target.id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  await core.audit(req, {
    action: "admin.deleted",
    targetType: "admin",
    targetId: target.id,
    reason,
    details: { email: target.email, display_name: target.display_name, roles: target.roles }
  });
  return res.json({ ok: true, deleted: { id: target.id, email: target.email } });
}));

router.post("/administrators/:id/suspend", core.requireAllowedOrigin, core.requirePermission("admins.manage"), core.asyncRoute(async (req, res) => {
  const target = await loadAdminAccount(req.params.id);
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  const blocked = manageProblem(req.admin, target);
  if (blocked) {
    await core.audit(req, { action: "admin.suspend.denied", targetType: "admin", targetId: target.id, outcome: "denied", reason: blocked });
    return res.status(403).json({ error: blocked });
  }
  if (!target.is_active) return res.status(409).json({ error: "This administrator is already suspended." });
  if (target.roles.includes("super_admin") && (await activeSuperAdmins(target.id)) === 0) return res.status(409).json({ error: "Galaxy needs at least one active Super Administrator." });
  await db.query("UPDATE admin_accounts SET is_active = FALSE, suspended_at = NOW(), suspended_reason = $2, updated_at = NOW() WHERE id = $1", [target.id, reason]);
  await db.query("UPDATE admin_sessions SET revoked_at = NOW() WHERE admin_id = $1 AND revoked_at IS NULL", [target.id]);
  await core.audit(req, { action: "admin.suspended", targetType: "admin", targetId: target.id, reason });
  return res.json({ administrator: await loadAdminAccount(target.id) });
}));

router.post("/administrators/:id/activate", core.requireAllowedOrigin, core.requirePermission("admins.manage"), core.asyncRoute(async (req, res) => {
  const target = await loadAdminAccount(req.params.id);
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  const blocked = manageProblem(req.admin, target);
  if (blocked) return res.status(403).json({ error: blocked });
  if (target.is_active) return res.status(409).json({ error: "This administrator is already active." });
  await db.query("UPDATE admin_accounts SET is_active = TRUE, suspended_at = NULL, suspended_reason = NULL, updated_at = NOW() WHERE id = $1", [target.id]);
  await core.audit(req, { action: "admin.activated", targetType: "admin", targetId: target.id, reason });
  return res.json({ administrator: await loadAdminAccount(target.id) });
}));

router.post("/administrators/:id/sessions/revoke", core.requireAllowedOrigin, core.requirePermission("security.investigate"), core.asyncRoute(async (req, res) => {
  const target = await loadAdminAccount(req.params.id);
  if (target.roles.includes("super_admin") && !req.admin.roles.includes("super_admin")) return res.status(403).json({ error: "Only a Super Administrator can sign out a Super Administrator." });
  const result = await db.query(
    "UPDATE admin_sessions SET revoked_at = NOW() WHERE admin_id = $1 AND revoked_at IS NULL AND id <> $2 RETURNING id",
    [target.id, req.admin.session_id]
  );
  await core.audit(req, { action: "admin.sessions.revoked", targetType: "admin", targetId: target.id, details: { count: result.rowCount } });
  return res.json({ revoked: result.rowCount });
}));

// For an administrator who lost their phone and recovery codes.
router.post("/administrators/:id/2fa/reset", core.requireAllowedOrigin, core.requirePermission("admins.manage"), core.asyncRoute(async (req, res) => {
  if (!req.admin.roles.includes("super_admin")) return res.status(403).json({ error: "Only a Super Administrator can reset two-factor sign-in." });
  const target = await loadAdminAccount(req.params.id);
  if (target.id === req.admin.id) return res.status(403).json({ error: "Turn off your own two-factor sign-in from My account." });
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  await db.query(
    `UPDATE admin_accounts SET two_factor_enabled = FALSE, two_factor_secret_encrypted = NULL,
            two_factor_pending_secret_encrypted = NULL, updated_at = NOW() WHERE id = $1`, [target.id]);
  await db.query("DELETE FROM admin_two_factor_recovery_codes WHERE admin_id = $1", [target.id]);
  await db.query("UPDATE admin_sessions SET revoked_at = NOW() WHERE admin_id = $1 AND revoked_at IS NULL", [target.id]);
  await core.audit(req, { action: "admin.2fa.reset", targetType: "admin", targetId: target.id, reason });
  return res.json({ administrator: await loadAdminAccount(target.id) });
}));

module.exports = router;
