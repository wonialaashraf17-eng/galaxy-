// Read-only infrastructure analytics for Galaxy Control Center.
const express = require("express");
const fs = require("fs");
const path = require("path");
const core = require("./core");
const router = express.Router();
const { db } = core;
const imagekitSchemaReady = core.ready.then(() => db.query(
  fs.readFileSync(path.join(__dirname, "../database/migrations/005_galaxy_imagekit_backup_monitoring.sql"), "utf8")
));

router.get("/infrastructure/overview", core.requirePermission("monitoring.read"), core.asyncRoute(async (_req, res) => {
  await imagekitSchemaReady;
  const [health, storage, backup] = await Promise.all([
    db.query(`SELECT date_trunc('hour', checked_at) AS bucket,
      ROUND(AVG(latency_ms))::int AS avg_latency_ms,
      MAX(latency_ms)::int AS max_latency_ms,
      ROUND(AVG(pool_total))::int AS avg_pool_total,
      MAX(pool_waiting)::int AS max_pool_waiting,
      COUNT(*)::int AS samples
      FROM galaxy_database_health_samples
      WHERE checked_at >= NOW() - INTERVAL '7 days'
      GROUP BY 1 ORDER BY 1`),
    db.query(`SELECT n.nspname AS schema_name, c.relname AS table_name,
      pg_total_relation_size(c.oid)::bigint AS bytes
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','m') AND n.nspname NOT IN ('pg_catalog','information_schema')
      ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 20`),
    db.query("SELECT to_regclass('public.galaxy_backup_runs') AS table_name").then(async check => {
      if (!check.rows[0]?.table_name) return { rows: [], available: false };
      const result = await db.query(`SELECT workflow_run_id, run_number, status, artifact_name, backup_file, run_url,
        started_at, completed_at, reported_at, artifact_verified, artifact_id, artifact_size_bytes, artifact_verified_at, artifact_expires_at,
        imagekit_status, imagekit_file_id, imagekit_file_path, imagekit_size_bytes, imagekit_uploaded_at
        FROM galaxy_backup_runs ORDER BY COALESCE(completed_at, reported_at) DESC LIMIT 30`);
      return { ...result, available: true };
    })
  ]);
  const totalBytes = storage.rows.reduce((sum, row) => sum + Number(row.bytes || 0), 0);
  res.set("Cache-Control", "no-store");
  res.json({
    database: {
      history: health.rows,
      tableSizes: storage.rows.map(row => ({ schema: row.schema_name, table: row.table_name, bytes: Number(row.bytes) })),
      totalRelationBytes: totalBytes,
      sampledAt: new Date().toISOString()
    },
    backups: {
      events: backup.rows,
      connected: backup.available === true,
      source: "galaxy_backup_runs",
      note: backup.available === true
        ? "Run history is reported by the encrypted backup workflow. Artifact existence, size and expiration are checked against GitHub Actions metadata; restore validity still requires a restore test."
        : "Apply server/database/migrations/002_galaxy_backup_runs.sql, then configure BACKUP_STATUS_WEBHOOK_SECRET in Render and GitHub Actions."
    },
    media: {
      provider: process.env.GALAXY_MEDIA_PROVIDER || "cloudinary",
      cloudinaryConfigured: Boolean(process.env.CLOUDINARY_CLOUD_NAME),
      imagekitConfigured: Boolean(process.env.IMAGEKIT_PUBLIC_KEY && process.env.IMAGEKIT_PRIVATE_KEY && process.env.IMAGEKIT_URL_ENDPOINT),
      r2Configured: Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET_NAME),
      migration: { status: "not_started", verified: 0, pending: null },
      note: "Media counts and migration progress are unavailable until a media inventory job records verified object mappings."
    }
  });
}));

module.exports = router;
