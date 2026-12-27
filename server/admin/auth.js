// Control Center sign-in: password, optional authenticator-app two-factor,
// recovery codes, password change and accepting an administrator invitation.
const express = require("express");
const crypto = require("crypto");
const core = require("./core");

const { db } = core;
const router = express.Router();

// ---- Login throttling (per IP and per email) ----
const attempts = new Map();
const MAX_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;

function lockedUntil(key) {
  const record = attempts.get(key);
  return record && record.lockedUntil > Date.now() ? record.lockedUntil : 0;
}
function recordFailure(key) {
  const record = attempts.get(key) || { count: 0, lockedUntil: 0 };
  record.count += 1;
  if (record.count >= MAX_ATTEMPTS) {
    record.lockedUntil = Date.now() + LOCK_MS;
    record.count = 0;
  }
  attempts.set(key, record);
  return record.lockedUntil > Date.now();
}
setInterval(() => {
  const now = Date.now();
  for (const [key, record] of attempts) if (record.lockedUntil < now && record.count === 0) attempts.delete(key);
}, 10 * 60 * 1000).unref();

async function loginEvent(req, { email = null, adminId = null, outcome }) {
  try {
    await db.query(
      "INSERT INTO admin_login_events (email, admin_id, outcome, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5)",
      [email ? String(email).slice(0, 255) : null, adminId, outcome, core.clientIp(req), core.userAgent(req)]
    );
  } catch (error) {
    console.error("Admin login event failed:", error.message);
  }
}

// ---- TOTP (RFC 6238) ----
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buffer) {
  let bits = 0, value = 0, out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(input) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of String(input || "").toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpAt(key, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 1000000).padStart(6, "0");
}
function verifyTotp(secret, code) {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  const key = base32Decode(secret);
  if (!key.length) return false;
  const step = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some((d) => crypto.timingSafeEqual(Buffer.from(totpAt(key, step + d)), Buffer.from(clean)));
}

// Authenticator secrets are encrypted at rest (AES-256-GCM). The key comes
// from ADMIN_2FA_ENCRYPTION_KEY; without it, one is derived from DATABASE_URL.
function encryptionKeys() {
  const keys = [];
  if (process.env.ADMIN_2FA_ENCRYPTION_KEY) keys.push(crypto.createHash("sha256").update(`galaxy-2fa:${process.env.ADMIN_2FA_ENCRYPTION_KEY}`).digest());
  if (process.env.DATABASE_URL) keys.push(crypto.createHash("sha256").update(`galaxy-2fa-db:${process.env.DATABASE_URL}`).digest());
  return keys;
}
function encryptSecret(secret) {
  const [key] = encryptionKeys();
  if (!key) throw core.fail(500, "Two-factor setup isn't configured on the server.");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return `v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${data.toString("hex")}`;
}
function decryptSecret(stored) {
  const [version, iv, tag, data] = String(stored || "").split(":");
  if (version !== "v1") return null;
  for (const key of encryptionKeys()) {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"));
      decipher.setAuthTag(Buffer.from(tag, "hex"));
      return Buffer.concat([decipher.update(Buffer.from(data, "hex")), decipher.final()]).toString("utf8");
    } catch {}
  }
  return null;
}

function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const raw = crypto.randomBytes(5).toString("hex").toUpperCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}
const recoveryHash = (code) => core.hashToken(`recovery:${String(code).toUpperCase().replace(/[^A-Z0-9]/g, "")}`);

async function sessionResponse(req, res, admin) {
  const session = await core.createSession(admin.id, req);
  await core.writeAudit({ adminId: admin.id, sessionId: session.sessionId, ip: core.clientIp(req), action: "admin.login" });
  await loginEvent(req, { email: admin.email, adminId: admin.id, outcome: "success" });
  core.setAdminCookie(res, session.token);
  return res.json({ authenticated: true, isAdmin: true, token: session.token, expiresIn: session.expiresIn });
}

