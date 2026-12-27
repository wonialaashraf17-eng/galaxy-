// Galaxy Control Center: shared administrator session, permission and audit
// helpers. Every protected route checks permissions here, on the server.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { promisify } = require("util");
const db = require("../database/db");
const controls = require("../platform-controls");

const scrypt = promisify(crypto.scrypt);
const COOKIE_NAME = "admin_session";
const SESSION_HOURS = 12;
const IDLE_MINUTES = 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ready = (async () => {
  await controls.ready;
  try {
    await db.query(fs.readFileSync(path.join(__dirname, "../database/admin_control_center.sql"), "utf8"));
  } catch (error) {
    console.error("Control Center schema setup failed:", error.message);
  }
})();

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const newToken = () => crypto.randomBytes(32).toString("hex");
const isUuid = (value) => UUID_RE.test(String(value || ""));
const clientIp = (req) => req.ip || req.socket?.remoteAddress || null;
const userAgent = (req) => String(req.headers["user-agent"] || "").slice(0, 300);

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
  try {
    const parts = String(storedHash || "").split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;
    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");
    if (!salt.length || !expected.length) return false;
    const actual = await scrypt(password, salt, expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function passwordProblem(password) {
  if (typeof password !== "string" || password.length < 14) return "Use at least 14 characters.";
  if (password.length > 256) return "Use 256 characters or fewer.";
  return null;
}

function setAdminCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true, secure: true, sameSite: "none", path: "/",
    maxAge: SESSION_HOURS * 60 * 60 * 1000
  });
}

function clearAdminCookie(res) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, secure: true, sameSite: "none", path: "/" });
}

function readAdminCookie(req) {
  for (const cookie of (req.headers.cookie || "").split(";")) {
    const [name, ...parts] = cookie.trim().split("=");
    if (name === COOKIE_NAME) return decodeURIComponent(parts.join("="));
  }
  return null;
}

// The Control Center is on another site, so many browsers block the
// cross-site cookie; the same token is accepted as a Bearer header.
function readAdminToken(req) {
  const match = String(req.headers.authorization || "").match(/^Bearer\s+([a-f0-9]{64})$/i);
  return match ? match[1] : readAdminCookie(req);
}

function allowedOrigins() {
  return [
    "https://galaxy-control-center.onrender.com",
    "https://galaxy-admin-dashboard.netlify.app",
    ...(process.env.ADMIN_ALLOWED_ORIGINS || "").split(","),
    ...(process.env.ADMIN_DASHBOARD_ORIGINS || "").split(",")
  ].map((value) => value.trim().replace(/\/+$/, "")).filter(Boolean);
}

// State-changing admin requests must come from the Control Center itself.
function requireAllowedOrigin(req, res, next) {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins().includes(origin)) {
    return res.status(403).json({ error: "Request origin is not allowed." });
  }
  next();
}

async function createSession(adminId, req) {
  const token = newToken();
  const result = await db.query(
    `INSERT INTO admin_sessions (admin_id, token_hash, expires_at, last_seen_at, ip_address, user_agent)
     VALUES ($1, $2, NOW() + ($3::int * INTERVAL '1 hour'), NOW(), $4, $5)
     RETURNING id`,
    [adminId, hashToken(token), SESSION_HOURS, clientIp(req), userAgent(req)]
  );
  await db.query("UPDATE admin_accounts SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1", [adminId]);
  return { token, sessionId: result.rows[0].id, expiresIn: SESSION_HOURS * 3600 };
}

