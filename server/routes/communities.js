const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const pool = require("../database/db");

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const schemaReady = pool.query(fs.readFileSync(path.join(__dirname, "../database/communities.sql"), "utf8"));
function sessionToken(req) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i >= 0 && part.slice(0, i).trim() === "galaxy_session") return part.slice(i + 1).trim();
  }
  return null;
}
async function requireUser(req, res, next) {
  try {
    await schemaReady;
    const token = sessionToken(req);
    if (!token) return res.status(401).json({ error: "Please log in to continue." });
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const result = await pool.query(
      "SELECT u.id,u.username,u.display_name,u.avatar_url FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND u.is_active=TRUE LIMIT 1",
      [hash]
    );
    if (!result.rows[0]) return res.status(401).json({ error: "Your session has expired. Please log in again." });
    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("Communities request failed:", error.message);
    res.status(503).json({ error: "Communities are temporarily unavailable." });
  }
}
const validId = (id) => UUID.test(String(id || ""));
async function membership(communityId, userId) {
  const result = await pool.query(
    "SELECT role,status FROM community_members WHERE community_id=$1 AND user_id=$2",
    [communityId, userId]
  );
  return result.rows[0] || null;
}
async function requireMember(req, res, next) {
  try {
    const member = await membership(req.params.id, req.user.id);
    if (!member || member.status !== "active") return res.status(403).json({ error: "Join this community to continue." });
    req.membership = member;
    next();
  } catch (error) { next(error); }
}
const canModerate = (role) => ["owner", "admin", "moderator"].includes(role);

router.get("/", requireUser, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim().slice(0, 80);
    const result = await pool.query(
      `SELECT c.id,c.name,c.slug,c.description,c.cover_url,c.visibility,c.created_at,
        (SELECT COUNT(*)::int FROM community_members m WHERE m.community_id=c.id AND m.status='active') AS member_count,
        COALESCE(me.status,'none') AS my_status, me.role AS my_role
       FROM community_groups c
       LEFT JOIN community_members me ON me.community_id=c.id AND me.user_id=$1
       WHERE (c.visibility='public' OR me.status IN ('active','pending') OR c.owner_id=$1)
         AND ($2='' OR c.name ILIKE '%'||$2||'%' OR c.description ILIKE '%'||$2||'%')
       ORDER BY CASE WHEN me.status='active' THEN 0 ELSE 1 END,c.created_at DESC
       LIMIT 60`,
      [req.user.id, q]
    );
    res.json({ communities: result.rows });
  } catch (error) { console.error("Community list:", error.message); res.status(500).json({ error: "Could not load communities." }); }
});

router.post("/", requireUser, async (req, res) => {
  const name = String(req.body.name || "").trim();
  const description = String(req.body.description || "").trim();
  const visibility = req.body.visibility === "private" ? "private" : "public";
  const coverUrl = String(req.body.cover_url || "").trim();
  if (name.length < 3 || name.length > 60) return res.status(400).json({ error: "Community name must be 3–60 characters." });
  if (description.length > 500) return res.status(400).json({ error: "Description must be 500 characters or fewer." });
  if (coverUrl && (!/^https:\/\//i.test(coverUrl) || coverUrl.length > 1000)) return res.status(400).json({ error: "Cover image must be a valid HTTPS URL." });
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "community";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const created = await client.query(
      "INSERT INTO community_groups(owner_id,name,slug,description,cover_url,visibility) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
      [req.user.id, name, slug + "-" + crypto.randomBytes(3).toString("hex"), description, coverUrl || null, visibility]
    );
    await client.query(
      "INSERT INTO community_members(community_id,user_id,role,status) VALUES($1,$2,'owner','active')",
      [created.rows[0].id, req.user.id]
    );
    await client.query("COMMIT");
    res.status(201).json({ community: { ...created.rows[0], member_count: 1, my_status: "active", my_role: "owner" } });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Community create:", error.message);
    res.status(500).json({ error: "Could not create this community." });
  } finally { client.release(); }
});

router.get("/:id", requireUser, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid community." });
  try {
    const result = await pool.query(
      `SELECT c.id,c.owner_id,c.name,c.slug,c.description,c.cover_url,c.visibility,c.created_at,
        (SELECT COUNT(*)::int FROM community_members m WHERE m.community_id=c.id AND m.status='active') AS member_count,
        COALESCE(me.status,'none') AS my_status,me.role AS my_role
       FROM community_groups c LEFT JOIN community_members me ON me.community_id=c.id AND me.user_id=$2
       WHERE c.id=$1 LIMIT 1`, [req.params.id, req.user.id]
    );
    const community = result.rows[0];
    if (!community) return res.status(404).json({ error: "Community not found." });
    if (community.visibility === "private" && !["active","pending"].includes(community.my_status) && community.owner_id !== req.user.id)
      return res.status(403).json({ error: "This is a private community. Request to join to see its discussions." });
    const posts = community.visibility === "private" && community.my_status !== "active" && community.owner_id !== req.user.id
      ? { rows: [] }
      : await pool.query(
        `SELECT p.id,p.body,p.created_at,u.id AS user_id,u.username,u.display_name,u.avatar_url
         FROM community_posts p JOIN users u ON u.id=p.user_id
         WHERE p.community_id=$1 ORDER BY p.created_at DESC LIMIT 50`, [req.params.id]
      );
    res.json({ community, posts: posts.rows });
  } catch (error) { console.error("Community detail:", error.message); res.status(500).json({ error: "Could not open this community." }); }
});