// Step 1: email and password.
router.post("/login", core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  await core.ready;
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const ipKey = `ip:${core.clientIp(req)}`;
  const emailKey = `email:${email}`;
  if (lockedUntil(ipKey) || (email && lockedUntil(emailKey))) {
    await loginEvent(req, { email, outcome: "locked" });
    return res.status(429).json({ error: "Too many sign-in attempts. Wait 15 minutes, then try again." });
  }
  if (!email || !password || password.length > 256) return res.status(400).json({ error: "Enter your email and password." });

  const result = await db.query(
    `SELECT a.id, a.email, a.password_hash, a.is_active, a.two_factor_enabled,
            COUNT(ar.role_id)::int AS role_count
     FROM admin_accounts a LEFT JOIN admin_account_roles ar ON ar.admin_id = a.id
     WHERE LOWER(a.email) = $1 GROUP BY a.id`,
    [email]
  );
  const admin = result.rows[0];
  if (!admin || !(await core.verifyPassword(password, admin.password_hash))) {
    recordFailure(ipKey);
    const locked = recordFailure(emailKey);
    await loginEvent(req, { email, adminId: admin?.id || null, outcome: locked ? "locked" : "bad_password" });
    return res.status(401).json({ error: "Invalid email or password." });
  }
  if (!admin.is_active) {
    await loginEvent(req, { email, adminId: admin.id, outcome: "account_suspended" });
    return res.status(403).json({ error: "This administrator account is suspended. Ask a Super Administrator to reactivate it." });
  }
  if (!admin.role_count) {
    await loginEvent(req, { email, adminId: admin.id, outcome: "no_role" });
    return res.status(403).json({ error: "This account has no Control Center role yet." });
  }
  attempts.delete(ipKey);
  attempts.delete(emailKey);

  if (admin.two_factor_enabled) {
    const challenge = core.newToken();
    await db.query(
      "INSERT INTO admin_login_challenges (admin_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '5 minutes')",
      [admin.id, core.hashToken(challenge)]
    );
    await loginEvent(req, { email, adminId: admin.id, outcome: "password_ok_2fa_pending" });
    return res.json({ requiresTwoFactor: true, challenge });
  }
  return sessionResponse(req, res, admin);
}));

// Step 2 (only when two-factor is on): authenticator or recovery code.
router.post("/2fa/verify", core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  await core.ready;
  const challenge = String(req.body?.challenge || "");
  const code = String(req.body?.code || "").trim();
  const recovery = String(req.body?.recovery_code || "").trim();
  if (!/^[a-f0-9]{64}$/.test(challenge)) return res.status(400).json({ error: "Your sign-in step expired. Start again." });

  const found = await db.query(
    `SELECT c.id AS challenge_id, c.attempts, a.id, a.email, a.is_active, a.two_factor_secret_encrypted
     FROM admin_login_challenges c JOIN admin_accounts a ON a.id = c.admin_id
     WHERE c.token_hash = $1 AND c.used_at IS NULL AND c.expires_at > NOW()`,
    [core.hashToken(challenge)]
  );
  const row = found.rows[0];
  if (!row || !row.is_active || row.attempts >= 5) return res.status(401).json({ error: "Your sign-in step expired. Start again.", restart: true });

  let ok = false;
  let usedRecovery = false;
  if (recovery) {
    const used = await db.query(
      `UPDATE admin_two_factor_recovery_codes SET used_at = NOW()
       WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id`,
      [row.id, recoveryHash(recovery)]
    );
    ok = used.rowCount > 0;
    usedRecovery = ok;
  } else {
    const secret = decryptSecret(row.two_factor_secret_encrypted);
    ok = Boolean(secret) && verifyTotp(secret, code);
  }
  if (!ok) {
    await db.query("UPDATE admin_login_challenges SET attempts = attempts + 1 WHERE id = $1", [row.challenge_id]);
    await loginEvent(req, { email: row.email, adminId: row.id, outcome: "two_factor_failed" });
    return res.status(401).json({ error: recovery ? "That recovery code isn't valid or was already used." : "That code isn't right. Check the time on your phone and try the newest code." });
  }
  await db.query("UPDATE admin_login_challenges SET used_at = NOW() WHERE id = $1", [row.challenge_id]);
  if (usedRecovery) {
    await core.writeAudit({ adminId: row.id, ip: core.clientIp(req), action: "admin.2fa.recovery_code_used" });
  }
  return sessionResponse(req, res, row);
}));

