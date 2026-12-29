// Galaxy Discover: business profiles people find by category and distance,
// contact buttons, reviews, paid boosts (Stripe) and the owner's stats.
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const Stripe = require("stripe");
const pool = require("./database/db");
const privacy = require("./privacy");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CATEGORIES = [
  { id: "food", label: "Food & drink" },
  { id: "cafe", label: "Cafés" },
  { id: "fashion", label: "Fashion" },
  { id: "beauty", label: "Beauty" },
  { id: "health", label: "Health" },
  { id: "fitness", label: "Fitness" },
  { id: "shopping", label: "Shopping" },
  { id: "electronics", label: "Electronics" },
  { id: "home", label: "Home & garden" },
  { id: "auto", label: "Auto" },
  { id: "education", label: "Education" },
  { id: "travel", label: "Travel & stays" },
  { id: "events", label: "Events" },
  { id: "services", label: "Services" },
  { id: "other", label: "Other" }
];
const CATEGORY_IDS = CATEGORIES.map((c) => c.id);
const CONTACT_EVENTS = ["profile", "call", "whatsapp", "website", "message", "directions"];

// Boost plans. Override with BOOST_PLANS='{"7d":{"days":7,"amount":1000}}' (amounts in cents).
const DEFAULT_PLANS = { "3d": { days: 3, amount: 500 }, "7d": { days: 7, amount: 1000 }, "30d": { days: 30, amount: 3000 } };
function boostPlans() {
  let plans = DEFAULT_PLANS;
  try { if (process.env.BOOST_PLANS) plans = JSON.parse(process.env.BOOST_PLANS); } catch (_e) { console.error("BOOST_PLANS is not valid JSON; using defaults."); }
  const out = {};
  for (const [id, p] of Object.entries(plans)) {
    const days = Number(p.days); const amount = Number(p.amount);
    if (/^[a-z0-9]{1,10}$/i.test(id) && days >= 1 && days <= 90 && Number.isInteger(amount) && amount >= 50) out[id] = { days, amount };
  }
  return Object.keys(out).length ? out : DEFAULT_PLANS;
}
const boostCurrency = () => String(process.env.BOOST_CURRENCY || "usd").toLowerCase().slice(0, 3);

const ready = (async () => {
  try {
    await privacy.ready;
    await pool.query(fs.readFileSync(path.join(__dirname, "database/business_discover.sql"), "utf8"));
  } catch (error) {
    console.error("Business Discover table setup failed:", error.message);
  }
})();
router.use(async (_req, _res, next) => { await ready; next(); });

