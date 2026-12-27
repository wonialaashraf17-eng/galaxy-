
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

// The Control Center lives on another site (Netlify), so many browsers
// (Safari/iOS, Samsung Internet, Firefox strict mode, Brave) block the
// cross-site session cookie. Accept the same session token as a Bearer header.
function readAdminToken(req) {
  const header = String(req.headers.authorization || "");
  const match = header.match(/^Bearer\s+([a-f0-9]{64})$/i);
  if (match) return match[1];
  return readAdminCookie(req);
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
  const allowed = [
    // Known Galaxy Control Center addresses, so a missing or outdated
    // ADMIN_ALLOWED_ORIGINS setting on the server can't block sign-in.
    "https://galaxy-control-center.onrender.com",
    "https://galaxy-admin-dashboard.netlify.app",
    ...(process.env.ADMIN_ALLOWED_ORIGINS || "").split(","),
    ...(process.env.ADMIN_DASHBOARD_ORIGINS || "").split(",")
  ]
    .map(value => value.trim().replace(/\/+$/, ""))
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
        token,
        expiresIn: SESSION_DAYS * 24 * 60 * 60,
        authenticated: true,
        isAdmin: true,
        role: admin.role,
        displayName: admin.display_name
      });
    } catch (error) {
      console.error("Admin login error:", {
  message: error.message,
  code: error.code,
  hostname: error.hostname,
  syscall: error.syscall,
  stack: error.stack
});
      return res.status(500).json({
        error: "Administrator login failed."
      });
    }
  }
);

// Check the current administrator session.
router.get("/auth/me", async (req, res) => {
  try {
    const token = readAdminToken(req);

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
    const token = readAdminToken(req);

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

// =====================================
// CONTROL CENTER MANAGEMENT & MODERATION
// =====================================

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function decodeBase32(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = String(input || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const output = [];
  for (const ch of cleaned) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

// RFC 6238 TOTP verifier (30s step, 6 digits, +/-1 window).
function verifyTotpCode(base32Secret, code) {
  const normalizedCode = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalizedCode) || !base32Secret) return false;
  const key = decodeBase32(base32Secret);
  if (!key.length) return false;
  const step = Math.floor(Date.now() / 1000 / 30);
  for (const delta of [-1, 0, 1]) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step + delta));
    const hmac = crypto.createHmac("sha1", key).update(counter).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary = ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);
    const expected = String(binary % 1000000).padStart(6, "0");
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(normalizedCode))) {
      return true;
    }
  }
  return false;
}

async function requireAdmin(req, res, next) {
  try {
    const token = readAdminToken(req);
    if (!token) return res.status(401).json({ error: "Administrator sign-in required." });

    const result = await db.query(
      `SELECT a.id, a.email, a.display_name, r.name AS role,
              COALESCE(array_agg(DISTINCT p.name) FILTER (WHERE p.name IS NOT NULL), '{}') AS permissions
       FROM admin_sessions s
       JOIN admin_accounts a ON a.id = s.admin_id
       JOIN admin_account_roles ar ON ar.admin_id = a.id
       JOIN admin_roles r ON r.id = ar.role_id
       LEFT JOIN admin_role_permissions rp ON rp.role_id = r.id
       LEFT JOIN admin_permissions p ON p.id = rp.permission_id
       WHERE s.token_hash = $1
         AND s.expires_at > NOW()
         AND s.revoked_at IS NULL
         AND a.is_active = TRUE
       GROUP BY a.id, r.name`,
      [hashToken(token)]
    );

    const admin = result.rows[0];
    if (!admin) return res.status(401).json({ error: "Administrator session expired." });
    req.admin = admin;
    next();
  } catch (error) {
    console.error("Admin auth check failed:", error.message);
    res.status(500).json({ error: "Could not verify administrator access." });
  }
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (req.admin?.role === "super_admin" || req.admin?.permissions?.includes(permission)) {
      return next();
    }
    return res.status(403).json({ error: "Insufficient administrator permissions." });
  };
}