router.get("/me", core.asyncRoute(async (req, res) => {
  const admin = await core.loadAdmin(req);
  if (!admin) {
    core.clearAdminCookie(res);
    return res.json({ authenticated: false });
  }
  const remaining = await db.query(
    "SELECT COUNT(*)::int AS n FROM admin_two_factor_recovery_codes WHERE admin_id = $1 AND used_at IS NULL",
    [admin.id]
  );
  return res.json({
    authenticated: true,
    isAdmin: true,
    role: admin.roles[0],
    admin: {
      id: admin.id,
      email: admin.email,
      displayName: admin.display_name,
      roles: admin.roles,
      permissions: admin.permissions,
      twoFactorEnabled: admin.two_factor_enabled,
      recoveryCodesLeft: remaining.rows[0].n
    }
  });
}));

router.post("/logout", core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  const token = core.readAdminToken(req);
  if (token) {
    const result = await db.query(
      "UPDATE admin_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL RETURNING admin_id, id",
      [core.hashToken(token)]
    );
    if (result.rows[0]) {
      await core.writeAudit({ adminId: result.rows[0].admin_id, sessionId: result.rows[0].id, ip: core.clientIp(req), action: "admin.logout" });
    }
  }
  core.clearAdminCookie(res);
  return res.json({ success: true });
}));

// ---- Two-factor setup for the signed-in administrator ----
router.post("/2fa/setup", core.requireAllowedOrigin, core.requireAdmin, core.asyncRoute(async (req, res) => {
  if (req.admin.two_factor_enabled) return res.status(409).json({ error: "Two-factor sign-in is already on." });
  const secret = base32Encode(crypto.randomBytes(20));
  await db.query(
    "UPDATE admin_accounts SET two_factor_pending_secret_encrypted = $2, updated_at = NOW() WHERE id = $1",
    [req.admin.id, encryptSecret(secret)]
  );
  const label = encodeURIComponent(`Galaxy Control Center:${req.admin.email}`);
  return res.json({
    secret,
    otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent("Galaxy Control Center")}&algorithm=SHA1&digits=6&period=30`
  });
}));

router.post("/2fa/enable", core.requireAllowedOrigin, core.requireAdmin, core.asyncRoute(async (req, res) => {
  const row = await db.query("SELECT two_factor_pending_secret_encrypted AS pending FROM admin_accounts WHERE id = $1", [req.admin.id]);
  const secret = decryptSecret(row.rows[0]?.pending);
  if (!secret) return res.status(400).json({ error: "Start two-factor setup again." });
  if (!verifyTotp(secret, req.body?.code)) return res.status(400).json({ error: "That code isn't right. Enter the 6-digit code your app shows now." });

  const codes = newRecoveryCodes();
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE admin_accounts SET two_factor_enabled = TRUE, two_factor_secret_encrypted = two_factor_pending_secret_encrypted,
              two_factor_pending_secret_encrypted = NULL, updated_at = NOW() WHERE id = $1`,
      [req.admin.id]
    );
    await client.query("DELETE FROM admin_two_factor_recovery_codes WHERE admin_id = $1", [req.admin.id]);
    for (const code of codes) {
      await client.query("INSERT INTO admin_two_factor_recovery_codes (admin_id, code_hash) VALUES ($1, $2)", [req.admin.id, recoveryHash(code)]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await core.audit(req, { action: "admin.2fa.enabled", targetType: "admin", targetId: req.admin.id });
  return res.json({ enabled: true, recoveryCodes: codes });
}));

router.post("/2fa/disable", core.requireAllowedOrigin, core.requireAdmin, core.asyncRoute(async (req, res) => {
  const row = await db.query("SELECT password_hash, two_factor_secret_encrypted FROM admin_accounts WHERE id = $1", [req.admin.id]);
  const account = row.rows[0];
  if (!(await core.verifyPassword(String(req.body?.password || ""), account.password_hash))) {
    return res.status(401).json({ error: "Your password isn't right." });
  }
  const secret = decryptSecret(account.two_factor_secret_encrypted);
  if (!secret || !verifyTotp(secret, req.body?.code)) return res.status(400).json({ error: "Enter the current 6-digit code from your app." });
  await db.query(
    `UPDATE admin_accounts SET two_factor_enabled = FALSE, two_factor_secret_encrypted = NULL,
            two_factor_pending_secret_encrypted = NULL, updated_at = NOW() WHERE id = $1`,
    [req.admin.id]
  );
  await db.query("DELETE FROM admin_two_factor_recovery_codes WHERE admin_id = $1", [req.admin.id]);
  await core.audit(req, { action: "admin.2fa.disabled", targetType: "admin", targetId: req.admin.id });
  return res.json({ enabled: false });
}));

// Change own password (signs out every other session).
router.post("/password", core.requireAllowedOrigin, core.requireAdmin, core.asyncRoute(async (req, res) => {
  const current = String(req.body?.current_password || "");
  const next = String(req.body?.new_password || "");
  const problem = core.passwordProblem(next);
  if (problem) return res.status(400).json({ error: problem });
  const row = await db.query("SELECT password_hash FROM admin_accounts WHERE id = $1", [req.admin.id]);
  if (!(await core.verifyPassword(current, row.rows[0].password_hash))) return res.status(401).json({ error: "Your current password isn't right." });
  await db.query("UPDATE admin_accounts SET password_hash = $2, updated_at = NOW() WHERE id = $1", [req.admin.id, await core.hashPassword(next)]);
  await db.query("UPDATE admin_sessions SET revoked_at = NOW() WHERE admin_id = $1 AND id <> $2 AND revoked_at IS NULL", [req.admin.id, req.admin.session_id]);
  await core.audit(req, { action: "admin.password.changed", targetType: "admin", targetId: req.admin.id });
  return res.json({ ok: true });
}));

// ---- Invitations (public, single-use link) ----
async function findInvitation(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ""))) return null;
  const result = await db.query(
    `SELECT id, email, display_name, role_names, invited_by, expires_at FROM admin_invitations
     WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()`,
    [core.hashToken(token)]
  );
  return result.rows[0] || null;
}

