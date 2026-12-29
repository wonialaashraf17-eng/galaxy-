// Rule-based operational alerts derived from recent request diagnostics.
const express = require("express");
const core = require("./core");
const router = express.Router();
const { db } = core;

const WINDOW_MINUTES = 15;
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
  const status = ["open", "resolved"].includes(String(req.query.status || "")) ? String(req.query.status) : "";
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  const params = [];
  const where = status ? (params.push(status), "WHERE status = $1") : "";
  params.push(limit);
  const [rows, summary] = await Promise.all([
    db.query(`SELECT id, alert_id, severity, title, detail, observed, threshold, unit,
      status, occurrences, first_seen, last_seen, resolved_at
      FROM admin_operational_incidents ${where}
      ORDER BY CASE WHEN status='open' THEN 0 ELSE 1 END, last_seen DESC LIMIT ${params.length}`, params),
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

module.exports = router;
module.exports.evaluateAlerts = evaluateAlerts;
module.exports.RULES = RULES;
