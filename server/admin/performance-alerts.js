// Rule-based operational alerts derived from recent request diagnostics.
const express = require("express");
const core = require("./core");
const router = express.Router();
const { db } = core;

const WINDOW_MINUTES = 15;
let incidentSchemaReady = null;

async function ensureIncidentSchema() {
  if (!incidentSchemaReady) {
    incidentSchemaReady = (async () => {
      await core.ready;
      await db.query(`
        CREATE TABLE IF NOT EXISTS admin_operational_incidents (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          alert_id VARCHAR(80) NOT NULL,
          severity VARCHAR(20) NOT NULL CHECK (severity IN ('warning','critical')),
          title VARCHAR(160) NOT NULL,
          detail TEXT NOT NULL,
          observed BIGINT,
          threshold BIGINT,
          unit VARCHAR(30),
          status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
          occurrences INTEGER NOT NULL DEFAULT 1,
          first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          resolved_at TIMESTAMPTZ
        )
      `);
      await db.query(`
        ALTER TABLE admin_operational_incidents
          ADD COLUMN IF NOT EXISTS acknowledged_by UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES admin_accounts(id) ON DELETE SET NULL
      `);
      await db.query(`
        ALTER TABLE admin_operational_incidents
          ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS escalation_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS admin_incident_actions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          incident_id UUID NOT NULL REFERENCES admin_operational_incidents(id) ON DELETE CASCADE,
          admin_id UUID REFERENCES admin_accounts(id) ON DELETE SET NULL,
          action VARCHAR(30) NOT NULL CHECK (action IN ('acknowledged','assigned','unassigned','note','reopened')),
          note VARCHAR(2000),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.query(`
        ALTER TABLE admin_incident_actions DROP CONSTRAINT IF EXISTS admin_incident_actions_action_check;
        ALTER TABLE admin_incident_actions DROP CONSTRAINT IF EXISTS admin_incident_actions_action_allowed
      `);
      await db.query(`
        DO $incident$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_incident_actions_action_allowed') THEN
            ALTER TABLE admin_incident_actions ADD CONSTRAINT admin_incident_actions_action_allowed
              CHECK (action IN ('acknowledged','assigned','unassigned','note','reopened','escalated'));
          END IF;
        END $incident$;
      `);
      await db.query(`CREATE INDEX IF NOT EXISTS idx_admin_incident_actions_timeline ON admin_incident_actions(incident_id, created_at DESC)`);
      await db.query(`
        INSERT INTO admin_permissions (name, description)
        VALUES ('monitoring.respond', 'Acknowledge, assign and document operational incidents')
        ON CONFLICT (name) DO NOTHING
      `);
      await db.query(`
        INSERT INTO admin_role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM admin_roles r CROSS JOIN admin_permissions p
        WHERE r.name IN ('technical_admin','platform_admin','super_admin')
          AND p.name = 'monitoring.respond'
        ON CONFLICT DO NOTHING
      `);
    })().catch(error => {
      incidentSchemaReady = null;
      console.error("Incident response schema initialization failed:", error.message);
      throw error;
    });
  }
  return incidentSchemaReady;
}

const RULES = {
  serverErrors: 5,
  slowRequests: 3,
  slowRequestMs: 5000,
  criticalRequestMs: 30000,
  errorSpikeMultiplier: 2
};

async function evaluateAlerts(queryable = db) {
  const result = await queryable.query(`
    SELECT
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '15 minutes')::int AS errors_15m,
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '15 minutes' AND status_code >= 500)::int AS server_errors_15m,
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '15 minutes' AND duration_ms >= 5000)::int AS slow_requests_15m,
      MAX(duration_ms) FILTER (WHERE created_at >= NOW() - INTERVAL '15 minutes')::int AS max_duration_ms_15m,
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 minutes' AND created_at < NOW() - INTERVAL '15 minutes')::int AS errors_previous_15m,
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 minutes' AND created_at < NOW() - INTERVAL '15 minutes' AND status_code >= 500)::int AS server_errors_previous_15m
    FROM system_error_logs
    WHERE created_at >= NOW() - INTERVAL '30 minutes'
  `);
  const metrics = result.rows[0] || {};
  const currentErrors = Number(metrics.errors_15m) || 0;
  const previousErrors = Number(metrics.errors_previous_15m) || 0;
  const current5xx = Number(metrics.server_errors_15m) || 0;
  const previous5xx = Number(metrics.server_errors_previous_15m) || 0;
  const slowRequests = Number(metrics.slow_requests_15m) || 0;
  const maxDuration = Number(metrics.max_duration_ms_15m) || 0;
  const alerts = [];

  if (maxDuration >= RULES.criticalRequestMs) {
    alerts.push({
      id: "critical-latency",
      severity: "critical",
      title: "Critical request latency",
      detail: `A failed request took ${maxDuration.toLocaleString()} ms in the last 15 minutes.`,
      observed: maxDuration,
      threshold: RULES.criticalRequestMs,
      unit: "ms"
    });
  } else if (slowRequests >= RULES.slowRequests) {
    alerts.push({
      id: "slow-request-volume",
      severity: "warning",
      title: "Repeated slow requests",
      detail: `${slowRequests} failed requests took at least 5,000 ms in the last 15 minutes.`,
      observed: slowRequests,
      threshold: RULES.slowRequests,
      unit: "requests"
    });
  }

  if (current5xx >= RULES.serverErrors) {
    alerts.push({
      id: "server-error-volume",
      severity: "critical",
      title: "Elevated server errors",
      detail: `${current5xx} HTTP 5xx failures were recorded in the last 15 minutes.`,
      observed: current5xx,
      threshold: RULES.serverErrors,
      unit: "errors"
    });
  }

  if (previousErrors >= 3 && currentErrors >= 5 && currentErrors >= previousErrors * RULES.errorSpikeMultiplier) {
    alerts.push({
      id: "error-spike",
      severity: "warning",
      title: "Error rate spike",
      detail: `Errors increased from ${previousErrors} to ${currentErrors} in consecutive 15-minute windows.`,
      observed: currentErrors,
      threshold: previousErrors * RULES.errorSpikeMultiplier,
      unit: "errors"
    });
  }

  return {
    evaluatedAt: new Date().toISOString(),
    windowMinutes: WINDOW_MINUTES,
    rules: RULES,
    metrics: {
      errors15m: currentErrors,
      serverErrors15m: current5xx,
      slowRequests15m: slowRequests,
      maxDurationMs15m: maxDuration,
      errorsPrevious15m: previousErrors,
      serverErrorsPrevious15m: previous5xx
    },
    alerts
  };
}


router.get("/monitoring/incidents", core.requirePermission("monitoring.read"), core.asyncRoute(async (req, res) => {
  await ensureIncidentSchema();
  const status = ["open", "resolved"].includes(String(req.query.status || "")) ? String(req.query.status) : "";
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  const params = [];
  const where = status ? (params.push(status), "WHERE status = $1") : "";
  params.push(limit);
  const [rows, summary] = await Promise.all([
    db.query(`SELECT id, alert_id, severity, title, detail, observed, threshold, unit,
      status, occurrences, first_seen, last_seen, resolved_at, acknowledged_by, acknowledged_at, assigned_to, escalated_at
      FROM admin_operational_incidents ${where}
      ORDER BY CASE WHEN status='open' THEN 0 ELSE 1 END, last_seen DESC LIMIT $${params.length}`, params),
    db.query(`SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status='open')::int AS open,
      COUNT(*) FILTER (WHERE status='resolved')::int AS resolved,
      COUNT(*) FILTER (WHERE severity='critical')::int AS critical
      FROM admin_operational_incidents`)
  ]);
  res.set("Cache-Control", "no-store");
  return res.json({ incidents: rows.rows, summary: summary.rows[0] || {} });
}));

router.get("/monitoring/performance-alerts", core.requirePermission("monitoring.read"), core.asyncRoute(async (_req, res) => {
  const data = await evaluateAlerts();
  res.set("Cache-Control", "no-store");
  return res.json(data);
}));


router.get("/monitoring/incidents/:incidentId/actions", core.requirePermission("monitoring.read"), core.asyncRoute(async (req, res) => {
  await ensureIncidentSchema();
  if (!core.isUuid(req.params.incidentId)) throw core.fail(400, "Invalid incident ID.");
  const result = await db.query(
    `SELECT id, action, note, created_at, admin_id
     FROM admin_incident_actions
     WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [req.params.incidentId]
  );
  res.set("Cache-Control", "no-store");
  return res.json({ actions: result.rows });
}));

