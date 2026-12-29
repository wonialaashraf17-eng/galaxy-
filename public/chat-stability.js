/* Galaxy Chats: fast split-pane messenger with instant cache, optimistic sends, and photo/video/file uploads. */
(function () {
  const EMOJIS = ["❤️", "😂", "👍", "😮", "😢", "🔥"];
  const CHATS_CACHE_KEY = "galaxy_chats_cache_v1";
  const MSG_CACHE_PREFIX = "galaxy_msgs_v1:";
  const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
  const MAX_FILES_PER_SEND = 10;
  const OUTBOX_KEY = "galaxy_chat_outbox_v1"; // unsent text messages survive reloads
  const RETRY_DELAYS = [2000, 5000, 12000];
  const STALL_MS = 60000; // abort and retry an upload that makes no progress for a minute

  let conversationId = null;
  let activePeer = null;
  let refreshTimer = null;
  let refreshInFlight = false;
  let typingTimer = null;
  let typingSentAt = 0;
  let lastPresencePing = 0;
  let chats = readJsonCache(CHATS_CACHE_KEY, []);
  let messageCache = new Map();
  let pendingMessages = new Map(); // conversationId -> array of optimistic/failed messages
  let pendingAttachments = []; // [{ file, previewUrl, kind }] waiting in the composer
  const uploadJobs = new Map(); // client_message_id -> { xhr, file, caption, conversationId, attempts }
  let lastPeerRead = null;
  let lastReactions = [];
  let uploadInFlight = false;

  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const apiBase = () => (typeof GALAXY_API_BASE !== "undefined" ? GALAXY_API_BASE : "");
  const withBase = (url) => (/^(https?:|blob:|data:)/i.test(String(url || "")) ? url : `${apiBase()}${url}`);
  const featureUrl = (id, suffix) => `/api/chat-features/${encodeURIComponent(id)}${suffix}`;
  const newClientId = () => (crypto.randomUUID ? crypto.randomUUID() : `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const safePhoto = (url) => (/^https:\/\//i.test(String(url || "")) ? String(url) : "");
  function avatarMarkup(person, name, extraClass = "") {
    const photo = safePhoto(person?.avatar_url);
    const tag = person?.username ? ` data-presence="${escape(person.username)}"${typeof person.online === "boolean" ? ` data-online="${person.online}"` : ""} data-profile-username="${escape(person.username)}" role="button" tabindex="0" aria-label="View @${escape(person.username)} profile"` : "";
    return `<span class="wa-avatar ${extraClass}"${tag}>${photo ? `<img src="${escape(photo)}" alt="" loading="lazy" decoding="async">` : escape((String(name).trim()[0] || "G").toUpperCase())}</span>`;
  }
  const time = (value) => value ? new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";

  function readJsonCache(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJsonCache(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota issues.
    }
  }

  function saveOutbox() {
    const texts = [];
    for (const list of pendingMessages.values()) {
      for (const m of list) if (m.message_type === "text") texts.push({ ...m, _pending: false, _failed: true });
    }
    writeJsonCache(OUTBOX_KEY, texts.slice(-200));
  }

  function loadOutbox() {
    const saved = readJsonCache(OUTBOX_KEY, []);
    if (!Array.isArray(saved)) return;
    for (const m of saved) {
      if (!m?.conversation_id || !m.client_message_id) continue;
      const key = String(m.conversation_id);
      const list = pendingMessages.get(key) || [];
      if (!list.some((x) => x.client_message_id === m.client_message_id)) list.push(m);
      pendingMessages.set(key, list);
    }
  }

  function updatePending(id, clientId, patch) {
    const key = String(id);
    const list = (pendingMessages.get(key) || []).map((m) => (m.client_message_id === clientId ? { ...m, ...patch } : m));
    pendingMessages.set(key, list);
    saveOutbox();
  }

  function removePending(id, clientId) {
    const key = String(id);
    const list = (pendingMessages.get(key) || []).filter((m) => m.client_message_id !== clientId);
    pendingMessages.set(key, list);
    saveOutbox();
  }

  function getCachedMessages(id) {
    if (messageCache.has(id)) return messageCache.get(id);
    const cached = readJsonCache(MSG_CACHE_PREFIX + id, []);
    const list = Array.isArray(cached) ? cached : [];
    messageCache.set(id, list);
    return list;
  }

  function setCachedMessages(id, messages) {
    const trimmed = Array.isArray(messages) ? messages.slice(-100) : [];
    messageCache.set(id, trimmed);
    writeJsonCache(MSG_CACHE_PREFIX + id, trimmed);
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function detectFileKind(file) {
    const mime = file?.type || "";
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return "audio";
    return "file";
  }

  function previewText(lastMessage) {
    if (!lastMessage) return "Tap to open chat";
    if (lastMessage.message_type === "image") return lastMessage.content ? `📷 ${lastMessage.content}` : "📷 Photo";
    if (lastMessage.message_type === "video") return lastMessage.content ? `🎥 ${lastMessage.content}` : "🎥 Video";
    if (lastMessage.message_type === "audio") return "🎵 Audio";
    if (lastMessage.message_type === "file") return lastMessage.content ? `📎 ${lastMessage.content}` : "📎 File";
    return lastMessage.content || "Tap to open chat";
  }

  function stopRefresh() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = null;
    clearTimeout(typingTimer);
  }

  function setStatus(text, kind = "") {
    const status = document.getElementById("waChatStatus");
    if (!status) return;
    status.textContent = text;
    status.dataset.kind = kind;
  }

  function setUploadProgress(percent, label) {
    const bar = document.getElementById("waUploadProgress");
    const fill = document.getElementById("waUploadProgressFill");
    const text = document.getElementById("waUploadProgressLabel");
    if (!bar || !fill || !text) return;
    if (percent === null) {
      bar.hidden = true;
      fill.style.width = "0%";
      text.textContent = "";
      return;
    }
    bar.hidden = false;
    fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    text.textContent = label || `Uploading… ${Math.round(percent)}%`;
  }

  function syncDrawer() {
    window.galaxyDrawer?.setChats?.(chats);
  }

  function saveChats(nextList) {
    chats = Array.isArray(nextList) ? nextList : [];
    writeJsonCache(CHATS_CACHE_KEY, chats.slice(0, 60));
    syncDrawer();
  }

  function bumpConversationPreview(id, message) {
    const idx = chats.findIndex((item) => String(item.id) === String(id));
    if (idx === -1) return;
    const updated = {
      ...chats[idx],
      last_message: {
        content: message.content,
        message_type: message.message_type,
        sender_id: message.sender_id,
        created_at: message.created_at
      }
    };
    chats.splice(idx, 1);
    chats.unshift(updated);
    writeJsonCache(CHATS_CACHE_KEY, chats.slice(0, 60));
    renderChatList();
    syncDrawer();
  }

  function rowMarkup(conversation) {
    const person = conversation.other_user || {};
    const title = person.display_name || person.username || conversation.title || "Conversation";
    const preview = previewText(conversation.last_message);
    const stamp = conversation.last_message?.created_at ? time(conversation.last_message.created_at) : "";
    return `<button type="button" class="wa-chat-row ${String(conversation.id) === String(conversationId) ? "selected" : ""}" data-chat-id="${escape(conversation.id)}">
      ${avatarMarkup(person, title)}
      <span class="wa-chat-copy"><strong>${escape(title)}</strong><small>${escape(preview)}</small></span>
      <time>${escape(stamp)}</time>
    </button>`;
  }

  function renderChatList() {
    const list = document.getElementById("waConversationList");
    if (!list) return;
    if (!chats.length) {
      list.innerHTML = '<div class="wa-empty-list">No chats yet. Start one with a username above.</div>';
      return;
    }
    const query = (document.getElementById("waSearch")?.value || "").trim().toLowerCase();
    list.innerHTML = chats.map(rowMarkup).join("");
    list.querySelectorAll("[data-chat-id]").forEach((button) => {
      if (query) button.hidden = !button.textContent.toLowerCase().includes(query);
      button.addEventListener("click", () => {
        const selected = chats.find((item) => String(item.id) === button.dataset.chatId);
        if (selected) openStableConversation(selected);
      });
    });
  }

  function uploadOverlay(message) {
    if (!message._upload) return "";
    const pct = Math.round(message._progress || 0);
    if (message._failed) {
      return `<div class="wa-upload-overlay failed"><button type="button" class="wa-upload-retry" data-retry="${escape(message.client_message_id)}">↻ Retry</button></div>`;
    }
    return `<div class="wa-upload-overlay"><span class="wa-upload-progress-ring"><span class="wa-upload-ring" style="--p:${pct}"></span><b>${message._waiting ? "…" : `${pct}%`}</b></span><button type="button" class="wa-upload-cancel" data-cancel-upload="${escape(message.client_message_id)}" aria-label="Cancel upload">✕</button></div>`;
  }

  function mediaMarkup(message) {
    if (!message.media_url) return "";
    if (message._upload) {
      const local = message.media_url ? escape(message.media_url) : "";
      const overlay = uploadOverlay(message);
      if (message.message_type === "image" && local) return `<div class="wa-upload-media"><img src="${local}" alt="">${overlay}</div>`;
      if (message.message_type === "video" && local) return `<div class="wa-upload-media"><video src="${local}" muted playsinline preload="metadata"></video>${overlay}</div>`;
      return `<div class="wa-upload-media wa-upload-file"><span class="wa-file-icon" aria-hidden="true">${message.message_type === "audio" ? "🎵" : "📎"}</span><span class="wa-file-name">${escape(message._name || "Attachment")}<small>${escape(formatBytes(message._size))}</small></span>${overlay}</div>`;
    }
    const url = escape(withBase(message.media_url));
    const safeLabel = escape(message.content || "Attachment");
    if (message.message_type === "image") {
      return `<a class="wa-image-link" href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${safeLabel}" loading="lazy"></a>`;
    }
    if (message.message_type === "video") {
      return `<div class="wa-video-wrap"><video src="${url}" controls playsinline preload="metadata"></video><a class="wa-media-download" href="${url}?download=1" download>↓ Save video</a></div>`;
    }
    if (message.message_type === "audio") {
      return `<div class="wa-audio-wrap"><audio src="${url}" controls preload="metadata"></audio></div>`;
    }
    return `<a class="wa-file-link" href="${url}?download=1" target="_blank" rel="noopener"><span class="wa-file-icon" aria-hidden="true">📎</span><span class="wa-file-name">${safeLabel}</span><span class="wa-file-dl" aria-hidden="true">↓</span></a>`;
  }

  function messageMarkup(message, peerRead, reactionRows) {
    const own = message.is_own === true || (currentUser && String(message.sender_id) === String(currentUser.id));
    const media = mediaMarkup(message);
    const stateClass = message._pending ? "pending" : message._failed ? "failed" : "";
    const reactions = message._pending || message._failed
      ? []
      : reactionRows.filter((item) => String(item.message_id) === String(message.id));
    const read = own && !message._pending && !message._failed && peerRead?.read_at && new Date(peerRead.read_at) >= new Date(message.created_at);
    const captionHtml = message._upload
      ? (message.content && message.content !== message._name ? `<p class="wa-file-caption">${escape(message.content)}</p>` : "")
      : message.content && !message.media_url
      ? `<p>${escape(message.content)}</p>`
      : message.media_url && message.message_type !== "file" && message.content
        ? `<p class="wa-file-caption">${escape(message.content)}</p>`
        : "";
    const statusIcon = message._pending
      ? '<span class="wa-pending-dot" title="Sending…">◔</span>'
      : message._failed
        ? `<span class="wa-failed-mark" title="Not sent">!</span>${message._upload ? "" : `<button type="button" class="wa-retry-text" data-retry="${escape(message.client_message_id)}">Not sent · Retry</button>`}<button type="button" class="wa-discard" data-discard="${escape(message.client_message_id)}" aria-label="Delete unsent message">✕</button>`
        : read
          ? '<span class="wa-read" title="Read">✓✓</span>'
          : own
            ? '<span class="wa-sent" title="Sent">✓</span>'
            : "";
    const reactionHtml = message._pending || message._failed
      ? ""
      : `<div class="wa-reactions">${reactions.map((item) => `<button type="button" class="wa-reaction ${item.mine ? "mine" : ""}" data-react="${escape(message.id)}" data-emoji="${escape(item.emoji)}">${escape(item.emoji)} <small>${item.count}</small></button>`).join("")}<button type="button" class="wa-add-reaction" data-reaction-picker="${escape(message.id)}" aria-label="Add reaction">＋</button></div>`;

    return `<article class="wa-message ${own ? "own" : "received"} ${stateClass}${message._upload ? " uploading" : ""}" data-message-id="${escape(message.id)}">
      ${!own ? `<strong class="wa-sender">${escape(message.sender_display_name || message.sender_username || "User")}</strong>` : ""}${media}
      ${captionHtml}
      <footer><time datetime="${escape(message.created_at)}">${escape(time(message.created_at))}</time>${statusIcon}</footer>
      ${reactionHtml}
    </article>`;
  }

  function renderMessageList(id, messages, peerRead = lastPeerRead, reactionRows = lastReactions, forceScroll = false) {
    const list = document.getElementById("waMessageList");
    if (!list || String(conversationId) !== String(id)) return;

    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    const optimistic = pendingMessages.get(String(id)) || [];
    const combined = [...messages, ...optimistic];

    const rendered = combined.length
      ? combined.map((message) => messageMarkup(message, peerRead, reactionRows)).join("")
      : '<div class="wa-empty-thread">Say hello, or tap + to share a photo, video, or file ✨</div>';

    if (list.dataset.renderedHtml !== rendered || list.dataset.renderedConversation !== String(id)) {
      const oldTop = list.scrollTop;
      list.innerHTML = rendered;
      list.dataset.renderedHtml = rendered;
      list.dataset.renderedConversation = String(id);
      bindReactions(list);
      if (forceScroll || nearBottom || list.dataset.userScrolled !== "true") {
        list.scrollTop = list.scrollHeight;
      } else {
        list.scrollTop = oldTop;
      }
    }
  }

  function bindReactions(list) {
    list.querySelectorAll("[data-reaction-picker]").forEach((button) => button.addEventListener("click", (event) => {
      event.stopPropagation();
      document.querySelector(".wa-reaction-picker")?.remove();
      const picker = document.createElement("div");
      picker.className = "wa-reaction-picker";
      picker.innerHTML = EMOJIS.map((emoji) => `<button type="button" data-pick="${escape(emoji)}" aria-label="React ${escape(emoji)}">${emoji}</button>`).join("");
      button.closest(".wa-message").append(picker);
      picker.querySelectorAll("[data-pick]").forEach((choice) => choice.addEventListener("click", () => {
        picker.remove();
        sendReaction(button.dataset.reactionPicker, choice.dataset.pick);
      }));
    }));
    list.querySelectorAll("[data-react]").forEach((button) => button.addEventListener("click", () => sendReaction(button.dataset.react, button.dataset.emoji)));
    list.querySelectorAll("[data-retry]").forEach((button) => button.addEventListener("click", () => retryMessage(button.dataset.retry)));
    list.querySelectorAll("[data-cancel-upload]").forEach((button) => button.addEventListener("click", () => cancelUpload(button.dataset.cancelUpload)));
    list.querySelectorAll("[data-discard]").forEach((button) => button.addEventListener("click", () => {
      const job = uploadJobs.get(button.dataset.discard);
      if (job) { job.cancelled = true; job.xhr?.abort(); uploadJobs.delete(button.dataset.discard); }
      removePending(conversationId, button.dataset.discard);
      renderMessageList(conversationId, getCachedMessages(conversationId));
    }));
  }

  async function sendReaction(messageId, emoji) {
    if (!conversationId) return;
    try {
      await apiRequest(featureUrl(conversationId, `/messages/${encodeURIComponent(messageId)}/reactions`), { method: "POST", body: JSON.stringify({ emoji }) });
      await refreshMessages(false);
    } catch (error) { setStatus(error.message, "error"); }
  }

  async function refreshMessages(allowScroll = true) {
    if (!conversationId || refreshInFlight) return;
    const activeId = String(conversationId);
    const list = document.getElementById("waMessageList");
    if (!list) return;
    refreshInFlight = true;
    try {
      const [data, readData] = await Promise.all([
        apiRequest(`/api/chats/${encodeURIComponent(activeId)}/messages`),
        apiRequest(featureUrl(activeId, "/read")).catch(() => ({ receipt: null }))
      ]);
      if (!list.isConnected || String(conversationId) !== activeId) return;

      const messages = Array.isArray(data.messages) ? data.messages : [];
      lastPeerRead = readData.receipt || null;

      // Clear any optimistic messages that the server has confirmed.
      const serverClientIds = new Set(messages.map((m) => m.client_message_id).filter(Boolean));
      const pending = (pendingMessages.get(activeId) || []).filter((m) => !serverClientIds.has(m.client_message_id));
      pendingMessages.set(activeId, pending);
      saveOutbox();

      setCachedMessages(activeId, messages);

      let reactionData = { reactions: [] };
      const ids = messages.map((item) => item.id).filter(Boolean);
      if (ids.length) {
        reactionData = await apiRequest(`${featureUrl(activeId, "/reactions")}?messages=${encodeURIComponent(ids.join(","))}`).catch(() => ({ reactions: [] }));
      }
      if (!list.isConnected || String(conversationId) !== activeId) return;
      lastReactions = reactionData.reactions || [];

      renderMessageList(activeId, messages, lastPeerRead, lastReactions, allowScroll && !list.dataset.userScrolled);

      apiRequest(featureUrl(activeId, "/read"), { method: "POST" }).catch(() => {});
      if (messages.length) {
        const last = messages[messages.length - 1];
        const chat = chats.find((item) => String(item.id) === activeId);
        if (chat && (!chat.last_message || chat.last_message.created_at !== last.created_at)) {
          bumpConversationPreview(activeId, last);
        }
      }
      if (!uploadInFlight) {
        if (navigator.onLine) setStatus("");
        else setStatus("You're offline — messages will send when you reconnect.", "warn");
      }
    } catch (error) {
      if (!uploadInFlight && String(conversationId) === activeId) {
        setStatus(navigator.onLine ? (error.message || "Can't reach Galaxy — showing saved messages") : "You're offline — messages will send when you reconnect.", "warn");
      }
    } finally {
      refreshInFlight = false;
    }
  }

  async function refreshIndicators() {
    if (!conversationId) return;
    const activeId = String(conversationId);
    try {
      const [presence, typing] = await Promise.all([
        apiRequest(featureUrl(activeId, "/presence")),
        apiRequest(featureUrl(activeId, "/typing"))
      ]);
      if (String(conversationId) !== activeId) return;
      const status = document.getElementById("waOnlineStatus");
      if (status) {
        if (presence.peer?.username) window.galaxyPresence?.markOnline?.(presence.peer.username, Boolean(presence.peer.online));
        status.innerHTML = presence.peer?.online
          ? '<i class="wa-online-dot"></i> online'
          : presence.peer?.last_seen
            ? `last seen ${escape(new Date(presence.peer.last_seen).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}`
            : "Galaxy chat";
      }
      const typingStatus = document.getElementById("waTypingStatus");
      if (typingStatus) typingStatus.textContent = typing.typing ? `${typing.username} is typing…` : "";
      if (Date.now() - lastPresencePing > 10000) {
        lastPresencePing = Date.now();
        apiRequest(featureUrl(activeId, "/presence"), { method: "POST" }).catch(() => {});
      }
    } catch { }
  }

  function clearPendingAttachment() {
    for (const item of pendingAttachments) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    pendingAttachments = [];
    renderAttachmentPreview();
  }

  function renderAttachmentPreview() {
    const preview = document.getElementById("waAttachmentPreview");
    if (!preview) return;
    preview.replaceChildren();
    preview.hidden = !pendingAttachments.length;
    pendingAttachments.forEach((item, index) => {
      const { file, previewUrl, kind } = item;
      const card = document.createElement("div");
      card.className = "wa-preview-chip";
      if (kind === "image" && previewUrl) {
        const img = document.createElement("img");
        img.src = previewUrl; img.alt = file.name;
        card.append(img);
      } else if (kind === "video" && previewUrl) {
        const vid = document.createElement("video");
        vid.src = previewUrl; vid.muted = true; vid.playsInline = true; vid.preload = "metadata";
        card.append(vid);
      } else {
        const icon = document.createElement("span");
        icon.className = "wa-preview-icon";
        icon.textContent = kind === "audio" ? "🎵" : "📎";
        card.append(icon);
      }
      const meta = document.createElement("div");
      meta.className = "wa-preview-meta";
      const nameEl = document.createElement("strong");
      nameEl.textContent = file.name || "Attachment";
      const sizeEl = document.createElement("small");
      sizeEl.textContent = `${kind.toUpperCase()} · ${formatBytes(file.size)}`;
      meta.append(nameEl, sizeEl);
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "wa-preview-remove";
      removeBtn.setAttribute("aria-label", `Remove ${file.name || "attachment"}`);
      removeBtn.textContent = "✕";
      removeBtn.addEventListener("click", () => {
        const [removed] = pendingAttachments.splice(index, 1);
        if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
        renderAttachmentPreview();
      });
      card.append(meta, removeBtn);
      preview.append(card);
    });
  }

  function addPendingAttachments(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    const tooBig = files.filter((file) => file.size > MAX_UPLOAD_BYTES && detectFileKind(file) !== "image");
    const accepted = files.filter((file) => !tooBig.includes(file)).slice(0, MAX_FILES_PER_SEND - pendingAttachments.length);
    for (const file of accepted) {
      const kind = detectFileKind(file);
      const previewUrl = (kind === "image" || kind === "video") ? URL.createObjectURL(file) : null;
      pendingAttachments.push({ file, previewUrl, kind });
    }
    renderAttachmentPreview();
    if (tooBig.length) setStatus(`${tooBig.length === 1 ? `"${tooBig[0].name}" is` : `${tooBig.length} files are`} over 50 MB and can't be sent.`, "error");
    else if (files.length > accepted.length) setStatus(`You can send up to ${MAX_FILES_PER_SEND} files at once.`, "warn");
    else setStatus("");
    document.getElementById("waMessageInput")?.focus();
  }
  const setPendingAttachment = (file) => addPendingAttachments([file]);

  // Big phone photos are shrunk before upload: faster, cheaper on data and far less likely to fail.
  async function prepareImage(file) {
    const type = (file.type || "").toLowerCase();
    if (!/^image\/(jpeg|png|webp)$/.test(type) || file.size < 1.5 * 1024 * 1024 || typeof createImageBitmap !== "function") return file;
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      const outType = type === "image/png" ? "image/webp" : "image/jpeg";
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, outType, 0.86));
      if (!blob || blob.size >= file.size) return file;
      const name = file.name.replace(/\.[^.]+$/, "") + (outType === "image/webp" ? ".webp" : ".jpg");
      return new File([blob], name, { type: outType, lastModified: file.lastModified });
    } catch {
      return file;
    }
  }

  function uploadAttachmentWithProgress(targetConversationId, file, caption, clientMessageId, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const job = uploadJobs.get(clientMessageId);
      if (job) job.xhr = xhr;
      let stallTimer = null;
      const armStall = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => { xhr._stalled = true; xhr.abort(); }, STALL_MS);
      };
      xhr.open("POST", withBase(featureUrl(targetConversationId, "/media")), true);
      xhr.withCredentials = true;
      xhr.upload.addEventListener("progress", (event) => {
        armStall();
        if (event.lengthComputable) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
      });
      xhr.upload.addEventListener("load", () => { onProgress(99); armStall(); });
      xhr.addEventListener("load", () => {
        clearTimeout(stallTimer);
        let data = {};
        try { data = JSON.parse(xhr.responseText || "{}"); } catch { }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
        const error = new Error(data.error || `Upload failed (${xhr.status})`);
        error.retryable = data.retryable !== false && (xhr.status >= 500 || xhr.status === 408 || xhr.status === 429 || xhr.status === 0);
        error.status = xhr.status;
        reject(error);
      });
      xhr.addEventListener("error", () => { clearTimeout(stallTimer); const e = new Error("Connection lost while uploading."); e.retryable = true; reject(e); });
      xhr.addEventListener("abort", () => {
        clearTimeout(stallTimer);
        const e = new Error(xhr._stalled ? "Upload stalled." : "Upload canceled.");
        e.retryable = Boolean(xhr._stalled); e.cancelled = !xhr._stalled;
        reject(e);
      });
      const formData = new FormData();
      if (caption) formData.append("caption", caption);
      formData.append("client_message_id", clientMessageId);
      formData.append("file", file, file.name || "attachment"); // file last so fields arrive first
      armStall();
      xhr.send(formData);
    });
  }

  const waitForOnline = () => navigator.onLine ? Promise.resolve() : new Promise((resolve) => window.addEventListener("online", resolve, { once: true }));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function rerender(id) {
    if (String(conversationId) === String(id)) renderMessageList(id, getCachedMessages(id));
  }

  // One upload at a time keeps phones on weak connections from choking.
  let uploadChain = Promise.resolve();
  function queueUpload(id, clientId) {
    uploadChain = uploadChain.then(() => runUpload(id, clientId)).catch(() => {});
    return uploadChain;
  }

  async function runUpload(id, clientId) {
    const job = uploadJobs.get(clientId);
    if (!job || job.cancelled) return;
    uploadInFlight = true;
    let lastPaint = 0;
    try {
      if (!job.prepared) {
        job.file = job.kind === "image" ? await prepareImage(job.file) : job.file;
        job.prepared = true;
        if (job.file.size > MAX_UPLOAD_BYTES) {
          const e = new Error(`"${job.file.name}" is over 50 MB.`); e.retryable = false; throw e;
        }
      }
      for (let attempt = 0; ; attempt += 1) {
        if (job.cancelled) return;
        if (!navigator.onLine) {
          updatePending(id, clientId, { _waiting: true, _pending: true, _failed: false });
          rerender(id);
          setStatus("You're offline — the upload will continue when you reconnect.", "warn");
          await waitForOnline();
        }
        updatePending(id, clientId, { _waiting: false, _pending: true, _failed: false, _progress: 0 });
        rerender(id);
        try {
          const result = await uploadAttachmentWithProgress(id, job.file, job.caption, clientId, (pct) => {
            updatePending(id, clientId, { _progress: pct });
            if (Date.now() - lastPaint > 150 || pct >= 99) { lastPaint = Date.now(); rerender(id); }
          });
          if (result.message) {
            const cached = getCachedMessages(id).filter((m) => m.client_message_id !== clientId);
            cached.push({ ...result.message, client_message_id: clientId, is_own: true });
            setCachedMessages(id, cached);
            bumpConversationPreview(id, result.message);
          }
          const done = (pendingMessages.get(String(id)) || []).find((m) => m.client_message_id === clientId);
          if (done?._previewUrl) setTimeout(() => URL.revokeObjectURL(done._previewUrl), 8000);
          removePending(id, clientId);
          uploadJobs.delete(clientId);
          rerender(id);
          setStatus("");
          return;
        } catch (error) {
          if (error.cancelled || job.cancelled) return;
          if (!error.retryable || attempt >= RETRY_DELAYS.length) throw error;
          setStatus(`${error.message} Retrying…`, "warn");
          await sleep(RETRY_DELAYS[attempt]);
        }
      }
    } catch (error) {
      updatePending(id, clientId, { _pending: false, _failed: true, _waiting: false });
      rerender(id);
      setStatus(error.message || "Could not send attachment.", "error");
    } finally {
      uploadInFlight = false;
    }
  }

  function cancelUpload(clientId) {
    const job = uploadJobs.get(clientId);
    const id = job?.conversationId || conversationId;
    if (job) { job.cancelled = true; job.xhr?.abort(); uploadJobs.delete(clientId); }
    const item = (pendingMessages.get(String(id)) || []).find((m) => m.client_message_id === clientId);
    if (item?._previewUrl) URL.revokeObjectURL(item._previewUrl);
    removePending(id, clientId);
    rerender(id);
    setStatus("Upload canceled.");
  }

  function startAttachmentSend(id, attachments, caption) {
    attachments.forEach((attachment, index) => {
      const clientId = newClientId();
      const kind = attachment.kind;
      const message = {
        id: clientId,
        client_message_id: clientId,
        conversation_id: id,
        sender_id: currentUser?.id || "me",
        message_type: kind,
        content: index === 0 && caption ? caption : attachment.file.name,
        media_url: attachment.previewUrl || "pending",
        created_at: new Date().toISOString(),
        is_own: true,
        _upload: true,
        _pending: true,
        _progress: 0,
        _name: attachment.file.name,
        _size: attachment.file.size,
        _previewUrl: attachment.previewUrl
      };
      const list = pendingMessages.get(id) || [];
      list.push(message);
      pendingMessages.set(id, list);
      uploadJobs.set(clientId, { file: attachment.file, kind, caption: index === 0 ? caption : "", conversationId: id });
      queueUpload(id, clientId);
    });
    renderMessageList(id, getCachedMessages(id), lastPeerRead, lastReactions, true);
  }

  async function sendText(id, clientId) {
    const item = (pendingMessages.get(id) || []).find((m) => m.client_message_id === clientId);
    if (!item) return;
    updatePending(id, clientId, { _pending: true, _failed: false });
    rerender(id);
    for (let attempt = 0; ; attempt += 1) {
      try {
        await waitForOnline();
        const result = await apiRequest(`/api/chats/${encodeURIComponent(id)}/messages`, {
          method: "POST",
          body: JSON.stringify({ content: item.content, clientMessageId: clientId })
        });
        removePending(id, clientId);
        if (result.message) {
          const next = getCachedMessages(id).filter((m) => m.client_message_id !== clientId);
          next.push({ ...result.message, client_message_id: clientId, is_own: true });
          setCachedMessages(id, next);
        }
        rerender(id);
        if (String(conversationId) === id) setStatus("");
        return true;
      } catch (error) {
        const retryable = navigator.onLine === false || /fetch|network|load failed|5\d\d|timed? ?out/i.test(String(error.message));
        if (!retryable || attempt >= RETRY_DELAYS.length - 1) {
          updatePending(id, clientId, { _pending: false, _failed: true });
          rerender(id);
          if (String(conversationId) === id) setStatus(error.message || "Message failed to send.", "error");
          return false;
        }
        await sleep(RETRY_DELAYS[attempt]);
      }
    }
  }

  function retryMessage(clientId) {
    const id = String(conversationId || "");
    const item = (pendingMessages.get(id) || []).find((m) => m.client_message_id === clientId);
    if (!item) return;
    if (item._upload) {
      const job = uploadJobs.get(clientId);
      if (!job) { setStatus("That file is no longer available — pick it again to send.", "error"); return; }
      job.cancelled = false;
      queueUpload(id, clientId);
    } else {
      sendText(id, clientId);
    }
  }

  // Resend texts that were left unsent (app closed or offline) once we're back online.
  function flushOutbox(id) {
    const list = pendingMessages.get(String(id)) || [];
    for (const m of list) if (!m._upload && m._failed && navigator.onLine) sendText(String(id), m.client_message_id);
  }

  function autoGrow(input) {
    input.style.height = "auto";
    input.style.height = `${Math.min(Math.max(input.scrollHeight, 40), 160)}px`;
  }

  function bindComposer() {
    const input = document.getElementById("waMessageInput");
    const form = document.getElementById("waSendForm");
    const menu = document.getElementById("waAttachMenu");
    const attachBtn = document.getElementById("waAttachButton");
    const photoInput = document.getElementById("waPhotoInput");
    const videoInput = document.getElementById("waVideoInput");
    const fileInput = document.getElementById("waFileInput");
    const thread = document.querySelector(".wa-thread");
    if (!input || !form) return;

    // The production chat UI is rendered by chat-stability.js (waSendForm),
    // so mount Galaxy AI here rather than in the legacy app.js chat renderer.
    let aiDock = document.getElementById("waGalaxyAi");
    if (!aiDock) {
      aiDock = document.createElement("section");
      aiDock.className = "wa-galaxy-ai";
      aiDock.id = "waGalaxyAi";
      aiDock.setAttribute("aria-label", "Galaxy AI assistant");
      aiDock.innerHTML = `
        <button type="button" class="wa-ai-launch" id="waAiLaunch" aria-expanded="false" aria-controls="waAiPanel">✦ <span>Galaxy AI</span></button>
        <div class="wa-ai-panel" id="waAiPanel" role="dialog" aria-modal="true" aria-label="Galaxy AI assistant" hidden>
          <header class="wa-ai-header"><div class="wa-ai-brand"><span class="wa-ai-mark">✦</span><span><strong>Galaxy AI</strong><small>Your AI assistant</small></span></div><div class="wa-ai-header-actions"><button type="button" id="waAiNew" class="wa-ai-new">＋ New chat</button><button type="button" id="waAiClose" class="wa-ai-close" aria-label="Close Galaxy AI">×</button></div></header>
          <p class="wa-ai-privacy">Your prompt is sent securely to the AI provider. Chat messages are not automatically shared.</p>
          <div class="wa-ai-transcript" id="waAiTranscript" aria-live="polite"><div class="wa-ai-welcome"><span class="wa-ai-welcome-icon">✦</span><h2>What can I help with?</h2><p>Ask anything, explore an idea, or get help writing.</p></div></div>
          <form id="waAiForm" class="wa-ai-composer"><textarea id="waAiPrompt" maxlength="4000" rows="1" placeholder="Message Galaxy AI…" required></textarea><button type="submit" id="waAiSend" aria-label="Send message">↑</button></form>
          <p class="wa-ai-status" id="waAiStatus" role="status"></p>
        </div>`;
      const dock = form.closest(".wa-composer-dock") || form.parentElement;
      dock.insertBefore(aiDock, form);
    }

    const aiLaunch = aiDock.querySelector("#waAiLaunch");
    const aiPanel = aiDock.querySelector("#waAiPanel");
    const aiPrompt = aiDock.querySelector("#waAiPrompt");
    const aiTranscript = aiDock.querySelector("#waAiTranscript");
    const aiStatus = aiDock.querySelector("#waAiStatus");
    aiLaunch?.addEventListener("click", () => {
      const opening = aiPanel.hidden;
      aiPanel.hidden = !opening;
      aiLaunch.setAttribute("aria-expanded", String(opening));
      document.body.classList.toggle("wa-ai-open", opening);
      if (opening) aiPrompt.focus();
    });
    aiDock.querySelector("#waAiClose")?.addEventListener("click", () => {
      aiPanel.hidden = true;
      document.body.classList.remove("wa-ai-open");
      aiLaunch.setAttribute("aria-expanded", "false");
    });
    aiPanel?.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        aiPanel.hidden = true;
        document.body.classList.remove("wa-ai-open");
        aiLaunch.setAttribute("aria-expanded", "false");
      }
    });
    aiDock.querySelector("#waAiNew")?.addEventListener("click", () => {
      aiTranscript.innerHTML = '<div class="wa-ai-welcome"><span class="wa-ai-welcome-icon">✦</span><h2>What can I help with?</h2><p>Ask anything, explore an idea, or get help writing.</p></div>';
      aiStatus.textContent = "";
      aiPrompt.focus();
    });
    aiPrompt?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        aiDock.querySelector("#waAiForm")?.requestSubmit();
      }
    });
    function renderGalaxyAiMarkdown(target, source) {
      const blocks = String(source || "").split(/\n\s*\n/);
      const inline = (value) => escape(value)
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/\*(.+?)\*/g, "<em>$1</em>");
      target.innerHTML = blocks.map((block) => {
        const trimmed = block.trim();
        if (!trimmed) return "";
        const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
        if (heading) {
          const level = Math.min(4, heading[1].length + 1);
          return "<h" + level + ">" + inline(heading[2]) + "</h" + level + ">";
        }
        const rows = trimmed.split("\n");
        if (rows.every((line) => /^\s*[-*]\s+/.test(line))) return "<ul>" + rows.map((line) => "<li>" + inline(line.replace(/^\s*[-*]\s+/, "")) + "</li>").join("") + "</ul>";
        if (rows.every((line) => /^\s*\d+[.)]\s+/.test(line))) return "<ol>" + rows.map((line) => "<li>" + inline(line.replace(/^\s*\d+[.)]\s+/, "")) + "</li>").join("") + "</ol>";
        return "<p>" + inline(trimmed).replace(/\n/g, "<br>") + "</p>";
      }).join("");
    }
    aiDock.querySelector("#waAiForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const prompt = aiPrompt.value.trim();
      const activeConversationId = String(conversationId || "");
      if (!prompt || !activeConversationId) return;
      const ask = aiDock.querySelector("#waAiSend");
      const question = document.createElement("p");
      question.className = "wa-ai-question";
      question.textContent = prompt;
      aiTranscript.append(question);
      const answerWrap = document.createElement("div");
      answerWrap.className = "wa-ai-answer-wrap";
      const answer = document.createElement("div");
      answer.className = "wa-ai-answer";
      answer.setAttribute("aria-label", "Galaxy AI response");
      const copyAnswer = document.createElement("button");
      copyAnswer.type = "button";
      copyAnswer.className = "wa-ai-copy";
      copyAnswer.textContent = "Copy";
      copyAnswer.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(answer.dataset.raw || "");
          copyAnswer.textContent = "Copied";
          setTimeout(() => { copyAnswer.textContent = "Copy"; }, 1600);
        } catch {
          aiStatus.textContent = "Copy is unavailable here. Select the answer text to copy it.";
        }
      });
      answerWrap.append(answer, copyAnswer);
      aiTranscript.append(answerWrap);
      answer.dataset.raw = "";
      aiPrompt.value = "";
      ask.disabled = true;
      aiStatus.textContent = "Galaxy AI is connecting…";
      try {
        const response = await fetch(withBase("/api/ai/chat/" + encodeURIComponent(activeConversationId) + "/stream"), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
          body: JSON.stringify({ prompt })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || "Galaxy AI request failed (" + response.status + ").");
        }
        if (!response.body) throw new Error("Your browser could not open a streamed response. Please try again.");
        aiStatus.textContent = "Galaxy AI is thinking…";
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let receivedText = false;
        let finished = false;
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop() || "";
          for (const eventText of events) {
            const dataLine = eventText.split(/\r?\n/).find((line) => line.startsWith("data:"));
            if (!dataLine) continue;
            const raw = dataLine.slice(5).trim();
            if (raw === "[DONE]") { finished = true; break; }
            let item;
            try { item = JSON.parse(raw); } catch { continue; }
            if (item.error) throw new Error(item.error);
            if (typeof item.text === "string" && item.text) {
              answer.dataset.raw = (answer.dataset.raw || "") + item.text;
              renderGalaxyAiMarkdown(answer, answer.dataset.raw);
              receivedText = true;
              aiStatus.textContent = "Galaxy AI is replying…";
              aiTranscript.scrollTop = aiTranscript.scrollHeight;
            }
          }
        }
        if (!receivedText) throw new Error("Galaxy AI returned an empty reply. Please try again.");
        aiStatus.textContent = "";
      } catch (error) {
        if (!answer.dataset.raw) answerWrap.remove();
        aiStatus.textContent = error.message || "Galaxy AI is temporarily unavailable.";
      } finally {
        ask.disabled = false;
        aiTranscript.scrollTop = aiTranscript.scrollHeight;
        if (conversationId === activeConversationId) aiPrompt.focus();
      }
    });

    function closeAttachMenu() {
      if (menu) menu.hidden = true;
      attachBtn?.setAttribute("aria-expanded", "false");
    }

    attachBtn?.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!menu) return;
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      attachBtn.setAttribute("aria-expanded", String(willOpen));
    });

    document.getElementById("waPickPhoto")?.addEventListener("click", () => { closeAttachMenu(); photoInput?.click(); });
    document.getElementById("waPickVideo")?.addEventListener("click", () => { closeAttachMenu(); videoInput?.click(); });
    document.getElementById("waPickFile")?.addEventListener("click", () => { closeAttachMenu(); fileInput?.click(); });

    [photoInput, videoInput, fileInput].forEach((picker) => {
      picker?.addEventListener("change", () => {
        if (picker.files?.length) addPendingAttachments(picker.files);
        picker.value = "";
      });
    });

    // Paste images straight into the composer.
    input.addEventListener("paste", (event) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            setPendingAttachment(file);
            return;
          }
        }
      }
    });

    // Drag & drop files anywhere on the chat thread.
    if (thread) {
      thread.addEventListener("dragover", (event) => {
        event.preventDefault();
        thread.classList.add("is-dragover");
      });
      thread.addEventListener("dragleave", (event) => {
        if (!thread.contains(event.relatedTarget)) thread.classList.remove("is-dragover");
      });
      thread.addEventListener("drop", (event) => {
        event.preventDefault();
        thread.classList.remove("is-dragover");
        if (event.dataTransfer?.files?.length) addPendingAttachments(event.dataTransfer.files);
      });
    }

    input.addEventListener("input", () => {
      autoGrow(input);
      if (!conversationId) return;
      if (Date.now() - typingSentAt > 1200) {
        typingSentAt = Date.now();
        apiRequest(featureUrl(conversationId, "/typing"), { method: "POST", body: JSON.stringify({ typing: true }) }).catch(() => {});
      }
      clearTimeout(typingTimer);
      const activeId = conversationId;
      typingTimer = setTimeout(() => apiRequest(featureUrl(activeId, "/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {}), 2500);
    });

    // Press Enter to send on desktop (Shift+Enter inserts newline).
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && window.matchMedia("(pointer: fine)").matches) {
        event.preventDefault();
        form.requestSubmit();
      }
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      closeAttachMenu();
      const activeId = String(conversationId || "");
      if (!activeId) return;

      const content = input.value.trim();
      const attachments = pendingAttachments.slice();

      if (!content && !attachments.length) {
        input.focus();
        return;
      }

      input.value = "";
      autoGrow(input);
      clearTimeout(typingTimer);
      apiRequest(featureUrl(activeId, "/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {});

      // Photos, videos and files go out as their own bubbles with progress, retry and cancel.
      if (attachments.length) {
        pendingAttachments = []; // preview URLs now belong to the upload bubbles
        renderAttachmentPreview();
        startAttachmentSend(activeId, attachments, content);
        input.focus();
        return;
      }

      // Optimistic text message send; kept in the outbox until the server confirms it.
      const clientMessageId = newClientId();
      const optimisticMsg = {
        id: clientMessageId,
        client_message_id: clientMessageId,
        conversation_id: activeId,
        sender_id: currentUser?.id || "me",
        message_type: "text",
        content,
        created_at: new Date().toISOString(),
        is_own: true,
        _pending: true
      };
      const pendingList = pendingMessages.get(activeId) || [];
      pendingList.push(optimisticMsg);
      pendingMessages.set(activeId, pendingList);
      saveOutbox();
      renderMessageList(activeId, getCachedMessages(activeId), lastPeerRead, lastReactions, true);
      bumpConversationPreview(activeId, optimisticMsg);
      if (!navigator.onLine) setStatus("You're offline — this will send when you reconnect.", "warn");
      sendText(activeId, clientMessageId).finally(() => input.focus());
    });

    const waList = document.getElementById("waMessageList");
    if (waList) {
      let scrollRaf = 0;
      let lastUserScrolled = null;
      waList.addEventListener("scroll", () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          const userScrolled = waList.scrollHeight - waList.scrollTop - waList.clientHeight > 120;
          if (userScrolled !== lastUserScrolled) {
            lastUserScrolled = userScrolled;
            waList.dataset.userScrolled = String(userScrolled);
          }
        });
      }, { passive: true });
    }

    document.getElementById("waMobileBack")?.addEventListener("click", () => {
      document.querySelector(".wa-chat-shell")?.classList.remove("has-conversation");
      conversationId = null;
      stopRefresh();
      renderChatList();
    });

    document.addEventListener("click", (event) => {
      if (menu && !menu.hidden && !menu.contains(event.target) && !attachBtn?.contains(event.target)) {
        closeAttachMenu();
      }
      if (!event.target.closest(".wa-reaction-picker, [data-reaction-picker]")) {
        document.querySelector(".wa-reaction-picker")?.remove();
      }
    });
  }

  function renderChatShell() {
    showScreen("Chats", `<section class="wa-chat-shell">
      <aside class="wa-sidebar">
        <header class="wa-sidebar-header">
          <div>
            <span class="wa-brand-mark" aria-hidden="true">✦</span>
            <strong>Galaxy Chats</strong>
          </div>
          <button id="waNewChatToggle" type="button" aria-label="New conversation">＋</button>
        </header>
        <form id="waNewChatForm" class="wa-new-chat">
          <input name="username" minlength="3" maxlength="30" placeholder="Start a chat by username" aria-label="Username" required>
          <button type="submit">Start</button>
        </form>
        <label class="wa-search">
          <span aria-hidden="true">⌕</span>
          <input id="waSearch" type="search" placeholder="Search conversations" aria-label="Search conversations">
        </label>
        <nav class="wa-conversation-list" id="waConversationList" aria-label="Your conversations"></nav>
      </aside>
      <main class="wa-thread-panel" id="waThreadPanel">
        <div class="wa-welcome">
          <span class="wa-welcome-icon" aria-hidden="true">✦</span>
          <h2>Your conversations</h2>
          <p>Select a chat or start a new one.</p>
        </div>
      </main>
    </section>`);

    const form = document.getElementById("waNewChatForm");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const username = new FormData(form).get("username").trim();
      const button = form.querySelector("button");
      button.disabled = true;
      try {
        const result = await apiRequest("/api/chats", { method: "POST", body: JSON.stringify({ username }) });
        form.reset();
        await loadConversationData();
        await openStableConversation(result.conversation);
      } catch (error) { showMessage(error.message); }
      finally { button.disabled = false; }
    });

    document.getElementById("waNewChatToggle")?.addEventListener("click", () => document.querySelector("#waNewChatForm input")?.focus());
    document.getElementById("waSearch")?.addEventListener("input", (event) => {
      const query = event.target.value.trim().toLowerCase();
      document.querySelectorAll(".wa-chat-row").forEach((row) => row.hidden = !row.textContent.toLowerCase().includes(query));
    });

    // Render cached chats immediately (0ms).
    renderChatList();
  }

  async function openStableConversation(conversation) {
    // Ensure chat shell is mounted when jumping straight from the swipe-right drawer.
    if (!document.getElementById("waThreadPanel")) {
      await loadChatsStable();
    }
    stopRefresh();
    clearPendingAttachment();
    conversationId = String(conversation.id);
    lastPeerRead = null;
    lastReactions = [];

    const person = conversation.other_user || {};
    activePeer = person;
    const name = person.display_name || person.username || conversation.title || "Conversation";
    const panel = document.getElementById("waThreadPanel");
    if (!panel) return;

    panel.innerHTML = `<section class="wa-thread">
      <header class="wa-thread-header" data-conversation-id="${escape(conversation.id)}" data-peer-name="${escape(name)}">
        <button id="waMobileBack" class="wa-icon-btn wa-mobile-back" type="button" aria-label="Back to chats">‹</button>
        ${avatarMarkup(person, name)}
        <div class="wa-thread-name">
          <strong>${escape(name)}</strong>
          <small id="waOnlineStatus">${person.online ? '<i class="wa-online-dot"></i> online' : "Galaxy chat"}</small>
        </div>
        <span class="wa-typing" id="waTypingStatus" aria-live="polite"></span>
      </header>
      <div class="wa-message-list" id="waMessageList" aria-live="polite"></div>
      <div class="wa-composer-dock">
        <div id="waUploadProgress" class="wa-upload-progress" hidden>
          <div class="wa-upload-progress-track"><div id="waUploadProgressFill" class="wa-upload-progress-fill"></div></div>
          <span id="waUploadProgressLabel"></span>
        </div>
        <p class="wa-status" id="waChatStatus" role="status" aria-live="polite"></p>
        <div id="waAttachmentPreview" class="wa-attachment-preview" hidden></div>
        <form class="wa-composer" id="waSendForm" novalidate>
          <div class="wa-attach-wrap">
            <button class="wa-attach" id="waAttachButton" type="button" aria-label="Attach photo, video, or file" aria-expanded="false">＋</button>
            <div id="waAttachMenu" class="wa-attach-menu" role="menu" hidden>
              <button type="button" role="menuitem" id="waPickPhoto"><span>📷</span> Photo</button>
              <button type="button" role="menuitem" id="waPickVideo"><span>🎥</span> Video</button>
              <button type="button" role="menuitem" id="waPickFile"><span>📎</span> File</button>
            </div>
          </div>
          <input id="waPhotoInput" type="file" accept="image/*,.heic,.heif" multiple hidden>
          <input id="waVideoInput" type="file" accept="video/*,.mov,.mkv,.3gp" multiple hidden>
          <input id="waFileInput" type="file" accept=".pdf,.txt,.csv,.json,.zip,.doc,.docx,.xls,.xlsx,.ppt,.pptx,audio/*,.m4a,.opus" multiple hidden>
          <textarea id="waMessageInput" rows="1" maxlength="4000" placeholder="Message" aria-label="Message"></textarea>
          <button class="wa-send" type="submit" aria-label="Send message">➤</button>
        </form>
      </div>
    </section>`;

    document.querySelector(".wa-chat-shell")?.classList.add("has-conversation");
    renderChatList();
    syncDrawer();
    bindComposer();

    // Instant cached messages render (0ms), then refresh in background.
    const cached = getCachedMessages(conversationId);
    renderMessageList(conversationId, cached, null, [], true);

    refreshMessages(true);
    refreshIndicators();
    startRefresh();
    flushOutbox(conversationId);
  }

  // Poll while the chat is on screen; pause in the background to save battery and data.
  function startRefresh() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      refreshMessages(false);
      refreshIndicators();
    }, 3000);
  }

  // Profile photos in chat lists, thread headers, and message bubbles open the
  // same public profile screen used elsewhere in Galaxy.
  document.addEventListener("click", (event) => {
    const avatar = event.target.closest("[data-profile-username]");
    if (!avatar) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const username = avatar.dataset.profileUsername;
    if (username) window.GalaxyProfile?.open?.(username);
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const avatar = event.target.closest("[data-profile-username]");
    if (!avatar) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (avatar.dataset.profileUsername) window.GalaxyProfile?.open?.(avatar.dataset.profileUsername);
  }, true);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && conversationId && document.getElementById("waMessageList")) {
      refreshMessages(false);
      refreshIndicators();
    }
  });
  window.addEventListener("online", () => {
    if (!conversationId) return;
    setStatus("");
    flushOutbox(conversationId);
    refreshMessages(false);
  });
  window.addEventListener("offline", () => {
    if (conversationId) setStatus("You're offline — messages will send when you reconnect.", "warn");
  });
  // Warn before closing the app mid-upload so a video isn't lost silently.
  window.addEventListener("beforeunload", (event) => {
    if ([...uploadJobs.values()].some((job) => !job.cancelled && job.xhr && job.xhr.readyState !== 4)) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  loadOutbox();

  async function loadChatsStable() {
    stopRefresh();
    conversationId = null;

    if (!currentUser) {
      const session = await apiRequest("/api/auth/me").catch(() => null);
      if (!session?.user) { showAccountForm("login", "chats"); return; }
      currentUser = session.user;
    } else {
      // Revalidate session quietly in the background without blocking chat open.
      apiRequest("/api/auth/me").then((session) => {
        if (!session?.user) showAccountForm("login", "chats");
        else currentUser = session.user;
      }).catch(() => {});
    }

    renderChatShell();
    await loadConversationData();
  }

  async function loadConversationData() {
    const list = document.getElementById("waConversationList");
    if (!list) return;
    try {
      const result = await apiRequest("/api/chats");
      saveChats(Array.isArray(result.conversations) ? result.conversations : []);
      renderChatList();
    } catch (error) {
      if (!chats.length) list.textContent = error.message || "Could not load chats.";
    }
  }

  // Open a conversation from anywhere (profile, Discover, Community, drawer):
  // mount the Chats screen first so the thread shows the same profile photos.
  async function openFromAnywhere(conversation) {
    if (!conversation) return;
    if (!document.getElementById("waThreadPanel")) await loadChatsStable();
    const known = chats.find((item) => String(item.id) === String(conversation.id));
    return openStableConversation(known || conversation);
  }

  // Every Chats entry point (home button, profile, drawer, shortcuts) now uses
  // this controller instead of the older initials-only list in app.js.
  window.loadChats = loadChatsStable;
  window.openConversation = openFromAnywhere;

window.galaxyChats = {
  openChat: openStableConversation,

  openConversationById: async (id) => {
    const targetId = String(id || "");

    if (!targetId) return false;

    // Load the Chats screen if it isn't already mounted.
    if (!document.getElementById("waThreadPanel")) {
      await loadChatsStable();
    } else {
      await loadConversationData();
    }

    // Find the requested conversation.
    const selected = chats.find(
      item => String(item.id) === targetId
    );

    if (!selected) {
      console.warn("Galaxy conversation not found:", targetId);
      return false;
    }

    // Open it using the existing chat controller.
    await openStableConversation(selected);

    return true;
  },

  focusNewChat: async () => {
    await loadChatsStable();
    document.querySelector(".wa-chat-shell")?.classList.remove("has-conversation");
    setTimeout(() => document.querySelector("#waNewChatForm input")?.focus(), 40);
  },

  getActiveConversationId: () => conversationId,
  refreshChats: loadConversationData
};
})();