// ---------- Auth ----------
const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");
async function findUser(req) {
  const token = (req.headers.cookie || "").split(";").map((p) => p.trim())
    .find((p) => p.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
  if (!token) return null;
  const result = await pool.query(
    `SELECT u.id, u.username, u.display_name, u.email
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}
async function optionalUser(req, _res, next) {
  try { req.user = await findUser(req); } catch (_e) { req.user = null; }
  next();
}
async function requireUser(req, res, next) {
  try {
    req.user = await findUser(req);
    if (!req.user) return res.status(401).json({ error: "Please log in first." });
    next();
  } catch (error) {
    console.error("Business authentication failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}

// ---------- Validation ----------
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
function phone(value, label) {
  const v = text(value, 30);
  if (!v) return null;
  if (!/^\+?[0-9 ()-]{6,29}$/.test(v) || v.replace(/\D/g, "").length < 6) throw bad(`Enter a valid ${label}, including the country code.`);
  return v;
}
function website(value) {
  let v = text(value, 300);
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
  try {
    const url = new URL(v);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) throw new Error();
    return url.toString();
  } catch (_e) { throw bad("Enter a valid website address."); }
}
function coordinate(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw bad("That location is not valid.");
  return Math.round(n * 1e5) / 1e5;
}

function cleanBusiness(body) {
  const name = text(body.name, 80);
  if (name.length < 2) throw bad("Add your business name.");
  if (!CATEGORY_IDS.includes(body.category)) throw bad("Choose a category.");
  const latitude = coordinate(body.latitude, -90, 90);
  const longitude = coordinate(body.longitude, -180, 180);
  if ((latitude === null) !== (longitude === null)) throw bad("That location is not valid.");
  const business = {
    name,
    category: body.category,
    description: String(body.description ?? "").trim().slice(0, 600),
    phone: phone(body.phone, "phone number"),
    whatsapp: phone(body.whatsapp, "WhatsApp number"),
    website: website(body.website),
    address: text(body.address, 200),
    city: text(body.city, 80),
    country: text(body.country, 80),
    latitude, longitude,
    hours: text(body.hours, 200),
    is_listed: body.is_listed !== false
  };
  if (!business.phone && !business.whatsapp && !business.website) throw bad("Add at least one way to contact you: phone, WhatsApp or website.");
  return business;
}

function sendError(res, error, fallback) {
  if (error.status) return res.status(error.status).json({ error: error.message });
  console.error(`${fallback}:`, error.message);
  return res.status(500).json({ error: `${fallback}.` });
}

// ---------- Shared SQL ----------
const ACTIVE_BOOST = `(SELECT bb.id FROM business_boosts bb WHERE bb.business_id = b.user_id AND bb.status = 'active'
  AND bb.starts_at <= NOW() AND bb.ends_at > NOW() ORDER BY bb.ends_at DESC LIMIT 1)`;

function distanceSql(latParam, lngParam) {
  return `CASE WHEN b.latitude IS NULL THEN NULL ELSE 6371 * 2 * ASIN(LEAST(1, SQRT(
    POWER(SIN(RADIANS(b.latitude - ${latParam}) / 2), 2)
    + COS(RADIANS(${latParam})) * COS(RADIANS(b.latitude)) * POWER(SIN(RADIANS(b.longitude - ${lngParam}) / 2), 2)
  ))) END`;
}

const BUSINESS_COLUMNS = `b.user_id AS id, b.name, b.category, b.description, b.phone, b.whatsapp, b.website,
  b.address, b.city, b.country, b.latitude, b.longitude, b.hours, b.is_listed, b.created_at, b.updated_at,
  b.is_verified, b.status,
  u.username, u.display_name, u.avatar_url,
  COALESCE((SELECT ROUND(AVG(r.rating)::numeric, 1) FROM business_reviews r WHERE r.business_id = b.user_id), 0)::float AS rating,
  (SELECT COUNT(*) FROM business_reviews r WHERE r.business_id = b.user_id)::int AS review_count`;

const SAVED_SQL = (viewer) => `COALESCE(EXISTS (SELECT 1 FROM business_saves s WHERE s.business_id = b.user_id AND s.user_id = ${viewer}), FALSE)`;

async function recordEvent(businessId, viewerId, type, dedupeMinutes) {
  const result = await pool.query(
    `INSERT INTO business_events (business_id, viewer_id, boost_id, event_type)
     SELECT $1::uuid, $2::uuid, (SELECT bb.id FROM business_boosts bb WHERE bb.business_id = $1::uuid AND bb.status = 'active'
                     AND bb.starts_at <= NOW() AND bb.ends_at > NOW() ORDER BY bb.ends_at DESC LIMIT 1), $3::varchar
     WHERE ($2::uuid IS NULL OR $2::uuid <> $1::uuid)
       AND ($2::uuid IS NULL OR NOT EXISTS (
         SELECT 1 FROM business_events e WHERE e.business_id = $1::uuid AND e.viewer_id = $2::uuid AND e.event_type = $3::varchar
           AND e.created_at > NOW() - ($4::int * INTERVAL '1 minute')))
     RETURNING id`,
    [businessId, viewerId || null, type, dedupeMinutes]
  );
  return result.rowCount > 0;
}

// ---------- Public ----------
router.get("/categories", (_req, res) => res.json({ categories: CATEGORIES }));

router.get("/boost-plans", (_req, res) => {
  const plans = boostPlans();
  res.json({
    configured: Boolean(stripe && process.env.PUBLIC_APP_URL),
    currency: boostCurrency(),
    plans: Object.entries(plans).map(([id, p]) => ({ id, days: p.days, amount: p.amount }))
  });
});

router.get("/discover", optionalUser, async (req, res) => {
  try {
    const lat = req.query.lat !== undefined ? coordinate(req.query.lat, -90, 90) : null;
    const lng = req.query.lng !== undefined ? coordinate(req.query.lng, -180, 180) : null;
    const near = lat !== null && lng !== null;
    const radius = Math.min(Math.max(Number(req.query.radius_km) || 0, 0), 20000);
    const category = CATEGORY_IDS.includes(req.query.category) ? req.query.category : null;
    const q = text(req.query.q, 60).replace(/[\\%_]/g, "\\$&");
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 50);
    const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 5000);

    const params = [req.user?.id || null];
    const add = (v) => { params.push(v); return `$${params.length}`; };
    const where = ["b.is_listed = TRUE", "b.status = 'active'", "u.is_active = TRUE"];
    if (category) where.push(`b.category = ${add(category)}`);
    if (q) { const p = add(`%${q}%`); where.push(`(b.name ILIKE ${p} OR b.description ILIKE ${p} OR b.city ILIKE ${p} OR u.username ILIKE ${p})`); }
    let distance = "NULL::float";
    if (near) {
      distance = distanceSql(`${add(lat)}::float`, `${add(lng)}::float`);
      if (radius > 0) where.push(`b.latitude IS NOT NULL AND ${distance} <= ${add(radius)}`);
    }
    const order = near
      ? "distance_km ASC NULLS LAST, rating DESC"
      : "rating DESC, review_count DESC, b.updated_at DESC";
    const visible = `v.moderation_status = 'active' AND ${privacy.canSeeSql("videos", "v.user_id", "$1::uuid")}`;

    const base = `SELECT ${BUSINESS_COLUMNS}, ${distance} AS distance_km, ${ACTIVE_BOOST} AS boost_id,
                         COALESCE(b.user_id = $1::uuid, FALSE) AS is_own,
                         ${SAVED_SQL("$1::uuid")} AS is_saved
                  FROM business_profiles b JOIN users u ON u.id = b.user_id
                  WHERE ${where.join(" AND ")}`;
    const [list, promoted] = await Promise.all([
      pool.query(`${base} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, params),
      offset ? { rows: [] } : pool.query(
        `SELECT x.*, v.id AS video_id, v.video_url, v.caption AS video_caption
         FROM (${base} AND ${ACTIVE_BOOST} IS NOT NULL) x
         LEFT JOIN business_boosts bb ON bb.id = x.boost_id
         LEFT JOIN videos v ON v.id = bb.video_id AND ${visible}
         ORDER BY ${near ? "(x.distance_km IS NULL), x.distance_km ASC," : ""} random()
         LIMIT 10`, params)
    ]);

    // Count each promoted card shown as an impression for its boost stats.
    const viewer = req.user?.id || null;
    await Promise.all(promoted.rows.map((b) => recordEvent(b.id, viewer, "impression", 30).catch(() => {})));

    res.json({
      near, radius_km: radius || null,
      promoted: promoted.rows.map((b) => ({ ...b, is_promoted: true })),
      businesses: list.rows.map((b) => ({ ...b, is_promoted: Boolean(b.boost_id) })),
      has_more: list.rows.length === limit
    });
  } catch (error) { sendError(res, error, "Could not load Discover"); }
});

