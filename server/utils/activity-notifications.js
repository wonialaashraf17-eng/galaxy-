const pool = require("../database/db");
const { sendPushNotification } = require("../push");
const notificationPreferences = require("../notification-preferences");

// Save an in-app notification and, when enabled, deliver the matching user push.
async function notifyUser({ userId, actorId = null, type, title, body, url = "/", tag, preference = null }) {
  if (!userId || !type || !title || !body) return;
  try {
    await notificationPreferences.ready;
    const result = await pool.query(
      `SELECT COALESCE(push_enabled, TRUE) AS push_enabled,
              COALESCE(follows_enabled, TRUE) AS follows_enabled,
              COALESCE(comments_enabled, TRUE) AS comments_enabled
       FROM notification_preferences WHERE user_id = $1`,
      [userId]
    );
    const prefs = result.rows[0] || { push_enabled: true, follows_enabled: true, comments_enabled: true };
    if (preference && prefs[preference] === false) return;
    await pool.query(
      `INSERT INTO notifications (user_id, actor_id, type, data)
       VALUES ($1, $2, $3, $4)`,
      [userId, actorId, type, JSON.stringify({ title, message: body, body, url })]
    );
    if (prefs.push_enabled) await sendPushNotification(userId, { title, body, url, tag, type });
  } catch (error) {
    // Notification delivery must never break the user's action.
    console.error("User activity notification failed:", error.message);
  }
}
module.exports = { notifyUser };
