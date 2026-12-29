const core = require("./core");
const { evaluateAlerts } = require("./performance-alerts");
const { sendToAdmin } = require("./push-notifications");
const { db, ready } = core;
let timer = null;
let running = false;

async function tick() {
  if (running || !process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return;
  running = true;
  let client, locked = false;
  try {
    await ready;
    client = await db.connect();
    const lock = await client.query("SELECT pg_try_advisory_lock(68421063) AS locked");
    locked = lock.rows[0]?.locked === true;
    if (!locked) return;

    const { alerts } = await evaluateAlerts(client);
    const ids = alerts.map(alert => alert.id);
    await client.query("UPDATE admin_push_alert_state SET is_active=FALSE, updated_at=NOW() WHERE is_active=TRUE AND NOT (alert_id=ANY($1::text[]))", [ids]);

    for (const alert of alerts) {
      const state = await client.query("SELECT is_active FROM admin_push_alert_state WHERE alert_id=$1", [alert.id]);
      if (state.rows[0]?.is_active) continue;
      await client.query(`INSERT INTO admin_push_alert_state (alert_id,is_active,last_sent_at,last_observed,updated_at)
        VALUES ($1,TRUE,NOW(),$2,NOW()) ON CONFLICT (alert_id) DO UPDATE SET is_active=TRUE,
        last_sent_at=NOW(),last_observed=EXCLUDED.last_observed,updated_at=NOW()`, [alert.id, alert.observed]);
      const admins = await client.query("SELECT DISTINCT admin_id FROM admin_push_subscriptions WHERE ($1='critical' AND notify_critical=TRUE) OR ($1='warning' AND notify_warnings=TRUE)", [alert.severity]);
      for (const row of admins.rows) {
        try {
          await sendToAdmin(row.admin_id, {
            title: alert.severity === "critical" ? "Galaxy · Critical alert" : "Galaxy · Warning",
            body: alert.detail, url: "/dashboard.html#monitoring",
            tag: `galaxy-alert-${alert.id}`, severity: alert.severity
          });
        } catch (error) { console.error("Galaxy alert push dispatch failed:", error.message); }
      }
    }
  } catch (error) {
    console.error("Galaxy push alert worker failed:", error.message);
  } finally {
    if (client) {
      if (locked) await client.query("SELECT pg_advisory_unlock(68421063)").catch(() => {});
      client.release();
    }
    running = false;
  }
}
function start() {
  if (timer) return;
  timer = setInterval(tick, 60000);
  timer.unref?.();
  tick().catch(error => console.error("Galaxy push worker startup check failed:", error.message));
  console.log("Galaxy device alert worker scheduled (60-second interval).");
}
module.exports = { start, tick };