async function logAdminAction(req, action, targetType, targetId, details = {}) {
  try {
    await db.query(
      `INSERT INTO admin_audit_logs (admin_id, action, target_type, target_id, details, ip_address)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [req.admin.id, action, targetType, String(targetId || ""), JSON.stringify(details), req.ip || null]
    );
  } catch (error) {
    console.error("Admin audit log write failed:", error.message);
  }
}

// Dashboard overview metrics.
router.get("/overview", requireAdmin, requirePermission("dashboard.view"), async (_req, res) => {
  try {
    const [usersRes, videosRes, businessesRes, reportsRes, boostsRes] = await Promise.all([
      db.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_active)::int AS active FROM users"),
      db.query("SELECT COUNT(*)::int AS total FROM videos"),
      db.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_listed)::int AS listed FROM business_profiles"),
      db.query("SELECT COUNT(*)::int AS open FROM user_reports WHERE status = 'open'").catch(() => ({ rows: [{ open: 0 }] })),
      db.query("SELECT COUNT(*)::int AS active FROM business_boosts WHERE status = 'active' AND ends_at > NOW()").catch(() => ({ rows: [{ active: 0 }] }))
    ]);
    const revenueRes = await db.query(
      `SELECT COALESCE(SUM(amount), 0)::bigint AS total
       FROM mobile_money_payments WHERE status = 'successful'`
    ).catch(() => ({ rows: [{ total: 0 }] }));
    return res.json({
      totalUsers: usersRes.rows[0].total,
      activeUsers: usersRes.rows[0].active,
      totalVideos: videosRes.rows[0].total,
      totalRevenue: Number(revenueRes.rows[0].total || 0),
      users: usersRes.rows[0],
      videos: videosRes.rows[0],
      businesses: businessesRes.rows[0],
      reports: reportsRes.rows[0],
      boosts: boostsRes.rows[0]
    });
  } catch (error) {
    console.error("Admin overview failed:", error.message);
    return res.status(500).json({ error: "Could not load overview metrics." });
  }
});


// =====================================
// GALAXY CONTROL CENTER ANALYTICS
// =====================================

router.get(
  "/analytics",
  requireAdmin,
  requirePermission("dashboard.view"),
  async (req, res) => {
    try {
      const allowedRanges = [7, 30, 90];
      const requestedRange = Number(req.query.days || 30);
      const days = allowedRanges.includes(requestedRange)
        ? requestedRange
        : 30;

      const [users, videos, userGrowth, videoGrowth] =
        await Promise.all([
          db.query(`
            SELECT
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE is_active)::int AS active
            FROM users
          `),

          db.query(`
            SELECT COUNT(*)::int AS total
            FROM videos
          `),

          db.query(`
            SELECT
              date_trunc('day', created_at)::date AS date,
              COUNT(*)::int AS total
            FROM users
            WHERE created_at >= CURRENT_DATE - ($1::int - 1)
            GROUP BY date_trunc('day', created_at)::date
            ORDER BY date
          `, [days]),

          db.query(`
            SELECT
              date_trunc('day', created_at)::date AS date,
              COUNT(*)::int AS total
            FROM videos
            WHERE created_at >= CURRENT_DATE - ($1::int - 1)
            GROUP BY date_trunc('day', created_at)::date
            ORDER BY date
          `, [days])
        ]);

      return res.json({
        success: true,
        range: days,
        summary: {
          totalUsers: users.rows[0].total,
          activeUsers: users.rows[0].active,
          totalVideos: videos.rows[0].total
        },
        userGrowth: userGrowth.rows,
        videoGrowth: videoGrowth.rows
      });

    } catch (error) {
      console.error("Admin analytics failed:", error.message);

      return res.status(500).json({
        error: "Could not load Galaxy analytics."
      });
    }
  }
);

// =====================================
// USER MANAGEMENT
// =====================================

// List, search, filter and paginate platform users.
router.get(
  "/users",
  requireAdmin,
  requirePermission("users.view"),
  async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 100);

    const requestedPage = Number(req.query.page) || 1;
    const requestedLimit = Number(req.query.limit) || 20;

    const page = Math.max(1, Math.floor(requestedPage));
    const limit = Math.min(100, Math.max(1, Math.floor(requestedLimit)));
    const offset = (page - 1) * limit;

    const status = String(req.query.status || "all").toLowerCase();

    if (!["all", "active", "suspended"].includes(status)) {
      return res.status(400).json({
        error: "Invalid account status filter."
      });
    }

    try {
      const searchTerm = `%${q}%`;

      const [usersResult, countResult] = await Promise.all([
        db.query(
          `SELECT
             id,
             username,
             display_name,
             email,
             is_active,
             created_at
           FROM users
           WHERE
             ($1 = 'all'
               OR ($1 = 'active' AND is_active = TRUE)
               OR ($1 = 'suspended' AND is_active = FALSE))
             AND (
               $2 = ''
               OR username ILIKE $3
               OR display_name ILIKE $3
               OR email ILIKE $3
               OR id::text ILIKE $3
             )
           ORDER BY created_at DESC
           LIMIT $4 OFFSET $5`,
          [status, q, searchTerm, limit, offset]
        ),

        db.query(
          `SELECT COUNT(*)::int AS total
           FROM users
           WHERE
             ($1 = 'all'
               OR ($1 = 'active' AND is_active = TRUE)
               OR ($1 = 'suspended' AND is_active = FALSE))
             AND (
               $2 = ''
               OR username ILIKE $3
               OR display_name ILIKE $3
               OR email ILIKE $3
               OR id::text ILIKE $3
             )`,
          [status, q, searchTerm]
        )
      ]);

      const total = countResult.rows[0].total;

      return res.json({
        success: true,
        users: usersResult.rows,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        },
        filters: {
          search: q,
          status
        }
      });

    } catch (error) {
      console.error("Admin list users failed:", error.message);

      return res.status(500).json({
        error: "Could not load users."
      });
    }
  }
);

// Get individual user details.
router.get(
  "/users/:id",
  requireAdmin,
  requirePermission("users.view"),
  async (req, res) => {
    const userId = String(req.params.id || "").trim();

    if (!UUID_RE.test(userId)) {
      return res.status(400).json({
        error: "Invalid user ID."
      });
    }

    try {
      const result = await db.query(
        `SELECT
           u.id,
           u.username,
           u.display_name,
           u.email,
           u.bio,
           u.avatar_url,
           u.is_active,
           u.created_at,
           u.updated_at,
           (SELECT COUNT(*)::int
            FROM videos v
            WHERE v.user_id = u.id) AS total_videos,
           (SELECT COUNT(*)::int
            FROM video_likes l
            JOIN videos v ON v.id = l.video_id
            WHERE v.user_id = u.id) AS total_likes_received
         FROM users u
         WHERE u.id = $1`,
        [userId]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          error: "User not found."
        });
      }

      return res.json({
        success: true,
        user: result.rows[0]
      });

    } catch (error) {
      console.error("Admin user details failed:", error.message);

      return res.status(500).json({
        error: "Could not load user details."
      });
    }
  }
);

// Suspend or reactivate a user account.
router.patch(
  "/users/:id/status",
  requireAllowedOrigin,
  requireAdmin,
  requirePermission("users.manage"),
  async (req, res) => {
    const userId = String(req.params.id || "").trim();

    if (!UUID_RE.test(userId)) {
      return res.status(400).json({
        error: "Invalid user ID."
      });
    }

    if (typeof req.body.is_active !== "boolean") {
      return res.status(400).json({
        error: "is_active must be true or false."
      });
    }

    const isActive = req.body.is_active;

    try {
      const result = await db.query(
        `UPDATE users
         SET is_active = $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, username, display_name, is_active`,
        [userId, isActive]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          error: "User not found."
        });
      }

      await logAdminAction(
        req,
        isActive ? "user.reactivated" : "user.suspended",
        "user",
        userId
      );

      return res.json({
        success: true,
        user: result.rows[0]
      });

    } catch (error) {
      console.error("Admin update user status failed:", error.message);

      return res.status(500).json({
        error: "Could not update user status."
      });
    }
  }
);

// List uploaded videos for moderation.
router.get("/videos", requireAdmin, requirePermission("videos.view"), async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
  try {
    const result = await db.query(
      `SELECT v.id, v.caption, v.video_url, v.created_at, u.username, u.display_name,
              (SELECT COUNT(*)::int FROM video_likes l WHERE l.video_id = v.id) AS like_count,
              (SELECT COUNT(*)::int FROM video_comments c WHERE c.video_id = v.id) AS comment_count
       FROM videos v JOIN users u ON u.id = v.user_id
       ORDER BY v.created_at DESC
       LIMIT $1`,
      [limit]
    );
    return res.json({ videos: result.rows });
  } catch (error) {
    console.error("Admin list videos failed:", error.message);
    return res.status(500).json({ error: "Could not load videos." });
  }
});

// Remove a video during moderation.
router.delete("/videos/:id", requireAllowedOrigin, requireAdmin, requirePermission("videos.moderate"), async (req, res) => {
  const videoId = String(req.params.id || "").trim();
  if (!UUID_RE.test(videoId)) return res.status(400).json({ error: "Invalid video ID." });
  try {
    const result = await db.query("DELETE FROM videos WHERE id = $1 RETURNING id", [videoId]);
    if (!result.rowCount) return res.status(404).json({ error: "Video not found." });
    await logAdminAction(req, "video.deleted", "video", videoId);
    return res.json({ ok: true });
  } catch (error) {
    console.error("Admin delete video failed:", error.message);
    return res.status(500).json({ error: "Could not delete video." });
  }
});

// Moderation report queue.
router.get("/reports", requireAdmin, requirePermission("reports.view"), async (req, res) => {
  const status = String(req.query.status || "open").trim().toLowerCase();
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  try {
    const result = await db.query(
      `SELECT r.id, r.target_type, r.target_id, r.reason, r.details, r.status,
              r.resolution_note, r.created_at, r.reviewed_at,
              u.username AS reporter_username
       FROM user_reports r
       JOIN users u ON u.id = r.reporter_id
       WHERE ($1 = 'all' OR r.status = $1)
       ORDER BY r.created_at DESC
       LIMIT $2`,
      [status, limit]
    );
    return res.json({ reports: result.rows });
  } catch (error) {
    console.error("Admin list reports failed:", error.message);
    return res.status(500).json({ error: "Could not load reports." });
  }
});

// Resolve or dismiss a report.
router.patch("/reports/:id", requireAllowedOrigin, requireAdmin, requirePermission("reports.manage"), async (req, res) => {
  const reportId = String(req.params.id || "").trim();
  if (!UUID_RE.test(reportId)) return res.status(400).json({ error: "Invalid report ID." });
  const status = String(req.body.status || "").trim().toLowerCase();
  const note = String(req.body.resolution_note || "").trim().slice(0, 500);
  if (!["reviewing", "resolved", "dismissed"].includes(status)) {
    return res.status(400).json({ error: "Invalid report status." });
  }
  try {
    const result = await db.query(
      `UPDATE user_reports
       SET status = $2, resolution_note = $3, reviewed_by = $4, reviewed_at = NOW()
       WHERE id = $1
       RETURNING id, status, resolution_note, reviewed_at`,
      [reportId, status, note || null, req.admin.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Report not found." });
    await logAdminAction(req, `report.${status}`, "report", reportId, { note });
    return res.json({ report: result.rows[0] });
  } catch (error) {
    console.error("Admin update report failed:", error.message);
    return res.status(500).json({ error: "Could not update report." });
  }
});

// List Discover businesses and verify/unverify them.
router.get("/businesses", requireAdmin, requirePermission("users.view"), async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  try {
    const result = await db.query(
      `SELECT user_id AS id, name, category, city, country, is_listed, is_verified, updated_at
       FROM business_profiles
       ORDER BY updated_at DESC
       LIMIT $1`,
      [limit]
    );
    return res.json({ businesses: result.rows });
  } catch (error) {
    console.error("Admin list businesses failed:", error.message);
    return res.status(500).json({ error: "Could not load businesses." });
  }
});

router.patch("/businesses/:id/verify", requireAllowedOrigin, requireAdmin, requirePermission("users.manage"), async (req, res) => {
  const businessId = String(req.params.id || "").trim();
  if (!UUID_RE.test(businessId)) return res.status(400).json({ error: "Invalid business ID." });
  const isVerified = Boolean(req.body.is_verified);
  try {
    const result = await db.query(
      `UPDATE business_profiles SET is_verified = $2, updated_at = NOW()
       WHERE user_id = $1 RETURNING user_id AS id, name, is_verified`,
      [businessId, isVerified]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Business not found." });
    await logAdminAction(req, isVerified ? "business.verified" : "business.unverified", "business", businessId);
    return res.json({ business: result.rows[0] });
  } catch (error) {
    console.error("Admin verify business failed:", error.message);
    return res.status(500).json({ error: "Could not update verification." });
  }
});

// Recent boost and Mobile Money payments.
router.get("/payments", requireAdmin, requirePermission("payments.view"), async (_req, res) => {
  try {
    const [boosts, momo] = await Promise.all([
      db.query(
        `SELECT id, business_id, plan, amount_cents, currency, status, starts_at, ends_at, created_at
         FROM business_boosts ORDER BY created_at DESC LIMIT 50`
      ).catch(() => ({ rows: [] })),
      db.query(
        `SELECT id, tx_ref, purpose, user_id, plan, amount, currency, network, status, created_at
         FROM mobile_money_payments ORDER BY created_at DESC LIMIT 50`
      ).catch(() => ({ rows: [] }))
    ]);
    return res.json({ boosts: boosts.rows, mobile_money: momo.rows });
  } catch (error) {
    console.error("Admin list payments failed:", error.message);
    return res.status(500).json({ error: "Could not load payments." });
  }
});

// Audit log viewer.
router.get("/audit-logs", requireAdmin, requirePermission("audit.view"), async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
  try {
    const result = await db.query(
      `SELECT l.id, l.action, l.target_type, l.target_id, l.details, l.ip_address, l.created_at,
              a.email AS admin_email, a.display_name AS admin_name
       FROM admin_audit_logs l
       LEFT JOIN admin_accounts a ON a.id = l.admin_id
       ORDER BY l.created_at DESC
       LIMIT $1`,
      [limit]
    );
    return res.json({ logs: result.rows });
  } catch (error) {
    console.error("Admin audit logs failed:", error.message);
    return res.status(500).json({ error: "Could not load audit logs." });
  }
});

router.verifyTotpCode = verifyTotpCode;
module.exports = router;

