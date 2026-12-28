// Dedicated live platform-health snapshot for the Control Center.
const express = require("express");
const core = require("./core");

const router = express.Router();
const { db } = core;

router.get("/monitoring/platform-health", core.requirePermission("monitoring.read"), core.asyncRoute(async (_req, res) => {
  const started = Date.now();
  const memory = process.memoryUsage();
  let database = "up";
  let databaseLatencyMs = null;

  const databaseStarted = Date.now();
  try {
    await db.query("SELECT 1");
    databaseLatencyMs = Date.now() - databaseStarted;
  } catch (error) {
    database = "down";
    console.error("Platform health database check failed:", error.message);
  }

  const apiLatencyMs = Date.now() - started;
  res.set("Cache-Control", "no-store");
  return res.json({
    status: database === "up" ? "healthy" : "degraded",
    api: "up",
    apiLatencyMs,
    database,
    databaseLatencyMs,
    checkedAt: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
    memoryMb: {
      rss: Math.round(memory.rss / 1048576),
      heapUsed: Math.round(memory.heapUsed / 1048576)
    },
    pool: {
      total: db.totalCount,
      idle: db.idleCount,
      waiting: db.waitingCount
    }
  });
}));

module.exports = router;
