#!/usr/bin/env bash
set -euo pipefail

DUMP_FILE="${1:-}"
if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
  echo "Usage: RESTORE_DATABASE_URL='postgresql://...' $0 <decrypted-backup.dump>" >&2
  exit 2
fi
if [[ -z "${RESTORE_DATABASE_URL:-}" ]]; then
  echo "RESTORE_DATABASE_URL must be set to the intended target database." >&2
  exit 2
fi
if ! command -v pg_restore >/dev/null 2>&1; then
  echo "pg_restore is required (install PostgreSQL client tools)." >&2
  exit 2
fi

TARGET="$(node -e 'const u=new URL(process.argv[1]); console.log(u.hostname + u.pathname)' "$RESTORE_DATABASE_URL")"
echo "WARNING: This will replace matching database objects and data in: $TARGET"
echo "Recommended: restore to a new, empty Neon branch first."
read -r -p 'Type RESTORE to continue: ' CONFIRM
if [[ "$CONFIRM" != "RESTORE" ]]; then
  echo "Restore cancelled."
  exit 1
fi

pg_restore --exit-on-error --single-transaction --clean --if-exists \
  --no-owner --no-acl --dbname="$RESTORE_DATABASE_URL" "$DUMP_FILE"
echo "Restore completed. Verify the target database and application before switching traffic."
