const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { v2: cloudinary } = require("cloudinary");
const { Readable } = require("stream");
const controls = require("./platform-controls");
const crypto = require("crypto");
const pool = require("./database/db");
const router = express.Router();

// Ensure the media and Stories tables exist before any social-feed request runs.
const socialMediaSchemaReady = (async () => {
  // social_media_stories.sql has a foreign key to social_posts, so create
  // the base social-feed tables first. Both scripts are idempotent.
  await pool.query(
    fs.readFileSync(path.join(__dirname, "database/social_feed.sql"), "utf8")
  );
  await pool.query(
    fs.readFileSync(path.join(__dirname, "database/social_media_stories.sql"), "utf8")
  );
})().catch((error) => {
  console.error("Galaxy social media schema setup failed:", {
    code: error.code || "UNKNOWN",
    message: error.message
  });
  throw error;
});
router.use(async (_req, res, next) => {
  try {
    await socialMediaSchemaReady;
    next();
  } catch {
    res.status(503).json({ error: "Galaxy Stories are temporarily unavailable. Please try again shortly." });
  }
});

cloudinary.config({cloud_name:process.env.CLOUDINARY_CLOUD_NAME,api_key:process.env.CLOUDINARY_API_KEY,api_secret:process.env.CLOUDINARY_API_SECRET,secure:true});
const mediaUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:100*1024*1024,files:5},fileFilter:(_r,f,cb)=>/^(image\/(jpeg|png|webp|gif|avif)|video\/(mp4|webm|quicktime))$/.test(f.mimetype)?cb(null,true):cb(new Error("Unsupported media type."))});
function parseMedia(req,res,next){mediaUpload.array("media",5)(req,res,e=>e?res.status(400).json({error:e.code==="LIMIT_FILE_SIZE"?"File too large.":e.message}):next());}
function uploadCloud(file){const type=file.mimetype.startsWith("video/")?"video":"image";return new Promise((resolve,reject)=>{const stream=cloudinary.uploader.upload_stream({resource_type:type,folder:"galaxy/social/"+(type==="video"?"videos":"images")},(e,r)=>e?reject(e):resolve({url:r.secure_url,type}));Readable.from(file.buffer).pipe(stream);});}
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
    const mode = ["following", "saved"].includes(req.query.mode) ? req.query.mode : "for-you";
    const r = await pool.query(`
      SELECT p.id,p.body,p.created_at,u.id AS user_id,u.username,u.display_name,u.avatar_url,
        (SELECT COUNT(*)::int FROM social_post_likes l WHERE l.post_id=p.id) AS like_count,
        (SELECT COUNT(*)::int FROM social_post_comments c WHERE c.post_id=p.id) AS comment_count,
        (SELECT COUNT(*)::int FROM social_post_reposts x WHERE x.post_id=p.id) AS repost_count,
        EXISTS(SELECT 1 FROM social_post_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked_by_me,
        EXISTS(SELECT 1 FROM social_post_reposts x WHERE x.post_id=p.id AND x.user_id=$1) AS reposted_by_me,\n        EXISTS(SELECT 1 FROM social_post_bookmarks b WHERE b.post_id=p.id AND b.user_id=$1) AS saved_by_me,
        COALESCE((SELECT json_agg(json_build_object('url',m.media_url,'type',m.media_type) ORDER BY m.position) FROM social_post_media m WHERE m.post_id=p.id),'[]'::json) AS media
      FROM social_posts p JOIN users u ON u.id=p.user_id
      WHERE u.is_active=TRUE
        AND ($2 <> 'saved' OR EXISTS(SELECT 1 FROM social_post_bookmarks sb WHERE sb.post_id=p.id AND sb.user_id=$1))
        AND ($2 <> 'following' OR p.user_id=$1 OR EXISTS(
          SELECT 1 FROM user_follows f WHERE f.follower_id=$1 AND f.following_id=p.user_id))
        AND ($1::uuid IS NULL OR NOT EXISTS (
          SELECT 1 FROM user_blocks b
          WHERE (b.blocker_id=$1 AND b.blocked_id=p.user_id)
             OR (b.blocker_id=p.user_id AND b.blocked_id=$1)
        ))
      ORDER BY
        CASE WHEN $2='for-you' AND $1::uuid IS NOT NULL AND EXISTS(
          SELECT 1 FROM user_follows f WHERE f.follower_id=$1 AND f.following_id=p.user_id
        ) THEN 0 ELSE 1 END,
        p.created_at DESC
      LIMIT 40`,[me?.id || null,mode]);
    res.json({posts:r.rows,mode,signed_in:Boolean(me)});
  } catch(e) { console.error("Social feed load:",e.message); res.status(500).json({error:"Could not load the Galaxy feed."}); }
});
router.post("/",auth,async(req,res)=>{
  const body=String(req.body.body||"").trim();
  if(!body||body.length>2000)return res.status(400).json({error:"Write a post between 1 and 2,000 characters."});
  try{
    const r=await pool.query("INSERT INTO social_posts(user_id,body) VALUES($1,$2) RETURNING id,body,created_at",[req.user.id,body]);
    res.status(201).json({post:{...r.rows[0],user_id:req.user.id,username:req.user.username,display_name:req.user.display_name,avatar_url:req.user.avatar_url,like_count:0,comment_count:0,repost_count:0,liked_by_me:false,reposted_by_me:false,media:[]}});
  }catch(e){console.error("Social post create:",e.message);res.status(500).json({error:"Could not publish your post."});}
});
router.post("/media",auth,controls.requireUploadsOpen,controls.requireNotRestricted,parseMedia,async(req,res)=>{
 const body=String(req.body.body||"").trim(),files=req.files||[];
 if(body.length>2000)return res.status(400).json({error:"Post text is too long."});
 if(!body&&!files.length)return res.status(400).json({error:"Add text or media."});
 if(!files.length)return res.status(400).json({error:"Choose photos or a video."});
 const vids=files.filter(f=>f.mimetype.startsWith("video/"));
 if(vids.length&&(vids.length!==1||files.length!==1))return res.status(400).json({error:"Choose one video or up to five photos."});
 if(vids.length&&vids[0].size>50*1024*1024)return res.status(400).json({error:"Videos must be 50 MB or smaller."});
 if(files.some(f=>f.mimetype.startsWith("image/")&&f.size>12*1024*1024))return res.status(400).json({error:"Photos must be 12 MB or smaller."});
 try{const media=[];for(const f of files)media.push(await uploadCloud(f));const db=await pool.connect();let post;
  try{await db.query("BEGIN");post=await db.query("INSERT INTO social_posts(user_id,body) VALUES($1,$2) RETURNING id,body,created_at",[req.user.id,body]);for(let i=0;i<media.length;i++)await db.query("INSERT INTO social_post_media(post_id,media_url,media_type,position) VALUES($1,$2,$3,$4)",[post.rows[0].id,media[i].url,media[i].type,i]);await db.query("COMMIT");}catch(e){await db.query("ROLLBACK");throw e;}finally{db.release();}
  res.status(201).json({post:{...post.rows[0],user_id:req.user.id,username:req.user.username,display_name:req.user.display_name,avatar_url:req.user.avatar_url,like_count:0,comment_count:0,repost_count:0,liked_by_me:false,reposted_by_me:false,media}});
 }catch(e){console.error("Social media upload:",e.message);res.status(500).json({error:"Could not publish your media post."});}
});
router.get("/stories",async(req,res)=>{try{const me=await viewer(req);if(!me){res.set("Cache-Control","no-store");return res.json({stories:[],signed_in:false});}const r=await pool.query("SELECT s.id,s.user_id,s.media_url,s.media_type,s.caption,s.created_at,s.expires_at,u.username,u.display_name,u.avatar_url,(s.user_id=$1) AS is_mine FROM social_stories s JOIN users u ON u.id=s.user_id WHERE s.expires_at>NOW() AND u.is_active=TRUE AND (s.user_id=$1 OR EXISTS(SELECT 1 FROM user_follows f WHERE f.follower_id=$1 AND f.following_id=s.user_id)) AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=s.user_id) OR (b.blocker_id=s.user_id AND b.blocked_id=$1)) ORDER BY (s.user_id=$1) DESC,s.created_at DESC LIMIT 80",[me.id]);res.set("Cache-Control","no-store");res.json({stories:r.rows,signed_in:true});}catch(e){console.error("Load Stories:",e.message);res.status(500).json({error:"Could not load Stories."});}});
router.post("/stories",auth,controls.requireUploadsOpen,controls.requireNotRestricted,parseMedia,async(req,res)=>{
 const files=req.files||[],caption=String(req.body.caption||"").trim();
 if(files.length!==1)return res.status(400).json({error:"Choose one photo or video."});
 if(caption.length>240)return res.status(400).json({error:"Story caption is too long."});
 if(files[0].mimetype.startsWith("image/")&&files[0].size>12*1024*1024)return res.status(400).json({error:"Story photos must be 12 MB or smaller."});
 if(files[0].mimetype.startsWith("video/")&&files[0].size>50*1024*1024)return res.status(400).json({error:"Story videos must be 50 MB or smaller."});
 try{const m=await uploadCloud(files[0]);const r=await pool.query("INSERT INTO social_stories(user_id,media_url,media_type,caption) VALUES($1,$2,$3,$4) RETURNING id,user_id,media_url,media_type,caption,created_at,expires_at",[req.user.id,m.url,m.type,caption]);res.status(201).json({story:{...r.rows[0],username:req.user.username,display_name:req.user.display_name,avatar_url:req.user.avatar_url,is_mine:true}});}catch(e){console.error("Story upload:",e.message);res.status(500).json({error:"Could not publish your Story."});}
});

