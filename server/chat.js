const express = require("express");
const crypto = require("crypto");
const pool = require("./database/db");
const { sendPushNotification } = require("./push");
const { ONLINE_SQL, ready: presenceReady } = require("./presence");
const fs = require("fs");
const path = require("path");
const groupSchemaReady = Promise.all([
  pool.query(fs.readFileSync(path.join(__dirname, "database/chat_groups.sql"), "utf8")),
  pool.query(fs.readFileSync(path.join(__dirname, "database/fcm_devices.sql"), "utf8"))
]);

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;


function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCookie(req, name) {
  const cookies = (req.headers.cookie || "").split(";");

  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0) continue;

    if (cookie.slice(0, separator).trim() === name) {
      return cookie.slice(separator + 1).trim();
    }
  }

  return null;
}

async function requireUser(req, res, next) {
  try {
    await groupSchemaReady;
    const token = getCookie(req, COOKIE_NAME);

    if (!token) {
      return res.status(401).json({ error: "Please log in first." });
    }

    const result = await pool.query(
      `SELECT u.id, u.username, u.display_name
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.expires_at > NOW()
         AND u.is_active = TRUE
       LIMIT 1`,
      [hashToken(token)]
    );

    if (!result.rows[0]) {
      return res.status(401).json({ error: "Your session has expired." });
    }

    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("Chat authentication failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}

async function isMember(conversationId, userId) {
  const result = await pool.query(
    `SELECT 1
     FROM conversation_members
     WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId]
  );

  return result.rowCount > 0;
}

router.use(requireUser);

// Return only the public VAPID key. The private key remains server-side.
// Keeping the browser key sourced from this endpoint prevents stale,
// hard-coded keys from creating subscriptions the server cannot authorize.
router.get("/push-config", (_req, res) => {
  const publicKey = String(process.env.VAPID_PUBLIC_KEY || "").trim();
  if (!publicKey || !/^[A-Za-z0-9_-]+$/.test(publicKey)) {
    return res.status(503).json({ error: "Galaxy push notifications are not configured." });
  }
  res.set("Cache-Control", "no-store");
  return res.json({ publicKey });
});
// Save this user's browser push-notification subscription.
router.post("/push-subscription", async (req, res) => {
  const subscription = req.body;

  const endpoint = subscription?.endpoint;
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;

  if (
    typeof endpoint !== "string" ||
    typeof p256dh !== "string" ||
    typeof auth !== "string"
  ) {
    return res.status(400).json({
      error: "Invalid push subscription."
    });
  }

  try {
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint)
       DO UPDATE SET
         user_id = EXCLUDED.user_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth,
         updated_at = NOW()`,
      [req.user.id, endpoint, p256dh, auth]
    );

    return res.json({ ok: true });
  } catch (error) {
    console.error("Save push subscription failed:", error.message);
    return res.status(500).json({
      error: "Could not save push subscription."
    });
  }
});

// Temporary self-test endpoint: sends a real push to the signed-in user's saved devices.
router.post("/push-test", async (req, res) => {
  try {
    const result = await sendPushNotification(req.user.id, {
      title: "Galaxy test notification",
      body: "Your Galaxy notifications are working on this device.",
      url: "/",
      tag: "galaxy-push-test"
    });
    if (!result.total) {
      return res.status(409).json({ error: "No saved push subscription found. Enable notifications first." });
    }
    if (result.sent < 1) {
      return res.status(502).json({ error: "Galaxy could not deliver the test notification. Check the server logs for the delivery error.", delivery: result });
    }
    return res.json({ ok: true, delivery: result });
  } catch (error) {
    console.error("Galaxy push self-test failed:", error.message);
    return res.status(502).json({ error: "Could not send the test notification." });
  }
});

// Register or refresh this signed-in user's native Android FCM device token.
router.post("/fcm-token", async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  const platform = req.body?.platform === "android" ? "android" : "";
  if (!token || token.length > 4096 || !platform) {
    return res.status(400).json({ error: "A valid Android Firebase device token is required." });
  }
  try {
    await pool.query(
      `INSERT INTO fcm_devices (user_id, token, platform, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (token) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         platform = EXCLUDED.platform,
         updated_at = NOW()`,
      [req.user.id, token, platform]
    );
    return res.json({ ok: true });
  } catch (error) {
    console.error("Save Firebase device token failed:", error.message);
    return res.status(500).json({ error: "Could not register this Android device." });
  }
});

router.delete("/fcm-token", async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!token) return res.status(400).json({ error: "Firebase device token is required." });
  try {
    await pool.query("DELETE FROM fcm_devices WHERE user_id = $1 AND token = $2", [req.user.id, token]);
    return res.json({ ok: true });
  } catch (error) {
    console.error("Remove Firebase device token failed:", error.message);
    return res.status(500).json({ error: "Could not remove this Android device." });
  }
});

// List the signed-in user's conversations.

