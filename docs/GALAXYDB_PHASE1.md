# GalaxyDB Phase 1

GalaxyDB is the application-owned database access and operations layer. Phase 1
continues to use the existing PostgreSQL database on Neon; it does not provision
a separate database server or move production data. This keeps the existing
Galaxy application online while the foundation is hardened and measured.

## Current architecture inspected

- Node.js / Express API on Render.
- PostgreSQL through the shared `pg` connection pool.
- Neon is the current PostgreSQL provider.
- Existing SQL schema is maintained in `server/database/*.sql`.
- Existing daily encrypted `pg_dump` workflow and restore script remain in place.

The repository does not provide Neon console access or production credentials.
The migration below must therefore be reviewed and applied by the database owner
in the Neon SQL Editor; no live production schema was changed by this pull request.

## Phase 1 changes

- Validate the database URL protocol and hostname at startup without logging
  credentials or the full connection string.
- Verify TLS certificates by default. An explicit
  `DATABASE_SSL_REJECT_UNAUTHORIZED=false` compatibility override exists, but
  disabling certificate verification is not recommended.
- Configure bounded connection pooling, connection timeout, idle timeout,
  TCP keepalive, and a stable PostgreSQL application name.
- Extend the existing readiness response with query latency and pool pressure.
- Record one health sample per running process per minute after the migration
  is applied. Samples contain operational metrics only, not user data.
- Automatically prune health samples older than 30 days.
- Preserve the existing backup workflow and restore script.

## Environment variables

Existing `DATABASE_URL` remains required. Optional settings:

- `DATABASE_POOL_MAX`: pool size from 1 to 50 (default 10).
- `DATABASE_SSL_REJECT_UNAUTHORIZED`: leave unset or set to `true` in
  production. Only set `false` temporarily when diagnosing a certificate issue.

## Apply the SQL migration

In Neon Console → SQL Editor, select the same production database used by
Render and run:

```sh
server/database/migrations/001_galaxydb_health_samples.sql
```

The file is plain SQL; paste its contents into the SQL Editor. It is additive
and safe to re-run. It creates only the health-sample table and index.

## Verify

1. Deploy the application after merging the pull request.
2. Open `/api/health/ready`. Existing fields remain:
   `ok`, `status`, `database`, and `uptimeSeconds`. New fields are
   `latencyMs` and `pool` (`total`, `idle`, `waiting`, `max`).
3. After a minute, confirm samples are appearing in
   `galaxy_database_health_samples`:

   ```sql
   SELECT checked_at, latency_ms, pool_total, pool_idle, pool_waiting
   FROM galaxy_database_health_samples
   ORDER BY checked_at DESC
   LIMIT 20;
   ```

4. Confirm the existing health smoke test passes:
   `npm run smoke:health`.

## Backup and recovery

The existing `.github/workflows/database-backup.yml` already creates daily
PostgreSQL custom-format dumps, verifies the dump catalog, encrypts with age,
and uploads only the encrypted artifact. Keep the Neon direct/unpooled
connection string in the GitHub Actions `DATABASE_URL` secret and keep the
age private identity offline. Follow `server/database/BACKUP_RECOVERY.md`
for restore instructions. Test restores against a new, empty Neon branch first;
never experiment on production.

This phase does not change backup credentials, the backup destination, existing
tables, or production traffic routing.
