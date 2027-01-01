/* Galaxy Chats: 1-on-1 WebRTC Audio & Video Calls via Socket.IO signaling */
(() => {
  "use strict";

  const FALLBACK_ICE = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  };
  const RING_TIMEOUT_MS = 45000;
  // The Android app runs on localhost and talks to the Render server.
  const API_BASE = typeof GALAXY_API_BASE === "string" ? GALAXY_API_BASE : "";
  const END_REASONS = {
    no_answer: "No answer",
    disconnected: "Call dropped",
    timeout: "No answer"
  };

  const ICONS = {
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.8 12.8 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.8 12.8 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>',
    video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="m22 8-6 4 6 4V8z"/></svg>',
    videoOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.66 6H14a2 2 0 0 1 2 2v2.34l1 1L22 8v8"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><line x1="2" y1="2" x2="22" y2="22"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
    micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
    flip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M8 16H3v5"/></svg>',
    hangup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.8 12.8 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.4 19.4 0 0 1-3.33-2.67m-2.67-3.34a19.8 19.8 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.8 12.8 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><line x1="22" y1="2" x2="2" y2="22"/></svg>'
  };

  let socket = null;
  let activeCall = null; // { id, conversationId, peerName, mode, direction, muted, camOff, facingMode }
  let incomingCall = null;
  let groupCall = null;
  const groupPeers = new Map();
  let pc = null;
  let localStream = null;
  let remoteStream = null;
  let pendingIceCandidates = [];
  let durationTimer = null;
  let ringTimeout = null;
  let ringInterval = null;
  let audioCtx = null;
  let callStartTime = 0;

  let overlayEl = null;
  let incomingEl = null;

  function escape(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
  }

  function initialFor(name) {
    const trimmed = String(name || "G").trim();
    return (trimmed[0] || "G").toUpperCase();
  }

  function formatDuration(seconds) {
    const m = Math.floor(seconds / 60);
    const s = String(seconds % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function setStatus(text) {
    const el = overlayEl?.querySelector("#gcStatus");
    if (el) el.textContent = text;
  }

  function showChatStatus(text) {
    const el = document.getElementById("waChatStatus");
    if (el) el.textContent = text;
  }

  // ---------- Subtle Web Audio ringtone (zero external files) ----------
  function playTone(freq, durationSec) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationSec);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + durationSec + 0.02);
    } catch {}
  }

  function startRingtone(incoming) {
    stopRingtone();
    const ring = () => {
      if (incoming) {
        playTone(587.33, 0.28);
        setTimeout(() => playTone(783.99, 0.34), 220);
      } else {
        playTone(440, 0.45);
      }
    };
    ring();
    ringInterval = setInterval(ring, incoming ? 2200 : 2800);
  }

  function stopRingtone() {
    clearInterval(ringInterval);
    ringInterval = null;
    try { navigator.vibrate?.(0); } catch {}
  }

  // ---------- Overlay UI ----------
  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    overlayEl = document.createElement("div");
    overlayEl.id = "gcOverlay";
    overlayEl.className = "gc-overlay is-audio";
    overlayEl.hidden = true;
    overlayEl.setAttribute("role", "dialog");
    overlayEl.setAttribute("aria-modal", "true");
    overlayEl.setAttribute("aria-label", "Galaxy call");
    overlayEl.innerHTML = `
      <video id="gcRemoteVideo" class="gc-remote-video" autoplay playsinline></video>
      <audio id="gcRemoteAudio" class="gc-remote-audio" autoplay playsinline></audio>
      <video id="gcLocalVideo" class="gc-local-video" autoplay muted playsinline hidden></video>
      <header class="gc-topbar">
        <h2 id="gcPeerName" class="gc-peer-name">Galaxy</h2>
        <p id="gcStatus" class="gc-status" role="status" aria-live="polite">Calling…</p>
      </header>
      <div class="gc-avatar-stage">
        <div id="gcAvatarRing" class="gc-avatar-ring" aria-hidden="true">G</div>
      </div>
      <div class="gc-controls">
        <button type="button" id="gcMuteBtn" class="gc-ctrl" aria-pressed="false" aria-label="Mute microphone">${ICONS.mic}</button>
        <button type="button" id="gcCamBtn" class="gc-ctrl" aria-pressed="false" aria-label="Turn camera off" hidden>${ICONS.video}</button>
        <button type="button" id="gcFlipBtn" class="gc-ctrl" aria-label="Flip camera" hidden>${ICONS.flip}</button>
        <button type="button" id="gcEndBtn" class="gc-ctrl gc-ctrl-end" aria-label="End call">${ICONS.hangup}</button>
      </div>`;
    document.body.appendChild(overlayEl);

    overlayEl.querySelector("#gcMuteBtn").addEventListener("click", toggleMute);
    overlayEl.querySelector("#gcCamBtn").addEventListener("click", toggleCamera);
    overlayEl.querySelector("#gcFlipBtn").addEventListener("click", flipCamera);
    overlayEl.querySelector("#gcEndBtn").addEventListener("click", () => hangup("hangup", true));
    return overlayEl;
  }

  function showOverlay(peerName, mode, statusText) {
    const el = ensureOverlay();
    const isVideo = mode === "video";
    el.classList.toggle("is-video", isVideo);
    el.classList.toggle("is-audio", !isVideo);
    el.classList.add("is-ringing");
    el.classList.remove("is-connected");
    el.querySelector("#gcPeerName").textContent = peerName || "Galaxy";
    el.querySelector("#gcAvatarRing").textContent = initialFor(peerName);
    el.querySelector("#gcCamBtn").hidden = !isVideo;
    el.querySelector("#gcFlipBtn").hidden = !isVideo;
    el.querySelector("#gcLocalVideo").hidden = !isVideo;
    el.querySelector("#gcMuteBtn").setAttribute("aria-pressed", "false");
    el.querySelector("#gcMuteBtn").innerHTML = ICONS.mic;
    el.querySelector("#gcCamBtn").setAttribute("aria-pressed", "false");
    el.querySelector("#gcCamBtn").innerHTML = ICONS.video;
    setStatus(statusText);
    el.hidden = false;
  }

  function hideIncomingBanner() {
    incomingEl?.remove();
    incomingEl = null;
  }

  function showIncomingBanner(call) {
    hideIncomingBanner();
    const callerName = call.caller?.display_name || call.caller?.username || "Galaxy user";
    const el = document.createElement("div");
    el.className = "gc-incoming";
    el.setAttribute("role", "alertdialog");
    el.setAttribute("aria-label", `Incoming ${call.mode} call from ${callerName}`);
    el.innerHTML = `
      <div class="gc-incoming-info">
        <strong>${escape(callerName)}</strong>
        <span>Incoming ${call.mode === "video" ? "video" : "audio"} call…</span>
      </div>
      <div class="gc-incoming-btns">
        <button type="button" class="gc-ctrl gc-ctrl-decline" id="gcDeclineBtn" aria-label="Decline call">${ICONS.hangup}</button>
        <button type="button" class="gc-ctrl gc-ctrl-accept" id="gcAcceptBtn" aria-label="Accept call">${call.mode === "video" ? ICONS.video : ICONS.phone}</button>
      </div>`;
    document.body.appendChild(el);
    incomingEl = el;
    el.querySelector("#gcDeclineBtn").addEventListener("click", declineIncomingCall);
    el.querySelector("#gcAcceptBtn").addEventListener("click", acceptIncomingCall);
  }

  async function makeGroupPeer(callId, participant, offerer) {
    const id = String(participant.id);
    if (groupPeers.has(id)) return groupPeers.get(id);
    const peer = { pc: new RTCPeerConnection(await loadIceConfig()), pending: [], name: participant.display_name || participant.username || "Group member" };
    groupPeers.set(id, peer);
    localStream?.getTracks().forEach((track) => peer.pc.addTrack(track, localStream));
    peer.pc.onicecandidate = (event) => {
      if (event.candidate && groupCall?.id === callId) socket.emit("group-call:signal", { callId, toUserId: id, candidate: event.candidate });
    };
    peer.pc.ontrack = (event) => {
      const stream = event.streams?.[0];
      if (!stream) return;
      let grid = overlayEl.querySelector("#gcGroupGrid");
      if (!grid) {
        grid = document.createElement("div");
        grid.id = "gcGroupGrid";
        grid.className = "gc-group-grid";
        overlayEl.querySelector(".gc-avatar-stage").appendChild(grid);
      }
      let tile = grid.querySelector('[data-peer-id="' + CSS.escape(id) + '"]');
      if (!tile) {
        tile = document.createElement("div");
        tile.className = "gc-group-tile";
        tile.dataset.peerId = id;
        tile.innerHTML = '<video autoplay playsinline hidden></video><audio autoplay playsinline></audio><span></span>';
        grid.appendChild(tile);
      }
      tile.querySelector("span").textContent = peer.name;
      const video = tile.querySelector("video");
      const audio = tile.querySelector("audio");
      if (stream.getVideoTracks().length) {
        video.srcObject = stream; video.hidden = false; audio.srcObject = null; video.play?.().catch(() => {});
      } else { audio.srcObject = stream; audio.play?.().catch(() => {}); }
    };
    if (offerer) {
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      socket.emit("group-call:signal", { callId, toUserId: id, sdp: peer.pc.localDescription });
    }
    return peer;
  }

  async function handleGroupSignal(payload) {
    if (!groupCall || groupCall.id !== payload?.callId) return;
    const id = String(payload.fromUserId || "");
    if (!id) return;
    let peer = groupPeers.get(id);
    if (!peer) peer = await makeGroupPeer(payload.callId, { id }, false);
    if (payload.sdp) {
      await peer.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      while (peer.pending.length) await peer.pc.addIceCandidate(new RTCIceCandidate(peer.pending.shift())).catch(() => {});
      if (payload.sdp.type === "offer") {
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        socket.emit("group-call:signal", { callId: groupCall.id, toUserId: id, sdp: peer.pc.localDescription });
      }
    } else if (payload.candidate) {
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
      else peer.pending.push(payload.candidate);
    }
  }

  function removeGroupPeer(id) {
    const peer = groupPeers.get(String(id));
    if (!peer) return;
    try { peer.pc.close(); } catch {}
    groupPeers.delete(String(id));
    overlayEl?.querySelector('[data-peer-id="' + CSS.escape(String(id)) + '"]')?.remove();
  }

  async function groupStart(conversationId, groupName, mode) {
    if (activeCall || incomingCall || groupCall) return;
    const sock = ensureSocket();
    if (!sock) return showChatStatus("Calls are unavailable right now.");
    showOverlay(groupName, mode, "Requesting permissions…");
    try { localStream = await captureLocalMedia(mode, "user"); }
    catch { cleanupCall(); return showChatStatus("Allow microphone and camera access to call."); }
    if (mode === "video") overlayEl.querySelector("#gcLocalVideo").srcObject = localStream;
    sock.emit("group-call:start", { conversationId, mode, groupName }, (res) => {
      if (!res?.ok) { setStatus(res?.error || "Could not start group call."); cleanupAfterDelay(1200); return; }
      groupCall = { id: res.callId, conversationId, mode, groupName, host: true };
      overlayEl.classList.add("is-group");
      overlayEl.querySelector("#gcFlipBtn").hidden = true;
      setStatus("Waiting for group members…");
      startDurationTimer();
    });
  }
  async function groupJoin(call) {
    incomingCall = null; hideIncomingBanner(); stopRingtone();
    showOverlay(call.groupName || "Group call", call.mode, "Joining…");
    try { localStream = await captureLocalMedia(call.mode, "user"); }
    catch { cleanupCall(); showChatStatus("Allow microphone and camera access to join."); return; }
    groupCall = { id: call.callId, conversationId: call.conversationId, mode: call.mode, groupName: call.groupName || "Group call", host: false };
    overlayEl.classList.add("is-group");
    overlayEl.querySelector("#gcFlipBtn").hidden = true;
    socket.emit("group-call:join", { callId: call.callId }, async (res) => {
      if (!res?.ok) { setStatus(res?.error || "Could not join."); cleanupAfterDelay(1200); return; }
      for (const participant of (res.peers || [])) await makeGroupPeer(call.callId, participant, false);
      setStatus("Connected · " + (res.peers.length + 1) + " participants");
      startDurationTimer();
    });
  }
  function closeGroupCall() {
    for (const peer of groupPeers.values()) { try { peer.close(); } catch {} }
    groupPeers.clear();
    groupCall = null;
  }

  // ---------- Socket.IO ----------
  function ensureSocket() {
    if (typeof window.io !== "function") return null;
    if (!socket) {
      const options = { withCredentials: true, transports: ["websocket", "polling"] };
      socket = API_BASE ? window.io(API_BASE, options) : window.io(options);

      socket.on("group-call:incoming", (payload) => {
        if (!payload?.callId || activeCall || incomingCall || groupCall) return;
        incomingCall = { ...payload, isGroup: true };
        showIncomingBanner(incomingCall);
        startRingtone(true);
      });
      socket.on("group-call:peer-joined", (payload) => {
        if (groupCall?.id === payload?.callId && payload.participant) makeGroupPeer(payload.callId, payload.participant, true).catch(console.warn);
      });
      socket.on("group-call:signal", (payload) => handleGroupSignal(payload).catch(console.warn));
      socket.on("group-call:host-transferred", (payload) => {
        if (groupCall?.id === payload?.callId) groupCall.host = true;
      });
      socket.on("group-call:peer-left", (payload) => {
        if (groupCall?.id === payload?.callId) removeGroupPeer(payload.userId);
      });
      socket.on("group-call:ended", (payload) => {
        if (groupCall?.id !== payload?.callId) return;
        setStatus("Group call ended");
        cleanupAfterDelay(800);
      });
      socket.on("call:incoming", (payload) => {
        if (!payload?.callId) return;
        if (activeCall || incomingCall || groupCall) {
          socket.emit("call:reject", { callId: payload.callId, reason: "busy" });
          return;
        }
        incomingCall = payload;
        showIncomingBanner(payload);
        startRingtone(true);
        try { navigator.vibrate?.([400, 300, 400, 300, 400]); } catch {}
      });

      socket.on("call:accepted", async (payload) => {
        if (!activeCall || activeCall.id !== payload?.callId) return;
        clearTimeout(ringTimeout);
        stopRingtone();
        setStatus("Connecting…");
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socket.emit("call:signal", { callId: activeCall.id, sdp: pc.localDescription });
        } catch {
          setStatus("Connection failed.");
          setTimeout(() => hangup("error", true), 1200);
        }
      });

      socket.on("call:rejected", (payload) => {
        if (incomingCall && incomingCall.callId === payload?.callId) {
          incomingCall = null;
          hideIncomingBanner();
          stopRingtone();
          return;
        }
        if (!activeCall || activeCall.id !== payload?.callId) return;
        setStatus(payload.reason === "busy" ? "Line busy" : "Call declined");
        cleanupAfterDelay(1200);
      });

      socket.on("call:ended", (payload) => {
        if (incomingCall && incomingCall.callId === payload?.callId) {
          incomingCall = null;
          hideIncomingBanner();
          stopRingtone();
          return;
        }
        if (!activeCall || activeCall.id !== payload?.callId) return;
        setStatus(END_REASONS[payload.reason] || "Call ended");
        cleanupAfterDelay(900);
      });

      socket.on("call:signal", async (payload) => {
        if (!activeCall || activeCall.id !== payload?.callId || !pc) return;
        try {
          if (payload.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            while (pendingIceCandidates.length) {
              const cand = pendingIceCandidates.shift();
              await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }
            if (payload.sdp.type === "offer") {
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              socket.emit("call:signal", { callId: activeCall.id, sdp: pc.localDescription });
            }
          } else if (payload.candidate) {
            if (pc.remoteDescription && pc.remoteDescription.type) {
              await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
            } else {
              pendingIceCandidates.push(payload.candidate);
            }
          }
        } catch (error) {
          console.warn("Call signal error:", error.message);
        }
      });
    } else if (!socket.connected) {
      socket.connect();
    }
    return socket;
  }

  // ---------- WebRTC setup & controls ----------
  async function loadIceConfig() {
    try {
      const response = await fetch(`${API_BASE}/api/calls/ice-servers`, { credentials: "include" });
      if (!response.ok) return FALLBACK_ICE;
      const data = await response.json();
      if (Array.isArray(data.iceServers) && data.iceServers.length) return { iceServers: data.iceServers };
    } catch {}
    return FALLBACK_ICE;
  }

  async function captureLocalMedia(mode, facingMode = "user") {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Calling is not supported on this browser.");
    }
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: mode === "video" ? { facingMode, width: { ideal: 720 }, height: { ideal: 1280 } } : false
    });
  }

  function startDurationTimer() {
    clearInterval(durationTimer);
    callStartTime = Date.now();
    setStatus("0:00");
    durationTimer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - callStartTime) / 1000);
      setStatus(formatDuration(elapsed));
    }, 1000);
  }

  async function createPeerConnection(callId, mode) {
    const config = await loadIceConfig();
    pc = new RTCPeerConnection(config);
    remoteStream = new MediaStream();
    pendingIceCandidates = [];

    const remoteVideo = overlayEl.querySelector("#gcRemoteVideo");
    const remoteAudio = overlayEl.querySelector("#gcRemoteAudio");
    if (mode === "video") {
      remoteVideo.srcObject = remoteStream;
      remoteAudio.srcObject = null;
    } else {
      remoteAudio.srcObject = remoteStream;
      remoteVideo.srcObject = null;
    }

    localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

    pc.addEventListener("track", (event) => {
      event.streams[0]?.getTracks().forEach((track) => {
        if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
          remoteStream.addTrack(track);
        }
      });
      // Some phones need an explicit play() once media arrives.
      const target = mode === "video" ? remoteVideo : remoteAudio;
      target.play?.().catch(() => {});
    });

    pc.addEventListener("icecandidate", (event) => {
      if (event.candidate && socket && activeCall?.id === callId) {
        socket.emit("call:signal", { callId, candidate: event.candidate });
      }
    });

    pc.addEventListener("connectionstatechange", () => {
      if (!pc || activeCall?.id !== callId) return;
      if (pc.connectionState === "connected") {
        stopRingtone();
        clearTimeout(ringTimeout);
        overlayEl.classList.remove("is-ringing");
        overlayEl.classList.add("is-connected");
        startDurationTimer();
      } else if (pc.connectionState === "failed") {
        setStatus("Connection lost");
        cleanupAfterDelay(1200);
      } else if (pc.connectionState === "closed") {
        cleanupCall();
      }
    });
  }

  async function startCall(conversationId, peerName, mode, isGroup = false) {
    if (isGroup) return groupStart(conversationId, peerName, mode);
    if (activeCall || incomingCall) return;
    const sock = ensureSocket();
    if (!sock) {
      showChatStatus("Calls are unavailable right now.");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      showChatStatus("Audio and video calls are not supported on this browser.");
      return;
    }

    showOverlay(peerName, mode, "Requesting permissions…");
    try {
      localStream = await captureLocalMedia(mode, "user");
    } catch {
      cleanupCall();
      showChatStatus(mode === "video"
        ? "Allow camera and microphone access to make a video call."
        : "Allow microphone access to make an audio call.");
      return;
    }

    const localVideo = overlayEl.querySelector("#gcLocalVideo");
    if (mode === "video") {
      localVideo.srcObject = localStream;
      localVideo.classList.remove("is-back");
    }

    setStatus("Calling…");
    sock.emit("call:start", { conversationId, mode }, async (res) => {
      if (!res?.ok) {
        setStatus(res?.error || "Could not place call.");
        cleanupAfterDelay(1400);
        return;
      }
      activeCall = {
        id: res.callId,
        conversationId,
        peerName,
        mode,
        direction: "outgoing",
        muted: false,
        camOff: false,
        facingMode: "user"
      };
      await createPeerConnection(res.callId, mode);
      setStatus(res.peerOnline ? "Ringing…" : "Notifying…");
      startRingtone(false);
      ringTimeout = setTimeout(() => {
        setStatus("No answer");
        hangup("timeout", true);
      }, RING_TIMEOUT_MS);
    });
  }

  async function acceptIncomingCall() {
    if (!incomingCall) return;
    const call = incomingCall;
    incomingCall = null;
    hideIncomingBanner();
    stopRingtone();

    if (call.isGroup) return groupJoin(call);
    const callerName = call.caller?.display_name || call.caller?.username || "Galaxy user";
    showOverlay(callerName, call.mode, "Connecting…");
    try {
      localStream = await captureLocalMedia(call.mode, "user");
    } catch {
      socket?.emit("call:reject", { callId: call.callId, reason: "permission_denied" });
      cleanupCall();
      showChatStatus("Allow microphone/camera access to answer calls.");
      return;
    }

    if (call.mode === "video") {
      const localVideo = overlayEl.querySelector("#gcLocalVideo");
      localVideo.srcObject = localStream;
      localVideo.classList.remove("is-back");
    }

    activeCall = {
      id: call.callId,
      conversationId: call.conversationId,
      peerName: callerName,
      mode: call.mode,
      direction: "incoming",
      muted: false,
      camOff: false,
      facingMode: "user"
    };

    await createPeerConnection(call.callId, call.mode);
    socket?.emit("call:accept", { callId: call.callId }, (res) => {
      if (!res?.ok) {
        setStatus(res?.error || "Call ended");
        cleanupAfterDelay(1000);
      }
    });
  }

  function declineIncomingCall() {
    if (!incomingCall) return;
    socket?.emit("call:reject", { callId: incomingCall.callId, reason: "declined" });
    incomingCall = null;
    hideIncomingBanner();
    stopRingtone();
  }

  function toggleMute() {
    if ((!activeCall && !groupCall) || !localStream) return;
    const callState = activeCall || groupCall;
    callState.muted = !callState.muted;
    localStream.getAudioTracks().forEach((track) => { track.enabled = !callState.muted; });
    const btn = overlayEl?.querySelector("#gcMuteBtn");
    if (btn) {
      btn.setAttribute("aria-pressed", String(callState.muted));
      btn.setAttribute("aria-label", callState.muted ? "Unmute microphone" : "Mute microphone");
      btn.innerHTML = callState.muted ? ICONS.micOff : ICONS.mic;
    }
  }

  function toggleCamera() {
    if ((!activeCall && !groupCall) || !localStream || (activeCall || groupCall).mode !== "video") return;
    const callState = activeCall || groupCall;
    callState.camOff = !callState.camOff;
    localStream.getVideoTracks().forEach((track) => { track.enabled = !callState.camOff; });
    const btn = overlayEl?.querySelector("#gcCamBtn");
    if (btn) {
      btn.setAttribute("aria-pressed", String(callState.camOff));
      btn.setAttribute("aria-label", callState.camOff ? "Turn camera on" : "Turn camera off");
      btn.innerHTML = callState.camOff ? ICONS.videoOff : ICONS.video;
    }
  }

  async function flipCamera() {
    if (!activeCall || !pc || !localStream || activeCall.mode !== "video") return;
    const nextFacing = activeCall.facingMode === "user" ? "environment" : "user";
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: nextFacing, width: { ideal: 720 }, height: { ideal: 1280 } },
        audio: false
      });
      const newTrack = nextStream.getVideoTracks()[0];
      const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
      if (sender && newTrack) {
        await sender.replaceTrack(newTrack);
        localStream.getVideoTracks().forEach((t) => { t.stop(); localStream.removeTrack(t); });
        localStream.addTrack(newTrack);
        activeCall.facingMode = nextFacing;
        const localVideo = overlayEl?.querySelector("#gcLocalVideo");
        if (localVideo) {
          localVideo.srcObject = localStream;
          localVideo.classList.toggle("is-back", nextFacing === "environment");
        }
      }
    } catch {}
  }

  function cleanupAfterDelay(ms) {
    stopRingtone();
    clearInterval(durationTimer);
    clearTimeout(ringTimeout);
    setTimeout(cleanupCall, ms);
  }

  function cleanupCall() {
    stopRingtone();
    closeGroupCall();
    clearInterval(durationTimer);
    clearTimeout(ringTimeout);
    durationTimer = null;
    ringTimeout = null;
    pendingIceCandidates = [];
    if (pc) {
      try { pc.close(); } catch {}
      pc = null;
    }
    if (localStream) {
      localStream.getTracks().forEach((track) => track.stop());
      localStream = null;
    }
    remoteStream = null;
    activeCall = null;
    if (overlayEl) {
      overlayEl.hidden = true;
      overlayEl.classList.remove("is-ringing", "is-connected");
      const rv = overlayEl.querySelector("#gcRemoteVideo");
      const ra = overlayEl.querySelector("#gcRemoteAudio");
      const lv = overlayEl.querySelector("#gcLocalVideo");
      if (rv) rv.srcObject = null;
      if (ra) ra.srcObject = null;
      if (lv) lv.srcObject = null;
    }
  }

  function hangup(reason = "hangup", notifyServer = true) {
    if (groupCall) {
      if (notifyServer && socket) socket.emit(groupCall.host ? "group-call:end" : "group-call:leave", { callId: groupCall.id });
      closeGroupCall();
      cleanupCall();
      return;
    }
    if (notifyServer && activeCall && socket) {
      socket.emit("call:end", { callId: activeCall.id, reason });
    }
    cleanupCall();
  }

  // ---------- Inject Audio / Video buttons into thread header ----------
  function enhanceThreadHeader() {
    document.querySelectorAll(".wa-thread-header").forEach((header) => {
      if (header.dataset.callsEnhanced === "true") return;
      const conversationId = header.dataset.conversationId;
      if (!conversationId) return;

    const isGroup = header.dataset.isGroup === "true";
    const peerName = header.dataset.peerName || (isGroup ? "Group call" : "Galaxy");
    const group = document.createElement("div");
    group.className = "wa-call-actions";
    group.innerHTML = [
      `<button type="button" class="wa-call-btn" data-call-mode="audio" aria-label="Start audio call with ${escape(peerName)}" title="Audio call">${ICONS.phone}</button>`,
      `<button type="button" class="wa-call-btn" data-call-mode="video" aria-label="Start video call with ${escape(peerName)}" title="Video call">${ICONS.video}</button>`
    ].join("");
      header.appendChild(group);
      header.dataset.callsEnhanced = "true";
      group.querySelectorAll("[data-call-mode]").forEach((btn) => {
        btn.addEventListener("click", () => startCall(conversationId, peerName, btn.dataset.callMode, isGroup));
      });
    });
  }

  // Observe the whole document because the chat panel can be mounted outside .welcome.
  const callHeaderObserver = new MutationObserver(() => enhanceThreadHeader());
  callHeaderObserver.observe(document.documentElement, { childList: true, subtree: true });
  enhanceThreadHeader();

  // Connect socket once page loads / session settles so incoming calls can arrive anywhere in Galaxy.
  window.addEventListener("load", () => ensureSocket());
  if (window.galaxySessionReady) {
    Promise.resolve(window.galaxySessionReady).then(() => {
      if (socket) { socket.disconnect(); socket.connect(); }
      else ensureSocket();
    });
  }

  window.addEventListener("pagehide", () => hangup("disconnected", true));
  window.GalaxyCalls = { startCall, hangup };
})();