async function listConversations(userId, state = "inbox") {
  await presenceReady;
  const conditions = {
    inbox: "s.archived_at IS NULL AND s.trashed_at IS NULL",
    archived: "s.archived_at IS NOT NULL AND s.trashed_at IS NULL",
    trash: "s.trashed_at IS NOT NULL"
  };

  const result = await pool.query(
    `SELECT
       c.id,
       c.title,
       c.is_group,
       c.description,
       c.avatar_url,
       c.created_at,
       s.archived_at,
       s.trashed_at,
       CASE WHEN c.is_group = FALSE THEN (
         SELECT json_build_object(
           'id', u.id,
           'username', u.username,
           'display_name', u.display_name,
           'avatar_url', u.avatar_url,
           'online', ${ONLINE_SQL("p")},
           'last_seen', p.last_seen
         )
         FROM conversation_members cm2
         JOIN users u ON u.id = cm2.user_id
         LEFT JOIN chat_presence p ON p.user_id = u.id
         WHERE cm2.conversation_id = c.id
           AND cm2.user_id <> $1
         ORDER BY cm2.joined_at
         LIMIT 1
       ) END AS other_user,
       (
         SELECT COUNT(*)::int FROM conversation_members gm
         WHERE gm.conversation_id = c.id
       ) AS member_count,
       CASE WHEN c.is_group = TRUE THEN (
         SELECT json_agg(json_build_object('id', gu.id, 'username', gu.username, 'display_name', gu.display_name, 'avatar_url', gu.avatar_url, 'role', gm.role) ORDER BY gm.joined_at)
         FROM conversation_members gm
         JOIN users gu ON gu.id = gm.user_id
         WHERE gm.conversation_id = c.id
       ) END AS group_members,
       (
         SELECT json_build_object(
           'content', m.content,
           'message_type', m.message_type,
           'sender_id', m.sender_id,
           'created_at', m.created_at
         )
         FROM messages m
         WHERE m.conversation_id = c.id
           AND m.deleted_at IS NULL
         ORDER BY m.created_at DESC
         LIMIT 1
       ) AS last_message,
       CASE WHEN c.is_group = TRUE THEN (
         SELECT COUNT(*)::int FROM messages um
         WHERE um.conversation_id = c.id
           AND um.deleted_at IS NULL
           AND um.sender_id <> $1
           AND um.created_at > COALESCE(
             (SELECT r.read_at FROM chat_reads r WHERE r.conversation_id = c.id AND r.user_id = $1),
             cm.joined_at
           )
       ) ELSE 0 END AS unread_count
     FROM conversations c
     JOIN conversation_members cm
       ON cm.conversation_id = c.id
     LEFT JOIN conversation_user_settings s
       ON s.conversation_id = c.id
       AND s.user_id = $1
     WHERE cm.user_id = $1
       AND ${conditions[state]}
     ORDER BY COALESCE(
       (
         SELECT MAX(m2.created_at)
         FROM messages m2
         WHERE m2.conversation_id = c.id
           AND m2.deleted_at IS NULL
       ),
       c.created_at
     ) DESC`,
    [userId]
  );

  return result.rows;
}

router.get("/", async (req, res) => {
  try {
    res.json({
      conversations: await listConversations(req.user.id)
    });
  } catch (error) {
    console.error("List chats failed:", error.message);
    res.status(500).json({
      error: "Could not load conversations."
    });
  }
});

router.get("/archived", async (req, res) => {
  try {
    res.json({
      conversations: await listConversations(
        req.user.id,
        "archived"
      )
    });
  } catch (error) {
    console.error("Load archived chats failed:", error.message);
    res.status(500).json({
      error: "Could not load archived chats."
    });
  }
});

router.get("/trash", async (req, res) => {
  try {
    res.json({
      conversations: await listConversations(
        req.user.id,
        "trash"
      )
    });
  } catch (error) {
    console.error("Load trashed chats failed:", error.message);
    res.status(500).json({
      error: "Could not load Trash."
    });
  }
});

// Archive a conversation for the current user.
router.post("/:id/archive", async (req, res) => {
  try {
    const member = await isMember(req.params.id, req.user.id);

    if (!member) {
      return res.status(404).json({
        error: "Conversation not found."
      });
    }

    await pool.query(
      `INSERT INTO conversation_user_settings
         (conversation_id, user_id, archived_at, trashed_at)
       VALUES ($1, $2, NOW(), NULL)
       ON CONFLICT (conversation_id, user_id)
       DO UPDATE SET
         archived_at = NOW(),
         trashed_at = NULL,
         updated_at = NOW()`,
      [req.params.id, req.user.id]
    );

    res.json({ ok: true, archived: true });
  } catch (error) {
    console.error("Archive chat failed:", error.message);
    res.status(500).json({
      error: "Could not archive conversation."
    });
  }
});

// Restore an archived or trashed conversation.
router.post("/:id/restore", async (req, res) => {
  try {
    const member = await isMember(req.params.id, req.user.id);

    if (!member) {
      return res.status(404).json({
        error: "Conversation not found."
      });
    }

    await pool.query(
      `UPDATE conversation_user_settings
       SET archived_at = NULL,
           trashed_at = NULL,
           updated_at = NOW()
       WHERE conversation_id = $1
         AND user_id = $2`,
      [req.params.id, req.user.id]
    );

    res.json({ ok: true, restored: true });
  } catch (error) {
    console.error("Restore chat failed:", error.message);
    res.status(500).json({
      error: "Could not restore conversation."
    });
  }
});

// Move a conversation into Trash.
router.delete("/:id", async (req, res) => {
  try {
    const member = await isMember(req.params.id, req.user.id);

    if (!member) {
      return res.status(404).json({
        error: "Conversation not found."
      });
    }

    await pool.query(
      `INSERT INTO conversation_user_settings
         (conversation_id, user_id, archived_at, trashed_at)
       VALUES ($1, $2, NULL, NOW())
       ON CONFLICT (conversation_id, user_id)
       DO UPDATE SET
         archived_at = NULL,
         trashed_at = NOW(),
         updated_at = NOW()`,
      [req.params.id, req.user.id]
    );

    res.json({ ok: true, trashed: true });
  } catch (error) {
    console.error("Move chat to Trash failed:", error.message);
    res.status(500).json({
      error: "Could not move conversation to Trash."
    });
  }
});