router.post("/invitation", core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  await core.ready;
  const invitation = await findInvitation(req.body?.token);
  if (!invitation) return res.status(404).json({ error: "This invitation link has expired or was already used. Ask for a new one." });
  return res.json({ email: invitation.email, displayName: invitation.display_name, roles: invitation.role_names, expiresAt: invitation.expires_at });
}));

router.post("/invitation/accept", core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  await core.ready;
  const invitation = await findInvitation(req.body?.token);
  if (!invitation) return res.status(404).json({ error: "This invitation link has expired or was already used. Ask for a new one." });
  const password = String(req.body?.password || "");
  const problem = core.passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });

  const client = await db.connect();
  let adminId;
  try {
    await client.query("BEGIN");
    const exists = await client.query("SELECT 1 FROM admin_accounts WHERE LOWER(email) = LOWER($1)", [invitation.email]);
    if (exists.rowCount) throw core.fail(409, "An administrator with this email already exists.");
    const created = await client.query(
      "INSERT INTO admin_accounts (email, display_name, password_hash, invited_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [invitation.email.toLowerCase(), invitation.display_name, await core.hashPassword(password), invitation.invited_by]
    );
    adminId = created.rows[0].id;
    await client.query(
      `INSERT INTO admin_account_roles (admin_id, role_id)
       SELECT $1, id FROM admin_roles WHERE name = ANY($2::text[]) ON CONFLICT DO NOTHING`,
      [adminId, invitation.role_names]
    );
    await client.query("UPDATE admin_invitations SET accepted_at = NOW() WHERE id = $1", [invitation.id]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await core.writeAudit({ adminId, ip: core.clientIp(req), action: "admin.invitation.accepted", targetType: "admin", targetId: adminId, details: { roles: invitation.role_names } });
  return res.json({ ok: true, email: invitation.email });
}));

module.exports = router;
module.exports.verifyTotp = verifyTotp;
