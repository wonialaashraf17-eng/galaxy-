// Authenticated Socket.IO hub for real-time Galaxy Chats & notifications.
const crypto = require("crypto");
const pool = require("./database/db");

const COOKIE_NAME = "galaxy_session";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let ioInstance = null;

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCookieFromHeader(header, name) {
  for (const cookie of String(header || "").split(";")) {
    const sep = cookie.indexOf("=");
    if (sep >= 0 && cookie.slice(0, sep).trim() === name) {
      return cookie.slice(sep + 1).trim();
    }
  }
  return null;
}

async function authenticateSocket(socket) {
  const token = getCookieFromHeader(socket.handshake.headers?.cookie, COOKIE_NAME);
  if (!token) return null;
  const result = await pool.query(
    `SELECT u.id, u.username, u.display_name
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE
     LIMIT 1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}

function attachSocketServer(io) {
  ioInstance = io;

  io.on("connection", async (socket) => {
    let user = null;
    try {
      user = await authenticateSocket(socket);
    } catch (error) {
      console.error("Socket auth error:", error.message);
    }

    if (user) {
      socket.data.user = user;
      socket.join(`user:${user.id}`);
    }

    socket.on("chat:join", async (conversationId, ack) => {
      if (!user || !UUID_RE.test(String(conversationId || ""))) {
        return typeof ack === "function" && ack({ ok: false });
      }
      try {
        const member = await pool.query(
          `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
          [conversationId, user.id]
        );
        if (!member.rowCount) return typeof ack === "function" && ack({ ok: false });
        socket.join(`conversation:${conversationId}`);
        if (typeof ack === "function") ack({ ok: true });
      } catch {
        if (typeof ack === "function") ack({ ok: false });
      }
    });

    socket.on("chat:leave", (conversationId) => {
      if (UUID_RE.test(String(conversationId || ""))) {
        socket.leave(`conversation:${conversationId}`);
      }
    });

    socket.on("chat:typing", (payload) => {
      if (!user) return;
      const conversationId = String(payload?.conversationId || "");
      if (!UUID_RE.test(conversationId) || !socket.rooms.has(`conversation:${conversationId}`)) return;
      socket.to(`conversation:${conversationId}`).emit("chat:typing", {
        conversationId,
        userId: user.id,
        username: user.username,
        typing: Boolean(payload?.typing)
      });
    });

    socket.on("disconnect", () => {
      if (user) {
        socket.broadcast.emit("presence:update", { userId: user.id, online: false, at: new Date().toISOString() });
      }
    });
  });

  return io;
}

function emitConversationEvent(conversationId, event, payload) {
  if (!ioInstance || !conversationId) return;
  ioInstance.to(`conversation:${conversationId}`).emit(event, payload);
}

function emitUserEvent(userId, event, payload) {
  if (!ioInstance || !userId) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
}

module.exports = {
  attachSocketServer,
  emitConversationEvent,
  emitUserEvent
};
