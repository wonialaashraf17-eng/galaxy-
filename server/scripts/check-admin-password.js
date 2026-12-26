
const crypto = require("crypto");
const { promisify } = require("util");
const db = require("../database/db");

const scrypt = promisify(crypto.scrypt);

async function verifyPassword(password, storedHash) {
  const parts = storedHash.split("$");

  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }

  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");

  const actual = await scrypt(password, salt, expected.length);

  return crypto.timingSafeEqual(actual, expected);
}

async function main() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;

  if (!email || !password) {
    throw new Error("Required environment variables are missing.");
  }

  const result = await db.query(
    `SELECT password_hash, is_active
     FROM admin_accounts
     WHERE LOWER(email) = LOWER($1)`,
    [email]
  );

  if (!result.rows.length) {
    console.log("ADMIN_ACCOUNT_NOT_FOUND");
    return;
  }

  const admin = result.rows[0];
  const matches = await verifyPassword(password, admin.password_hash);

  console.log("ACCOUNT_ACTIVE:", admin.is_active);
  console.log("PASSWORD_MATCH:", matches);
}

main()
  .catch(error => {
    console.error("Password check failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => db.end());
