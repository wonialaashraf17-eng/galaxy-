// Authenticated Socket.IO hub for real-time Galaxy Chats, WebRTC calls & notifications.
const crypto = require("crypto");
const pool = require("./database/db");

const COOKIE_NAME = "galaxy_session";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let ioInstance = null;

// Active 1-on-1 calls indexed by callId -> { id, conversationId, callerId, calleeId, mode, state, startedAt }
const activeCalls = new Map();
const activeGroupCalls = new Map();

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

async function getConversationPeer(conversationId, userId) {
  const memberCheck = await pool.query(
    `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId]
  );
  if (!memberCheck.rowCount) return { isMember: false, peerId: null };

  const peerRes = await pool.query(
    `SELECT user_id FROM conversation_members
     WHERE conversation_id = $1 AND user_id <> $2
     LIMIT 1`,
    [conversationId, userId]
  );
  return { isMember: true, peerId: peerRes.rows[0]?.user_id || null };
}

function isUserInCall(userId) {
  for (const call of activeCalls.values()) {
    if (call.callerId === userId || call.calleeId === userId) return true;
  }
  return false;
}

const CALL_RING_MS = 60000;

function clearCall(callId) {
  const call = activeCalls.get(callId);
  if (call?.ringTimer) clearTimeout(call.ringTimer);
  activeCalls.delete(callId);
  return call;
}

function recordMissedCall(call) {
  try {
    const { createNotification } = require("./utils/notifications");
    const name = call.caller?.display_name || call.caller?.username || "Someone";
    createNotification(call.calleeId, call.callerId, "missed_call", {
      message: `Missed ${call.mode} call from ${name}`,
      conversationId: call.conversationId,
      mode: call.mode
    }).catch(() => {});
    trySendCallPush(call.calleeId, {
      title: "Missed call",
      body: `Missed ${call.mode} call from ${name}`,
      url: "/?open=chats",
      tag: `galaxy-call-${call.id}`,
      type: "missed_call"
    });
  } catch {}
}

function trySendCallPush(peerId, payload) {
  try {
    const { sendPushNotification } = require("./push");
    sendPushNotification(peerId, payload).catch(() => {});
  } catch {
    // Push notifications may be unconfigured in local environments.
  }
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

      // Someone opening Galaxy from a call push notification still sees the ringing call.
      for (const call of activeCalls.values()) {
        if (call.calleeId === user.id && call.state === "ringing") {
          socket.emit("call:incoming", {
            callId: call.id,
            conversationId: call.conversationId,
            mode: call.mode,
            caller: call.caller
          });
        }
      }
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

    // ---------- 1-on-1 WebRTC Audio / Video Call Signaling ----------
    socket.on("call:start", async (payload, ack) => {
      const reply = (data) => { if (typeof ack === "function") ack(data); };
      if (!user) return reply({ ok: false, error: "Please log in to place a call." });

      const conversationId = String(payload?.conversationId || "");
      const mode = payload?.mode === "video" ? "video" : "audio";
      if (!UUID_RE.test(conversationId)) {
        return reply({ ok: false, error: "Invalid conversation." });
      }
      if (isUserInCall(user.id)) {
        return reply({ ok: false, error: "You are already on another call." });
      }

      try {
        const { isMember, peerId } = await getConversationPeer(conversationId, user.id);
        if (!isMember || !peerId) {
          return reply({ ok: false, error: "Could not find the person to call." });
        }
        if (isUserInCall(peerId)) {
          return reply({ ok: false, error: "They are currently busy on another call.", busy: true });
        }

        const callId = crypto.randomUUID();
        const call = {
          id: callId,
          conversationId,
          callerId: user.id,
          calleeId: peerId,
          mode,
          state: "ringing",
          startedAt: Date.now(),
          caller: {
            id: user.id,
            username: user.username,
            display_name: user.display_name || user.username || "Galaxy user"
          }
        };
        activeCalls.set(callId, call);

        // Stop ringing for everyone if nobody answers.
        call.ringTimer = setTimeout(() => {
          const current = activeCalls.get(callId);
          if (!current || current.state !== "ringing") return;
          clearCall(callId);
          io.to(`user:${current.callerId}`).emit("call:ended", { callId, reason: "no_answer" });
          io.to(`user:${current.calleeId}`).emit("call:ended", { callId, reason: "no_answer" });
          recordMissedCall(current);
        }, CALL_RING_MS);

        const peerSockets = await io.in(`user:${peerId}`).fetchSockets();
        const peerOnline = peerSockets.length > 0;

        const callerName = user.display_name || user.username || "Galaxy user";
        io.to(`user:${peerId}`).emit("call:incoming", {
          callId,
          conversationId,
          mode,
          caller: {
            id: user.id,
            username: user.username,
            display_name: callerName
          }
        });

        if (!peerOnline) {
          trySendCallPush(peerId, {
            title: `${callerName}`,
            body: `Incoming ${mode} call on Galaxy`,
            url: "/?open=chats",
            tag: `galaxy-call-${callId}`,
            renotify: true,
            type: "call"
          });
        }

        return reply({ ok: true, callId, peerId, peerOnline });
      } catch (error) {
        console.error("call:start failed:", error.message);
        return reply({ ok: false, error: "Could not start the call." });
      }
    });

    socket.on("call:accept", (payload, ack) => {
      const reply = (data) => { if (typeof ack === "function") ack(data); };
      if (!user) return reply({ ok: false, error: "Not authenticated." });

      const call = activeCalls.get(String(payload?.callId || ""));
      if (!call || call.calleeId !== user.id) {
        return reply({ ok: false, error: "Call is no longer active." });
      }

      if (call.state !== "ringing") {
        return reply({ ok: false, error: "This call was answered on another device." });
      }
      call.state = "active";
      call.acceptedAt = Date.now();
      if (call.ringTimer) clearTimeout(call.ringTimer);
      // Stop the ringing on the callee's other phones/tabs.
      socket.to(`user:${user.id}`).emit("call:ended", { callId: call.id, reason: "answered_elsewhere" });
      io.to(`user:${call.callerId}`).emit("call:accepted", {
        callId: call.id,
        conversationId: call.conversationId,
        calleeId: user.id
      });
      return reply({ ok: true, callId: call.id, mode: call.mode, callerId: call.callerId });
    });

    socket.on("call:reject", (payload) => {
      if (!user) return;
      const callId = String(payload?.callId || "");
      const call = activeCalls.get(callId);
      if (!call || (call.calleeId !== user.id && call.callerId !== user.id)) return;

      clearCall(callId);
      const otherId = call.callerId === user.id ? call.calleeId : call.callerId;
      socket.to(`user:${user.id}`).emit("call:ended", { callId, reason: "declined_elsewhere" });
      io.to(`user:${otherId}`).emit("call:rejected", {
        callId,
        reason: String(payload?.reason || "declined").slice(0, 40)
      });
    });

    socket.on("call:signal", (payload) => {
      if (!user) return;
      const call = activeCalls.get(String(payload?.callId || ""));
      if (!call || (call.callerId !== user.id && call.calleeId !== user.id)) return;

      const otherId = call.callerId === user.id ? call.calleeId : call.callerId;
      io.to(`user:${otherId}`).emit("call:signal", {
        callId: call.id,
        fromUserId: user.id,
        sdp: payload?.sdp || null,
        candidate: payload?.candidate || null
      });
    });

    socket.on("call:end", (payload) => {
      if (!user) return;
      const callId = String(payload?.callId || "");
      const call = activeCalls.get(callId);
      if (!call || (call.callerId !== user.id && call.calleeId !== user.id)) return;

      clearCall(callId);
      // Caller gave up before it was answered: tell the callee they missed it.
      if (call.state === "ringing" && call.callerId === user.id) {
        recordMissedCall(call);
      }
      const otherId = call.callerId === user.id ? call.calleeId : call.callerId;
      socket.to(`user:${user.id}`).emit("call:ended", { callId, reason: "ended_elsewhere" });
      io.to(`user:${otherId}`).emit("call:ended", {
        callId,
        reason: String(payload?.reason || "hangup").slice(0, 40)
      });
    });

    socket.on("group-call:start", async (payload, ack) => {
      if (!user) return typeof ack === "function" && ack({ ok: false });
      const conversationId = String(payload?.conversationId || "");
      if (!UUID_RE.test(conversationId)) return typeof ack === "function" && ack({ ok: false });
      const mode = payload?.mode === "video" ? "video" : "audio";
      const members = await pool.query("SELECT u.id, u.username, u.display_name FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = $1 AND u.is_active = TRUE", [conversationId]);
      if (!members.rows.some((m) => m.id === user.id) || members.rows.length < 2) return typeof ack === "function" && ack({ ok: false, error: "Group membership required." });
      const callId = crypto.randomUUID();
      const caller = { id: user.id, username: user.username, display_name: user.display_name || user.username || "Galaxy user" };
      activeGroupCalls.set(callId, { id: callId, conversationId, mode, hostId: user.id, participants: new Map([[user.id, caller]]) });
      for (const m of members.rows) if (m.id !== user.id) io.to("user:" + m.id).emit("group-call:incoming", { callId, conversationId, mode, caller });
      if (typeof ack === "function") ack({ ok: true, callId });
    });
    socket.on("group-call:join", async (payload, ack) => {
      const call = activeGroupCalls.get(String(payload?.callId || ""));
      if (!user || !call) return typeof ack === "function" && ack({ ok: false, error: "Call unavailable." });
      const member = await pool.query("SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2", [call.conversationId, user.id]);
      if (!member.rowCount) return typeof ack === "function" && ack({ ok: false, error: "Not a group member." });
      if (!call.participants.has(user.id) && call.participants.size >= 8) return typeof ack === "function" && ack({ ok: false, error: "Group call is full." });
      const peers = [...call.participants.values()].filter((p) => p.id !== user.id);
      const participant = { id: user.id, username: user.username, display_name: user.display_name || user.username || "Galaxy user" };
      call.participants.set(user.id, participant);
      for (const p of peers) io.to("user:" + p.id).emit("group-call:peer-joined", { callId: call.id, participant });
      if (typeof ack === "function") ack({ ok: true, callId: call.id, conversationId: call.conversationId, mode: call.mode, peers });
    });
    socket.on("group-call:signal", (payload) => {
      if (!user) return;
      const call = activeGroupCalls.get(String(payload?.callId || ""));
      const targetId = String(payload?.toUserId || "");
      if (!call || !call.participants.has(user.id) || !call.participants.has(targetId) || targetId === user.id) return;
      io.to("user:" + targetId).emit("group-call:signal", { callId: call.id, fromUserId: user.id, sdp: payload?.sdp || null, candidate: payload?.candidate || null });
    });
    socket.on("group-call:leave", (payload) => {
      if (!user) return;
      const callId = String(payload?.callId || ""); const call = activeGroupCalls.get(callId);
      if (!call || !call.participants.has(user.id)) return;
      call.participants.delete(user.id);
      for (const p of call.participants.values()) io.to("user:" + p.id).emit("group-call:peer-left", { callId, userId: user.id });
      if (!call.participants.size) activeGroupCalls.delete(callId);
      else if (call.hostId === user.id) {
        call.hostId = call.participants.keys().next().value;
        io.to("user:" + call.hostId).emit("group-call:host-transferred", { callId });
      }
    });
    socket.on("group-call:end", (payload) => {
      if (!user) return;
      const callId = String(payload?.callId || ""); const call = activeGroupCalls.get(callId);
      if (!call || call.hostId !== user.id) return;
      activeGroupCalls.delete(callId);
      for (const p of call.participants.values()) if (p.id !== user.id) io.to("user:" + p.id).emit("group-call:ended", { callId, reason: "host_ended" });
    });

    socket.on("disconnect", async () => {
      if (!user) return;
      socket.broadcast.emit("presence:update", { userId: user.id, online: false, at: new Date().toISOString() });

      // Only end the user's active calls if they have no other open tabs/sockets.
      try {
        const remaining = await io.in(`user:${user.id}`).fetchSockets();
        if (remaining.length > 0) return;
      } catch {
        return;
      }

      for (const [callId, call] of activeGroupCalls.entries()) {
        if (!call.participants.has(user.id)) continue;
        call.participants.delete(user.id);
        for (const participant of call.participants.values()) io.to("user:" + participant.id).emit("group-call:peer-left", { callId, userId: user.id });
        if (!call.participants.size) activeGroupCalls.delete(callId);
        else if (call.hostId === user.id) {
          call.hostId = call.participants.keys().next().value;
          io.to("user:" + call.hostId).emit("group-call:host-transferred", { callId });
        }
      }

      for (const [callId, call] of activeCalls.entries()) {
        if (call.callerId === user.id || call.calleeId === user.id) {
          clearCall(callId);
          const otherId = call.callerId === user.id ? call.calleeId : call.callerId;
          io.to(`user:${otherId}`).emit("call:ended", { callId, reason: "disconnected" });
        }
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
