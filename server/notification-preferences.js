const fs = require("fs");
const path = require("path");
const pool = require("./database/db");

// Ensure notification preferences exist before any preference-aware route runs.
// The SQL is idempotent and preserves existing user settings.
const ready = (async () => {
  try {
    const schema = fs.readFileSync(
      path.join(__dirname, "database/notification_preferences.sql"),
      "utf8"
    );
    await pool.query(schema);
  } catch (error) {
    console.error("Notification preferences schema setup failed:", error.message);
    throw error;
  }
})();

module.exports = { ready };
