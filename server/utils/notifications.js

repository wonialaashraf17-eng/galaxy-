const pool = require("../database/db");

async function createNotification(
  userId,
  actorId,
  type,
  data = {}
) {
  await pool.query(
    `
    INSERT INTO notifications (
      user_id,
      actor_id,
      type,
      data
    )
    VALUES ($1, $2, $3, $4)
    `,
    [
      userId,
      actorId,
      type,
      JSON.stringify(data)
    ]
  );
}

module.exports = {
  createNotification
};