async function loadBusiness(username, viewerId) {
  const result = await pool.query(
    `SELECT ${BUSINESS_COLUMNS}, ${ACTIVE_BOOST} AS boost_id, ${SAVED_SQL("$2::uuid")} AS is_saved,
            (SELECT row_to_json(mr) FROM (SELECT r.rating, r.content, r.updated_at FROM business_reviews r
              WHERE r.business_id = b.user_id AND r.reviewer_id = $2) mr) AS my_review
     FROM business_profiles b JOIN users u ON u.id = b.user_id
     WHERE LOWER(u.username) = LOWER($1) AND u.is_active = TRUE`,
    [username, viewerId || null]
  );
  return result.rows[0] || null;
}

router.get("/u/:username", optionalUser, async (req, res) => {
  try {
    const business = await loadBusiness(req.params.username, req.user?.id);
    const own = Boolean(business && req.user && String(req.user.id) === String(business.id));
    if (!business || ((!business.is_listed || business.status !== "active") && !own)) return res.status(404).json({ error: "This business is not on Discover." });
    if (!own && req.query.track !== "0") {
      const recorded = await recordEvent(business.id, req.user?.id, "view", 30).catch((e) => { console.error("Record business view failed:", e.message); return false; });
      if (recorded && req.user?.id) {
        const { notifyUser } = require("./utils/activity-notifications");
        const viewerName = req.user?.display_name || req.user?.username || "Someone";
        await notifyUser({ userId: business.id, actorId: req.user?.id || null, type: "business_view", title: "Your business was viewed", body: viewerName + " viewed " + business.name + ".", url: "/?open=discover&business=" + encodeURIComponent(business.username || req.params.username), tag: "galaxy-business-view-" + (req.user?.id || "guest") });
      }
    }
    res.json({ business: { ...business, is_own: own, is_promoted: Boolean(business.boost_id) } });
  } catch (error) { sendError(res, error, "Could not load this business"); }
});

