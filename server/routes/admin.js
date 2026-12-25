
const express = require("express");
const crypto = require("crypto");
const { promisify } = require("util");
const db = require("../database/db");

const router = express.Router();
const scrypt = promisify(crypto.scrypt);

const COOKIE_NAME = "admin_session";
const SESSION_DAYS = 1;

// Temporary in-memory login protection.
const loginAttempts = new Map();
const MAX_ATTEMPTS = 5;
const LOCK_TIME = 15 * 60 * 1000;

function getClientKey(req) {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function checkLoginLimit(req, res, next) {
  const key = getClientKey(req);
  const record = loginAttempts.get(key);

  if (record && record.lockedUntil > Date.now()) {
    return res.status(429).json({
      error: "Too many login attempts. Try again later."
    });
  }

  next();
}

function recordFailedLogin(req) {
  const key = getClientKey(req);
  const record = loginAttempts.get(key) || {
    count: 0,
    lockedUntil: 0
  };

  record.count++;

  if (record.count >= MAX_ATTEMPTS) {
    record.lockedUntil = Date.now() + LOCK_TIME;
    record.count = 0;
  }

  loginAttempts.set(key, record);
}

function clearLoginAttempts(req) {
  loginAttempts.delete(getClientKey(req));
}

function setAdminCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000
  });
}

function clearAdminCookie(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/"
  });
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function readAdminCookie(req) {
  const cookies = (req.headers.cookie || "").split(";");

  for (const cookie of cookies) {
    const [name, ...parts] = cookie.trim().split("=");

    if (name === COOKIE_NAME) {
      return decodeURIComponent(parts.join("="));
    }
  }

  return null;
}
async function verifyPassword(password, storedHash) {
  try {
    const parts = storedHash.split("$");

    if (parts.length !== 3 || parts[0] !== "scrypt") {
      return false;
    }

    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");

    if (!salt.length || !expected.length) return false;

    const actual = await scrypt(password, salt, expected.length);

    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function requireAllowedOrigin(req, res, next) {
  const origin = req.headers.origin;
  const allowed = (process.env.ADMIN_ALLOWED_ORIGINS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);

  if (!origin || !allowed.includes(origin)) {
    return res.status(403).json({
      error: "Request origin is not allowed."
    });
  }

  next();
}

// Administrator login.
router.post(
  "/auth/login",
  checkLoginLimit,
  requireAllowedOrigin,
  async (req, res) => {
    try {
      const email = String(req.body.email || "").trim().toLowerCase();
      const password = String(req.body.password || "");

      if (!email || !password || password.length > 256) {
        return res.status(400).json({
          error: "Enter your email and password."
        });
      }

      const result = await db.query(
        `SELECT
           a.id,
           a.email,
           a.display_name,
           a.password_hash,
           a.is_active,
           a.two_factor_enabled,
           r.name AS role
         FROM admin_accounts a
         LEFT JOIN admin_account_roles ar ON ar.admin_id = a.id
         LEFT JOIN admin_roles r ON r.id = ar.role_id
         WHERE LOWER(a.email) = $1`,
        [email]
      );

      const admin = result.rows[0];

      if (
        !admin ||
        !admin.is_active ||
        !(await verifyPassword(password, admin.password_hash))
      ) {
        recordFailedLogin(req);
        return res.status(401).json({
          error: "Invalid email or password."
        });
      }

      // Never create a session that bypasses two-factor authentication.
      if (admin.two_factor_enabled) {
        return res.status(403).json({
          requiresTwoFactor: true,
          error: "Two-factor verification must be implemented before this account can sign in."
        });
      }

      if (admin.role !== "super_admin") {
        return res.status(403).json({
          error: "This account does not have Super Admin access."
        });
      }

      const token = crypto.randomBytes(32).toString("hex");
      const tokenHash = hashToken(token);

      await db.query(
        `INSERT INTO admin_sessions
          (admin_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 day')`,
        [admin.id, tokenHash]
      );

      await db.query(
        `UPDATE admin_accounts
         SET last_login_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [admin.id]
      );

      await db.query(
        `INSERT INTO admin_audit_logs
          (admin_id, action, ip_address)
         VALUES ($1, 'admin.login', $2)`,
        [admin.id, req.ip || null]
      );

      clearLoginAttempts(req);
      setAdminCookie(res, token);

      return res.json({
        authenticated: true,
        isAdmin: true,
        role: admin.role,
        displayName: admin.display_name
      });
    } catch (error) {
      console.error("Admin login error:", error.message);
      return res.status(500).json({
        error: "Administrator login failed."
      });
    }
  }
);

// Check the current administrator session.
router.get("/auth/me", async (req, res) => {
  try {
    const token = req.cookies?.[COOKIE_NAME];

    if (!token) {
      return res.json({ authenticated: false });
    }

    const result = await db.query(
      `SELECT
         a.id,
         a.email,
         a.display_name,
         r.name AS role
       FROM admin_sessions s
       JOIN admin_accounts a ON a.id = s.admin_id
       JOIN admin_account_roles ar ON ar.admin_id = a.id
       JOIN admin_roles r ON r.id = ar.role_id
       WHERE s.token_hash = $1
         AND s.expires_at > NOW()
         AND s.revoked_at IS NULL
         AND a.is_active = TRUE`,
      [hashToken(token)]
    );

    const admin = result.rows[0];

    if (!admin || admin.role !== "super_admin") {
      clearAdminCookie(res);
      return res.json({ authenticated: false });
    }

    return res.json({
      authenticated: true,
      isAdmin: true,
      role: admin.role,
      admin: {
        email: admin.email,
        displayName: admin.display_name
      }
    });
  } catch (error) {
    console.error("Admin session error:", error.message);
    return res.status(500).json({
      error: "Could not verify administrator session."
    });
  }
});

// Administrator logout.
router.post("/auth/logout", requireAllowedOrigin, async (req, res) => {
  try {
    const token = req.cookies?.[COOKIE_NAME];

    if (token) {
      await db.query(
        `UPDATE admin_sessions
         SET revoked_at = NOW()
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [hashToken(token)]
      );
    }

    clearAdminCookie(res);
    return res.json({ success: true });
  } catch (error) {
    console.error("Admin logout error:", error.message);
    return res.status(500).json({
      error: "Logout failed."
    });
  }
});

module.exports = router;