// Loads the signed-in administrator, their roles and their permissions.
// Sessions end after 12 hours, or after an hour without any request.
async function loadAdmin(req) {
  await ready;
  const token = readAdminToken(req);
  if (!token) return null;
  const result = await db.query(
    `SELECT a.id, a.email, a.display_name, a.two_factor_enabled, s.id AS session_id,
            COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles,
            COALESCE(array_agg(DISTINCT p.name) FILTER (WHERE p.name IS NOT NULL), '{}') AS permissions
     FROM admin_sessions s
     JOIN admin_accounts a ON a.id = s.admin_id
     LEFT JOIN admin_account_roles ar ON ar.admin_id = a.id
     LEFT JOIN admin_roles r ON r.id = ar.role_id
     LEFT JOIN admin_role_permissions rp ON rp.role_id = r.id
     LEFT JOIN admin_permissions p ON p.id = rp.permission_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND s.revoked_at IS NULL
       AND COALESCE(s.last_seen_at, s.created_at) > NOW() - ($2::int * INTERVAL '1 minute')
       AND a.is_active = TRUE
     GROUP BY a.id, s.id`,
    [hashToken(token), IDLE_MINUTES]
  );
  const admin = result.rows[0];
  if (!admin || !admin.roles.length) return null;
  if (admin.roles.includes("super_admin")) {
    const all = await db.query("SELECT name FROM admin_permissions ORDER BY name");
    admin.permissions = all.rows.map((row) => row.name);
  }
  db.query("UPDATE admin_sessions SET last_seen_at = NOW() WHERE id = $1", [admin.session_id]).catch(() => {});
  return admin;
}

async function requireAdmin(req, res, next) {
  try {
    const admin = await loadAdmin(req);
    if (!admin) return res.status(401).json({ error: "Your Control Center session has ended. Sign in again." });
    req.admin = admin;
    next();
  } catch (error) {
    console.error("Admin auth check failed:", error.message);
    res.status(500).json({ error: "Could not verify administrator access." });
  }
}

const can = (admin, permission) => Boolean(admin && (admin.roles?.includes("super_admin") || admin.permissions?.includes(permission)));

// Requires every listed permission. Refusals are written to the audit log.
function requirePermission(...permissions) {
  return (req, res, next) => {
    const missing = permissions.filter((permission) => !can(req.admin, permission));
    if (!missing.length) return next();
    audit(req, {
      action: "access.denied",
      targetType: "endpoint",
      targetId: `${req.method} ${req.baseUrl}${req.path}`,
      outcome: "denied",
      details: { missing }
    });
    return res.status(403).json({ error: "Your role doesn't allow this.", missing });
  };
}

// Never store secrets or passwords in the audit log.
const SECRET_KEYS = /pass|secret|token|code|otp|key|card/i;
function scrub(value, depth = 0) {
  if (value == null || depth > 4) return value ?? null;
  if (value instanceof Date) return isNaN(value) ? null : value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEYS.test(k) ? "[hidden]" : scrub(v, depth + 1);
    return out;
  }
  return typeof value === "string" ? value.slice(0, 1000) : value;
}

// Key order is normalised because PostgreSQL JSONB reorders object keys.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function auditHash(prevHash, entry) {
  return crypto.createHash("sha256").update(`${prevHash || ""}|${canonicalJson(entry)}`).digest("hex");
}

function auditPayload(row) {
  return {
    seq: String(row.chain_seq),
    admin_id: row.admin_id || null,
    action: row.action,
    target_type: row.target_type || null,
    target_id: row.target_id || null,
    details: row.details || {},
    outcome: row.outcome,
    reason: row.reason || null,
    session_id: row.session_id || null,
    created_at: new Date(row.created_at).toISOString()
  };
}

