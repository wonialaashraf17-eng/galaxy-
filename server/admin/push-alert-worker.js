const core = require("./core");
const { evaluateAlerts } = require("./performance-alerts");
const { sendToAdmin } = require("./push-notifications");
const { db, ready } = core;
let timer = null;
let running = false;

async function tick() {
  if (running) return;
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
    const resolved = await client.query("UPDATE admin_operational_incidents SET status='resolved', resolved_at=NOW() WHERE status='open' AND NOT (alert_id=ANY($1::text[])) RETURNING alert_id", [ids]);
    for (const row of resolved.rows) {
      await client.query("UPDATE admin_push_alert_state SET is_active=FALSE, updated_at=NOW() WHERE alert_id=$1", [row.alert_id]);
    }

    for (const alert of alerts) {
      const state = await client.query("SELECT is_active FROM admin_push_alert_state WHERE alert_id=$1", [alert.id]);
      const wasActive = state.rows[0]?.is_active === true;
      let incidentUpdated = { rowCount: 0 };
      if (wasActive) {
        incidentUpdated = await client.query(`UPDATE admin_operational_incidents SET last_seen=NOW(), occurrences=occurrences+1,
          detail=$2, observed=$3, threshold=$4 WHERE alert_id=$1 AND status='open'`,
          [alert.id, alert.detail, alert.observed, alert.threshold]);
      }
      if (!wasActive || !incidentUpdated.rowCount) {
        await client.query(`INSERT INTO admin_operational_incidents
          (alert_id,severity,title,detail,observed,threshold,unit,status,occurrences,first_seen,last_seen)
          VALUES ($1,$2,$3,$4,$5,$6,$7,'open',1,NOW(),NOW())`,
          [alert.id, alert.severity, alert.title, alert.detail, alert.observed, alert.threshold, alert.unit]);
      }
      await client.query(`INSERT INTO admin_push_alert_state (alert_id,is_active,last_sent_at,last_observed,updated_at)
        VALUES ($1,TRUE,NOW(),$2,NOW()) ON CONFLICT (alert_id) DO UPDATE SET is_active=TRUE,
        last_observed=EXCLUDED.last_observed,updated_at=NOW()`, [alert.id, alert.observed]);
      if (wasActive || !process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) continue;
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