router.post("/:id/join", requireUser, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid community." });
  try {
    const found = await pool.query("SELECT id,visibility,owner_id FROM community_groups WHERE id=$1", [req.params.id]);
    if (!found.rows[0]) return res.status(404).json({ error: "Community not found." });
    const c = found.rows[0];
    if (c.owner_id === req.user.id) return res.json({ status: "active", message: "You own this community." });
    const status = c.visibility === "private" ? "pending" : "active";
    await pool.query(
      `INSERT INTO community_members(community_id,user_id,role,status)
       VALUES($1,$2,'member',$3)
       ON CONFLICT(community_id,user_id) DO UPDATE SET status=CASE
         WHEN community_members.status='active' THEN 'active' ELSE EXCLUDED.status END`,
      [req.params.id, req.user.id, status]
    );
    const member = await membership(req.params.id, req.user.id);
    res.status(201).json({ status: member.status, message: member.status === "pending" ? "Your request has been sent to the community moderators." : "You joined the community." });
  } catch (error) { console.error("Community join:", error.message); res.status(500).json({ error: "Could not join this community." }); }
});

router.delete("/:id/join", requireUser, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid community." });
  try {
    const result = await pool.query("DELETE FROM community_members WHERE community_id=$1 AND user_id=$2 AND role<>'owner' RETURNING user_id", [req.params.id, req.user.id]);
    if (!result.rowCount) return res.status(400).json({ error: "The owner cannot leave their own community. Transfer ownership first." });
    res.json({ left: true });
  } catch (error) { res.status(500).json({ error: "Could not leave this community." }); }
});

router.post("/:id/posts", requireUser, requireMember, async (req, res) => {
  const body = String(req.body.body || "").trim();
  if (!body || body.length > 3000) return res.status(400).json({ error: "Write a post between 1 and 3,000 characters." });
  try {
    const result = await pool.query(
      "INSERT INTO community_posts(community_id,user_id,body) VALUES($1,$2,$3) RETURNING id,body,created_at",
      [req.params.id, req.user.id, body]
    );
    res.status(201).json({ post: { ...result.rows[0], user_id: req.user.id, username: req.user.username, display_name: req.user.display_name, avatar_url: req.user.avatar_url } });
  } catch (error) { console.error("Community post:", error.message); res.status(500).json({ error: "Could not publish your discussion." }); }
});

router.get("/:id/members", requireUser, requireMember, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id,u.username,u.display_name,u.avatar_url,m.role,m.status,m.created_at
       FROM community_members m JOIN users u ON u.id=m.user_id
       WHERE m.community_id=$1 AND m.status IN ('active','pending')
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END,m.created_at`,
      [req.params.id]
    );
    res.json({ members: result.rows });
  } catch (error) { res.status(500).json({ error: "Could not load members." }); }
});

router.patch("/:id/members/:userId", requireUser, requireMember, async (req, res) => {
  if (!validId(req.params.userId)) return res.status(400).json({ error: "Invalid member." });
  if (!canModerate(req.membership.role)) return res.status(403).json({ error: "Only community moderators can manage members." });
  const action = String(req.body.action || "");
  try {
    const target = await membership(req.params.id, req.params.userId);
    if (!target) return res.status(404).json({ error: "Member not found." });
    if (target.role === "owner") return res.status(400).json({ error: "The community owner cannot be changed here." });
    if (req.membership.role !== "owner" && target.role === "admin") return res.status(403).json({ error: "Only the owner can manage admins." });
    if (action === "approve") {
      await pool.query("UPDATE community_members SET status='active' WHERE community_id=$1 AND user_id=$2 AND status='pending'", [req.params.id, req.params.userId]);
    } else if (action === "remove" || action === "reject") {
      await pool.query("DELETE FROM community_members WHERE community_id=$1 AND user_id=$2", [req.params.id, req.params.userId]);
    } else if (action === "moderator" || action === "member" || action === "admin") {
      if (req.membership.role !== "owner") return res.status(403).json({ error: "Only the owner can change member roles." });
      await pool.query("UPDATE community_members SET role=$3 WHERE community_id=$1 AND user_id=$2 AND status='active'", [req.params.id, req.params.userId, action]);
    } else return res.status(400).json({ error: "Unsupported member action." });
    res.json({ updated: true });
  } catch (error) { console.error("Community member update:", error.message); res.status(500).json({ error: "Could not update this member." }); }
});

module.exports = router;
