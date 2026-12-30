
const webpush = require("web-push");
const pool = require("./database/db");

// =====================================
// GALAXY PUSH NOTIFICATION CONFIGURATION
// =====================================

const publicKey = (process.env.VAPID_PUBLIC_KEY || "").trim();
const privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
const subject = (process.env.VAPID_SUBJECT || "").trim();

const crypto = require("crypto");

let vapidKeyPairMatches = false;
let vapidKeyPairCheckError = null;
try {
  const ecdh = crypto.createECDH("prime256v1");
  const privateBytes = Buffer.from(privateKey, "base64url");
  const configuredPublicBytes = Buffer.from(publicKey, "base64url");
  ecdh.setPrivateKey(privateBytes);
  const derivedPublicBytes = ecdh.getPublicKey(undefined, "uncompressed");
  vapidKeyPairMatches =
    privateBytes.length === 32 &&
    configuredPublicBytes.length === 65 &&
    crypto.timingSafeEqual(derivedPublicBytes, configuredPublicBytes);
} catch (error) {
  vapidKeyPairCheckError = error.message;
}

console.log("GALAXY VAPID CHECK:", {
  publicLength: publicKey.length,
  publicFormatValid: /^[A-Za-z0-9_-]+$/.test(publicKey),
  privateLength: privateKey.length,
  privateFormatValid: /^[A-Za-z0-9_-]+$/.test(privateKey),
  keyPairMatches: vapidKeyPairMatches,
  keyPairCheckError: vapidKeyPairCheckError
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

        let providerHost = null;
        try {
          providerHost = new URL(row.endpoint).hostname;
        } catch {}

        // Provider response bodies explain 403 rejections (for example,
        // invalid VAPID authorization) and contain no subscription secrets.
        const providerResponse = typeof error.body === "string"
          ? error.body.slice(0, 1000)
          : error.body && typeof error.body === "object"
            ? JSON.stringify(error.body).slice(0, 1000)
            : null;
        // FCM explicitly identifies subscriptions created with another VAPID
        // key. Remove only that stale endpoint so it cannot fail repeatedly;
        // the browser can create and save a fresh subscription on next opt-in.
        const responseText = typeof error.body === "string"
          ? error.body
          : providerResponse || "";
        if (
          error.statusCode === 403 &&
          /VAPID credentials.*do not correspond to the credentials used to create the subscriptions/i.test(responseText)
        ) {
          await pool.query(
            `DELETE FROM push_subscriptions
             WHERE endpoint = $1 AND user_id = $2`,
            [row.endpoint, userId]
          );
          console.warn("GALAXY STALE PUSH SUBSCRIPTION REMOVED:", {
            userId,
            providerHost
          });
          return "expired";
        }


        console.error("GALAXY PUSH DELIVERY ERROR:", {
          statusCode: error.statusCode || null,
          message: error.message,
          providerHost,
          providerResponse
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

