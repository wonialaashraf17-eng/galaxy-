// Receives minimal backup workflow metadata. No database dump or key is accepted.
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const core = require("../admin/core");
const router = express.Router();
const { db } = core;
const backupSchemaReady = core.ready.then(async () => {
  await db.query(fs.readFileSync(path.join(__dirname, "../database/migrations/003_galaxy_backup_artifact_verification.sql"), "utf8"));
  await db.query(fs.readFileSync(path.join(__dirname, "../database/migrations/004_galaxy_backup_retention.sql"), "utf8"));
  await db.query(fs.readFileSync(path.join(__dirname, "../database/migrations/005_galaxy_imagekit_backup_monitoring.sql"), "utf8"));
});

function validSecret(req) {
  const expected = process.env.BACKUP_STATUS_WEBHOOK_SECRET || "";
  const supplied = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

router.post("/", core.asyncRoute(async (req, res) => {
  if (!validSecret(req)) return res.status(401).json({ error: "Unauthorized." });
  // Ensure the idempotent schema migration has completed before writing metadata.
  await backupSchemaReady;
  const runId = Number(req.body?.workflow_run_id);
  const runNumber = Number(req.body?.run_number);
  const status = String(req.body?.status || "");
  if (!Number.isSafeInteger(runId) || runId <= 0 ||
      !Number.isSafeInteger(runNumber) || runNumber <= 0 ||
      !["success", "failure", "cancelled", "in_progress"].includes(status)) {
    return res.status(400).json({ error: "Invalid backup run metadata." });
  }
  const artifact = typeof req.body.artifact_name === "string" ? req.body.artifact_name.slice(0, 255) : null;
  const backupFile = typeof req.body.backup_file === "string" ? req.body.backup_file.slice(0, 255) : null;
  const artifactVerified = req.body.artifact_verified === true;
  const artifactId = req.body.artifact_id == null ? null : Number(req.body.artifact_id);
  const artifactSizeBytes = req.body.artifact_size_bytes == null ? null : Number(req.body.artifact_size_bytes);
  const artifactExpiresAt = req.body.artifact_expires_at ? new Date(req.body.artifact_expires_at) : null;
  if ((artifactId !== null && (!Number.isSafeInteger(artifactId) || artifactId <= 0)) ||
      (artifactSizeBytes !== null && (!Number.isSafeInteger(artifactSizeBytes) || artifactSizeBytes < 0)) ||
      (artifactExpiresAt && Number.isNaN(artifactExpiresAt.getTime()))) {
    return res.status(400).json({ error: "Invalid artifact verification metadata." });
  }
  const imagekitStatus = ["uploaded", "failed", "skipped"].includes(String(req.body.imagekit_status || "")) ? String(req.body.imagekit_status) : "skipped";
  const imagekitFileId = typeof req.body.imagekit_file_id === "string" ? req.body.imagekit_file_id.slice(0, 255) : null;
  const imagekitFilePath = typeof req.body.imagekit_file_path === "string" ? req.body.imagekit_file_path.slice(0, 500) : null;
  const imagekitSizeBytes = req.body.imagekit_size_bytes == null ? null : Number(req.body.imagekit_size_bytes);
  if (imagekitSizeBytes !== null && (!Number.isSafeInteger(imagekitSizeBytes) || imagekitSizeBytes < 0)) {
    return res.status(400).json({ error: "Invalid ImageKit backup metadata." });
  }
  const runUrl = typeof req.body.run_url === "string" && /^https:\/\/github\.com\//.test(req.body.run_url)
    ? req.body.run_url.slice(0, 500) : null;
  const startedAt = req.body.started_at ? new Date(req.body.started_at) : null;
  const completedAt = req.body.completed_at ? new Date(req.body.completed_at) : null;
  if ((startedAt && Number.isNaN(startedAt.getTime())) || (completedAt && Number.isNaN(completedAt.getTime()))) {
    return res.status(400).json({ error: "Invalid backup timestamps." });
  }
  await db.query(
    `INSERT INTO galaxy_backup_runs
      (workflow_run_id, run_number, status, artifact_name, backup_file, run_url, started_at, completed_at, reported_at, artifact_verified, artifact_id, artifact_size_bytes, artifact_verified_at, artifact_expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),$9,$10,$11,CASE WHEN $9 THEN NOW() ELSE NULL END,$12)
     ON CONFLICT (workflow_run_id) DO UPDATE SET
       run_number=EXCLUDED.run_number, status=EXCLUDED.status,
       artifact_name=EXCLUDED.artifact_name, backup_file=EXCLUDED.backup_file,
       run_url=EXCLUDED.run_url, started_at=COALESCE(EXCLUDED.started_at, galaxy_backup_runs.started_at),
       completed_at=COALESCE(EXCLUDED.completed_at, galaxy_backup_runs.completed_at), reported_at=NOW(),
       artifact_verified=EXCLUDED.artifact_verified, artifact_id=EXCLUDED.artifact_id,
       artifact_size_bytes=EXCLUDED.artifact_size_bytes,
       artifact_verified_at=CASE WHEN EXCLUDED.artifact_verified THEN NOW() ELSE NULL END,
       artifact_expires_at=EXCLUDED.artifact_expires_at, imagekit_status=EXCLUDED.imagekit_status,
       imagekit_file_id=EXCLUDED.imagekit_file_id, imagekit_file_path=EXCLUDED.imagekit_file_path,
       imagekit_size_bytes=EXCLUDED.imagekit_size_bytes,
       imagekit_uploaded_at=CASE WHEN EXCLUDED.imagekit_status = 'uploaded' THEN NOW() ELSE NULL END`,
    [runId, runNumber, status, artifact, backupFile, runUrl, startedAt, completedAt, artifactVerified, artifactId, artifactSizeBytes, artifactExpiresAt, imagekitStatus, imagekitFileId, imagekitFilePath, imagekitSizeBytes]
  );
  res.status(202).json({ ok: true, recorded: true });
}));

module.exports = router;
