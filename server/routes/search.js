const express = require("express");
const crypto = require("crypto");
const pool = require("../database/db");
const privacy = require("../privacy");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCookie(req, name) {
  for (const cookie of (req.headers.cookie || "").split(";")) {
    const separator = cookie.indexOf("=");
    if (separator >= 0 && cookie.slice(0, separator).trim() === name) {
      return cookie.slice(separator + 1).trim();
    }
  }
  return null;
}

async function findOptionalUser(req) {
  const token = getCookie(req, COOKIE_NAME);
  if (!token) return null;
  const result = await pool.query(
    `SELECT u.id
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE
     LIMIT 1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}

// Unified search across videos, hashtags, creators, and Discover businesses.
router.get("/", async (req, res) => {
  const rawQuery = String(req.query.q || "").trim();
  const type = String(req.query.type || "all").trim().toLowerCase();
  const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 12));

  if (!rawQuery || rawQuery.length < 2) {
    return res.json({ query: rawQuery, videos: [], creators: [], businesses: [], hashtags: [] });
  }

  const normalized = rawQuery.replace(/^[@#]/, "").slice(0, 100);
  const pattern = `%${normalized}%`;
  const tagQuery = normalized.toLowerCase();

  try {
    const user = await findOptionalUser(req);
    const viewerId = user?.id || null;
    await privacy.ready;

    const wantAll = type === "all";
    const [videosRes, creatorsRes, businessesRes, hashtagsRes] = await Promise.all([
      wantAll || type === "videos"
        ? pool.query(
            `SELECT v.id, v.caption, v.video_url, v.created_at,
                    u.id AS user_id, u.username, u.display_name, u.avatar_url,
                    COUNT(DISTINCT l.user_id)::int AS like_count,
                    COUNT(DISTINCT c.id)::int AS comment_count
             FROM videos v
             JOIN users u ON u.id = v.user_id
             LEFT JOIN video_likes l ON l.video_id = v.id
             LEFT JOIN video_comments c ON c.video_id = v.id
             WHERE u.is_active = TRUE
               AND v.moderation_status = 'active'
               AND ${privacy.canSeeSql("videos", "v.user_id", "$1::uuid")}
               AND (
                 v.caption ILIKE $2
                 OR u.username ILIKE $2
                 OR COALESCE(v.caption, '') ILIKE $3
               )
             GROUP BY v.id, u.id
             ORDER BY v.created_at DESC
             LIMIT $4`,
            [viewerId, pattern, `%#${tagQuery}%`, limit]
          )
        : Promise.resolve({ rows: [] }),

      wantAll || type === "creators"
        ? pool.query(
            `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_url
             FROM users u
             WHERE u.is_active = TRUE
               AND (u.username ILIKE $1 OR u.display_name ILIKE $1 OR u.bio ILIKE $1)
             ORDER BY CASE WHEN LOWER(u.username) = LOWER($2) THEN 0 ELSE 1 END, u.created_at DESC
             LIMIT $3`,
            [pattern, normalized, limit]
          )
        : Promise.resolve({ rows: [] }),

      wantAll || type === "businesses"
        ? pool.query(
            `SELECT b.user_id AS id, b.name, b.category, b.description, b.city, b.country
             FROM business_profiles b
             WHERE b.is_listed = TRUE AND b.status = 'active'
               AND (b.name ILIKE $1 OR b.category ILIKE $1 OR b.description ILIKE $1 OR b.city ILIKE $1)
             ORDER BY b.updated_at DESC
             LIMIT $2`,
            [pattern, limit]
          )
        : Promise.resolve({ rows: [] }),

      wantAll || type === "hashtags"
        ? pool.query(
            `SELECT LOWER(m[1]) AS tag, COUNT(DISTINCT video_id)::int AS count
             FROM (
               SELECT v.id AS video_id, regexp_matches(COALESCE(v.caption, ''), '#([[:alnum:]_]{2,40})', 'g') AS m
               FROM videos v
               JOIN users u ON u.id = v.user_id
               WHERE v.created_at > NOW() - INTERVAL '30 days'
                 AND v.moderation_status = 'active'
                 AND u.is_active = TRUE
                 AND ${privacy.canSeeSql("videos", "v.user_id", "$1::uuid")}
             ) tags
             WHERE LOWER(m[1]) ILIKE $2
             GROUP BY LOWER(m[1])
             ORDER BY count DESC, tag ASC
             LIMIT $3`,
            [viewerId, pattern, limit]
          )
        : Promise.resolve({ rows: [] })
    ]);

    return res.json({
      query: rawQuery,
      videos: videosRes.rows,
      creators: creatorsRes.rows,
      businesses: businessesRes.rows,
      hashtags: hashtagsRes.rows
    });
  } catch (error) {
    console.error("Search failed:", error.message);
    return res.status(500).json({ error: "Search failed." });
  }
});

// Trending hashtags parsed from recent video captions.
router.get("/trending-tags", async (req, res) => {
  const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 12));
  try {
    const user = await findOptionalUser(req);
    await privacy.ready;
    const result = await pool.query(
      `SELECT LOWER(m[1]) AS tag, COUNT(DISTINCT video_id)::int AS count
       FROM (
         SELECT v.id AS video_id, regexp_matches(COALESCE(v.caption, ''), '#([[:alnum:]_]{2,40})', 'g') AS m
         FROM videos v
         JOIN users u ON u.id = v.user_id
         WHERE v.created_at > NOW() - INTERVAL '30 days'
           AND v.moderation_status = 'active'
           AND u.is_active = TRUE
           AND ${privacy.canSeeSql("videos", "v.user_id", "$2::uuid")}
       ) tags
       GROUP BY LOWER(m[1])
       ORDER BY count DESC, tag ASC
       LIMIT $1`,
      [limit, user?.id || null]
    );
    return res.json({ tags: result.rows });
  } catch (error) {
    console.error("Trending tags failed:", error.message);
    return res.status(500).json({ error: "Could not load trending hashtags." });
  }
});

module.exports = router;
