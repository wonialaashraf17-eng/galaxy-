// Online presence for Galaxy: app-wide heartbeat and batch "who is online" lookups.
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const pool = require("./database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const ONLINE_WINDOW_SECONDS = 70;

// "Online" = a heartbeat within the window and the app hasn't reported going away since.
const ONLINE_SQL = (alias = "p") => `COALESCE(${alias}.last_seen > NOW() - INTERVAL '${ONLINE_WINDOW_SECONDS} seconds'
  AND (${alias}.signed_off_at IS NULL OR ${alias}.signed_off_at < ${alias}.last_seen), FALSE)`;

const ready = (async () => {
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, "database/chat_reliability.sql"), "utf8"));
  } catch (error) {
    console.error("Chat reliability schema setup failed:", error.message);
  }
})();

function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function getCookie(req) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE_NAME) return part.slice(i + 1).trim();
  }
  return null;
}

async function requireUser(req, res, next) {
  try {
    await ready;
    const token = getCookie(req);
    if (!token) return res.status(401).json({ error: "Please log in first." });
    const result = await pool.query(
      `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
      [hashToken(token)]
    );
    if (!result.rows[0]) return res.status(401).json({ error: "Your session has expired." });
    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("Presence auth failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}

async function touch(userId) {
  await pool.query(
    `INSERT INTO chat_presence (user_id, last_seen, signed_off_at) VALUES ($1, NOW(), NULL)
     ON CONFLICT (user_id) DO UPDATE SET last_seen = NOW(), signed_off_at = NULL`,
    [userId]
  );
}

router.use(requireUser);

router.post("/heartbeat", async (req, res) => {
  try { await touch(req.user.id); res.json({ ok: true, window_seconds: ONLINE_WINDOW_SECONDS }); }
  catch (error) { console.error("Presence heartbeat failed:", error.message); res.status(500).json({ error: "Could not update online status." }); }
});

// Called with sendBeacon/keepalive when the app is hidden or closed.
router.post("/away", async (req, res) => {
  try {
    await pool.query(
      `INSERT INTO chat_presence (user_id, last_seen, signed_off_at) VALUES ($1, NOW(), NOW())
       ON CONFLICT (user_id) DO UPDATE SET signed_off_at = NOW()`,
      [req.user.id]
    );
    res.json({ ok: true });
  } catch (error) { console.error("Presence away failed:", error.message); res.status(500).json({ error: "Could not update online status." }); }
});

// GET /api/presence?u=alice,bob  → { users: { alice: { online, last_seen }, ... } }
router.get("/", async (req, res) => {
  const names = [...new Set(String(req.query.u || "").split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => /^[a-z0-9_.-]{1,40}$/.test(name)))].slice(0, 150);
  if (!names.length) return res.json({ users: {} });
  try {
    const result = await pool.query(
      `SELECT LOWER(u.username) AS username, p.last_seen, ${ONLINE_SQL("p")} AS online
       FROM users u LEFT JOIN chat_presence p ON p.user_id = u.id
       WHERE LOWER(u.username) = ANY($1::text[]) AND u.is_active = TRUE`,
      [names]
    );
    const users = {};
    for (const row of result.rows) users[row.username] = { online: row.online, last_seen: row.last_seen };
    res.setHeader("Cache-Control", "no-store");
    res.json({ users });
  } catch (error) { console.error("Presence lookup failed:", error.message); res.status(500).json({ error: "Could not load online status." }); }
});

module.exports = { router, ready, touch, ONLINE_SQL, ONLINE_WINDOW_SECONDS };