// Permanently remove this user's access to a conversation.
router.delete("/:id/permanent", async (req, res) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const member = await client.query(
      `SELECT 1 FROM conversation_members
       WHERE conversation_id = $1 AND user_id = $2
       FOR UPDATE`,
      [req.params.id, req.user.id]
    );

    if (!member.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: "Conversation not found."
      });
    }

    await client.query(
      `DELETE FROM conversation_user_settings
       WHERE conversation_id = $1 AND user_id = $2`,
      [req.params.id, req.user.id]
    );

    await client.query(
      `DELETE FROM conversation_members
       WHERE conversation_id = $1 AND user_id = $2`,
      [req.params.id, req.user.id]
    );

    const remaining = await client.query(
      `SELECT 1 FROM conversation_members
       WHERE conversation_id = $1`,
      [req.params.id]
    );

    if (!remaining.rowCount) {
      await client.query(
        `DELETE FROM conversations WHERE id = $1`,
        [req.params.id]
      );
    }

    await client.query("COMMIT");

    res.json({ ok: true, permanently_deleted: true });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Permanent chat deletion failed:", error.message);
    res.status(500).json({
      error: "Could not permanently delete conversation."
    });
  } finally {
    client.release();
  }
});

// Create a group conversation with at least two other active Galaxy users.
router.post("/groups", async (req, res) => {
  const title = String(req.body?.title || "").trim().slice(0, 80);
  const requested = Array.isArray(req.body?.usernames) ? req.body.usernames : [];
  const usernames = [...new Set(requested.map((value) => String(value || "").trim().toLowerCase()).filter(Boolean))];

  if (!title) return res.status(400).json({ error: "Enter a group name." });
  if (usernames.length < 2) return res.status(400).json({ error: "Add at least two other members to create a group." });
  if (usernames.length > 49 || usernames.some((name) => !/^[a-z0-9_]{3,30}$/.test(name))) {
    return res.status(400).json({ error: "Use 2 to 49 valid usernames (letters, numbers and underscores)." });
  }
  if (usernames.includes(String(req.user.username).toLowerCase())) {
    return res.status(400).json({ error: "You are already included in the group." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const usersResult = await client.query(
      `SELECT id, username, display_name
       FROM users WHERE username = ANY($1::text[]) AND is_active = TRUE`,
      [usernames]
    );
    const found = new Set(usersResult.rows.map((user) => user.username.toLowerCase()));
    const missing = usernames.filter((name) => !found.has(name));
    if (missing.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: `These users were not found or are inactive: ${missing.join(", ")}` });
    }

    const created = await client.query(
      `INSERT INTO conversations (title, is_group, created_by)
       VALUES ($1, TRUE, $2)
       RETURNING id, title, is_group, created_at`,
      [title, req.user.id]
    );
    const conversation = created.rows[0];
    const memberIds = [req.user.id, ...usersResult.rows.map((user) => user.id)];
    await client.query(
      `INSERT INTO conversation_members (conversation_id, user_id, role)
       SELECT $1, member_id, CASE WHEN member_id=$3 THEN 'owner' ELSE 'member' END
       FROM unnest($2::uuid[]) AS member_id`,
      [conversation.id, memberIds, req.user.id]
    );
    await client.query("COMMIT");
    return res.status(201).json({
      conversation: {
        ...conversation,
        member_count: memberIds.length,
        group_members: [
          { id: req.user.id, username: req.user.username, display_name: req.user.display_name, avatar_url: req.user.avatar_url || null, role: "owner" },
          ...usersResult.rows.map((user) => ({ ...user, role: "member" }))
        ]
      }
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Create group chat failed:", error.message);
    return res.status(500).json({ error: "Could not create this group conversation." });
  } finally {
    client.release();
  }
});

// Start or reopen a one-to-one chat by username.
router.post("/", async (req, res) => {
  const username = String(req.body.username || "")
    .trim()
    .toLowerCase();

  if (!/^[a-z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({ error: "Enter a valid username." });
  }

  if (username === req.user.username) {
    return res.status(400).json({ error: "You cannot chat with yourself." });
  }

  const client = await pool.connect();

  try {
    const targetResult = await client.query(
      `SELECT id, username, display_name
       FROM users
       WHERE username = $1 AND is_active = TRUE
       LIMIT 1`,
      [username]
    );

    const target = targetResult.rows[0];

    if (!target) {
      return res.status(404).json({ error: "That user was not found." });
    }

    await client.query("BEGIN");

    const existingResult = await client.query(
      `SELECT c.id, c.title, c.is_group, c.created_at
       FROM conversations c
       JOIN conversation_members mine
         ON mine.conversation_id = c.id
        AND mine.user_id = $1
       JOIN conversation_members theirs
         ON theirs.conversation_id = c.id
        AND theirs.user_id = $2
       WHERE c.is_group = FALSE
         AND (
           SELECT COUNT(*)
           FROM conversation_members all_members
           WHERE all_members.conversation_id = c.id
         ) = 2
       LIMIT 1`,
      [req.user.id, target.id]
    );

    if (existingResult.rows[0]) {
      await client.query("COMMIT");

      return res.json({
        conversation: {
          ...existingResult.rows[0],
          other_user: target
        }
      });
    }

    const conversationResult = await client.query(
      `INSERT INTO conversations (created_by, is_group)
       VALUES ($1, FALSE)
       RETURNING id, title, is_group, created_at`,
      [req.user.id]
    );

    const conversation = conversationResult.rows[0];

    await client.query(
      `INSERT INTO conversation_members (conversation_id, user_id)
       VALUES ($1, $2), ($1, $3)`,
      [conversation.id, req.user.id, target.id]
    );

    await client.query("COMMIT");

    return res.status(201).json({
      conversation: {
        ...conversation,
        other_user: target
      }
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Create chat failed:", error.message);
    return res.status(500).json({
      error: "Could not start this conversation."
    });
  } finally {
    client.release();
  }
});

// Read group details and the current member/role list.
router.get("/:id/group-info", async (req, res) => {
  if (!UUID_RE.test(String(req.params.id || ""))) {
    return res.status(404).json({ error: "Group or member not found." });
  }
  try {
    const result = await pool.query(
      `SELECT c.id, c.title, c.description, c.avatar_url, c.created_by AS owner_id,
        mine.role AS my_role,
        (SELECT COUNT(*)::int FROM conversation_members x WHERE x.conversation_id=c.id) AS member_count,
        COALESCE((SELECT json_agg(json_build_object(
          'id', u.id, 'username', u.username, 'display_name', u.display_name,
          'avatar_url', u.avatar_url, 'role', cm.role, 'joined_at', cm.joined_at, 'muted_until', cm.muted_until, 'suspended_until', cm.suspended_until
        ) ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, cm.joined_at)
          FROM conversation_members cm JOIN users u ON u.id=cm.user_id
          WHERE cm.conversation_id=c.id AND u.is_active=TRUE), '[]'::json) AS members
       FROM conversations c
       JOIN conversation_members mine ON mine.conversation_id=c.id AND mine.user_id=$2
       WHERE c.id=$1 AND c.is_group=TRUE`,
      [req.params.id, req.user.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "Group not found." });
    return res.json({ group: result.rows[0] });
  } catch (error) {
    console.error("Load group details failed:", error.message);
    return res.status(500).json({ error: "Could not load group details." });
  }
});

// Update group name, description and optional HTTPS avatar.
router.patch("/:id/group-info", async (req, res) => {
  if (!UUID_RE.test(String(req.params.id || ""))) {
    return res.status(404).json({ error: "Group or member not found." });
  }
  const title = String(req.body?.title || "").trim();
  const description = String(req.body?.description || "").trim();
  const avatarUrl = String(req.body?.avatar_url || "").trim();
  if (title.length < 1 || title.length > 80) return res.status(400).json({ error: "Group name must be 1–80 characters." });
  if (description.length > 500) return res.status(400).json({ error: "Description must be 500 characters or fewer." });
  if (avatarUrl && (avatarUrl.length > 1000 || !/^https:\/\//i.test(avatarUrl))) return res.status(400).json({ error: "Group picture must use a valid HTTPS image URL." });
  try {
    const result = await pool.query(
      `UPDATE conversations c SET title=$2, description=$3, avatar_url=$4
       WHERE c.id=$1 AND c.is_group=TRUE
         AND EXISTS (SELECT 1 FROM conversation_members m
           WHERE m.conversation_id=c.id AND m.user_id=$5 AND m.role IN ('owner','admin'))
       RETURNING c.id,c.title,c.description,c.avatar_url,c.created_by AS owner_id`,
      [req.params.id, title, description, avatarUrl || null, req.user.id]
    );
    if (!result.rows[0]) return res.status(403).json({ error: "Only group owners and administrators can edit group details." });
    return res.json({ group: result.rows[0] });
  } catch (error) {
    console.error("Update group details failed:", error.message);
    return res.status(500).json({ error: "Could not update group details." });
  }
});

// Add an existing active Galaxy user. Owners and admins may add members.
router.post("/:id/group-members", async (req, res) => {
  if (!UUID_RE.test(String(req.params.id || ""))) {
    return res.status(404).json({ error: "Group or member not found." });
  }
  const username = String(req.body?.username || "").trim().toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(username)) return res.status(400).json({ error: "Enter a valid Galaxy username." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const group = await client.query(
      `SELECT c.id FROM conversations c
       JOIN conversation_members actor ON actor.conversation_id=c.id AND actor.user_id=$2
       WHERE c.id=$1 AND c.is_group=TRUE AND actor.role IN ('owner','admin')
       FOR UPDATE OF c`,
      [req.params.id, req.user.id]
    );
    if (!group.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Only group owners and administrators can add members." });
    }
    const count = await client.query("SELECT COUNT(*)::int AS total FROM conversation_members WHERE conversation_id=$1", [req.params.id]);
    if (count.rows[0].total >= 50) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This group has reached its 50-member limit." });
    }
    const user = await client.query("SELECT id,username,display_name,avatar_url FROM users WHERE username=$1 AND is_active=TRUE", [username]);
    if (!user.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "That active Galaxy user was not found." });
    }
    const inserted = await client.query(
      `INSERT INTO conversation_members (conversation_id,user_id,role)
       VALUES ($1,$2,'member') ON CONFLICT (conversation_id,user_id) DO NOTHING
       RETURNING user_id`,
      [req.params.id, user.rows[0].id]
    );
    if (!inserted.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "That user is already in this group." });
    }
    await client.query("INSERT INTO chat_group_audit_log(conversation_id,actor_id,target_user_id,action) VALUES($1,$2,$3,'member_added')",[req.params.id,req.user.id,user.rows[0].id]);
    await client.query("COMMIT");
    return res.status(201).json({ member: { ...user.rows[0], role: "member" } });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Add group member failed:", error.message);
    return res.status(500).json({ error: "Could not add this member." });
  } finally { client.release(); }
});

// Only the owner can grant or revoke administrator privileges.
router.patch("/:id/group-members/:userId/role", async (req, res) => {
  if (!UUID_RE.test(String(req.params.id || "")) || !UUID_RE.test(String(req.params.userId || ""))) {
    return res.status(404).json({ error: "Group or member not found." });
  }
  const role = req.body?.role;
  if (!["admin", "member"].includes(role)) return res.status(400).json({ error: "Choose admin or member." });
  try {
    const result = await pool.query(
      `UPDATE conversation_members target SET role=$4
       FROM conversations c, conversation_members actor
       WHERE target.conversation_id=$1 AND target.user_id=$3
         AND c.id=target.conversation_id AND c.is_group=TRUE
         AND actor.conversation_id=c.id AND actor.user_id=$2 AND actor.role='owner'
         AND target.role <> 'owner'
       RETURNING target.user_id,target.role`,
      [req.params.id, req.user.id, req.params.userId, role]
    );
    if (!result.rows[0]) return res.status(403).json({ error: "Only the group owner can change administrator roles, and the owner role cannot be changed here." });
    await pool.query("INSERT INTO chat_group_audit_log(conversation_id,actor_id,target_user_id,action,details) VALUES($1,$2,$3,'member_role_changed',$4::jsonb)",[req.params.id,req.user.id,req.params.userId,JSON.stringify({role})]);
    return res.json({ member: result.rows[0] });
  } catch (error) {
    console.error("Change group role failed:", error.message);
    return res.status(500).json({ error: "Could not update this member's role." });
  }
});

// Members can leave; owners must transfer ownership first. Owners/admins can remove members.
router.delete("/:id/group-members/:userId", async (req, res) => {
  if (!UUID_RE.test(String(req.params.id || "")) || !UUID_RE.test(String(req.params.userId || ""))) {
    return res.status(404).json({ error: "Group or member not found." });
  }
  const targetId = req.params.userId;
  const leavingSelf = String(targetId) === String(req.user.id);
  try {
    const result = await pool.query(
      `DELETE FROM conversation_members target
       USING conversations c
       WHERE target.conversation_id=$1 AND target.user_id=$3
         AND c.id=target.conversation_id AND c.is_group=TRUE
         AND target.role <> 'owner'
         AND (
           ($2::uuid=$3::uuid)
           OR EXISTS (SELECT 1 FROM conversation_members actor
             WHERE actor.conversation_id=c.id AND actor.user_id=$2
               AND actor.role='owner')
           OR (target.role='member' AND EXISTS (SELECT 1 FROM conversation_members actor
             WHERE actor.conversation_id=c.id AND actor.user_id=$2 AND actor.role='admin'))
         )
       RETURNING target.user_id`,
      [req.params.id, req.user.id, targetId]
    );
    if (!result.rowCount) return res.status(403).json({ error: "You cannot remove this member. Group owners must transfer ownership before leaving." });
    await pool.query("INSERT INTO chat_group_audit_log(conversation_id,actor_id,target_user_id,action) VALUES($1,$2,$3,$4)",[req.params.id,req.user.id,targetId,leavingSelf ? "member_left" : "member_removed"]);
    return res.json({ ok: true, left: leavingSelf });
  } catch (error) {
    console.error("Remove group member failed:", error.message);
    return res.status(500).json({ error: "Could not remove this member." });
  }
});

// Transfer ownership to an existing group member.
router.post("/:id/transfer-ownership", async (req, res) => {
  if (!UUID_RE.test(String(req.params.id || ""))) {
    return res.status(404).json({ error: "Group or member not found." });
  }
  const nextOwnerId = String(req.body?.user_id || "");
  if (!UUID_RE.test(nextOwnerId)) return res.status(400).json({ error: "Choose a valid group member." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const group = await client.query(
      `SELECT c.id FROM conversations c
       JOIN conversation_members owner ON owner.conversation_id=c.id AND owner.user_id=$2 AND owner.role='owner'
       JOIN conversation_members next ON next.conversation_id=c.id AND next.user_id=$3
       WHERE c.id=$1 AND c.is_group=TRUE FOR UPDATE OF c`,
      [req.params.id, req.user.id, nextOwnerId]
    );
    if (!group.rows[0] || String(nextOwnerId) === String(req.user.id)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Only the current owner can transfer ownership to another group member." });
    }
    await client.query("UPDATE conversation_members SET role='admin' WHERE conversation_id=$1 AND user_id=$2", [req.params.id, req.user.id]);
    await client.query("UPDATE conversation_members SET role='owner' WHERE conversation_id=$1 AND user_id=$2", [req.params.id, nextOwnerId]);
    await client.query("UPDATE conversations SET created_by=$2 WHERE id=$1", [req.params.id, nextOwnerId]);
    await client.query("INSERT INTO chat_group_audit_log(conversation_id,actor_id,target_user_id,action) VALUES($1,$2,$3,'ownership_transferred')",[req.params.id,req.user.id,nextOwnerId]);
    await client.query("COMMIT");
    return res.json({ ok: true, owner_id: nextOwnerId });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Transfer group ownership failed:", error.message);
    return res.status(500).json({ error: "Could not transfer group ownership." });
  } finally { client.release(); }
});

// Group moderation: owners/admins may mute or suspend regular members for up to 30 days.
router.patch("/:id/group-members/:userId/restriction", async (req, res) => {
  if (!UUID_RE.test(String(req.params.id || "")) || !UUID_RE.test(String(req.params.userId || ""))) return res.status(404).json({ error: "Group or member not found." });
  const action = String(req.body?.action || ""); const hours = Number(req.body?.hours);
  if (!["mute", "suspend", "clear"].includes(action)) return res.status(400).json({ error: "Choose mute, suspend or clear." });
  if (action !== "clear" && (!Number.isInteger(hours) || hours < 1 || hours > 720)) return res.status(400).json({ error: "Duration must be between 1 and 720 hours." });
  if (String(req.user.id) === String(req.params.userId)) return res.status(400).json({ error: "You cannot restrict yourself." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const p = await client.query("SELECT actor.role AS actor_role,target.role AS target_role FROM conversations c JOIN conversation_members actor ON actor.conversation_id=c.id AND actor.user_id=$2 JOIN conversation_members target ON target.conversation_id=c.id AND target.user_id=$3 WHERE c.id=$1 AND c.is_group=TRUE FOR UPDATE OF c", [req.params.id,req.user.id,req.params.userId]);
    const roles = p.rows[0];
    if (!roles || !["owner","admin"].includes(roles.actor_role) || roles.target_role === "owner" || (roles.actor_role === "admin" && roles.target_role !== "member")) { await client.query("ROLLBACK"); return res.status(403).json({ error: "Only owners/admins can restrict regular members; admins cannot restrict other admins or the owner." }); }
    let updated;
    if (action === "mute") updated = await client.query("UPDATE conversation_members SET muted_until=NOW()+($3::int * INTERVAL '1 hour') WHERE conversation_id=$1 AND user_id=$2 RETURNING muted_until,suspended_until", [req.params.id,req.params.userId,hours]);
    else if (action === "suspend") updated = await client.query("UPDATE conversation_members SET suspended_until=NOW()+($3::int * INTERVAL '1 hour') WHERE conversation_id=$1 AND user_id=$2 RETURNING muted_until,suspended_until", [req.params.id,req.params.userId,hours]);
    else updated = await client.query("UPDATE conversation_members SET muted_until=NULL,suspended_until=NULL WHERE conversation_id=$1 AND user_id=$2 RETURNING muted_until,suspended_until", [req.params.id,req.params.userId]);
    await client.query("INSERT INTO chat_group_audit_log(conversation_id,actor_id,target_user_id,action,details) VALUES($1,$2,$3,$4,$5::jsonb)", [req.params.id,req.user.id,req.params.userId,action === "clear" ? "restriction_cleared" : "member_"+action,JSON.stringify({hours:action === "clear" ? null : hours})]);
    await client.query("COMMIT"); return res.json({ ok:true, restriction:updated.rows[0] });
  } catch (error) { await client.query("ROLLBACK"); console.error("Group restriction failed:",error.message); return res.status(500).json({ error:"Could not update member restrictions." }); }
  finally { client.release(); }
});

router.get("/:id/audit-log", async (req,res) => {
  if (!UUID_RE.test(String(req.params.id || ""))) return res.status(404).json({ error:"Group not found." });
  try {
    const role = await pool.query("SELECT role FROM conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.id,req.user.id]);
    if (!role.rows[0] || !["owner","admin"].includes(role.rows[0].role)) return res.status(403).json({ error:"Only group owners and admins can view audit history." });
    const rows = await pool.query("SELECT l.id,l.action,l.details,l.created_at,a.username AS actor_username,t.username AS target_username FROM chat_group_audit_log l LEFT JOIN users a ON a.id=l.actor_id LEFT JOIN users t ON t.id=l.target_user_id WHERE l.conversation_id=$1 ORDER BY l.created_at DESC LIMIT 50",[req.params.id]);
    return res.json({ events:rows.rows });
  } catch (error) { console.error("Group audit load failed:",error.message); return res.status(500).json({ error:"Could not load group audit history." }); }
});
// Load the latest 100 messages in a conversation.
router.get("/:id/messages", async (req, res) => {
  try {
    await groupSchemaReady;
    const member = await isMember(req.params.id, req.user.id);

    if (!member) {
      return res.status(404).json({ error: "Conversation not found." });
    }

    
    const result = await pool.query(
      `SELECT
         m.id,
         m.conversation_id,
         m.sender_id,
         m.client_message_id,
         u.username AS sender_username,
         u.display_name AS sender_display_name,
         u.avatar_url AS sender_avatar_url,
         CASE WHEN m.deleted_at IS NOT NULL AND c.is_group THEN 'text' ELSE m.message_type END AS message_type,
         CASE WHEN m.deleted_at IS NOT NULL AND c.is_group THEN 'This message was deleted' ELSE m.content END AS content,
         CASE WHEN m.deleted_at IS NOT NULL AND c.is_group THEN NULL ELSE m.media_url END AS media_url,
         m.created_at,
         m.edited_at,
         m.deleted_at IS NOT NULL AS is_deleted,
         m.forwarded_from_name,
         m.forwarded_from_username,
         m.forwarded_from_message_id,
         m.pinned_at,
         m.pinned_by,
         (SELECT COUNT(*)::int FROM chat_message_replies r WHERE r.message_id = m.id) AS reply_count,
         (m.sender_id = $2) AS is_own
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       JOIN conversations c ON c.id = m.conversation_id
       WHERE m.conversation_id = $1
         AND (m.deleted_at IS NULL OR c.is_group = TRUE)
       ORDER BY m.created_at DESC
       LIMIT 100`,
      [req.params.id, req.user.id]
    );


    // Where this member left off, so the app can mark what's new since then.
    const readResult = await pool.query(
      `SELECT COALESCE(r.read_at, cm.joined_at) AS my_read_at
       FROM conversation_members cm
       LEFT JOIN chat_reads r ON r.conversation_id = cm.conversation_id AND r.user_id = cm.user_id
       WHERE cm.conversation_id = $1 AND cm.user_id = $2`,
      [req.params.id, req.user.id]
    );

    res.json({ messages: result.rows.reverse(), my_read_at: readResult.rows[0]?.my_read_at || null });
  } catch (error) {
    console.error("Load messages failed:", error.message);
    res.status(500).json({ error: "Could not load messages." });
  }
});


// Send a text message with duplicate protection.
router.post("/:id/messages", async (req, res) => {
  const content = String(req.body.content || "").trim();
  const clientMessageId = String(
  req.body?.client_message_id ||
  req.body?.clientMessageId ||
  crypto.randomUUID()
).trim();


  if (!content || content.length > 4000) {
    return res.status(400).json({
      error: "Message must be between 1 and 4000 characters."
    });
  }

  if (!clientMessageId) {
  return res.status(400).json({
    error: "Message ID missing."
  });
}

  try {
    const member = await isMember(req.params.id, req.user.id);

    if (!member) {
      return res.status(404).json({
        error: "Conversation not found."
      });
    }

    const restriction = await pool.query("SELECT c.is_group,cm.muted_until,cm.suspended_until FROM conversation_members cm JOIN conversations c ON c.id=cm.conversation_id WHERE cm.conversation_id=$1 AND cm.user_id=$2",[req.params.id,req.user.id]);
    const state = restriction.rows[0];
    if (state?.is_group && state.suspended_until && new Date(state.suspended_until) > new Date()) return res.status(403).json({ error:"You are temporarily suspended from this group." });
    if (state?.is_group && state.muted_until && new Date(state.muted_until) > new Date()) return res.status(403).json({ error:"You are muted in this group." });

    const result = await pool.query(
      `INSERT INTO messages
         (conversation_id, sender_id, message_type, content, client_message_id)
       VALUES ($1, $2, 'text', $3, $4)
       ON CONFLICT (sender_id, client_message_id)
       DO NOTHING
       RETURNING id, conversation_id, sender_id,
                 message_type, content, client_message_id, created_at`,
      [
        req.params.id,
        req.user.id,
        content,
        clientMessageId
      ]
    );

    
if (result.rows[0]) {
// New activity brings recipients' chats back to their inbox.
await pool.query(
  `UPDATE conversation_user_settings
   SET archived_at = NULL,
       trashed_at = NULL,
       updated_at = NOW()
   WHERE conversation_id = $1
     AND user_id <> $2`,
  [req.params.id, req.user.id]
);
  
  try {
    const recipients = await pool.query(
      `SELECT u.id, u.username, u.display_name
       FROM conversation_members cm
       JOIN users u ON u.id = cm.user_id
       WHERE cm.conversation_id = $1
         AND cm.user_id <> $2`,
      [req.params.id, req.user.id]
    );

    const senderName =
      req.user.display_name || req.user.username || "Galaxy user";

    // Create a saved notification for every recipient.
    for (const recipient of recipients.rows) {
      try {
        const notification = await pool.query(
          `INSERT INTO notifications
             (user_id, actor_id, type, data)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [
            recipient.id,
            req.user.id,
            "message",
            {
              message: content,
              body: content.length > 120
                ? content.slice(0, 117) + "..."
                : content,
              conversation_id: req.params.id,
              sender_name: senderName,
              url: "/"
            }
          ]
        );

        const notificationId = notification.rows[0]?.id;

        // Send the push notification to the recipient.
        sendPushNotification(recipient.id, {
          title: `New message from ${senderName}`,
          body: content.length > 120
            ? content.slice(0, 117) + "..."
            : content,
          tag: `galaxy-chat-${req.params.id}`,
          notificationId,
          type: "message",
          url: "/"
        }).catch(error => {
          console.error(
            "Push delivery failed:",
            error.message
          );
        });

      } catch (recipientError) {
        console.error(
          "Recipient notification failed:",
          recipientError.message
        );
      }
    }

  } catch (pushError) {
    console.error(
      "Chat notification processing failed:",
      pushError.message
    );
  }

  return res.status(201).json({
    message: result.rows[0],
    duplicate: false
  });
}


    // This ID was already used. Return the original message.
    const existing = await pool.query(
      `SELECT id, conversation_id, sender_id,
              message_type, content, media_url, client_message_id, created_at
       FROM messages
       WHERE sender_id = $1
         AND client_message_id = $2
       LIMIT 1`,
      [req.user.id, clientMessageId]
    );

    if (!existing.rows[0]) {
      return res.status(409).json({
        error: "Message could not be confirmed. Please retry."
      });
    }

    if (String(existing.rows[0].conversation_id) !== String(req.params.id)) {
      return res.status(409).json({
        error: "This message ID was already used."
      });
    }

    return res.json({
      message: existing.rows[0],
      duplicate: true
    });

  } catch (error) {
    console.error("Send message failed:", error.message);

    return res.status(500).json({
      error: "Could not send message."
    });
  }
});


router.groupSchemaReady = groupSchemaReady;

module.exports = router;

// Phase 3.9: secure group invitations and join requests.
const groupInviteHash = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
async function requireGroupManager(conversationId,userId) {
 const r=await pool.query(`SELECT 1 FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id AND m.user_id=$2 WHERE c.id=$1 AND c.is_group=TRUE AND m.role IN ('owner','admin')`,[conversationId,userId]);
 return Boolean(r.rowCount);
}
router.post("/:id/invites",async(req,res)=>{
 if(!UUID_RE.test(String(req.params.id||"")))return res.status(404).json({error:"Group not found."});
 try{
  if(!await requireGroupManager(req.params.id,req.user.id))return res.status(403).json({error:"Only group owners and admins can create invitations."});
  const token=crypto.randomBytes(32).toString("base64url");
  const r=await pool.query(`INSERT INTO chat_group_invites(conversation_id,token_hash,created_by,expires_at,max_uses) VALUES($1,$2,$3,NOW()+INTERVAL '7 days',100) RETURNING id,created_at,expires_at,max_uses`,[req.params.id,groupInviteHash(token),req.user.id]);
  const base=String(process.env.PUBLIC_APP_URL||"https://galaxy-i262.onrender.com").replace(/\/$/,"");
  return res.status(201).json({invite:{...r.rows[0],url:`${base}/?group_invite=${encodeURIComponent(token)}`}});
 }catch(e){console.error("Create group invitation failed:",e.message);return res.status(500).json({error:"Could not create an invitation link."});}
});
router.get("/:id/invites",async(req,res)=>{
 if(!UUID_RE.test(String(req.params.id||"")))return res.status(404).json({error:"Group not found."});
 try{
  if(!await requireGroupManager(req.params.id,req.user.id))return res.status(403).json({error:"Only group owners and admins can view invitations."});
  const r=await pool.query("SELECT id,created_at,expires_at,use_count,max_uses,revoked_at FROM chat_group_invites WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT 20",[req.params.id]);
  return res.json({invites:r.rows});
 }catch(e){console.error("List invitations failed:",e.message);return res.status(500).json({error:"Could not load invitation links."});}
});
router.delete("/:id/invites/:inviteId",async(req,res)=>{
 if(!UUID_RE.test(String(req.params.id||""))||!UUID_RE.test(String(req.params.inviteId||"")))return res.status(404).json({error:"Invitation not found."});
 try{
  if(!await requireGroupManager(req.params.id,req.user.id))return res.status(403).json({error:"Only group owners and admins can revoke invitations."});
  const r=await pool.query("UPDATE chat_group_invites SET revoked_at=NOW() WHERE id=$1 AND conversation_id=$2 AND revoked_at IS NULL RETURNING id",[req.params.inviteId,req.params.id]);
  if(!r.rowCount)return res.status(404).json({error:"Active invitation not found."});
  return res.json({ok:true,revoked:true});
 }catch(e){console.error("Revoke invitation failed:",e.message);return res.status(500).json({error:"Could not revoke this invitation."});}
});
router.get("/:id/join-requests",async(req,res)=>{
 if(!UUID_RE.test(String(req.params.id||"")))return res.status(404).json({error:"Group not found."});
 try{
  if(!await requireGroupManager(req.params.id,req.user.id))return res.status(403).json({error:"Only group owners and admins can review join requests."});
  const r=await pool.query(`SELECT j.id,j.user_id,j.created_at,u.username,u.display_name,u.avatar_url FROM chat_group_join_requests j JOIN users u ON u.id=j.user_id WHERE j.conversation_id=$1 AND j.status='pending' ORDER BY j.created_at`,[req.params.id]);
  return res.json({requests:r.rows});
 }catch(e){console.error("Load join requests failed:",e.message);return res.status(500).json({error:"Could not load join requests."});}
});
router.patch("/:id/join-requests/:requestId",async(req,res)=>{
 if(!UUID_RE.test(String(req.params.id||""))||!UUID_RE.test(String(req.params.requestId||"")))return res.status(404).json({error:"Join request not found."});
 const decision=req.body?.decision;if(!["approve","reject"].includes(decision))return res.status(400).json({error:"Choose approve or reject."});
 const client=await pool.connect();
 try{
  await client.query("BEGIN");
  const manager=await client.query("SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2 AND role IN ('owner','admin') FOR UPDATE",[req.params.id,req.user.id]);
  if(!manager.rowCount){await client.query("ROLLBACK");return res.status(403).json({error:"Only group owners and admins can review requests."});}
  const request=await client.query("SELECT id,user_id FROM chat_group_join_requests WHERE id=$1 AND conversation_id=$2 AND status='pending' FOR UPDATE",[req.params.requestId,req.params.id]);
  if(!request.rows[0]){await client.query("ROLLBACK");return res.status(404).json({error:"Pending join request not found."});}
  if(decision==="approve"){
   const count=await client.query("SELECT COUNT(*)::int AS total FROM conversation_members WHERE conversation_id=$1",[req.params.id]);
   if(count.rows[0].total>=50){await client.query("ROLLBACK");return res.status(409).json({error:"This group has reached its 50-member limit."});}
   await client.query("INSERT INTO conversation_members(conversation_id,user_id,role) VALUES($1,$2,'member') ON CONFLICT(conversation_id,user_id) DO NOTHING",[req.params.id,request.rows[0].user_id]);
  }
  await client.query("UPDATE chat_group_join_requests SET status=$3,reviewed_at=NOW(),reviewed_by=$4 WHERE id=$1 AND conversation_id=$2",[req.params.requestId,req.params.id,decision==="approve"?"approved":"rejected",req.user.id]);
  await client.query("COMMIT");return res.json({ok:true,decision});
 }catch(e){await client.query("ROLLBACK");console.error("Review join request failed:",e.message);return res.status(500).json({error:"Could not review this join request."});}finally{client.release();}
});
router.get("/invite/:token",async(req,res)=>{
 const token=String(req.params.token||"");if(!/^[A-Za-z0-9_-]{40,60}$/.test(token))return res.status(404).json({error:"Invitation not found."});
 try{
  const r=await pool.query(`SELECT i.id AS invite_id,c.id AS conversation_id,c.title,(SELECT COUNT(*)::int FROM conversation_members m WHERE m.conversation_id=c.id) AS member_count FROM chat_group_invites i JOIN conversations c ON c.id=i.conversation_id WHERE i.token_hash=$1 AND i.revoked_at IS NULL AND i.expires_at>NOW() AND i.use_count<i.max_uses AND c.is_group=TRUE`,[groupInviteHash(token)]);
  if(!r.rows[0])return res.status(404).json({error:"This invitation has expired, reached its limit or was revoked."});
  return res.json({group:r.rows[0]});
 }catch(e){console.error("Check invite failed:",e.message);return res.status(500).json({error:"Could not check this invitation."});}
});
router.post("/invite/:token/request",async(req,res)=>{
 const token=String(req.params.token||"");if(!/^[A-Za-z0-9_-]{40,60}$/.test(token))return res.status(404).json({error:"Invitation not found."});
 const client=await pool.connect();
 try{
  await client.query("BEGIN");
  const invite=await client.query(`SELECT id,conversation_id FROM chat_group_invites WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>NOW() AND use_count<max_uses FOR UPDATE`,[groupInviteHash(token)]);
  if(!invite.rows[0]){await client.query("ROLLBACK");return res.status(404).json({error:"This invitation has expired, reached its limit or was revoked."});}
  const {id:inviteId,conversation_id:groupId}=invite.rows[0];
  const member=await client.query("SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2",[groupId,req.user.id]);
  if(member.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"You are already a member of this group."});}
  const count=await client.query("SELECT COUNT(*)::int AS total FROM conversation_members WHERE conversation_id=$1",[groupId]);
  if(count.rows[0].total>=50){await client.query("ROLLBACK");return res.status(409).json({error:"This group has reached its 50-member limit."});}
  const added=await client.query(`INSERT INTO chat_group_join_requests(conversation_id,user_id,invite_id) VALUES($1,$2,$3) ON CONFLICT(conversation_id,user_id) WHERE status='pending' DO NOTHING RETURNING id`,[groupId,req.user.id,inviteId]);
  if(!added.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Your join request is already pending."});}
  await client.query("UPDATE chat_group_invites SET use_count=use_count+1 WHERE id=$1",[inviteId]);
  await client.query("COMMIT");return res.status(201).json({message:"Your request was sent to the group admins."});
 }catch(e){await client.query("ROLLBACK");console.error("Submit join request failed:",e.message);return res.status(500).json({error:"Could not submit your join request."});}finally{client.release();}
});

module.exports.requireUser = requireUser;