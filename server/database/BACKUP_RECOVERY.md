# Galaxy database backup and recovery

Galaxy uses PostgreSQL (Neon). This repository workflow creates a daily PostgreSQL custom-format dump, verifies that PostgreSQL can read its catalog, encrypts it with [age](https://age-encryption.org/), and stores only the encrypted file as a private GitHub Actions artifact for 30 days.

## One-time setup

1. Install age on a trusted computer.
2. Generate a key pair: `age-keygen -o galaxy-backup-identity.txt`.
3. Keep `galaxy-backup-identity.txt` offline in a secure password manager or encrypted vault. **Never commit or upload this private identity.**
4. Copy the public `age1...` recipient shown by `age-keygen`.
5. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `DATABASE_URL`: the Neon PostgreSQL connection string (use the **direct/unpooled** Neon connection string (pg_dump should connect directly rather than through a transaction pooler)).
   - `BACKUP_AGE_RECIPIENT`: the age public recipient beginning with `age1`.
6. Open **Actions → Galaxy encrypted database backup → Run workflow** once to test the setup. The workflow then runs daily at 02:17 UTC.
7. Confirm the run succeeds and that its artifact contains a `.dump.age` file. Artifacts are encrypted before upload and expire after 30 days.

The workflow needs GitHub Actions enabled for the repository. GitHub stores the encrypted artifact; the database connection string and encryption recipient are supplied as repository secrets.

## Restore procedure

A restore replaces data in the target database. Prefer restoring into a **new, empty Neon database/branch first** and validating the app before considering production recovery.

1. Download the desired `galaxy-database-backup-<run-id>` artifact from the successful workflow run.
2. On a trusted computer with PostgreSQL client tools and age installed, decrypt it:
   ```sh
   age --decrypt --identity galaxy-backup-identity.txt \
     --output galaxy.dump galaxy-<timestamp>.dump.age
   ```
3. Inspect the dump before restoring:
   ```sh
   pg_restore --list galaxy.dump
   ```
4. Set `RESTORE_DATABASE_URL` to the **intended target database** and run the restore script:
   ```sh
   RESTORE_DATABASE_URL='postgresql://...' bash server/scripts/restore-database.sh galaxy.dump
   ```
5. The script prints the target host/database and requires you to type `RESTORE` before it runs. It uses a single transaction and can replace objects in the target database. Do not point it at production unless you have deliberately approved that recovery.

## Important limits

- This backs up PostgreSQL data and schema only. Uploaded media stored with Cloudinary or another object-storage provider is not included; protect that media separately.
- This is a GitHub-hosted backup copy, not a substitute for Neon point-in-time recovery (PITR). Keep Neon PITR/backup retention enabled on the database plan and confirm its retention window in the Neon console.
- GitHub Actions artifacts have a 30-day retention window here. For longer retention, add a separate encrypted object-storage destination.
- The workflow intentionally fails if secrets are missing, the dump is empty, or PostgreSQL cannot inspect the dump.
- Backups contain private user content and personal data. Access to this repository's Actions artifacts and the private age identity must be tightly restricted.
- Run a test restore into a disposable Neon branch periodically. A successful dump alone does not prove recovery.