router.post("/u/:username/events", optionalUser, async (req, res) => {
  try {
    const type = String(req.body?.type || "");
    if (!CONTACT_EVENTS.includes(type)) return res.status(400).json({ error: "Unknown action." });
    const result = await pool.query(
      "SELECT b.user_id FROM business_profiles b JOIN users u ON u.id = b.user_id WHERE LOWER(u.username) = LOWER($1) AND b.is_listed AND b.status = 'active'",
      [req.params.username]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "This business is not on Discover." });
    const businessOwnerId = result.rows[0].user_id;
    const recorded = await recordEvent(businessOwnerId, req.user?.id, type, 1);
    if (recorded && req.user?.id && (type === "call" || type === "whatsapp")) {
      const { notifyUser } = require("./utils/activity-notifications");
      const actorName = req.user?.display_name || req.user?.username || "Someone";
      const businessName = await pool.query("SELECT name FROM business_profiles WHERE user_id = $1", [businessOwnerId]);
      const name = businessName.rows[0]?.name || "your business";
      const isCall = type === "call";
      await notifyUser({
        userId: businessOwnerId, actorId: req.user?.id || null,
        type: isCall ? "business_call" : "business_whatsapp",
        title: isCall ? "Someone tried to call your business" : "Someone opened WhatsApp for your business",
        body: actorName + (isCall ? " tapped the call button for " : " tapped the WhatsApp button for ") + name + ".",
        url: "/?open=discover&business=" + encodeURIComponent(req.params.username),
        tag: "galaxy-business-" + type + "-" + (req.user?.id || "guest")
      });
    }
    res.status(204).end();
  } catch (error) { sendError(res, error, "Could not record that action"); }
});

// ---------- Reviews ----------
async function businessIdFor(username) {
  const r = await pool.query(
    "SELECT b.user_id, b.is_listed, b.status FROM business_profiles b JOIN users u ON u.id = b.user_id WHERE LOWER(u.username) = LOWER($1) AND u.is_active",
    [username]
  );
  return r.rows[0] || null;
}