// Appends one entry to the hash-chained audit log. Each entry's hash covers
// the previous entry's hash, so editing or deleting a row breaks the chain.
async function writeAudit({ adminId = null, sessionId = null, ip = null, action, targetType = null, targetId = null, details = {}, outcome = "success", reason = null }) {
  await ready;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('galaxy_admin_audit_chain'))");
    const last = await client.query(
      "SELECT chain_seq, entry_hash FROM admin_audit_logs WHERE chain_seq IS NOT NULL ORDER BY chain_seq DESC LIMIT 1"
    );
    const prev = last.rows[0];
    const row = {
      chain_seq: prev ? Number(prev.chain_seq) + 1 : 1,
      admin_id: adminId,
      action: String(action).slice(0, 100),
      target_type: targetType ? String(targetType).slice(0, 100) : null,
      target_id: targetId != null && targetId !== "" ? String(targetId).slice(0, 300) : null,
      details: JSON.parse(JSON.stringify(scrub(details) || {})),
      outcome,
      reason: reason ? String(reason).slice(0, 500) : null,
      session_id: sessionId,
      created_at: new Date()
    };
    const prevHash = prev?.entry_hash || null;
    const entryHash = auditHash(prevHash, auditPayload(row));
    await client.query(
      `INSERT INTO admin_audit_logs
         (admin_id, action, target_type, target_id, details, ip_address, outcome, reason, session_id,
          chain_seq, prev_hash, entry_hash, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [row.admin_id, row.action, row.target_type, row.target_id, JSON.stringify(row.details), ip,
       row.outcome, row.reason, row.session_id, row.chain_seq, prevHash, entryHash, row.created_at]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Admin audit log write failed:", error.message);
  } finally {
    client.release();
  }
}

function audit(req, entry) {
  return writeAudit({
    adminId: req.admin?.id || null,
    sessionId: req.admin?.session_id || null,
    ip: clientIp(req),
    ...entry
  });
}

function pageParams(query, { defaultLimit = 25, maxLimit = 100 } = {}) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const limit = Math.min(maxLimit, Math.max(1, Math.floor(Number(query.limit) || defaultLimit)));
  return { page, limit, offset: (page - 1) * limit };
}

const pagination = (page, limit, total) => ({ page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) });

function maskEmail(email) {
  const [name, domain] = String(email || "").split("@");
  if (!domain) return email ? "•••" : "";
  return `${name.slice(0, 1)}•••@${domain}`;
}

function sendCsv(res, filename, columns, rows) {
  const cell = (value) => {
    let text = value == null ? "" : value instanceof Date ? value.toISOString() : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // stop spreadsheet formulas
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [columns.map((c) => cell(c.label)).join(",")];
  for (const row of rows) lines.push(columns.map((c) => cell(typeof c.value === "function" ? c.value(row) : row[c.key])).join(","));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(`\uFEFF${lines.join("\r\n")}\r\n`);
}

// A required reason for sensitive actions.
function readReason(body, { required = true, max = 500 } = {}) {
  const reason = String(body?.reason || "").trim();
  if (required && reason.length < 3) return { error: "Enter a reason (at least 3 characters)." };
  if (reason.length > max) return { error: `Keep the reason under ${max} characters.` };
  return { reason };
}

async function notifyUser(userId, message, data = {}) {
  try {
    await db.query(
      "INSERT INTO notifications (user_id, type, data) VALUES ($1, 'moderation', $2::jsonb)",
      [userId, JSON.stringify({ ...data, message })]
    );
  } catch (error) {
    console.error("Moderation notification failed:", error.message);
  }
}

const asyncRoute = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (error) {
    console.error(`Control Center ${req.method} ${req.originalUrl} failed:`, error.message);
    if (!res.headersSent) res.status(error.status || 500).json({ error: error.expose ? error.message : "Something went wrong on the server. Try again." });
  }
};

const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });

module.exports = {
  db, ready, UUID_RE, isUuid, hashToken, newToken, clientIp, userAgent,
  hashPassword, verifyPassword, passwordProblem,
  setAdminCookie, clearAdminCookie, readAdminToken, requireAllowedOrigin,
  createSession, loadAdmin, requireAdmin, requirePermission, can,
  audit, writeAudit, auditHash, auditPayload,
  pageParams, pagination, maskEmail, sendCsv, readReason, notifyUser, asyncRoute, fail,
  SESSION_HOURS
};
