
const crypto = require("crypto");
const { promisify } = require("util");
const db = require("../database/db");

const scrypt = promisify(crypto.scrypt);

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derivedKey = await scrypt(password, salt, 64);

  return `scrypt$${salt.toString("hex")}$${derivedKey.toString("hex")}`;
}

async function createAdmin() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const displayName = process.env.ADMIN_DISPLAY_NAME?.trim() || "Galaxy Super Admin";
  const password = process.env.ADMIN_PASSWORD;

  if (!email || !password) {
    throw new Error(
      "Set the ADMIN_EMAIL and ADMIN_PASSWORD repository secrets first."
    );
  }

  if (password.length < 14 || password.length > 256) {
    throw new Error("Administrator password must be 14–256 characters.");
  }

  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const roleResult = await client.query(
      "SELECT id FROM admin_roles WHERE name = 'super_admin'"
    );

    if (!roleResult.rows.length) {
      throw new Error("The super_admin role does not exist.");
    }

    const passwordHash = await hashPassword(password);

    const existing = await client.query(
      "SELECT id FROM admin_accounts WHERE LOWER(email) = $1",
      [email]
    );

    let adminId;

    if (existing.rows.length) {
      // Re-running the workflow resets the password, re-activates the
      // account and makes sure it still has the Super Admin role.
      adminId = existing.rows[0].id;
      await client.query(
        `UPDATE admin_accounts
         SET password_hash = $2, display_name = $3, is_active = TRUE, updated_at = NOW()
         WHERE id = $1`,
        [adminId, passwordHash, displayName]
      );
      await client.query(
        `UPDATE admin_sessions SET revoked_at = NOW()
         WHERE admin_id = $1 AND revoked_at IS NULL`,
        [adminId]
      );
    } else {
      const accountResult = await client.query(
        `INSERT INTO admin_accounts
          (email, display_name, password_hash)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [email, displayName, passwordHash]
      );
      adminId = accountResult.rows[0].id;
    }

    await client.query(
      `INSERT INTO admin_account_roles (admin_id, role_id)
       SELECT $1, $2
       WHERE NOT EXISTS (
         SELECT 1 FROM admin_account_roles WHERE admin_id = $1 AND role_id = $2
       )`,
      [adminId, roleResult.rows[0].id]
    );

    await client.query("COMMIT");

    console.log(existing.rows.length
      ? "Super Admin password reset and access restored."
      : "Super Admin account created successfully.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

createAdmin()
  .catch(error => {
    console.error("Admin setup failed:", error.message);
    process.exitCode = 1;
  });

