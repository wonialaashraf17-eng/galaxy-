// Platform Settings: validated, versioned and audited configuration.
const express = require("express");
const core = require("./core");
const controls = require("../platform-controls");

const { db } = core;
const router = express.Router();

router.get("/settings", core.requirePermission("settings.read"), core.asyncRoute(async (_req, res) => {
  const stored = await db.query(
    `SELECT s.key, s.value, s.version, s.updated_at, a.display_name AS updated_by
     FROM platform_settings s LEFT JOIN admin_accounts a ON a.id = s.updated_by`
  );
  const byKey = Object.fromEntries(stored.rows.map((r) => [r.key, r]));
  const settings = Object.entries(controls.SETTINGS).map(([key, def]) => ({
    key, ...def,
    value: byKey[key] ? byKey[key].value : def.default,
    version: byKey[key]?.version || 0,
    updatedAt: byKey[key]?.updated_at || null,
    updatedBy: byKey[key]?.updated_by || null
  }));
  return res.json({ settings });
}));

router.get("/settings/history", core.requirePermission("settings.read"), core.asyncRoute(async (req, res) => {
  const params = [];
  let where = "";
  if (req.query.key && controls.SETTINGS[req.query.key]) { params.push(req.query.key); where = "WHERE h.key = $1"; }
  const result = await db.query(
    `SELECT h.key, h.old_value, h.new_value, h.version, h.reason, h.changed_at, a.display_name AS changed_by
     FROM platform_settings_history h LEFT JOIN admin_accounts a ON a.id = h.changed_by
     ${where} ORDER BY h.changed_at DESC LIMIT 100`, params
  );
  return res.json({ history: result.rows });
}));

router.patch("/settings/:key", core.requireAllowedOrigin, core.requirePermission("settings.update"), core.asyncRoute(async (req, res) => {
  const name = req.params.key;
  const def = controls.SETTINGS[name];
  if (!def) return res.status(404).json({ error: "Unknown setting." });
  const { value, error } = controls.validateSetting(name, req.body?.value);
  if (error) return res.status(400).json({ error });
  const { reason, error: reasonError } = core.readReason(req.body, { required: Boolean(def.sensitive) });
  if (reasonError) return res.status(400).json({ error: reasonError });
  const expectedVersion = req.body?.version;

  const client = await db.connect();
  let saved;
  let previous;
  try {
    await client.query("BEGIN");
    const current = await client.query("SELECT value, version FROM platform_settings WHERE key = $1 FOR UPDATE", [name]);
    previous = current.rows[0] ? current.rows[0].value : def.default;
    const version = current.rows[0]?.version || 0;
    // Stops two administrators silently overwriting each other's change.
    if (expectedVersion !== undefined && Number(expectedVersion) !== version) {
      throw core.fail(409, "Someone else changed this setting a moment ago. Reload to see the latest value.");
    }
    if (JSON.stringify(previous) === JSON.stringify(value)) {
      await client.query("ROLLBACK");
      client.release();
      return res.json({ unchanged: true });
    }
    const result = await client.query(
      `INSERT INTO platform_settings (key, value, version, updated_by, updated_at) VALUES ($1, $2::jsonb, 1, $3, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = platform_settings.version + 1,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()
       RETURNING version`,
      [name, JSON.stringify(value), req.admin.id]
    );
    saved = result.rows[0].version;
    await client.query(
      `INSERT INTO platform_settings_history (key, old_value, new_value, version, reason, changed_by)
       VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6)`,
      [name, JSON.stringify(previous), JSON.stringify(value), saved, reason || null, req.admin.id]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    throw err;
  }
  client.release();
  await core.audit(req, { action: "setting.updated", targetType: "setting", targetId: name, reason: reason || null, details: { from: previous, to: value, version: saved } });
  return res.json({ key: name, value, version: saved });
}));

module.exports = router;
