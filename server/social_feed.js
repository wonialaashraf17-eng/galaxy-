const express = require("express");
const crypto = require("crypto");
const pool = require("./database/db");
const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function tokenFrom(req) {
  for (const item of (req.headers.cookie || "").split(";")) {
    const i = item.indexOf("=");
    if (i >= 0 && item.slice(0, i).trim() === "galaxy_session") return item.slice(i + 1).trim();
  }
  return null;
}
async function viewer(req) {
  const token = tokenFrom(req);
  if (!token) return null;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const r = await pool.query(
    "SELECT u.id,u.username,u.display_name,u.avatar_url FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND u.is_active=TRUE LIMIT 1",
    [hash]
  );
  return r.rows[0] || null;
}
async function auth(req,res,next) {
  try { req.user = await viewer(req); if (!req.user) return res.status(401).json({error:"Please log in to continue."}); next(); }
  catch(e) { console.error("Social feed auth:",e.message); res.status(500).json({error:"Could not verify your session."}); }
}
const valid = id => UUID.test(String(id || ""));
router.get("/", async (req,res) => {
  try {
    const me = await viewer(req);
    const mode = req.query.mode === "following" ? "following" : "global";
    const r = await pool.query(`
      SELECT p.id,p.body,p.created_at,u.id AS user_id,u.username,u.display_name,u.avatar_url,
        (SELECT COUNT(*)::int FROM social_post_likes l WHERE l.post_id=p.id) AS like_count,
        (SELECT COUNT(*)::int FROM social_post_comments c WHERE c.post_id=p.id) AS comment_count,
        (SELECT COUNT(*)::int FROM social_post_reposts x WHERE x.post_id=p.id) AS repost_count,
        EXISTS(SELECT 1 FROM social_post_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked_by_me,
        EXISTS(SELECT 1 FROM social_post_reposts x WHERE x.post_id=p.id AND x.user_id=$1) AS reposted_by_me
      FROM social_posts p JOIN users u ON u.id=p.user_id
      WHERE u.is_active=TRUE AND ($2='global' OR p.user_id=$1 OR EXISTS(
        SELECT 1 FROM user_follows f WHERE f.follower_id=$1 AND f.following_id=p.user_id))
      ORDER BY p.created_at DESC LIMIT 40`,[me?.id || null,mode]);
    res.json({posts:r.rows,mode,signed_in:Boolean(me)});
  } catch(e) { console.error("Social feed load:",e.message); res.status(500).json({error:"Could not load the Galaxy feed."}); }
});
router.post("/",auth,async(req,res)=>{
  const body=String(req.body.body||"").trim();
  if(!body||body.length>2000)return res.status(400).json({error:"Write a post between 1 and 2,000 characters."});
  try{
    const r=await pool.query("INSERT INTO social_posts(user_id,body) VALUES($1,$2) RETURNING id,body,created_at",[req.user.id,body]);
    res.status(201).json({post:{...r.rows[0],user_id:req.user.id,username:req.user.username,display_name:req.user.display_name,avatar_url:req.user.avatar_url,like_count:0,comment_count:0,repost_count:0,liked_by_me:false,reposted_by_me:false}});
  }catch(e){console.error("Social post create:",e.message);res.status(500).json({error:"Could not publish your post."});}
});
router.post("/:id/like",auth,async(req,res)=>{
  if(!valid(req.params.id))return res.status(400).json({error:"Invalid post."});
  try{
    const exists=await pool.query("SELECT id FROM social_posts WHERE id=$1",[req.params.id]);
    if(!exists.rowCount)return res.status(404).json({error:"Post not found."});
    const del=await pool.query("DELETE FROM social_post_likes WHERE post_id=$1 AND user_id=$2 RETURNING post_id",[req.params.id,req.user.id]);
    const liked=!del.rowCount;
    if(liked)await pool.query("INSERT INTO social_post_likes(post_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[req.params.id,req.user.id]);
    const count=await pool.query("SELECT COUNT(*)::int AS count FROM social_post_likes WHERE post_id=$1",[req.params.id]);
    res.json({liked,like_count:count.rows[0].count});
  }catch(e){console.error("Social like:",e.message);res.status(500).json({error:"Could not update your like."});}
});
router.get("/:id/comments",async(req,res)=>{
  if(!valid(req.params.id))return res.status(400).json({error:"Invalid post."});
  try{
    const r=await pool.query("SELECT c.id,c.body,c.created_at,u.username,u.display_name,u.avatar_url FROM social_post_comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=$1 ORDER BY c.created_at ASC LIMIT 100",[req.params.id]);
    res.json({comments:r.rows});
  }catch(e){res.status(500).json({error:"Could not load comments."});}
});
router.post("/:id/comments",auth,async(req,res)=>{
  if(!valid(req.params.id))return res.status(400).json({error:"Invalid post."});
  const body=String(req.body.body||"").trim();
  if(!body||body.length>1000)return res.status(400).json({error:"Comment must be between 1 and 1,000 characters."});
  try{
    const r=await pool.query("INSERT INTO social_post_comments(post_id,user_id,body) SELECT id,$2,$3 FROM social_posts WHERE id=$1 RETURNING id,body,created_at",[req.params.id,req.user.id,body]);
    if(!r.rowCount)return res.status(404).json({error:"Post not found."});
    res.status(201).json({comment:{...r.rows[0],username:req.user.username,display_name:req.user.display_name,avatar_url:req.user.avatar_url}});
  }catch(e){res.status(500).json({error:"Could not add your comment."});}
});
router.post("/:id/repost",auth,async(req,res)=>{
  if(!valid(req.params.id))return res.status(400).json({error:"Invalid post."});
  try{
    const exists=await pool.query("SELECT id FROM social_posts WHERE id=$1",[req.params.id]);
    if(!exists.rowCount)return res.status(404).json({error:"Post not found."});
    const del=await pool.query("DELETE FROM social_post_reposts WHERE post_id=$1 AND user_id=$2 RETURNING post_id",[req.params.id,req.user.id]);
    const reposted=!del.rowCount;
    if(reposted)await pool.query("INSERT INTO social_post_reposts(post_id,user_id) SELECT id,$2 FROM social_posts WHERE id=$1 ON CONFLICT DO NOTHING",[req.params.id,req.user.id]);
    const count=await pool.query("SELECT COUNT(*)::int AS count FROM social_post_reposts WHERE post_id=$1",[req.params.id]);
    res.json({reposted,repost_count:count.rows[0].count});
  }catch(e){res.status(500).json({error:"Could not update repost."});}
});
module.exports=router;
