const { Pool } = require("pg");

const rawConnectionString = (process.env.DATABASE_URL || "").trim();
const connectionString = rawConnectionString
  .replace(/^psql\s+/i, "")
  .trim()
  .replace(/^(['"])(.*)\1$/, "$2")
  .trim();
try {
  const parsed = new URL(connectionString);

  console.log("Galaxy database diagnostic:", {
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    databaseConfigured: Boolean(parsed.pathname),
    sslConfigured: parsed.searchParams.get("sslmode")
  });
} catch {
  console.error("Galaxy database URL parsing failed.");
}

if (!connectionString) {
  throw new Error("DATABASE_URL is not configured.");
}

try {
  const parsed = new URL(connectionString);
  if (!parsed.hostname || (parsed.hostname !== "localhost" && !parsed.hostname.includes("."))) {
    console.warn(
      `DATABASE_URL hostname "${parsed.hostname || "(empty)"}" does not look like a full database host. Check DATABASE_URL for typos or unescaped special characters (@, #, /, ?) in the password.`
    );
  }
} catch {
  console.error(
    "DATABASE_URL is not a valid URL. Expected format: postgresql://user:password@host/dbname?sslmode=require"
  );
}

const pool = new Pool({
  connectionString,
  ssl: {
    rejectUnauthorized: false
  }
});

pool.on("error", (error) => {
  console.error("Unexpected database error:", error);
});

module.exports = pool;
