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

module.exports = router;