router.get("/u/:username/reviews", async (req, res) => {
  try {
    const b = await businessIdFor(req.params.username);
    if (!b) return res.status(404).json({ error: "This business is not on Discover." });
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 50);
    const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 5000);
    const [reviews, summary] = await Promise.all([
      pool.query(
        `SELECT r.id, r.rating, r.content, r.created_at, r.updated_at, u.username, u.display_name, u.avatar_url
         FROM business_reviews r JOIN users u ON u.id = r.reviewer_id
         WHERE r.business_id = $1 AND u.is_active ORDER BY r.updated_at DESC LIMIT ${limit} OFFSET ${offset}`,
        [b.user_id]
      ),
      pool.query("SELECT rating, COUNT(*)::int AS n FROM business_reviews WHERE business_id = $1 GROUP BY rating", [b.user_id])
    ]);
    const breakdown = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const row of summary.rows) breakdown[row.rating] = row.n;
    const total = Object.values(breakdown).reduce((a, n) => a + n, 0);
    const avg = total ? Object.entries(breakdown).reduce((a, [k, n]) => a + Number(k) * n, 0) / total : 0;
    res.json({
      rating: Math.round(avg * 10) / 10, review_count: total, breakdown,
      reviews: reviews.rows, has_more: reviews.rows.length === limit
    });
  } catch (error) { sendError(res, error, "Could not load reviews"); }
});

router.post("/u/:username/reviews", requireUser, async (req, res) => {
  try {
    const b = await businessIdFor(req.params.username);
    if (!b || !b.is_listed || b.status !== "active") return res.status(404).json({ error: "This business is not on Discover." });
    if (String(b.user_id) === String(req.user.id)) return res.status(400).json({ error: "You can't review your own business." });
    const rating = Number(req.body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: "Choose 1 to 5 stars." });
    const content = String(req.body?.content ?? "").trim().slice(0, 600);
    const prior = await pool.query(
      "SELECT id FROM business_reviews WHERE business_id = $1 AND reviewer_id = $2",
      [b.user_id, req.user.id]
    );
    const result = await pool.query(
      `INSERT INTO business_reviews (business_id, reviewer_id, rating, content) VALUES ($1, $2, $3, $4)
       ON CONFLICT (business_id, reviewer_id) DO UPDATE SET rating = $3, content = $4, updated_at = NOW()
       RETURNING id, rating, content, created_at, updated_at`,
      [b.user_id, req.user.id, rating, content]
    );
    if (!prior.rowCount && content) {
      const { notifyUser } = require("./utils/activity-notifications");
      const actorName = req.user.display_name || req.user.username || "Someone";
      await notifyUser({
        userId: b.user_id, actorId: req.user.id, type: "business_comment",
        title: "New comment on your business",
        body: actorName + " left a comment on " + (b.name || "your business") + ".",
        url: "/?open=discover&business=" + encodeURIComponent(req.params.username),
        tag: "galaxy-business-comment-" + req.user.id,
        preference: "comments_enabled"
      });
    }
    res.status(201).json({ review: result.rows[0] });
  } catch (error) { sendError(res, error, "Could not save your review"); }
});

router.delete("/u/:username/reviews", requireUser, async (req, res) => {
  try {
    const b = await businessIdFor(req.params.username);
    if (!b) return res.status(404).json({ error: "This business is not on Discover." });
    await pool.query("DELETE FROM business_reviews WHERE business_id = $1 AND reviewer_id = $2", [b.user_id, req.user.id]);
    res.status(204).end();
  } catch (error) { sendError(res, error, "Could not delete your review"); }
});

