/* Galaxy Chats: fast split-pane messenger with instant cache, optimistic sends, and photo/video/file uploads. */
(function () {
  const EMOJIS = ["❤️", "😂", "👍", "😮", "😢", "🔥"];
  const CHATS_CACHE_KEY = "galaxy_chats_cache_v1";
  const MSG_CACHE_PREFIX = "galaxy_msgs_v1:";
  const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

  let conversationId = null;
  let refreshTimer = null;
  let refreshInFlight = false;
  let typingTimer = null;
  let typingSentAt = 0;
  let lastPresencePing = 0;
  let chats = readJsonCache(CHATS_CACHE_KEY, []);
  let messageCache = new Map();
  let pendingMessages = new Map(); // conversationId -> array of optimistic/failed messages
  let pendingAttachment = null; // { file, previewUrl, kind }
  let lastPeerRead = null;
  let lastReactions = [];
  let uploadInFlight = false;

  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const featureUrl = (id, suffix) => `/api/chat-features/${encodeURIComponent(id)}${suffix}`;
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
      <span class="wa-avatar" aria-hidden="true">${escape((title.trim()[0] || "G").toUpperCase())}</span>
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

  function mediaMarkup(message) {
    if (!message.media_url) return "";
    const url = escape(message.media_url);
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
    const captionHtml = message.content && !message.media_url
      ? `<p>${escape(message.content)}</p>`
      : message.media_url && message.message_type !== "file" && message.content
        ? `<p class="wa-file-caption">${escape(message.content)}</p>`
        : "";
    const statusIcon = message._pending
      ? '<span class="wa-pending-dot" title="Sending…">◔</span>'
      : message._failed
        ? '<span class="wa-failed-mark" title="Failed to send">!</span>'
        : read
          ? '<span class="wa-read" title="Read">✓✓</span>'
          : own
            ? '<span class="wa-sent" title="Sent">✓</span>'
            : "";
    const reactionHtml = message._pending || message._failed
      ? ""
      : `<div class="wa-reactions">${reactions.map((item) => `<button type="button" class="wa-reaction ${item.mine ? "mine" : ""}" data-react="${escape(message.id)}" data-emoji="${escape(item.emoji)}">${escape(item.emoji)} <small>${item.count}</small></button>`).join("")}<button type="button" class="wa-add-reaction" data-reaction-picker="${escape(message.id)}" aria-label="Add reaction">＋</button></div>`;

    return `<article class="wa-message ${own ? "own" : "received"} ${stateClass}" data-message-id="${escape(message.id)}">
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
      if (!uploadInFlight) setStatus("");
    } catch (error) {
      if (!uploadInFlight && String(conversationId) === activeId) {
        setStatus(error.message || "Offline — showing saved messages", "warn");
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
    if (pendingAttachment?.previewUrl) {
      URL.revokeObjectURL(pendingAttachment.previewUrl);
    }
    pendingAttachment = null;
    const preview = document.getElementById("waAttachmentPreview");
    if (preview) {
      preview.hidden = true;
      preview.replaceChildren();
    }
  }

  function setPendingAttachment(file) {
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setStatus("Attachments must be 50 MB or smaller.", "error");
      return;
    }
    clearPendingAttachment();
    const kind = detectFileKind(file);
    const previewUrl = (kind === "image" || kind === "video") ? URL.createObjectURL(file) : null;
    pendingAttachment = { file, previewUrl, kind };

    const preview = document.getElementById("waAttachmentPreview");
    if (!preview) return;
    preview.replaceChildren();

    const card = document.createElement("div");
    card.className = "wa-preview-chip";

    if (kind === "image" && previewUrl) {
      const img = document.createElement("img");
      img.src = previewUrl;
      img.alt = file.name;
      card.append(img);
    } else if (kind === "video" && previewUrl) {
      const vid = document.createElement("video");
      vid.src = previewUrl;
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "metadata";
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
    removeBtn.setAttribute("aria-label", "Remove attachment");
    removeBtn.textContent = "✕";
    removeBtn.addEventListener("click", clearPendingAttachment);

    card.append(meta, removeBtn);
    preview.append(card);
    preview.hidden = false;
    setStatus("");
    document.getElementById("waMessageInput")?.focus();
  }

  function uploadAttachmentWithProgress(targetConversationId, file, caption) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", featureUrl(targetConversationId, "/media"), true);
      xhr.withCredentials = true;

      xhr.upload.addEventListener("progress", (event) => {
        if (!event.lengthComputable) return;
        const pct = Math.round((event.loaded / event.total) * 100);
        const kind = detectFileKind(file);
        const label = kind === "video" ? `Uploading video… ${pct}%`
          : kind === "image" ? `Uploading photo… ${pct}%`
          : `Uploading file… ${pct}%`;
        setUploadProgress(pct, label);
      });

      xhr.addEventListener("load", () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || "{}"); } catch { }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.error || `Upload failed (${xhr.status})`));
      });

      xhr.addEventListener("error", () => reject(new Error("Network error while uploading.")));
      xhr.addEventListener("abort", () => reject(new Error("Upload canceled.")));

      const formData = new FormData();
      formData.append("file", file);
      if (caption) formData.append("caption", caption);
      xhr.send(formData);
    });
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
        const file = picker.files?.[0];
        if (file) setPendingAttachment(file);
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
        const file = event.dataTransfer?.files?.[0];
        if (file) setPendingAttachment(file);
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
      const attachment = pendingAttachment;

      if (!content && !attachment) {
        input.focus();
        return;
      }

      const submit = form.querySelector("[type=submit]");

      // Upload pending photo/video/file with optional caption.
      if (attachment) {
        uploadInFlight = true;
        submit.disabled = true;
        const { file } = attachment;
        clearPendingAttachment();
        input.value = "";
        autoGrow(input);
        setUploadProgress(0, "Preparing upload…");
        try {
          const result = await uploadAttachmentWithProgress(activeId, file, content);
          if (result.message) {
            const cached = getCachedMessages(activeId);
            cached.push(result.message);
            setCachedMessages(activeId, cached);
            renderMessageList(activeId, cached, lastPeerRead, lastReactions, true);
            bumpConversationPreview(activeId, result.message);
          }
          setUploadProgress(null);
          setStatus("");
          await refreshMessages(true);
        } catch (error) {
          setUploadProgress(null);
          setStatus(error.message || "Could not upload attachment.", "error");
        } finally {
          uploadInFlight = false;
          submit.disabled = false;
          input.focus();
        }
        return;
      }

      // Optimistic text message send.
      const clientMessageId = (crypto.randomUUID ? crypto.randomUUID() : `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`);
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

      input.value = "";
      autoGrow(input);
      clearTimeout(typingTimer);
      apiRequest(featureUrl(activeId, "/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {});

      const cached = getCachedMessages(activeId);
      renderMessageList(activeId, cached, lastPeerRead, lastReactions, true);
      bumpConversationPreview(activeId, optimisticMsg);

      try {
        const result = await apiRequest(`/api/chats/${encodeURIComponent(activeId)}/messages`, {
          method: "POST",
          body: JSON.stringify({ content, clientMessageId })
        });
        const remaining = (pendingMessages.get(activeId) || []).filter((m) => m.client_message_id !== clientMessageId);
        pendingMessages.set(activeId, remaining);
        if (result.message) {
          const nextCached = [...getCachedMessages(activeId), { ...result.message, client_message_id: clientMessageId, is_own: true }];
          setCachedMessages(activeId, nextCached);
          renderMessageList(activeId, nextCached, lastPeerRead, lastReactions, true);
        }
        setStatus("");
      } catch (error) {
        const updated = (pendingMessages.get(activeId) || []).map((m) =>
          m.client_message_id === clientMessageId ? { ...m, _pending: false, _failed: true } : m
        );
        pendingMessages.set(activeId, updated);
        renderMessageList(activeId, getCachedMessages(activeId), lastPeerRead, lastReactions, true);
        setStatus(error.message || "Message failed to send.", "error");
      } finally {
        input.focus();
      }
    });

    document.getElementById("waMessageList")?.addEventListener("scroll", (event) => {
      const list = event.currentTarget;
      list.dataset.userScrolled = String(list.scrollHeight - list.scrollTop - list.clientHeight > 120);
    });

    document.getElementById("waMobileBack")?.addEventListener("click", () => {
      document.querySelector(".wa-chat-shell")?.classList.remove("has-conversation");
      conversationId = null;
      stopRefresh();
      renderChatList();
    });

    document.getElementById("waThreadDrawerBtn")?.addEventListener("click", () => {
      window.galaxyDrawer?.open?.();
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
            <button id="waSidebarMenuBtn" class="wa-icon-btn" type="button" aria-label="Open navigation drawer">☰</button>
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
          <p>Select a chat, swipe right to browse recent chats, or start a new one.</p>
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

    document.getElementById("waSidebarMenuBtn")?.addEventListener("click", () => window.galaxyDrawer?.open?.());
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
    const name = person.display_name || person.username || conversation.title || "Conversation";
    const panel = document.getElementById("waThreadPanel");
    if (!panel) return;

    panel.innerHTML = `<section class="wa-thread">
      <header class="wa-thread-header">
        <button id="waMobileBack" class="wa-icon-btn wa-mobile-back" type="button" aria-label="Back to chats">‹</button>
        <button id="waThreadDrawerBtn" class="wa-icon-btn wa-thread-menu" type="button" aria-label="Open chats drawer">☰</button>
        <span class="wa-avatar">${escape((name.trim()[0] || "G").toUpperCase())}</span>
        <div class="wa-thread-name">
          <strong>${escape(name)}</strong>
          <small id="waOnlineStatus">Galaxy chat</small>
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
          <input id="waPhotoInput" type="file" accept="image/*" hidden>
          <input id="waVideoInput" type="file" accept="video/*" hidden>
          <input id="waFileInput" type="file" accept=".pdf,.txt,.csv,.json,.zip,.doc,.docx,.xls,.xlsx,.ppt,.pptx,audio/*" hidden>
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
    refreshTimer = setInterval(() => { refreshMessages(false); refreshIndicators(); }, 3000);
  }

  async function loadChatsStable() {
    stopRefresh();
    conversationId = null;

    if (!currentUser) {
      const session = await apiRequest("/api/auth/me").catch(() => null);
      if (!session?.user) { showAccountForm("login"); return; }
      currentUser = session.user;
    } else {
      // Revalidate session quietly in the background without blocking chat open.
      apiRequest("/api/auth/me").then((session) => {
        if (!session?.user) showAccountForm("login");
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
