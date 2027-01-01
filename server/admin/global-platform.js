const express = require("express");
const fs = require("fs");
const path = require("path");
const core = require("./core");

const { db } = core;
const router = express.Router();
const ready = core.ready.then(() =>
  db.query(fs.readFileSync(path.join(__dirname, "../database/global_platform.sql"), "utf8"))
);

router.get("/global-platform/overview", core.requirePermission("settings.read"), core.asyncRoute(async (_req, res) => {
  await ready;
  const result = await db.query(
    "SELECT phase_key AS key,title,detail,status,updated_at FROM galaxy_global_phase_status ORDER BY phase_key"
  );
  const phases = result.rows.map((row) => ({
    key: row.key,
    title: row.title,
    detail: row.detail,
    status: row.status,
    updatedAt: row.updated_at
  }));
  const summary = phases.reduce((out, phase) => {
    out[phase.status] = (out[phase.status] || 0) + 1;
    return out;
  }, { ready: 0, in_progress: 0, partial: 0, planned: 0 });
  res.json({
    environment: process.env.NODE_ENV === "production" ? "production" : "development",
    phases,
    summary,
    gates: [
      ["Load testing", "pending"],
      ["Security testing", "pending"],
      ["Disaster recovery", "pending"],
      ["Device compatibility", "pending"],
      ["Regional data review", "pending"],
      ["Production audit", "pending"]
    ],
    notes: [
      "Provider revenue is counted only after verified webhook events.",
      "Live and marketplace rollouts require human moderation and abuse controls.",
      "International launch requires regional legal, privacy and accessibility review."
    ],
    updatedAt: new Date().toISOString()
  });
}));

router.patch("/global-platform/phases/:key", core.requireAllowedOrigin, core.requirePermission("settings.update"), core.asyncRoute(async (req, res) => {
  await ready;
  const key = String(req.params.key || "").slice(0, 40);
  const status = ["planned", "in_progress", "partial", "ready"].includes(req.body?.status) ? req.body.status : null;
  if (!status) return res.status(400).json({ error: "Choose a valid release status." });
  const result = await db.query(
    "UPDATE galaxy_global_phase_status SET status=$2, updated_at=NOW() WHERE phase_key=$1 RETURNING phase_key,title,status",
    [key, status]
  );
  if (!result.rows[0]) return res.status(404).json({ error: "Unknown global platform capability." });
  await core.audit(req, {
    action: "global_platform.status_updated",
    targetType: "global_phase",
    targetId: key,
    reason: String(req.body?.reason || "").trim().slice(0, 500) || null,
    details: { status }
  });
  res.json({ phase: result.rows[0] });
}));

module.exports = router;