// ---------- Saved businesses ----------
router.get("/saved", requireUser, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 5000);
    const params = [req.user.id];
    let distance = "NULL::float";
    const lat = req.query.lat !== undefined ? coordinate(req.query.lat, -90, 90) : null;
    const lng = req.query.lng !== undefined ? coordinate(req.query.lng, -180, 180) : null;
    if (lat !== null && lng !== null) { params.push(lat, lng); distance = distanceSql("$2::float", "$3::float"); }
    // Listings that were hidden or removed drop out; they come back if the owner lists them again.
    const result = await pool.query(
      `SELECT ${BUSINESS_COLUMNS}, ${distance} AS distance_km, ${ACTIVE_BOOST} AS boost_id,
              TRUE AS is_saved, FALSE AS is_own, s.created_at AS saved_at
       FROM business_saves s
       JOIN business_profiles b ON b.user_id = s.business_id
       JOIN users u ON u.id = b.user_id
       WHERE s.user_id = $1 AND b.is_listed = TRUE AND b.status = 'active' AND u.is_active = TRUE
       ORDER BY s.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    res.json({
      businesses: result.rows.map((b) => ({ ...b, is_promoted: Boolean(b.boost_id) })),
      has_more: result.rows.length === limit
    });
  } catch (error) { sendError(res, error, "Could not load your saved businesses"); }
});

router.get("/saved/count", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT COUNT(*)::int AS n FROM business_saves s JOIN business_profiles b ON b.user_id = s.business_id
       JOIN users u ON u.id = b.user_id WHERE s.user_id = $1 AND b.is_listed AND b.status = 'active' AND u.is_active`,
      [req.user.id]
    );
    res.json({ count: r.rows[0].n });
  } catch (error) { sendError(res, error, "Could not count your saved businesses"); }
});

router.put("/u/:username/save", requireUser, async (req, res) => {
  try {
    const b = await businessIdFor(req.params.username);
    if (!b || !b.is_listed || b.status !== "active") return res.status(404).json({ error: "This business is not on Discover." });
    if (String(b.user_id) === String(req.user.id)) return res.status(400).json({ error: "You can't save your own business." });
    await pool.query(
      "INSERT INTO business_saves (user_id, business_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [req.user.id, b.user_id]
    );
    res.json({ saved: true });
  } catch (error) { sendError(res, error, "Could not save this business"); }
});

router.delete("/u/:username/save", requireUser, async (req, res) => {
  try {
    const b = await businessIdFor(req.params.username);
    if (b) await pool.query("DELETE FROM business_saves WHERE user_id = $1 AND business_id = $2", [req.user.id, b.user_id]);
    res.json({ saved: false });
  } catch (error) { sendError(res, error, "Could not remove this business"); }
});

// ---------- Owner ----------
router.get("/me", requireUser, async (req, res) => {
  try {
    const business = await loadBusiness(req.user.username, req.user.id);
    res.json({ business: business ? { ...business, is_own: true, is_promoted: Boolean(business.boost_id) } : null, categories: CATEGORIES });
  } catch (error) { sendError(res, error, "Could not load your business"); }
});

router.put("/me", requireUser, async (req, res) => {
  try {
    const b = cleanBusiness(req.body || {});
    const current = await pool.query("SELECT status FROM business_profiles WHERE user_id = $1", [req.user.id]);
    if (current.rows[0]?.status === "suspended") return res.status(403).json({ error: "Your business is suspended, so it can't be edited. Contact Galaxy support." });
    await pool.query(
      `INSERT INTO business_profiles (user_id, name, category, description, phone, whatsapp, website, address, city, country, latitude, longitude, hours, is_listed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (user_id) DO UPDATE SET name = $2, category = $3, description = $4, phone = $5, whatsapp = $6, website = $7,
         address = $8, city = $9, country = $10, latitude = $11, longitude = $12, hours = $13, is_listed = $14, updated_at = NOW()`,
      [req.user.id, b.name, b.category, b.description, b.phone, b.whatsapp, b.website, b.address, b.city, b.country, b.latitude, b.longitude, b.hours, b.is_listed]
    );
    const business = await loadBusiness(req.user.username, req.user.id);
    res.json({ business: { ...business, is_own: true, is_promoted: Boolean(business.boost_id) } });
  } catch (error) { sendError(res, error, "Could not save your business"); }
});

router.delete("/me", requireUser, async (req, res) => {
  try {
    await pool.query("DELETE FROM business_profiles WHERE user_id = $1", [req.user.id]);
    res.status(204).end();
  } catch (error) { sendError(res, error, "Could not remove your business"); }
});