router.post("/monitoring/incidents/:incidentId/response", core.requirePermission("monitoring.respond"), core.asyncRoute(async (req, res) => {
  await ensureIncidentSchema();
  const incidentId = req.params.incidentId;
  if (!core.isUuid(incidentId)) throw core.fail(400, "Invalid incident ID.");
  const action = String(req.body?.action || "");
  const note = String(req.body?.note || "").trim();
  if (!["acknowledge", "assign_to_me", "unassign", "note", "reopen"].includes(action)) {
    throw core.fail(400, "Choose a valid incident response action.");
  }
  if (["note", "reopen"].includes(action) && (note.length < 3 || note.length > (action === "reopen" ? 500 : 2000))) {
    throw core.fail(400, action === "reopen" ? "Enter a reopening reason between 3 and 500 characters." : "Enter an investigation note between 3 and 2,000 characters.");
  }
  const client = await db.connect();
  let eventAction;
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id, status, acknowledged_at, assigned_to FROM admin_operational_incidents WHERE id = $1 FOR UPDATE",
      [incidentId]
    );
    if (!found.rows[0]) throw core.fail(404, "Incident not found.");
    const incident = found.rows[0];
    if (action === "acknowledge") {
      if (incident.status !== "open") throw core.fail(409, "Only open incidents can be acknowledged.");
      await client.query(
        "UPDATE admin_operational_incidents SET acknowledged_by = COALESCE(acknowledged_by, $2), acknowledged_at = COALESCE(acknowledged_at, NOW()) WHERE id = $1",
        [incidentId, req.admin.id]
      );
      eventAction = "acknowledged";
    } else if (action === "assign_to_me") {
      if (incident.status !== "open") throw core.fail(409, "Only open incidents can be assigned.");
      await client.query("UPDATE admin_operational_incidents SET assigned_to = $2 WHERE id = $1", [incidentId, req.admin.id]);
      eventAction = "assigned";
    } else if (action === "unassign") {
      if (incident.status !== "open") throw core.fail(409, "Only open incidents can be changed.");
      await client.query("UPDATE admin_operational_incidents SET assigned_to = NULL WHERE id = $1", [incidentId]);
      eventAction = "unassigned";
    } else if (action === "reopen") {
      if (incident.status !== "resolved") throw core.fail(409, "Only resolved incidents can be reopened.");
      await client.query(
        "UPDATE admin_operational_incidents SET status = 'open', resolved_at = NULL, reopened_at = NOW(), escalation_started_at = NOW(), escalated_at = NULL, acknowledged_by = NULL, acknowledged_at = NULL, assigned_to = NULL WHERE id = $1",
        [incidentId]
      );
      eventAction = "reopened";
    } else {
      eventAction = "note";
    }
    await client.query(
      "INSERT INTO admin_incident_actions (incident_id, admin_id, action, note) VALUES ($1, $2, $3, $4)",
      [incidentId, req.admin.id, eventAction, note || null]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await core.audit(req, {
    action: "monitoring.incident." + eventAction,
    targetType: "operational_incident",
    targetId: incidentId,
    details: { note: note || null }
  });
  res.set("Cache-Control", "no-store");
  return res.json({ success: true, action: eventAction });
}));

module.exports = router;
module.exports.evaluateAlerts = evaluateAlerts;
module.exports.RULES = RULES;
