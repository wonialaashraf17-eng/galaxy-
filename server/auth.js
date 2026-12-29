const express = require("express");
const crypto = require("crypto");
const pool = require("./database/db");

const router = express.Router();

const SESSION_DAYS = 7;
const COOKIE_NAME = "galaxy_session";

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function safeUser(user) {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    email: user.email,
    avatar_url: user.avatar_url,
    bio: user.bio,
    is_admin: user.is_admin
  };
}

function readCookie(req, name) {
  const cookies = (req.headers.cookie || "").split(";");

  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0) continue;

    const key = cookie.slice(0, separator).trim();
    const value = cookie.slice(separator + 1).trim();

    if (key === name) return value;
  }

  return null;
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === "production";
  const sameSite = secure ? "None" : "Lax";

  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=${sameSite}; Max-Age=${SESSION_DAYS * 24 * 60 * 60}${secure ? "; Secure" : ""}`
  );
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";

  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`
  );
}

// Notify subscribed Control Center administrators after a real user login.
async function notifyAdminsOfUserLogin(user) {
  try {
    const subscriptions = await pool.query(
      "SELECT DISTINCT admin_id FROM admin_push_subscriptions"
    );
    if (!subscriptions.rows.length) return;

    const { sendToAdmin } = require("./admin/push-notifications");
    const username = String(user.username || "a Galaxy user").slice(0, 30);
    const displayName = String(user.display_name || username).slice(0, 80);
    const payload = {
      title: "New user signed in to Galaxy",
      body: displayName + " (@" + username + ") just signed in.",
      url: "/dashboard.html#users",
      tag: "galaxy-user-sign-in-" + Date.now(),
      severity: "info"
    };

    await Promise.allSettled(
      subscriptions.rows.map(({ admin_id }) => sendToAdmin(admin_id, payload))
    );
  } catch (error) {
    // Push delivery must never prevent a valid user from signing in.
    console.error("User sign-in push notification failed:", error.message);
  }
}

// Alert subscribed administrators about failed password sign-in attempts.
async function notifyAdminsOfFailedLogin(identifier, reason, username = null) {
  try {
    const subscriptions = await pool.query(
      "SELECT DISTINCT admin_id FROM admin_push_subscriptions"
    );
    if (!subscriptions.rows.length) return;

    const { sendToAdmin } = require("./admin/push-notifications");
    const safeIdentifier = String(identifier || "Not provided").slice(0, 80);
    const safeUsername = username ? String(username).slice(0, 30) : null;
    const payload = {
      title: "Failed Galaxy sign-in attempt",
      body: (safeUsername ? "Account @" + safeUsername + ": " : "Login identifier: " + safeIdentifier + ". ") +
        "Reason: " + reason + ".",
      url: "/dashboard.html#monitoring/incidents",
      tag: "galaxy-failed-login-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex"),
      severity: "warning"
    };

    await Promise.allSettled(
      subscriptions.rows.map(({ admin_id }) => sendToAdmin(admin_id, payload))
    );
  } catch (error) {
    // Notification failures must never affect the authentication response.
    console.error("Failed sign-in push notification failed:", error.message);
  }
}

// Notify subscribed Control Centre administrators after a real user signs out.
async function notifyAdminsOfUserLogout(user) {
  try {
    const subscriptions = await pool.query(
      "SELECT DISTINCT admin_id FROM admin_push_subscriptions"
    );
    if (!subscriptions.rows.length) return;

    const { sendToAdmin } = require("./admin/push-notifications");
    const username = String(user.username || "a Galaxy user").slice(0, 30);
    const displayName = String(user.display_name || username).slice(0, 80);
    const payload = {
      title: "User signed out of Galaxy",
      body: displayName + " (@" + username + ") signed out.",
      url: "/dashboard.html#users",
      tag: "galaxy-user-sign-out-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex"),
      severity: "info"
    };

    await Promise.allSettled(
      subscriptions.rows.map(({ admin_id }) => sendToAdmin(admin_id, payload))
    );
  } catch (error) {
    // Push delivery must never prevent a user from signing out.
    console.error("User sign-out push notification failed:", error.message);
  }
}

