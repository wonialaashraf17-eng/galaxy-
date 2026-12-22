
const webpush = require("web-push");
const pool = require("./database/db");

// =====================================
// GALAXY PUSH NOTIFICATION CONFIGURATION
// =====================================

const publicKey = (process.env.VAPID_PUBLIC_KEY || "").trim();
const privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
const subject = (process.env.VAPID_SUBJECT || "").trim();

console.log("GALAXY VAPID CHECK:", {
  publicLength: publicKey.length,
  publicFormatValid: /^[A-Za-z0-9_-]+$/.test(publicKey),
  privateLength: privateKey.length,
  privateFormatValid: /^[A-Za-z0-9_-]+$/.test(privateKey)
});

if (!publicKey || !privateKey || !subject) {
  throw new Error("Galaxy VAPID environment variables are missing.");
}

webpush.setVapidDetails(subject, publicKey, privateKey);

// =====================================
// SEND PUSH NOTIFICATION
// =====================================

async function sendPushNotification(userId, payload) {
  if (!userId) {
    throw new Error("A recipient user ID is required.");
  }

  if (!payload || typeof payload !== "object") {
    throw new Error("A valid notification payload is required.");
  }

  const result = await pool.query(
    `SELECT endpoint, p256dh, auth
     FROM push_subscriptions
     WHERE user_id = $1`,
    [userId]
  );

  if (!result.rows.length) {
    return {
      sent: 0,
      failed: 0,
      expired: 0,
      total: 0
    };
  }

  const notificationPayload = JSON.stringify(payload);

  const results = await Promise.allSettled(
    result.rows.map(async (row) => {
      const subscription = {
        endpoint: row.endpoint,
        keys: {
          p256dh: row.p256dh,
          auth: row.auth
        }
      };

      try {
        await webpush.sendNotification(
          subscription,
          notificationPayload,
          {
            TTL: 60 * 60,
            urgency: "high"
          }
        );

        return "sent";

      } catch (error) {

        // Remove subscriptions that are no longer valid.
        if (
          error.statusCode === 404 ||
          error.statusCode === 410
        ) {
          await pool.query(
            `DELETE FROM push_subscriptions
             WHERE endpoint = $1
             AND user_id = $2`,
            [row.endpoint, userId]
          );

          return "expired";
        }

        console.error("GALAXY PUSH DELIVERY ERROR:", {
          statusCode: error.statusCode || null,
          message: error.message
        });

        throw error;
      }
    })
  );

  const sent = results.filter(
    r => r.status === "fulfilled" && r.value === "sent"
  ).length;

  const expired = results.filter(
    r => r.status === "fulfilled" && r.value === "expired"
  ).length;

  const failed = results.filter(
    r => r.status === "rejected"
  ).length;

  console.log("GALAXY PUSH DELIVERY:", {
    userId,
    total: result.rows.length,
    sent,
    failed,
    expired
  });

  return {
    sent,
    failed,
    expired,
    total: result.rows.length
  };
}

module.exports = {
  sendPushNotification
};

