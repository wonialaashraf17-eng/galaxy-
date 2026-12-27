// Shared profile privacy rules, used by profile, video and bookmark routes
// so a hidden video or list stays hidden everywhere it can be reached.
const fs = require("fs");
const path = require("path");
const pool = require("./database/db");

const LEVELS = ["everyone", "followers", "only_me"];
const DEFAULTS = Object.freeze({ videos: "everyone", connections: "everyone", viewers: "only_me" });
const FIELDS = Object.keys(DEFAULTS);

const ready = (async () => {
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, "database/profile_privacy.sql"), "utf8"));
  } catch (error) {
    console.error("Profile privacy table setup failed:", error.message);
  }
  // Every route that lists videos waits on this, so the moderation columns
  // exist before the first feed, search or profile query runs.
  await require("./platform-controls").ready;
})();

const waitReady = async (_req, _res, next) => { await ready; next(); };

/**
 * SQL boolean: may the viewer (a query parameter such as "$1", may be NULL
 * when signed out) see `field` of the user whose id is in `ownerColumn`?
 */
function canSeeSql(field, ownerColumn, viewerParam) {
  if (!FIELDS.includes(field)) throw new Error(`Unknown privacy field: ${field}`);
  const level = `COALESCE((SELECT pp.${field} FROM profile_privacy pp WHERE pp.user_id = ${ownerColumn}), '${DEFAULTS[field]}')`;
  return `(
    ${ownerColumn} = ${viewerParam}
    OR ${level} = 'everyone'
    OR (${level} = 'followers' AND EXISTS (
      SELECT 1 FROM user_follows pf WHERE pf.follower_id = ${viewerParam} AND pf.following_id = ${ownerColumn}
    ))
  )`;
}

async function getSettings(userId) {
  const result = await pool.query("SELECT videos, connections, viewers FROM profile_privacy WHERE user_id = $1", [userId]);
  return { ...DEFAULTS, ...(result.rows[0] || {}) };
}

async function saveSettings(userId, patch) {
  const current = await getSettings(userId);
  const next = { ...current };
  for (const field of FIELDS) {
    if (patch[field] === undefined) continue;
    if (!LEVELS.includes(patch[field])) throw Object.assign(new Error(`Choose who can see your ${field}.`), { status: 400 });
    next[field] = patch[field];
  }
  await pool.query(
    `INSERT INTO profile_privacy (user_id, videos, connections, viewers) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET videos = $2, connections = $3, viewers = $4, updated_at = NOW()`,
    [userId, next.videos, next.connections, next.viewers]
  );
  return next;
}

/** What the viewer may see on the owner's profile. */
async function access(ownerId, viewerId) {
  const settings = await getSettings(ownerId);
  const own = String(ownerId) === String(viewerId);
  let follows = false;
  if (!own && viewerId && Object.values(settings).includes("followers")) {
    const r = await pool.query("SELECT 1 FROM user_follows WHERE follower_id = $1 AND following_id = $2", [viewerId, ownerId]);
    follows = r.rowCount > 0;
  }
  const allowed = (level) => own || level === "everyone" || (level === "followers" && follows);
  return {
    settings,
    videos: allowed(settings.videos),
    connections: allowed(settings.connections),
    viewers: allowed(settings.viewers)
  };
}

const lockedMessage = (level, what) => level === "followers"
  ? `Only followers can see ${what}. Follow to see them.`
  : `This account keeps ${what} private.`;

module.exports = { LEVELS, DEFAULTS, FIELDS, ready, waitReady, canSeeSql, getSettings, saveSettings, access, lockedMessage };
