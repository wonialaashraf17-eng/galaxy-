// Platform-wide controls set from Galaxy Control Center and read by the app:
// video moderation state, account restrictions and platform settings.
const fs = require("fs");
const path = require("path");
const pool = require("./database/db");

const ready = (async () => {
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, "database/platform_controls.sql"), "utf8"));
  } catch (error) {
    console.error("Platform controls setup failed:", error.message);
  }
})();

// Editable platform settings. `applied: true` means the Galaxy app enforces
// the value today; the others are stored and versioned for later phases.
const SETTINGS = Object.freeze({
  "general.platform_name": { group: "General", label: "Platform name", type: "string", max: 60, default: "Galaxy", applied: false },
  "general.support_email": { group: "General", label: "Support contact email", type: "email", default: "", applied: false },
  "general.default_language": { group: "General", label: "Default language", type: "enum", options: ["en", "fr", "sw", "ar", "es", "pt"], default: "en", applied: false },
  "general.default_timezone": { group: "General", label: "Default timezone", type: "string", max: 60, default: "Africa/Kampala", applied: false },
  "general.default_currency": { group: "General", label: "Default currency", type: "enum", options: ["UGX", "USD", "KES", "TZS", "RWF", "EUR"], default: "UGX", applied: false },
  "users.registration_open": { group: "Users", label: "New sign-ups allowed", type: "boolean", default: true, applied: true, sensitive: true },
  "videos.uploads_paused": { group: "Videos", label: "Pause new video uploads", type: "boolean", default: false, applied: true, sensitive: true },
  "videos.max_upload_mb": { group: "Videos", label: "Maximum upload size (MB)", type: "integer", min: 10, max: 500, default: 100, applied: false },
  "videos.max_duration_seconds": { group: "Videos", label: "Maximum video length (seconds)", type: "integer", min: 5, max: 3600, default: 180, applied: false },
  "moderation.default_priority": { group: "Moderation", label: "Priority for new reports", type: "enum", options: ["low", "normal", "high", "urgent"], default: "normal", applied: true },
  "maintenance.announcement": { group: "Maintenance", label: "Maintenance announcement", type: "string", max: 280, default: "", applied: false }
});

function validateSetting(key, value) {
  const def = SETTINGS[key];
  if (!def) return { error: "Unknown setting." };
  switch (def.type) {
    case "boolean":
      if (typeof value !== "boolean") return { error: `${def.label} must be on or off.` };
      return { value };
    case "integer": {
      const n = Number(value);
      if (!Number.isInteger(n) || n < def.min || n > def.max) return { error: `${def.label} must be a whole number from ${def.min} to ${def.max}.` };
      return { value: n };
    }
    case "enum":
      if (!def.options.includes(value)) return { error: `${def.label} must be one of: ${def.options.join(", ")}.` };
      return { value };
    case "email": {
      const v = String(value ?? "").trim();
      if (v && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || v.length > 255)) return { error: "Enter a valid email address." };
      return { value: v };
    }
    default: {
      const v = String(value ?? "").trim();
      if (v.length > (def.max || 200)) return { error: `${def.label} must be ${def.max} characters or fewer.` };
      return { value: v };
    }
  }
}

async function getSetting(key) {
  await ready;
  try {
    const result = await pool.query("SELECT value FROM platform_settings WHERE key = $1", [key]);
    if (result.rows.length) return result.rows[0].value;
  } catch (error) {
    console.error("Read platform setting failed:", error.message);
  }
  return SETTINGS[key]?.default;
}

// The account's current restriction or suspension, or null.
async function activeEnforcement(userId) {
  await ready;
  try {
    const result = await pool.query(
      `SELECT id, action_type, reason, ends_at FROM user_enforcements
       WHERE user_id = $1 AND lifted_at IS NULL AND (ends_at IS NULL OR ends_at > NOW())
       ORDER BY created_at DESC LIMIT 1`,
      [userId]
    );
    return result.rows[0] || null;
  } catch (error) {
    console.error("Read account enforcement failed:", error.message);
    return null;
  }
}

// Middleware for actions a restricted account may not take (upload, comment).
async function requireNotRestricted(req, res, next) {
  const enforcement = req.user ? await activeEnforcement(req.user.id) : null;
  if (enforcement) {
    const until = enforcement.ends_at ? ` until ${new Date(enforcement.ends_at).toUTCString()}` : "";
    return res.status(403).json({ restricted: true, error: `Your account is restricted${until}, so you can't post right now.` });
  }
  next();
}

async function requireUploadsOpen(_req, res, next) {
  if (await getSetting("videos.uploads_paused") === true) {
    return res.status(503).json({ error: "Video uploads are paused for maintenance. Try again later." });
  }
  next();
}

// SQL conditions on a videos alias.
const videoActiveSql = (alias = "v") => `${alias}.moderation_status = 'active'`;
const videoNotRemovedSql = (alias = "v") => `${alias}.moderation_status <> 'removed'`;

module.exports = {
  ready,
  SETTINGS,
  validateSetting,
  getSetting,
  activeEnforcement,
  requireNotRestricted,
  requireUploadsOpen,
  videoActiveSql,
  videoNotRemovedSql
};
