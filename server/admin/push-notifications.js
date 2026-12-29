const express = require("express");
const webpush = require("web-push");
const core = require("./core");
const router = express.Router();
const { db } = core;

function configured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}
function configure() {
  if (!configured()) throw core.fail(503, "Device notifications are not configured on the server yet.");
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@galaxy.app",
    process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
}
function validSubscription(value) {
  if (!value || typeof value.endpoint !== "string" || value.endpoint.length > 2048 ||
      typeof value.keys?.p256dh !== "string" || typeof value.keys?.auth !== "string" ||
      value.keys.p256dh.length > 256 || value.keys.auth.length > 256) return false;
  try {
    const endpoint = new URL(value.endpoint);
    const host = endpoint.hostname.toLowerCase();
    const trustedPushHost = host === "fcm.googleapis.com" ||
      host === "updates.push.services.mozilla.com" ||
      host.endsWith(".push.services.mozilla.com") ||
      host === "web.push.apple.com" ||
      host.endsWith(".notify.windows.com");
    return endpoint.protocol === "https:" && (!endpoint.port || endpoint.port === "443") && !endpoint.username && !endpoint.password && trustedPushHost &&
      /^[A-Za-z0-9_-]+$/.test(value.keys.p256dh) && /^[A-Za-z0-9_-]+$/.test(value.keys.auth);
  } catch { return false; }
}
async function sendToAdmin(adminId, payload) {
  configure();
  const preferenceFilter = payload.severity === "critical" ? " AND notify_critical = TRUE" : payload.severity === "warning" ? " AND notify_warnings = TRUE" : "";
  const result = await db.query("SELECT id, endpoint, p256dh, auth FROM admin_push_subscriptions WHERE admin_id = $1" + preferenceFilter, [adminId]);
  let sent = 0, failed = 0;
  for (const row of result.rows) {
    try {
      await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
        JSON.stringify(payload), { TTL: 3600, urgency: payload.severity === "critical" ? "high" : "normal" });
      sent += 1;
    } catch (error) {
      failed += 1;
      if (error.statusCode === 404 || error.statusCode === 410) {
        await db.query("DELETE FROM admin_push_subscriptions WHERE id = $1", [row.id]);
      } else console.error("Admin push delivery failed:", error.statusCode || error.message);
    }
  }
  return { sent, failed, total: result.rows.length };
}

router.get("/monitoring/push/config", core.requirePermission("monitoring.read"), core.asyncRoute(async (req, res) => {
  const result = await db.query(`SELECT COUNT(*)::int AS devices,
    COALESCE(BOOL_AND(notify_warnings), TRUE) AS warnings,
    COALESCE(BOOL_AND(notify_critical), TRUE) AS critical
    FROM admin_push_subscriptions WHERE admin_id = $1`, [req.admin.id]);
  res.set("Cache-Control", "no-store");
  return res.json({ enabled: configured(), publicKey: process.env.VAPID_PUBLIC_KEY || null, devices: Number(result.rows[0]?.devices) || 0, preferences: { warnings: result.rows[0]?.warnings !== false, critical: result.rows[0]?.critical !== false } });
}));

router.post("/monitoring/push/subscriptions", core.requirePermission("monitoring.read"), core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  if (!configured()) throw core.fail(503, "Device notifications are not configured on the server yet.");
  const sub = req.body?.subscription;
  if (!validSubscription(sub)) throw core.fail(400, "The browser push subscription is invalid.");
  await db.query(`INSERT INTO admin_push_subscriptions
    (admin_id, endpoint, p256dh, auth, notify_warnings, notify_critical, user_agent, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
    ON CONFLICT (endpoint) DO UPDATE SET admin_id=EXCLUDED.admin_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth,
      notify_warnings=EXCLUDED.notify_warnings, notify_critical=EXCLUDED.notify_critical,
      user_agent=EXCLUDED.user_agent, updated_at=NOW()`,
    [req.admin.id, sub.endpoint, sub.keys.p256dh, sub.keys.auth, req.body?.warnings !== false,
      req.body?.critical !== false, String(req.headers["user-agent"] || "").slice(0,300)]);
  return res.json({ ok: true, message: "This device is registered for Galaxy alerts." });
}));

router.delete("/monitoring/push/subscriptions", core.requirePermission("monitoring.read"), core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  const endpoint = String(req.body?.endpoint || "");
  if (!endpoint.startsWith("https://") || endpoint.length > 2048) throw core.fail(400, "A valid device endpoint is required.");
  await db.query("DELETE FROM admin_push_subscriptions WHERE admin_id=$1 AND endpoint=$2", [req.admin.id, endpoint]);
  return res.json({ ok: true });
}));

router.post("/monitoring/push/test", core.requirePermission("monitoring.read"), core.requireAllowedOrigin, core.asyncRoute(async (req, res) => {
  const delivery = await sendToAdmin(req.admin.id, {
    title: "Galaxy test notification", body: "Your device is ready to receive Galaxy operational alerts.",
    url: "/dashboard.html#monitoring", tag: "galaxy-push-test", severity: "test"
  });
  if (!delivery.total) throw core.fail(400, "Enable notifications on this device first.");
  return res.json({ ok: delivery.sent > 0, ...delivery });
}));

module.exports = router;
module.exports.sendToAdmin = sendToAdmin;
