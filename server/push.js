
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

let firebaseAccessToken = null;
let firebaseAccessTokenExpiresAt = 0;

function getFirebaseServiceAccount() {
  const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (!raw) return null;
  try {
    const account = JSON.parse(raw);
    if (!account.project_id || !account.client_email || !account.private_key) {
      throw new Error("Firebase service account JSON is missing project_id, client_email, or private_key.");
    }
    if (account.project_id !== "galaxy-5d13e") {
      throw new Error("Firebase service account project_id does not match Galaxy's Firebase project.");
    }
    return account;
  } catch (error) {
    console.error("Firebase service account configuration error:", error.message);
    return null;
  }
}

function base64Url(value) {
  return Buffer.from(value).toString("base64url");
}

async function getFirebaseAccessToken(account) {
  if (firebaseAccessToken && Date.now() < firebaseAccessTokenExpiresAt - 60000) {
    return firebaseAccessToken;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + "." + claims;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const assertion = unsigned + "." + signer.sign(account.private_key, "base64url");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error("Google OAuth token request failed: " + (data.error_description || data.error || response.status));
  }
  firebaseAccessToken = data.access_token;
  firebaseAccessTokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  return firebaseAccessToken;
}

async function sendFcmToDevice(account, row, payload) {
  const accessToken = await getFirebaseAccessToken(account);
  const data = {};
  for (const [key, value] of Object.entries(payload || {})) {
    if (value !== undefined && value !== null && ["string", "number", "boolean"].includes(typeof value)) {
      data[key] = String(value);
    }
  }
  const message = {
    message: {
      token: row.token,
      notification: {
        title: String(payload.title || "Galaxy"),
        body: String(payload.body || "You have a new notification.")
      },
      data,
      android: {
        priority: "HIGH",
        notification: {
          channel_id: "galaxy_messages",
          sound: "default"
        }
      }
    }
  };
  const response = await fetch(
    "https://fcm.googleapis.com/v1/projects/" + encodeURIComponent(account.project_id) + "/messages:send",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + accessToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(message)
    }
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error?.message || "Firebase message delivery failed.");
    error.status = response.status;
    error.providerCode = result.error?.details?.find?.(item => item.errorCode)?.errorCode || "";
    throw error;
  }
  return result;
}

async function sendPushNotification(userId, payload) {
  if (!userId) throw new Error("A recipient user ID is required.");
  if (!payload || typeof payload !== "object") throw new Error("A valid notification payload is required.");

  const [webResult, fcmResult] = await Promise.all([
    pool.query(
      `SELECT endpoint, p256dh, auth
       FROM push_subscriptions
       WHERE user_id = $1`,
      [userId]
    ),
    pool.query(
      `SELECT token, platform
       FROM fcm_devices
       WHERE user_id = $1`,
      [userId]
    )
  ]);

  const webRows = webResult.rows || [];
  const fcmRows = fcmResult.rows || [];
  const account = getFirebaseServiceAccount();
  let fcmSent = 0;
  let fcmFailed = 0;
  let fcmExpired = 0;

  if (account && fcmRows.length) {
    const fcmResults = await Promise.allSettled(fcmRows.map(async (row) => {
      try {
        await sendFcmToDevice(account, row, payload);
        return "sent";
      } catch (error) {
        const invalidToken = error.providerCode === "UNREGISTERED" ||
          (error.status === 404 && /not found|unregistered/i.test(error.message));
        if (invalidToken) {
          await pool.query("DELETE FROM fcm_devices WHERE token = $1 AND user_id = $2", [row.token, userId]);
          return "expired";
        }
        console.error("GALAXY FCM DELIVERY ERROR:", {
          userId,
          status: error.status || null,
          providerCode: error.providerCode || null,
          message: error.message
        });
        throw error;
      }
    }));
    fcmSent = fcmResults.filter(r => r.status === "fulfilled" && r.value === "sent").length;
    fcmExpired = fcmResults.filter(r => r.status === "fulfilled" && r.value === "expired").length;
    fcmFailed = fcmResults.filter(r => r.status === "rejected").length;
  } else if (fcmRows.length && !account) {
    fcmFailed = fcmRows.length;
    console.warn("GALAXY FCM NOT SENT: FIREBASE_SERVICE_ACCOUNT_JSON is not configured.");
  }

  const notificationPayload = JSON.stringify(payload);
  const webResults = await Promise.allSettled(webRows.map(async (row) => {
    const subscription = {
      endpoint: row.endpoint,
      keys: { p256dh: row.p256dh, auth: row.auth }
    };
    try {
      await webpush.sendNotification(subscription, notificationPayload, {
        TTL: 60 * 60,
        urgency: "high"
      });
      return "sent";
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        await pool.query(
          "DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2",
          [row.endpoint, userId]
        );
        return "expired";
      }
      let providerHost = null;
      try { providerHost = new URL(row.endpoint).hostname; } catch {}
      const providerResponse = typeof error.body === "string"
        ? error.body.slice(0, 1000)
        : error.body && typeof error.body === "object"
          ? JSON.stringify(error.body).slice(0, 1000)
          : null;
      const responseText = typeof error.body === "string" ? error.body : providerResponse || "";
      if (error.statusCode === 403 &&
        /VAPID credentials.*do not correspond to the credentials used to create the subscriptions/i.test(responseText)) {
        await pool.query(
          "DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2",
          [row.endpoint, userId]
        );
        console.warn("GALAXY STALE PUSH SUBSCRIPTION REMOVED:", { userId, providerHost });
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
  }));

  const webSent = webResults.filter(r => r.status === "fulfilled" && r.value === "sent").length;
  const webExpired = webResults.filter(r => r.status === "fulfilled" && r.value === "expired").length;
  const webFailed = webResults.filter(r => r.status === "rejected").length;
  const sent = webSent + fcmSent;
  const expired = webExpired + fcmExpired;
  const failed = webFailed + fcmFailed;
  const total = webRows.length + fcmRows.length;

  console.log("GALAXY PUSH DELIVERY:", { userId, total, sent, failed, expired, web: webRows.length, android: fcmRows.length });
  return { sent, failed, expired, total };
}

module.exports = {
  sendPushNotification
};

