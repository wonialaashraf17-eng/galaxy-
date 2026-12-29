const { Pool } = require("pg");

const rawConnectionString = (process.env.DATABASE_URL || "").trim();
const connectionString = rawConnectionString
  .replace(/^psql\s+/i, "")
  .trim()
  .replace(/^(['"])(.*)\1$/, "$2")
  .trim();

if (!connectionString) {
  throw new Error("DATABASE_URL is not configured.");
}

let parsedConnection;
try {
  parsedConnection = new URL(connectionString);
} catch {
  throw new Error("DATABASE_URL is not a valid PostgreSQL URL.");
}

if (!["postgres:", "postgresql:"].includes(parsedConnection.protocol)) {
  throw new Error("DATABASE_URL must use the postgres:// or postgresql:// protocol.");
}
if (!parsedConnection.hostname) {
  throw new Error("DATABASE_URL must include a database hostname.");
}

// TLS certificate verification stays enabled by default. The explicit opt-out
// exists only for operators who understand the security trade-off.
const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false";
const poolMax = Number.parseInt(process.env.DATABASE_POOL_MAX || "10", 10);
const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized },
  max: Number.isInteger(poolMax) && poolMax > 0 ? Math.min(poolMax, 50) : 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  application_name: "galaxy-api"
});

pool.on("error", (error) => {
  // Never log connection strings or credentials.
  console.error("Unexpected idle PostgreSQL client error:", {
    code: error.code || "UNKNOWN",
    message: "A pooled database connection failed."
  });
});

module.exports = pool;