router.post("/stories/:id/view",auth,async(req,res)=>{
 if(!valid(req.params.id))return res.status(400).json({error:"Invalid Story."});
 try{
  const story=await pool.query("SELECT user_id FROM social_stories WHERE id=$1 AND expires_at>NOW()",[req.params.id]);
  if(!story.rowCount)return res.status(404).json({error:"Story not found."});
  if(story.rows[0].user_id===req.user.id)return res.json({recorded:false});
  await pool.query("INSERT INTO social_story_views(story_id,viewer_id) VALUES($1,$2) ON CONFLICT(story_id,viewer_id) DO UPDATE SET viewed_at=NOW()",[req.params.id,req.user.id]);
  res.json({recorded:true});
 }catch(e){console.error("Story view:",e.message);res.status(500).json({error:"Could not record Story view."});}
});
router.get("/stories/:id/activity",auth,async(req,res)=>{
 if(!valid(req.params.id))return res.status(400).json({error:"Invalid Story."});
 try{
  const own=await pool.query("SELECT id FROM social_stories WHERE id=$1 AND user_id=$2",[req.params.id,req.user.id]);
  if(!own.rowCount)return res.status(404).json({error:"Story not found."});
  const [views,reactions,replies]=await Promise.all([
   pool.query("SELECT u.id,u.username,u.display_name,u.avatar_url,v.viewed_at FROM social_story_views v JOIN users u ON u.id=v.viewer_id WHERE v.story_id=$1 ORDER BY v.viewed_at DESC LIMIT 200",[req.params.id]),
   pool.query("SELECT r.reaction,COUNT(*)::int AS count FROM social_story_reactions r WHERE r.story_id=$1 GROUP BY r.reaction",[req.params.id]),
   pool.query("SELECT u.username,u.display_name,r.body,r.created_at FROM social_story_replies r JOIN users u ON u.id=r.sender_id WHERE r.story_id=$1 AND r.owner_id=$2 ORDER BY r.created_at DESC LIMIT 100",[req.params.id,req.user.id])
  ]);
  res.json({viewers:views.rows,reactions:reactions.rows,replies:replies.rows});
 }catch(e){console.error("Story activity:",e.message);res.status(500).json({error:"Could not load Story activity."});}
});
router.post("/stories/:id/reaction",auth,async(req,res)=>{
 if(!valid(req.params.id))return res.status(400).json({error:"Invalid Story."});
 const reaction=String(req.body.reaction||"");
 if(!["❤️","😂","😮","🔥","😢"].includes(reaction))return res.status(400).json({error:"Choose a supported reaction."});
 try{
  const story=await pool.query("SELECT user_id FROM social_stories WHERE id=$1 AND expires_at>NOW()",[req.params.id]);
  if(!story.rowCount)return res.status(404).json({error:"Story not found."});
  const ownerId=story.rows[0].user_id;
  if(ownerId===req.user.id)return res.status(400).json({error:"You cannot react to your own Story."});
  const r=await pool.query("INSERT INTO social_story_reactions(story_id,user_id,reaction) VALUES($1,$2,$3) ON CONFLICT(story_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction,created_at=NOW() RETURNING reaction",[req.params.id,req.user.id,reaction]);
  const {notifyUser}=require("./utils/activity-notifications");
  void notifyUser({userId:ownerId,actorId:req.user.id,type:"story_reaction",title:"New Story reaction",body:(req.user.display_name||req.user.username)+" reacted "+reaction+" to your Story.",url:"/stories",tag:"story-reaction-"+req.params.id,preference:"comments_enabled"});
  res.json({reaction:r.rows[0].reaction});
 }catch(e){console.error("Story reaction:",e.message);res.status(500).json({error:"Could not save your reaction."});}
});
router.delete("/stories/:id/reaction",auth,async(req,res)=>{
 if(!valid(req.params.id))return res.status(400).json({error:"Invalid Story."});
 try{await pool.query("DELETE FROM social_story_reactions WHERE story_id=$1 AND user_id=$2",[req.params.id,req.user.id]);res.json({removed:true});}
 catch(e){res.status(500).json({error:"Could not remove your reaction."});}
});
router.post("/stories/:id/replies",auth,async(req,res)=>{
 if(!valid(req.params.id))return res.status(400).json({error:"Invalid Story."});
 const body=String(req.body.body||"").trim();
 if(!body||body.length>1000)return res.status(400).json({error:"Reply must be between 1 and 1,000 characters."});
 try{
  const story=await pool.query("SELECT user_id FROM social_stories WHERE id=$1 AND expires_at>NOW()",[req.params.id]);
  if(!story.rowCount)return res.status(404).json({error:"Story not found."});
  const ownerId=story.rows[0].user_id;
  if(ownerId===req.user.id)return res.status(400).json({error:"You cannot reply to your own Story."});
  const r=await pool.query("INSERT INTO social_story_replies(story_id,sender_id,owner_id,body) VALUES($1,$2,$3,$4) RETURNING id,body,created_at",[req.params.id,req.user.id,ownerId,body]);
  const {notifyUser}=require("./utils/activity-notifications");
  void notifyUser({userId:ownerId,actorId:req.user.id,type:"story_reply",title:"New reply to your Story",body:(req.user.display_name||req.user.username)+" replied to your Story: "+body.slice(0,160),url:"/chats",tag:"story-reply-"+r.rows[0].id,preference:"comments_enabled"});
  res.status(201).json({reply:r.rows[0]});
 }catch(e){console.error("Story reply:",e.message);res.status(500).json({error:"Could not send your reply."});}
});
router.delete("/stories/:id",auth,async(req,res)=>{if(!valid(req.params.id))return res.status(400).json({error:"Invalid Story."});try{const r=await pool.query("DELETE FROM social_stories WHERE id=$1 AND user_id=$2 RETURNING id",[req.params.id,req.user.id]);if(!r.rowCount)return res.status(404).json({error:"Story not found."});res.json({deleted:true});}catch(e){res.status(500).json({error:"Could not delete Story."});}});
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
router.post("/:id/save",auth,async(req,res)=>{
  if(!valid(req.params.id))return res.status(400).json({error:"Invalid post."});
  try{
    const exists=await pool.query("SELECT id FROM social_posts WHERE id=$1",[req.params.id]);
    if(!exists.rowCount)return res.status(404).json({error:"Post not found."});
    const del=await pool.query("DELETE FROM social_post_bookmarks WHERE post_id=$1 AND user_id=$2 RETURNING post_id",[req.params.id,req.user.id]);
    const saved=!del.rowCount;
    if(saved)await pool.query("INSERT INTO social_post_bookmarks(post_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[req.params.id,req.user.id]);
    res.json({saved});
  }catch(e){console.error("Social bookmark:",e.message);res.status(500).json({error:"Could not update your saved posts."});}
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
