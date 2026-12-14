const webpush = require("web-push");
const pool = require("./database/db");

const publicKey = process.env.VAPID_PUBLIC_KEY;BF0Q0RT6PdTHDQXuXugvNnBQsKtTvZCwwjDw_Ia1SpUmltqStZpMVpqclhg1Dxbz08Q55GKAY_VGDSFRaoEnvP0
const privateKey = process.env.VAPID_PRIVATE_KEY;
const subject = process.env.VAPID_SUBJECT;

if (!publicKey || !privateKey || !subject) {
  throw new Error("Galaxy VAPID environment variables are missing.");
}

webpush.setVapidDetails(subject, publicKey, privateKey);

async function sendPushNotification(userId, payload) {
  const result = await pool.query(
    `SELECT endpoint, p256dh, auth
     FROM push_subscriptions
     WHERE user_id = $1`,
    [userId]
  );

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
          JSON.stringify(payload)
        );
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await pool.query(
            "DELETE FROM push_subscriptions WHERE endpoint = $1",
            [row.endpoint]
          );
          return;
        }

        throw error;
      }
    })
  );

  return {
    sent: results.filter(r => r.status === "fulfilled").length,
    failed: results.filter(r => r.status === "rejected").length
  };
}

module.exports = { sendPushNotification };