async function createSession(userId, res) {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);

  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '${SESSION_DAYS} days')`,
    [userId, tokenHash]
  );

  setSessionCookie(res, token);
}

router.post("/register", async (req, res) => {
  try {
    // Sign-ups can be closed from Control Center (Platform Settings).
    if (await require("./platform-controls").getSetting("users.registration_open") === false) {
      return res.status(403).json({ error: "New sign-ups are closed right now. Please try again later." });
    }
    const username = String(req.body.username || "").trim().toLowerCase();
    const displayName = String(req.body.display_name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    if (!/^[a-z0-9_]{3,30}$/.test(username)) {
      return res.status(400).json({
        error: "Username must be 3–30 characters using letters, numbers, or underscores."
      });
    }

    if (!email || email.length > 255 || !email.includes("@")) {
      return res.status(400).json({ error: "Enter a valid email address." });
    }

    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({
        error: "Password must be 8–128 characters."
      });
    }

    const name = displayName || username;
    if (name.length > 80) {
      return res.status(400).json({ error: "Display name is too long." });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = `${salt}:${hashPassword(password, salt)}`;

    const result = await pool.query(
      `INSERT INTO users
         (username, display_name, email, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, username, display_name, email, avatar_url, bio, is_admin`,
      [username, name, email, passwordHash]
    );

    const user = result.rows[0];
    await createSession(user.id, res);

    return res.status(201).json({ user: safeUser(user) });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "That username or email is already registered."
      });
    }

    console.error("Registration failed:", error.message);
    return res.status(500).json({ error: "Could not create account." });
  }
});

router.post("/login", async (req, res) => {
  try {
    const login = String(req.body.login || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    const result = await pool.query(
      `SELECT id, username, display_name, email, avatar_url, bio,
              is_admin, password_hash, is_active
       FROM users
       WHERE username = $1 OR email = $1
       LIMIT 1`,
      [login]
    );

    const user = result.rows[0];

    if (!user || !user.is_active) {
      void notifyAdminsOfFailedLogin(
        login,
        user ? "Account is inactive" : "No matching account was found"
      );
      return res.status(401).json({ error: "Invalid login details." });
    }

    const [salt, storedHash] = user.password_hash.split(":");
    if (!salt || !storedHash) {
      void notifyAdminsOfFailedLogin(login, "Stored password credentials are invalid", user.username);
      return res.status(401).json({ error: "Invalid login details." });
    }

    const suppliedHash = Buffer.from(hashPassword(password, salt), "hex");
    const expectedHash = Buffer.from(storedHash, "hex");

    if (
      suppliedHash.length !== expectedHash.length ||
      !crypto.timingSafeEqual(suppliedHash, expectedHash)
    ) {
      void notifyAdminsOfFailedLogin(login, "Incorrect password", user.username);
      return res.status(401).json({ error: "Invalid login details." });
    }

    await createSession(user.id, res);
    void notifyAdminsOfUserLogin(user);
    return res.json({ user: safeUser(user) });
  } catch (error) {
    console.error("Login failed:", error.message);
    return res.status(500).json({ error: "Could not sign in." });
  }
});

router.post("/logout", async (req, res) => {
  try {
    const token = readCookie(req, COOKIE_NAME);

    if (token) {
      const tokenHash = hashToken(token);
      const sessionResult = await pool.query(
        `SELECT u.id, u.username, u.display_name
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1
         LIMIT 1`,
        [tokenHash]
      );

      await pool.query(
        "DELETE FROM sessions WHERE token_hash = $1",
        [tokenHash]
      );

      if (sessionResult.rows[0]) {
        void notifyAdminsOfUserLogout(sessionResult.rows[0]);
      }
    }

    clearSessionCookie(res);
    return res.json({ ok: true });
  } catch (error) {
    console.error("Logout failed:", error.message);
    return res.status(500).json({ error: "Could not sign out." });
  }
});

router.get("/me", async (req, res) => {

  try {
    const token = readCookie(req, COOKIE_NAME);

    if (!token) {
      return res.status(401).json({ error: "Not signed in." });
    }

    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.email,
              u.avatar_url, u.bio, u.is_admin
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.expires_at > NOW()
         AND u.is_active = TRUE
       LIMIT 1`,
      [hashToken(token)]
    );

    if (!result.rows[0]) {
      clearSessionCookie(res);
      return res.status(401).json({ error: "Session expired." });
    }

    return res.json({ user: safeUser(result.rows[0]) });
  } catch (error) {
    console.error("Session check failed:", error.message);
    return res.status(500).json({ error: "Could not check session." });
  }
});

module.exports = router;