router.get("/me/stats", requireUser, async (req, res) => {
  try {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const exists = await pool.query("SELECT 1 FROM business_profiles WHERE user_id = $1", [req.user.id]);
    if (!exists.rowCount) return res.status(404).json({ error: "List your business first." });
    const [totals, daily, boosts, rating, saves] = await Promise.all([
      pool.query(
        `SELECT event_type, COUNT(*)::int AS n FROM business_events
         WHERE business_id = $1 AND created_at > NOW() - ($2::int * INTERVAL '1 day') GROUP BY event_type`,
        [req.user.id, days]
      ),
      pool.query(
        `SELECT TO_CHAR(d, 'YYYY-MM-DD') AS day,
                COUNT(e.id) FILTER (WHERE e.event_type = 'view')::int AS views,
                COUNT(e.id) FILTER (WHERE e.event_type IN ('call','whatsapp','website','message','directions'))::int AS contacts
         FROM generate_series(date_trunc('day', NOW()) - (($2::int - 1) * INTERVAL '1 day'), date_trunc('day', NOW()), INTERVAL '1 day') d
         LEFT JOIN business_events e ON e.business_id = $1 AND date_trunc('day', e.created_at) = d
         GROUP BY d ORDER BY d`,
        [req.user.id, days]
      ),
      pool.query(
        `SELECT bb.id, bb.plan, bb.days, bb.amount_cents, bb.currency, bb.status, bb.starts_at, bb.ends_at, bb.created_at,
                bb.video_id, v.video_url, v.caption AS video_caption,
                (bb.status = 'active' AND bb.starts_at <= NOW() AND bb.ends_at > NOW()) AS is_running,
                COUNT(e.id) FILTER (WHERE e.event_type = 'impression')::int AS impressions,
                COUNT(e.id) FILTER (WHERE e.event_type = 'view')::int AS views,
                COUNT(e.id) FILTER (WHERE e.event_type = 'profile')::int AS profile_taps,
                COUNT(e.id) FILTER (WHERE e.event_type IN ('call','whatsapp','website','message','directions'))::int AS contacts
         FROM business_boosts bb
         LEFT JOIN videos v ON v.id = bb.video_id AND v.moderation_status <> 'removed'
         LEFT JOIN business_events e ON e.boost_id = bb.id
         WHERE bb.business_id = $1 AND (bb.status <> 'pending' OR bb.created_at > NOW() - INTERVAL '1 hour')
         GROUP BY bb.id, v.id ORDER BY bb.created_at DESC LIMIT 20`,
        [req.user.id]
      ),
      pool.query("SELECT COALESCE(ROUND(AVG(rating)::numeric, 1), 0)::float AS rating, COUNT(*)::int AS review_count FROM business_reviews WHERE business_id = $1", [req.user.id]),
      pool.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE created_at > NOW() - ($2::int * INTERVAL '1 day'))::int AS recent
         FROM business_saves WHERE business_id = $1`,
        [req.user.id, days]
      )
    ]);
    const t = Object.fromEntries(totals.rows.map((r) => [r.event_type, r.n]));
    res.json({
      days,
      totals: {
        impressions: t.impression || 0, views: t.view || 0, profile_taps: t.profile || 0,
        calls: t.call || 0, whatsapp: t.whatsapp || 0, website: t.website || 0, messages: t.message || 0, directions: t.directions || 0,
        contacts: (t.call || 0) + (t.whatsapp || 0) + (t.website || 0) + (t.message || 0) + (t.directions || 0)
      },
      daily: daily.rows,
      boosts: boosts.rows,
      saves: saves.rows[0].total, new_saves: saves.rows[0].recent,
      ...rating.rows[0]
    });
  } catch (error) { sendError(res, error, "Could not load your stats"); }
});

router.post("/me/boosts", requireUser, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: "Payments are not configured yet." });
    if (!process.env.PUBLIC_APP_URL) return res.status(503).json({ error: "Payment return URLs are not configured." });
    const appUrl = new URL(process.env.PUBLIC_APP_URL);
    const origin = req.get("origin");
    if (origin && origin !== appUrl.origin) return res.status(403).json({ error: "Request origin is not allowed." });

    const plans = boostPlans();
    const planId = String(req.body?.plan || "");
    const plan = plans[planId];
    if (!plan) return res.status(400).json({ error: "Choose a boost length." });
    const owner = await pool.query("SELECT name, is_listed, status FROM business_profiles WHERE user_id = $1", [req.user.id]);
    if (!owner.rows[0]) return res.status(400).json({ error: "List your business before boosting it." });
    if (owner.rows[0].status !== "active") return res.status(403).json({ error: "Your business is restricted or suspended, so it can't be boosted right now." });
    if (!owner.rows[0].is_listed) return res.status(400).json({ error: "Turn on your Discover listing before boosting it." });

    let videoId = null;
    if (req.body?.video_id) {
      if (!UUID_RE.test(String(req.body.video_id))) return res.status(400).json({ error: "Choose one of your videos." });
      const v = await pool.query("SELECT id FROM videos WHERE id = $1 AND user_id = $2", [req.body.video_id, req.user.id]);
      if (!v.rowCount) return res.status(400).json({ error: "Choose one of your videos." });
      videoId = v.rows[0].id;
    }

    const currency = boostCurrency();
    const boost = await pool.query(
      `INSERT INTO business_boosts (business_id, video_id, plan, days, amount_cents, currency) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [req.user.id, videoId, planId, plan.days, plan.amount, currency]
    );
    const boostId = boost.rows[0].id;
    const successUrl = new URL("/", appUrl); successUrl.searchParams.set("boost", "success");
    const cancelUrl = new URL("/", appUrl); cancelUrl.searchParams.set("boost", "cancelled");
    const metadata = { galaxy_checkout_kind: "business_boost", galaxy_user_id: req.user.id, galaxy_boost_id: boostId };

    let session;
    try {
      session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: {
          currency,
          unit_amount: plan.amount,
          product_data: { name: `Galaxy Discover boost: ${plan.days} days`, description: `Promote ${owner.rows[0].name} at the top of Discover.` }
        }
      }],
      customer_email: req.user.email,
      client_reference_id: req.user.id,
      metadata,
      payment_intent_data: { metadata },
      success_url: successUrl.toString(),
      cancel_url: cancelUrl.toString()
      }, { idempotencyKey: `business_boost_${boostId}` });
    } catch (error) {
      await pool.query("DELETE FROM business_boosts WHERE id = $1 AND status = 'pending'", [boostId]).catch(() => {});
      throw error;
    }

    await pool.query("UPDATE business_boosts SET checkout_session_id = $1 WHERE id = $2", [session.id, boostId]);
    res.status(201).json({ checkout_url: session.url });
  } catch (error) { sendError(res, error, "Could not start the boost checkout"); }
});

