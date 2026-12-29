const db = require("./db");

let lastSampleAt = 0;
let lastCleanupAt = 0;
const SAMPLE_INTERVAL_MS = 60_000;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

function poolSnapshot() {
  return {
    total: db.totalCount,
    idle: db.idleCount,
    waiting: db.waitingCount,
    max: db.options?.max || 10
  };
}

async function checkDatabase() {
  const startedAt = process.hrtime.bigint();
  await db.query("SELECT 1");
  const latencyMs = Math.max(0, Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6));
  const pool = poolSnapshot();
  const now = Date.now();

  // Sampling is deliberately best-effort: monitoring must never make a
  // successful readiness probe fail if the optional migration is not applied.
  if (now - lastSampleAt >= SAMPLE_INTERVAL_MS) {
    lastSampleAt = now;
    db.query(
      `INSERT INTO galaxy_database_health_samples
        (latency_ms, pool_total, pool_idle, pool_waiting, process_uptime_seconds)
       VALUES ($1, $2, $3, $4, $5)`,
      [latencyMs, pool.total, pool.idle, pool.waiting, Math.round(process.uptime())]
    ).catch(() => {});
  }

  if (now - lastCleanupAt >= CLEANUP_INTERVAL_MS) {
    lastCleanupAt = now;
    db.query("DELETE FROM galaxy_database_health_samples WHERE checked_at < NOW() - INTERVAL '30 days'").catch(() => {});
  }

  return { latencyMs, pool };
}

module.exports = { checkDatabase, poolSnapshot };
