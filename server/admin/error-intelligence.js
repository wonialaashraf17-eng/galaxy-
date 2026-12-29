// Aggregate-only error intelligence for administrators.
const express = require("express");
const core = require("./core");
const router = express.Router();
const { db } = core;

router.get("/monitoring/error-intelligence", core.requirePermission("monitoring.read"), core.asyncRoute(async (_req, res) => {
  const [trend, endpoints, summary] = await Promise.all([
    db.query(`
      WITH hours AS (
        SELECT generate_series(
          date_trunc('hour', NOW()) - INTERVAL '23 hours',
          date_trunc('hour', NOW()),
          INTERVAL '1 hour'
        ) AS hour
      ), counts AS (
        SELECT date_trunc('hour', created_at) AS hour, COUNT(*)::int AS errors,
          COUNT(*) FILTER (WHERE status_code >= 500)::int AS server_errors
        FROM system_error_logs
        WHERE created_at >= NOW() - INTERVAL '24 hours'
        GROUP BY 1
      )
      SELECT hours.hour, COALESCE(counts.errors, 0)::int AS errors,
        COALESCE(counts.server_errors, 0)::int AS server_errors
      FROM hours LEFT JOIN counts USING (hour) ORDER BY hours.hour
    `),
    db.query(`
      SELECT method, route, status_code, COUNT(*)::int AS occurrences,
        ROUND(AVG(duration_ms))::int AS average_duration_ms,
        MAX(created_at) AS last_seen
      FROM system_error_logs
      WHERE created_at >= NOW() - INTERVAL '7 days'
      GROUP BY method, route, status_code
      ORDER BY occurrences DESC, last_seen DESC
      LIMIT 10
    `),
    db.query(`
      SELECT COUNT(*)::int AS total_24h,
        COUNT(*) FILTER (WHERE status_code >= 500)::int AS server_errors_24h,
        COUNT(*) FILTER (WHERE status_code >= 400 AND status_code < 500)::int AS client_errors_24h,
        ROUND(AVG(duration_ms))::int AS average_duration_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::int AS p95_duration_ms,
        COUNT(DISTINCT request_id)::int AS affected_requests
      FROM system_error_logs
      WHERE created_at >= NOW() - INTERVAL '24 hours'
    `)
  ]);

  res.set("Cache-Control", "no-store");
  return res.json({
    window: { trend: "24 hours", endpoints: "7 days" },
    summary: summary.rows[0],
    hourly: trend.rows,
    topEndpoints: endpoints.rows
  });
}));



// Searchable request traces. This is based on persisted failed-request records;
// successful requests are not currently traced or stored.
function safeDiagnosticText(value, max = 8000) {
  return String(value || "").slice(0, max)
    .replace(/(authorization:\s*bearer\s+)[^\s,]+/ig, "$1[redacted]")
    .replace(/((?:password|secret|token|api[_-]?key)\s*[=:]\s*)[^\s,;]+/ig, "$1[redacted]");
}

router.get("/monitoring/request-traces", core.requirePermission("monitoring.read"), core.asyncRoute(async (req, res) => {
  const query = String(req.query.q || "").trim().slice(0, 100);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
  const result = await db.query(
    `SELECT request_id, method, route, status_code, message, duration_ms, created_at
     FROM system_error_logs
     WHERE created_at >= NOW() - INTERVAL '30 days'
       AND ($1 = '' OR request_id = $1 OR route ILIKE $2 OR message ILIKE $2)
     ORDER BY created_at DESC
     LIMIT $3`,
    [query, `%${query.replace(/[\\%_]/g, "\\module.exports = router;")}%`, limit]
  );
  res.set("Cache-Control", "no-store");
  return res.json({ window: "30 days", query, traces: result.rows });
}));

router.get("/monitoring/request-traces/:requestId", core.requirePermission("monitoring.read"), core.asyncRoute(async (req, res) => {
  const requestId = String(req.params.requestId || "");
  if (!/^[a-zA-Z0-9._-]{8,80}$/.test(requestId)) {
    return res.status(400).json({ error: "Enter a valid request ID." });
  }
  const result = await db.query(
    `SELECT request_id, method, route, status_code, message, stack, duration_ms, created_at
     FROM system_error_logs WHERE request_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [requestId]
  );
  const row = result.rows[0];
  if (!row) return res.status(404).json({ error: "No failed request was found for that ID." });
  const related = await db.query(
    `SELECT request_id, method, route, status_code, message, duration_ms, created_at
     FROM system_error_logs
     WHERE route = $1 AND created_at BETWEEN $2::timestamptz - INTERVAL '10 minutes'
       AND $2::timestamptz + INTERVAL '10 minutes' AND request_id <> $3
     ORDER BY created_at DESC LIMIT 10`,
    [row.route, row.created_at, requestId]
  );
  res.set("Cache-Control", "no-store");
  return res.json({
    trace: {
      requestId: row.request_id, method: row.method, route: row.route,
      statusCode: row.status_code, message: safeDiagnosticText(row.message, 1000),
      durationMs: row.duration_ms, createdAt: row.created_at,
      stack: safeDiagnosticText(row.stack, 8000)
    },
    related: related.rows
  });
}));

module.exports = router;