/**
 * Called from the verified Stripe webhook (inside its transaction) for
 * Checkout sessions created above. A paid boost starts now, or right after
 * the business's current boost ends so paid days are never lost.
 */
async function applyBoostCheckout(client, session, status) {
  if (session?.metadata?.galaxy_checkout_kind !== "business_boost") return false;
  await ready;
  if (status === "active") {
    if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") return true;
    await client.query(
      `UPDATE business_boosts bb SET status = 'active',
         starts_at = s.start, ends_at = s.start + (bb.days * INTERVAL '1 day')
       FROM (SELECT b2.id, GREATEST(NOW(), COALESCE((
               SELECT MAX(o.ends_at) FROM business_boosts o
               WHERE o.business_id = b2.business_id AND o.status = 'active' AND o.ends_at > NOW()), NOW())) AS start
             FROM business_boosts b2 WHERE b2.checkout_session_id = $1) s
       WHERE bb.id = s.id AND bb.status = 'pending'`,
      [session.id]
    );
  } else if (status === "payment_failed" || status === "expired") {
    await client.query(
      "UPDATE business_boosts SET status = $1 WHERE checkout_session_id = $2 AND status = 'pending'",
      [status === "expired" ? "cancelled" : "payment_failed", session.id]
    );
  }
  return true;
}

module.exports = { router, applyBoostCheckout, CATEGORIES, ready, requireUser, findUser };
