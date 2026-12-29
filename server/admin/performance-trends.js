// Aggregate response-time intelligence derived from recorded request diagnostics.
const express = require("express");
const core = require("./core");
const router = express.Router();
const { db } = core;

router.get("/monitoring/performance-trends", core.requirePermission("monitoring.read"), core.asyncRoute(async (_req, res) => {
  const [hourly, endpoints, summary, comparison] = await Promise.all([
    db.query(`
      WITH hours AS (
        SELECT generate_series(
          date_trunc('hour', NOW()) - INTERVAL '23 hours',
          date_trunc('hour', NOW()),
          INTERVAL '1 hour'
        ) AS hour
      ), latency AS (
        SELECT date_trunc('hour', created_at) AS hour,
          COUNT(*)::int AS requests,
          ROUND(AVG(duration_ms))::int AS average_ms,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::int AS p95_ms
        FROM system_error_logs
        WHERE created_at >= NOW() - INTERVAL '24 hours'
          AND duration_ms IS NOT NULL
        GROUP BY 1
      )
      SELECT hours.hour, COALESCE(latency.requests, 0)::int AS requests,
        latency.average_ms, latency.p95_ms
      FROM hours LEFT JOIN latency USING (hour)
      ORDER BY hours.hour
    `),
    db.query(`
      SELECT method, route, COUNT(*)::int AS recorded_failures,
        ROUND(AVG(duration_ms))::int AS average_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::int AS p95_ms,
        MAX(duration_ms)::int AS max_ms,
        MAX(created_at) AS last_seen
      FROM system_error_logs
      WHERE created_at >= NOW() - INTERVAL '7 days'
        AND duration_ms IS NOT NULL
      GROUP BY method, route
      ORDER BY p95_ms DESC NULLS LAST, average_ms DESC NULLS LAST
      LIMIT 10
    `),
    db.query(`
      SELECT COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS recorded_failures_24h,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours' AND duration_ms >= 1000)::int AS slow_requests_24h,
        ROUND(AVG(duration_ms) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours'))::int AS average_ms_24h,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS p95_ms_24h,
        MAX(duration_ms) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS max_ms_24h
      FROM system_error_logs
      WHERE created_at >= NOW() - INTERVAL '24 hours'
        AND duration_ms IS NOT NULL
    `),
    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '6 hours')::int AS recent_samples,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '12 hours' AND created_at < NOW() - INTERVAL '6 hours')::int AS previous_samples,
        ROUND(AVG(duration_ms) FILTER (WHERE created_at >= NOW() - INTERVAL '6 hours'))::int AS recent_average_ms,
        ROUND(AVG(duration_ms) FILTER (WHERE created_at >= NOW() - INTERVAL '12 hours' AND created_at < NOW() - INTERVAL '6 hours'))::int AS previous_average_ms
      FROM system_error_logs
      WHERE created_at >= NOW() - INTERVAL '12 hours'
        AND duration_ms IS NOT NULL
    `)
  ]);

  const trend = comparison.rows[0] || {};
  const enoughSamples = Number(trend.recent_samples) >= 3 && Number(trend.previous_samples) >= 3;
  const recentAverage = Number(trend.recent_average_ms);
  const previousAverage = Number(trend.previous_average_ms);
  const changePercent = enoughSamples && previousAverage > 0
    ? Math.round(((recentAverage - previousAverage) / previousAverage) * 100)
    : null;

  res.set("Cache-Control", "no-store");
  return res.json({
    windows: { hourly: "24 hours", endpoints: "7 days", comparison: "last 6 hours vs previous 6 hours" },
    slowRequestThresholdMs: 1000,
    summary: summary.rows[0] || {},
    hourly: hourly.rows,
    slowestEndpoints: endpoints.rows,
    comparison: {
      recentSamples: Number(trend.recent_samples) || 0,
      previousSamples: Number(trend.previous_samples) || 0,
      recentAverageMs: trend.recent_average_ms,
      previousAverageMs: trend.previous_average_ms,
      changePercent,
      direction: changePercent === null ? "insufficient_data" : changePercent >= 20 ? "slower" : changePercent <= -20 ? "faster" : "stable"
    }
  });
}));

module.exports = router;
