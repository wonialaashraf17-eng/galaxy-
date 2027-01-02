/* Galaxy Chats: fast split-pane messenger with instant cache, optimistic sends, and photo/video/file uploads. */
(function () {
  // Keep chats usable in split-screen, phone keyboards, iPhone Safari and
  // embedded WebViews. The visual viewport is the real area above the keyboard.
  function syncChatViewport() {
    const viewport = window.visualViewport;
    const height = viewport?.height || window.innerHeight || 0;
    if (!document.querySelector(".wa-chat-shell")) return;
    document.documentElement.style.setProperty(
      "--galaxy-chat-height",
      `${Math.max(320, Math.round(height))}px`
    );
  }
  syncChatViewport();
  window.visualViewport?.addEventListener("resize", syncChatViewport, { passive: true });
  window.visualViewport?.addEventListener("scroll", syncChatViewport, { passive: true });
  window.addEventListener("orientationchange", () => setTimeout(syncChatViewport, 180), { passive: true });
  window.addEventListener("resize", syncChatViewport, { passive: true });
  window.addEventListener("online", () => {
    window.dispatchEvent(new CustomEvent("galaxy:chat-online"));
    document.querySelector(".wa-chat-shell")?.setAttribute("data-network", "online");
  }, { passive: true });
  window.addEventListener("offline", () => {
    window.dispatchEvent(new CustomEvent("galaxy:chat-offline"));
    document.querySelector(".wa-chat-shell")?.setAttribute("data-network", "offline");
  }, { passive: true });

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
  let refreshFailures = 0;
  let typingTimer = null;
  let typingSentAt = 0;
  let lastPresencePing = 0;
  let chats = readJsonCache(CHATS_CACHE_KEY, []);
  let messageCache = new Map();
  let pendingMessages = new Map(); // conversationId -> array of optimistic/failed messages
  let pendingAttachments = []; // [{ file, previewUrl, kind }] waiting in the composer
  const uploadJobs = new Map(); // client_message_id -> { xhr, file, caption, conversationId, attempts }
  let lastPeerRead = null;
  let lastReadReceipts = [];
  let lastReactions = [];
  let activeIsGroup = false;
  let activeGroupRole = "member";
  let lastPinnedMessage = null;
  let currentThreadMessageId = null;
  let lastGroupPolls = [];
  let groupPollsExpanded = false;
  let uploadInFlight = false;
  let activeGroup = null; // the open group conversation (members, title, photo)
  let openActionsId = null; // group message whose action row is open
  // Where you left off in the open group: messages that arrived since your last visit,
  // plus any that arrive while you're scrolled up reading older ones.
  let unreadState = null;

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

  /* ---- Group conversation look: member colours, avatars, day dividers ---- */
  const SENDER_COLORS = ["#7fe3ff", "#ffb86b", "#c9a7ff", "#7dffb6", "#ff92c8", "#ffe07a", "#94b8ff", "#ff9f8f"];
  function senderColor(id) {
    let hash = 0;
    for (const ch of String(id || "")) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return SENDER_COLORS[hash % SENDER_COLORS.length];
  }
  const dayKey = (value) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? "" : d.toDateString(); };
  function dayLabel(value) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const day = new Date(d); day.setHours(0, 0, 0, 0);
    const diff = Math.round((today - day) / 86400000);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    if (diff > 1 && diff < 7) return d.toLocaleDateString([], { weekday: "long" });
    return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  }
  const memberName = (person) => person?.display_name || person?.username || "Member";
  function groupOthers(conversation) {
    const members = Array.isArray(conversation?.group_members) ? conversation.group_members : [];
    return members.filter((member) => String(member.id) !== String(currentUser?.id));
  }
  // A group's photo, or its first members' initials overlapping like a little constellation.
  function groupAvatarMarkup(conversation, extraClass = "") {
    const photo = safePhoto(conversation?.avatar_url);
    const title = conversation?.title || "Group";
    if (photo) return `<span class="wa-avatar wa-group-avatar has-photo ${extraClass}"><img src="${escape(photo)}" alt="" loading="lazy" decoding="async"></span>`;
    const others = groupOthers(conversation).slice(0, 2);
    if (others.length < 2) return `<span class="wa-avatar wa-group-avatar ${extraClass}">${escape((String(title).trim()[0] || "G").toUpperCase())}</span>`;
    return `<span class="wa-avatar wa-group-avatar is-stack ${extraClass}" aria-hidden="true">${others.map((person) => {
      const pic = safePhoto(person.avatar_url);
      return `<i style="--member:${senderColor(person.id)}">${pic ? `<img src="${escape(pic)}" alt="" loading="lazy" decoding="async">` : escape((memberName(person).trim()[0] || "G").toUpperCase())}</i>`;
    }).join("")}</span>`;
  }
  function groupSubtitle(conversation) {
    const members = Array.isArray(conversation?.group_members) ? conversation.group_members : [];
    const count = Number(conversation?.member_count || members.length || 0);
    const names = groupOthers(conversation).slice(0, 3).map((person) => memberName(person).split(" ")[0]);
    const extra = Math.max(0, groupOthers(conversation).length - names.length);
    const list = names.length ? `${names.join(", ")}${extra ? ` +${extra}` : ""}, You` : "You";
    return `${count} member${count === 1 ? "" : "s"} · ${list}`;
  }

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
    if (refreshTimer) clearTimeout(refreshTimer);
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
    const isGroup = conversation.is_group === true;
    const title = isGroup ? (conversation.title || "Group") : (person.display_name || person.username || conversation.title || "Conversation");
    let preview = previewText(conversation.last_message);
    if (isGroup && conversation.last_message?.sender_id) {
      const mine = String(conversation.last_message.sender_id) === String(currentUser?.id);
      const sender = (conversation.group_members || []).find((member) => String(member.id) === String(conversation.last_message.sender_id));
      if (mine) preview = `You: ${preview}`;
      else if (sender) preview = `${memberName(sender).split(" ")[0]}: ${preview}`;
    }
    const stamp = conversation.last_message?.created_at ? time(conversation.last_message.created_at) : "";
    const isActive = String(conversation.id) === String(conversationId);
    const unread = isGroup && !isActive ? Math.max(0, Number(conversation.unread_count || 0)) : 0;
    const meta = unread
      ? `<span class="wa-row-meta"><time>${escape(stamp)}</time><span class="wa-unread-badge" aria-label="${unread} unread ${unread === 1 ? "message" : "messages"}">${unread > 99 ? "99+" : unread}</span></span>`
      : `<time>${escape(stamp)}</time>`;
    return `<button type="button" class="wa-chat-row ${isGroup ? "is-group " : ""}${unread ? "has-unread " : ""}${isActive ? "selected" : ""}" data-chat-id="${escape(conversation.id)}">
      ${isGroup ? groupAvatarMarkup(conversation) : avatarMarkup(person, title)}
      <span class="wa-chat-copy"><strong>${escape(title)}${isGroup ? `<span class="wa-group-row-badge">${Number(conversation.member_count || conversation.group_members?.length || 0)}</span>` : ""}</strong><small>${escape(preview)}</small></span>
      ${meta}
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

  function messageMarkup(message, peerRead, reactionRows, prev = null) {
    if (activeIsGroup) return groupMessageMarkup(message, reactionRows, prev);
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
    const reactionHtml = message._pending || message._failed || !reactions.length
      ? ""
      : `<div class="wa-reactions">${reactions.map((item) => `<button type="button" class="wa-reaction ${item.mine ? "mine" : ""}" data-react="${escape(message.id)}" data-emoji="${escape(item.emoji)}">${escape(item.emoji)} <small>${item.count}</small></button><button type="button" class="wa-reaction-who" data-reaction-details="${escape(message.id)}" data-emoji="${escape(item.emoji)}" aria-label="See who reacted with ${escape(item.emoji)}">ⓘ</button>`).join("")}</div>`;
    const pinControl = activeIsGroup && ["owner", "admin"].includes(activeGroupRole) && !message._pending && !message._failed
      ? `<button type="button" class="wa-pin-message" data-pin-message="${escape(message.id)}">${message.pinned_at ? "Unpin" : "Pin"}</button>`
      : "";
    const pinnedMark = message.pinned_at ? '<span class="wa-message-pinned-mark" title="Pinned message">📌 Pinned</span>' : "";
    const forwardedMark = message.forwarded_from_name ? '<small class="wa-forwarded-label">↪ Forwarded from ' + escape(message.forwarded_from_name) + '</small>' : "";
    const forwardControl = !message.is_deleted && !message._pending && !message._failed
      ? '<button type="button" class="wa-message-action" data-forward-message="' + escape(message.id) + '">Forward</button>' : "";
    const editedMark = message.edited_at && !message.is_deleted ? '<small class="wa-message-edited">Edited</small>' : "";
    const deleted = message.is_deleted === true;
    const controls = activeIsGroup && !deleted && !message._pending && !message._failed
      ? (own ? (message.message_type === "text" && Date.now() - new Date(message.created_at).getTime() <= 15 * 60 * 1000 ? '<button type="button" class="wa-message-action" data-edit-message="' + escape(message.id) + '">Edit</button>' : '') : '') +
        ((own || ["owner", "admin"].includes(activeGroupRole)) ? '<button type="button" class="wa-message-action danger" data-delete-message="' + escape(message.id) + '">Delete</button>' : '')
      : "";

    return `<article class="wa-message ${own ? "own" : "received"} ${stateClass}${message._upload ? " uploading" : ""}${message.pinned_at ? " is-pinned" : ""}${deleted ? " wa-message-deleted" : ""}" data-message-id="${escape(message.id)}">
      ${!own ? `<strong class="wa-sender">${escape(message.sender_display_name || message.sender_username || "User")}</strong>` : ""}${deleted ? "" : media}
      ${pinnedMark}
      ${forwardedMark}
      ${deleted ? '<p class="wa-deleted-message-text">This message was deleted</p>' : captionHtml}
      <footer><time datetime="${escape(message.created_at)}">${escape(time(message.created_at))}</time>${editedMark}${statusIcon}</footer>
      ${deleted ? "" : reactionHtml}
      ${!deleted && !message._pending && !message._failed && Number(message.reply_count || 0) ? `<button type="button" class="wa-gm-replies" data-open-thread="${escape(message.id)}"><span aria-hidden="true">💬</span>${Number(message.reply_count)} ${Number(message.reply_count) === 1 ? "reply" : "replies"}</button>` : ""}
    </article>`;
  }


  // Group messages: a member's back-to-back messages sit together under one name and photo,
  // and the actions live in a tidy row behind ⋯ instead of on every bubble.
  function groupMessageMarkup(message, reactionRows, prev, readReceipts = lastReadReceipts) {
    const own = message.is_own === true || (currentUser && String(message.sender_id) === String(currentUser.id));
    const deleted = message.is_deleted === true;
    const settled = !message._pending && !message._failed;
    const startsRun = !prev || String(prev.sender_id) !== String(message.sender_id) || dayKey(prev.created_at) !== dayKey(message.created_at)
      || Math.abs(new Date(message.created_at) - new Date(prev.created_at)) > 5 * 60 * 1000;
    const media = deleted ? "" : mediaMarkup(message);
    const stateClass = message._pending ? " pending" : message._failed ? " failed" : "";
    const reactions = settled ? reactionRows.filter((item) => String(item.message_id) === String(message.id)) : [];
    const readers = own && settled
      ? readReceipts.filter((item) => item.read_at && new Date(item.read_at) >= new Date(message.created_at))
      : [];
    const seenMarkup = readers.length
      ? `<button type="button" class="wa-gm-seen" data-read-details="${escape(message.id)}" aria-label="Seen by ${readers.length} group members">✓✓ Seen by ${readers.length}</button>`
      : "";
    const name = message.sender_display_name || message.sender_username || "Member";
    const color = senderColor(message.sender_id);
    const canManage = ["owner", "admin"].includes(activeGroupRole);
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
        : own ? '<span class="wa-sent" title="Sent">✓</span>' : "";
    const actions = [];
    if (settled && !deleted) {
      actions.push(`<button type="button" class="wa-gm-action" data-open-thread="${escape(message.id)}"><span aria-hidden="true">↩</span>Reply</button>`);
      actions.push(`<button type="button" class="wa-gm-action wa-add-reaction" data-reaction-picker="${escape(message.id)}"><span aria-hidden="true">☺</span>React</button>`);
      actions.push(`<button type="button" class="wa-gm-action" data-forward-message="${escape(message.id)}"><span aria-hidden="true">↪</span>Forward</button>`);
      if (canManage) actions.push(`<button type="button" class="wa-gm-action" data-pin-message="${escape(message.id)}" data-pinned="${message.pinned_at ? "true" : "false"}"><span aria-hidden="true">📌</span>${message.pinned_at ? "Unpin" : "Pin"}</button>`);
      if (own && message.message_type === "text" && Date.now() - new Date(message.created_at).getTime() <= 15 * 60 * 1000) actions.push(`<button type="button" class="wa-gm-action" data-edit-message="${escape(message.id)}"><span aria-hidden="true">✎</span>Edit</button>`);
      if (own || canManage) actions.push(`<button type="button" class="wa-gm-action danger" data-delete-message="${escape(message.id)}"><span aria-hidden="true">🗑</span>Delete</button>`);
    }
    const isOpen = actions.length && String(openActionsId) === String(message.id);
    const replies = Number(message.reply_count || 0);
    const repliesChip = settled && !deleted && replies
      ? `<button type="button" class="wa-gm-replies" data-open-thread="${escape(message.id)}"><span aria-hidden="true">💬</span>${replies} ${replies === 1 ? "reply" : "replies"}</button>` : "";
    const reactionHtml = reactions.length && !deleted
      ? `<div class="wa-reactions">${reactions.map((item) => `<button type="button" class="wa-reaction ${item.mine ? "mine" : ""}" data-react="${escape(message.id)}" data-emoji="${escape(item.emoji)}">${escape(item.emoji)} <small>${item.count}</small></button><button type="button" class="wa-reaction-who" data-reaction-details="${escape(message.id)}" data-emoji="${escape(item.emoji)}" aria-label="See who reacted with ${escape(item.emoji)}">ⓘ</button>`).join("")}</div>` : "";
    const avatar = own ? "" : startsRun
      ? avatarMarkup({ username: message.sender_username, display_name: name, avatar_url: message.sender_avatar_url }, name, "wa-gm-avatar")
      : '<span class="wa-gm-avatar-gap" aria-hidden="true"></span>';

    return `<div class="wa-gm-row ${own ? "own" : "received"} ${startsRun ? "run-start" : "run-cont"}">
      ${avatar}
      <article class="wa-message wa-gm ${own ? "own" : "received"}${stateClass}${message._upload ? " uploading" : ""}${message.pinned_at ? " is-pinned" : ""}${deleted ? " wa-message-deleted" : ""}${isOpen ? " actions-open" : ""}${unreadState?.newIds.has(String(message.id)) ? " is-new" : ""}" data-message-id="${escape(message.id)}" style="--sender:${color}">
        ${!own && startsRun ? `<strong class="wa-sender">${escape(name)}</strong>` : ""}
        ${message.forwarded_from_name ? `<small class="wa-forwarded-label">↪ Forwarded from ${escape(message.forwarded_from_name)}</small>` : ""}
        ${message.pinned_at ? '<span class="wa-message-pinned-mark">📌 Pinned</span>' : ""}
        ${media}
        ${deleted ? '<p class="wa-deleted-message-text">This message was deleted</p>' : captionHtml}
        <footer><time datetime="${escape(message.created_at)}">${escape(time(message.created_at))}</time>${message.edited_at && !deleted ? '<small class="wa-message-edited">Edited</small>' : ""}${statusIcon}${actions.length ? `<button type="button" class="wa-gm-more" data-message-menu="${escape(message.id)}" aria-label="Message options" aria-haspopup="menu">⋯</button>` : ""}</footer>
        ${reactionHtml}${repliesChip}${seenMarkup}
      </article>
    </div>`;
  }

  // Swap in only the rows whose markup changed, keyed by message id.
  const rowSource = new WeakMap();
  function rowKey(node) {
    return node.dataset?.messageId || node.querySelector?.("[data-message-id]")?.dataset.messageId || "";
  }
  function patchMessageList(list, rendered) {
    const template = document.createElement("template");
    template.innerHTML = rendered;
    const existing = new Map();
    for (const child of list.children) {
      const key = rowKey(child);
      if (key && rowSource.has(child) && !existing.has(key)) existing.set(key, child);
    }
    const added = [];
    const next = [...template.content.children].map((node) => {
      const html = node.outerHTML;
      const key = rowKey(node);
      const current = key ? existing.get(key) : null;
      if (current && rowSource.get(current) === html) { existing.delete(key); return current; }
      rowSource.set(node, html);
      added.push(node);
      return node;
    });
    const keep = new Set(next);
    for (const child of [...list.childNodes]) if (!keep.has(child)) child.remove();
    let cursor = list.firstChild;
    for (const node of next) {
      if (node === cursor) cursor = cursor.nextSibling;
      else list.insertBefore(node, cursor);
    }
    return added;
  }

  function renderMessageList(id, messages, peerRead = lastPeerRead, reactionRows = lastReactions, forceScroll = false) {
    const list = document.getElementById("waMessageList");
    if (!list || String(conversationId) !== String(id)) return;

    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    const optimistic = pendingMessages.get(String(id)) || [];
    const combined = [...messages, ...optimistic];

    const rendered = !combined.length
      ? `<div class="wa-empty-thread">${activeIsGroup ? "Say hello to the group, or tap + to share a photo, video, or file ✨" : "Say hello, or tap + to share a photo, video, or file ✨"}</div>`
      : activeIsGroup
        ? combined.map((message, index) => {
            const prev = combined[index - 1] || null;
            const dayDivider = !prev || dayKey(prev.created_at) !== dayKey(message.created_at)
              ? `<div class="wa-day-divider" role="separator"><span>${escape(dayLabel(message.created_at))}</span></div>` : "";
            const newDivider = unreadState?.ready && unreadState.firstNewId && String(message.id) === unreadState.firstNewId
              ? `<div class="wa-new-divider" id="waNewDivider" role="separator" aria-label="Unread messages"><span>${unreadState.count} new ${unreadState.count === 1 ? "message" : "messages"}</span></div>` : "";
            const divider = dayDivider + newDivider;
            return divider + (activeIsGroup ? groupMessageMarkup(message, reactionRows, divider ? null : prev, lastReadReceipts) : messageMarkup(message, peerRead, reactionRows, divider ? null : prev));
          }).join("")
        : combined.map((message) => messageMarkup(message, peerRead, reactionRows)).join("");

    if (list._renderedHtml !== rendered || list.dataset.renderedConversation !== String(id)) {
      if (list.dataset.renderedConversation !== String(id)) closeMessageMenu();
      const oldTop = list.scrollTop;
      list.dataset.renderedConversation = String(id);
      // Only touch the messages that changed: photos and videos already on screen stay put,
      // so the conversation doesn't flicker or jump on every refresh.
      patchMessageList(list, rendered).forEach((node) => bindReactions(node));
      list._renderedHtml = rendered;
      bindLongPress(list);
      const newDivider = unreadState?.ready && unreadState.pendingJump ? document.getElementById("waNewDivider") : null;
      if (unreadState?.ready) unreadState.pendingJump = false;
      if (newDivider) {
        // Open where you left off: the "new messages" line near the top, older context just above it.
        list.scrollTop = Math.max(0, list.scrollTop + newDivider.getBoundingClientRect().top - list.getBoundingClientRect().top - 48);
      } else if (forceScroll || nearBottom || list.dataset.userScrolled !== "true") {
        list.scrollTop = list.scrollHeight;
      } else {
        list.scrollTop = oldTop;
      }
    }
    updateNewPill();
  }

  // Work out which group messages are new to you. The first server load after opening fixes the
  // "new messages" line at your last read position; later loads only add messages that arrive while
  // you're scrolled up, so the jump button can count them.
  function trackUnread(id, messages, myReadAt) {
    if (!unreadState || unreadState.id !== String(id)) return;
    const isOther = (m) => !(m.is_own === true || (currentUser && String(m.sender_id) === String(currentUser.id))) && m.is_deleted !== true;
    if (!unreadState.ready) {
      const readAt = Date.parse(myReadAt || "");
      for (const m of messages) {
        unreadState.knownIds.add(String(m.id));
        if (Number.isFinite(readAt) && isOther(m) && Date.parse(m.created_at) > readAt) unreadState.newIds.add(String(m.id));
      }
      const first = messages.find((m) => unreadState.newIds.has(String(m.id)));
      unreadState.firstNewId = first ? String(first.id) : null;
      unreadState.count = unreadState.newIds.size;
      unreadState.ready = true;
      return;
    }
    const list = document.getElementById("waMessageList");
    const reading = list?.dataset.userScrolled === "true";
    for (const m of messages) {
      const key = String(m.id);
      if (unreadState.knownIds.has(key)) continue;
      unreadState.knownIds.add(key);
      if (reading && isOther(m)) unreadState.newIds.add(key);
    }
  }

  function newMessagesBelow() {
    const list = document.getElementById("waMessageList");
    if (!list || !unreadState?.newIds.size) return [];
    const bottom = list.getBoundingClientRect().bottom - 8;
    return [...list.querySelectorAll(".wa-gm.is-new")].filter((el) => el.getBoundingClientRect().top > bottom);
  }

  function updateNewPill() {
    const pill = document.getElementById("waNewPill");
    if (!pill) return;
    const below = newMessagesBelow();
    pill.hidden = !below.length;
    if (below.length) {
      const label = `${below.length} new ${below.length === 1 ? "message" : "messages"}`;
      pill.querySelector("span").textContent = label;
      pill.setAttribute("aria-label", `Jump to ${label}`);
    }
  }

  function bindNewPill() {
    const pill = document.getElementById("waNewPill");
    const list = document.getElementById("waMessageList");
    if (!pill || !list) return;
    pill.addEventListener("click", () => {
      const next = newMessagesBelow()[0];
      if (next) next.scrollIntoView({ behavior: "smooth", block: "center" });
      else list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
    });
    let raf = 0;
    list.addEventListener("scroll", () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; updateNewPill(); });
    }, { passive: true });
  }

  function bindGroupMessageSearch() {
    document.getElementById("waGroupSearchTrigger")?.addEventListener("click", () => {
      const overlay = document.getElementById("waGroupSearchOverlay");
      if (!overlay) return;
      overlay.hidden = false;
      document.getElementById("waGroupSearchInput")?.focus();
    });
    document.getElementById("waGroupSearchClose")?.addEventListener("click", () => {
      const overlay = document.getElementById("waGroupSearchOverlay");
      if (overlay) overlay.hidden = true;
    });
    document.getElementById("waGroupSearchForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = document.getElementById("waGroupSearchInput");
      const query = input?.value.trim() || "";
      const status = document.getElementById("waGroupSearchStatus");
      const results = document.getElementById("waGroupSearchResults");
      if (query.length < 2) { if (status) status.textContent = "Enter at least 2 characters."; return; }
      if (status) status.textContent = "Searching…";
      if (results) results.innerHTML = "";
      try {
        const data = await apiRequest(featureUrl(conversationId, "/messages/search?q=" + encodeURIComponent(query)));
        const messages = Array.isArray(data.messages) ? data.messages : [];
        if (status) status.textContent = messages.length ? messages.length + (messages.length === 50 ? "+ matches" : " matches") : "No messages found.";
        if (results) {
          results.innerHTML = messages.map((message) => '<button type="button" class="wa-group-search-result" data-search-message="' + escape(message.id) + '"><strong>' + escape(message.sender_display_name || message.sender_username || "Group member") + '</strong><span>' + escape(message.content || ("Shared " + message.message_type)) + '</span><time>' + escape(new Date(message.created_at).toLocaleString()) + '</time></button>').join("");
          results.querySelectorAll("[data-search-message]").forEach((button) => button.addEventListener("click", () => jumpToSearchMessage(messages.find((item) => String(item.id) === button.dataset.searchMessage))));
        }
      } catch (error) {
        if (status) status.textContent = error.message || "Could not search this group.";
      }
    });
  }

  function jumpToSearchMessage(message) {
    if (!message) return;
    const list = document.getElementById("waMessageList");
    if (!list) return;
    const overlay = document.getElementById("waGroupSearchOverlay");
    if (overlay) overlay.hidden = true;
    let target = list.querySelector('[data-message-id="' + CSS.escape(String(message.id)) + '"]');
    if (!target) {
      const html = messageMarkup(message, lastPeerRead, lastReactions);
      list.insertAdjacentHTML("beforeend", html);
      target = list.querySelector('[data-message-id="' + CSS.escape(String(message.id)) + '"]');
      if (target) bindReactions(target);
    }
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("wa-search-message-highlight");
      setTimeout(() => target?.classList.remove("wa-search-message-highlight"), 2200);
    }
  }

  function bindMessageThreads() {
    document.getElementById("waThreadRepliesClose")?.addEventListener("click", closeMessageThread);
    document.getElementById("waThreadReplyForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!currentThreadMessageId) return;
      const input = document.getElementById("waThreadReplyInput");
      const button = event.currentTarget.querySelector('button[type="submit"]');
      const body = input?.value.trim() || "";
      if (!body) return;
      button.disabled = true;
      try {
        await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(currentThreadMessageId) + "/thread"), { method: "POST", body: JSON.stringify({ body }) });
        input.value = "";
        await refreshMessageThread();
        refreshMessages(false);
      } catch (error) { setStatus(error.message || "Could not send thread reply.", "error"); }
      finally { button.disabled = false; input?.focus(); }
    });
  }

  async function openMessageThread(messageId) {
    if (!messageId) return;
    currentThreadMessageId = String(messageId);
    const overlay = document.getElementById("waThreadRepliesOverlay");
    if (!overlay) return;
    overlay.hidden = false;
    const list = document.getElementById("waThreadRepliesList");
    if (list) list.innerHTML = '<p class="wa-thread-replies-empty">Loading replies…</p>';
    await refreshMessageThread();
    document.getElementById("waThreadReplyInput")?.focus();
  }

  function closeMessageThread() {
    currentThreadMessageId = null;
    const overlay = document.getElementById("waThreadRepliesOverlay");
    if (overlay) overlay.hidden = true;
  }

  async function refreshMessageThread() {
    if (!currentThreadMessageId) return;
    const messageId = currentThreadMessageId;
    try {
      const data = await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(messageId) + "/thread"));
      if (currentThreadMessageId !== messageId) return;
      const parent = document.getElementById("waThreadParent");
      const list = document.getElementById("waThreadRepliesList");
      if (parent) parent.innerHTML = '<strong>' + escape(data.parent.sender_name || data.parent.sender_username || "Group member") + '</strong><p>' + escape(data.parent.content || ("Shared " + data.parent.message_type)) + '</p>';
      if (list) {
        const replies = Array.isArray(data.replies) ? data.replies : [];
        list.innerHTML = replies.length ? replies.map((reply) => '<article class="wa-thread-reply"><strong>' + escape(reply.sender_name || reply.sender_username || "Group member") + '</strong><p>' + escape(reply.body) + '</p><time>' + escape(time(reply.created_at)) + '</time></article>').join("") : '<p class="wa-thread-replies-empty">No replies yet. Start the discussion.</p>';
        list.scrollTop = list.scrollHeight;
      }
    } catch (error) {
      const list = document.getElementById("waThreadRepliesList");
      if (list) list.innerHTML = '<p class="wa-thread-replies-empty">Could not load this thread.</p>';
    }
  }

  function setActionsOpen(messageId) {
    openActionsId = messageId ? String(messageId) : null;
    document.querySelectorAll("#waMessageList .wa-gm.actions-open").forEach((item) => {
      if (item.dataset.messageId !== openActionsId) {
        item.classList.remove("actions-open");
        item.querySelector("[data-message-menu]")?.setAttribute("aria-expanded", "false");
      }
    });
    if (!openActionsId) return;
    const target = document.querySelector(`#waMessageList .wa-gm[data-message-id="${CSS.escape(openActionsId)}"]`);
    target?.classList.add("actions-open");
    target?.querySelector("[data-message-menu]")?.setAttribute("aria-expanded", "true");
  }

  // ---- Long-press message menu: emoji reactions + Reply, Forward, Pin, Edit, Delete, Report ----
  const REPORT_REASONS = [["spam", "Spam"], ["harassment", "Harassment or bullying"], ["hate_speech", "Hate speech"], ["nudity", "Nudity or sexual content"], ["violence", "Violence"], ["scam", "Scam or fraud"], ["impersonation", "Impersonation"], ["other", "Something else"]];
  let longPress = null;
  let suppressClickUntil = 0;

  function canPinMessages() { return !activeIsGroup || ["owner", "admin"].includes(activeGroupRole); }

  function findMessage(messageId) {
    return getCachedMessages(conversationId).find((item) => String(item.id) === String(messageId));
  }

  function closeMessageMenu() {
    document.getElementById("waMessageMenu")?.remove();
    document.querySelectorAll(".wa-message.menu-target").forEach((el) => el.classList.remove("menu-target"));
  }

  function placeMessageMenu(card, article) {
    const vw = window.innerWidth; const vh = window.innerHeight;
    const rect = article?.isConnected ? article.getBoundingClientRect() : { top: vh / 2, bottom: vh / 2, left: vw / 2, right: vw / 2 };
    const box = card.getBoundingClientRect();
    const own = article?.classList.contains("own");
    let left = own ? rect.right - box.width : rect.left;
    left = Math.min(Math.max(8, left), vw - box.width - 8);
    let top = rect.bottom + 8;
    if (top + box.height > vh - 8) top = rect.top - box.height - 8;
    if (top < 8) top = Math.max(8, (vh - box.height) / 2);
    card.style.left = left + "px";
    card.style.top = top + "px";
  }

  function openMessageMenu(messageId, article) {
    const message = findMessage(messageId);
    if (!message || message._pending || message._failed || message.is_deleted) return;
    closeMessageMenu();
    document.querySelector(".wa-reaction-picker")?.remove();
    const own = message.is_own === true || (currentUser && String(message.sender_id) === String(currentUser.id));
    const canManage = activeIsGroup && ["owner", "admin"].includes(activeGroupRole);
    const canEdit = activeIsGroup && own && message.message_type === "text" && Date.now() - new Date(message.created_at).getTime() <= 15 * 60 * 1000;
    const items = [
      ["reply", "↩", "Reply"],
      ["forward", "↪", "Forward"],
      canPinMessages() ? ["pin", "📌", message.pinned_at ? "Unpin" : "Pin"] : null,
      canEdit ? ["edit", "✎", "Edit"] : null,
      own || canManage ? ["delete", "🗑", "Delete", "danger"] : null,
      own ? null : ["report", "⚑", "Report", "danger"]
    ].filter(Boolean);

    const overlay = document.createElement("div");
    overlay.id = "waMessageMenu";
    overlay.className = "wa-msg-menu-overlay";
    overlay.innerHTML = `<div class="wa-msg-menu" role="menu" aria-label="Message options">
      <div class="wa-msg-menu-emojis" role="group" aria-label="React">${EMOJIS.map((emoji) => `<button type="button" role="menuitem" data-menu-emoji="${escape(emoji)}" aria-label="React ${escape(emoji)}">${emoji}</button>`).join("")}</div>
      <div class="wa-msg-menu-actions">${items.map(([key, icon, label, tone]) => `<button type="button" role="menuitem" class="${tone || ""}" data-menu-action="${key}"><span aria-hidden="true">${icon}</span>${label}</button>`).join("")}</div>
    </div>`;
    document.body.append(overlay);
    article?.classList.add("menu-target");
    // Show the pressed message sharp above the dimmed chat, where it sits.
    if (article?.isConnected) {
      const rect = article.getBoundingClientRect();
      const preview = article.cloneNode(true);
      preview.removeAttribute("id");
      preview.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      preview.classList.remove("menu-target", "pressing", "wa-float-in", "wa-drifting");
      preview.classList.add("wa-msg-menu-preview");
      preview.setAttribute("aria-hidden", "true");
      Object.assign(preview.style, { left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px" });
      // Keep the chat's own styling (group bubbles are styled under .wa-thread.is-group) without its layout.
      const frame = document.createElement("div");
      frame.className = "wa-thread wa-msg-menu-preview-frame" + (activeIsGroup ? " is-group" : "");
      frame.append(preview);
      overlay.prepend(frame);
    }
    const card = overlay.querySelector(".wa-msg-menu");
    placeMessageMenu(card, article);
    card.querySelector("button")?.focus({ preventScroll: true });

    // The finger lifting after a long-press fires a click under it: don't let that close the menu or pick an item.
    overlay.addEventListener("click", (event) => {
      if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (event.target === overlay) closeMessageMenu();
    }, true);
    overlay.addEventListener("contextmenu", (event) => event.preventDefault());
    overlay.querySelectorAll("[data-menu-emoji]").forEach((button) => button.addEventListener("click", () => {
      closeMessageMenu();
      sendReaction(message.id, button.dataset.menuEmoji);
    }));
    overlay.querySelectorAll("[data-menu-action]").forEach((button) => button.addEventListener("click", () => {
      const action = button.dataset.menuAction;
      if (action === "report") { showReportReasons(card, message, article); return; }
      closeMessageMenu();
      if (action === "reply") openMessageThread(message.id);
      else if (action === "forward") openForwardPicker(message.id);
      else if (action === "pin") updatePinnedMessage(message.id, Boolean(message.pinned_at));
      else if (action === "edit") editMessage(message);
      else if (action === "delete") deleteMessage(message);
    }));
  }

  function showReportReasons(card, message, article) {
    card.innerHTML = `<div class="wa-msg-menu-report"><strong>Report message</strong><p>Why are you reporting this? The sender won't know it was you.</p>
      ${REPORT_REASONS.map(([value, label]) => `<button type="button" data-report-reason="${value}">${label}</button>`).join("")}
      <button type="button" class="wa-msg-menu-cancel" data-report-cancel>Cancel</button></div>`;
    placeMessageMenu(card, article);
    card.querySelector("[data-report-cancel]")?.addEventListener("click", closeMessageMenu);
    card.querySelectorAll("[data-report-reason]").forEach((button) => button.addEventListener("click", async () => {
      card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      try {
        const data = await apiRequest("/api/safety/reports", { method: "POST", body: JSON.stringify({ target_type: "message", target_id: String(message.id), reason: button.dataset.reportReason }) });
        closeMessageMenu();
        setStatus(data?.alreadyReported ? "You've already reported this message." : "Thanks — we'll review this message.", "success");
      } catch (error) {
        card.querySelectorAll("button").forEach((b) => { b.disabled = false; });
        setStatus(error.message || "Could not send the report.", "error");
      }
    }));
  }

  async function editMessage(message) {
    const content = window.prompt("Edit your message", message.content || "");
    if (content === null || !content.trim()) return;
    try {
      await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(message.id)), { method: "PATCH", body: JSON.stringify({ content: content.trim() }) });
      await refreshMessages(false);
    } catch (error) { setStatus(error.message || "Could not edit message.", "error"); }
  }

  async function deleteMessage(message) {
    const question = activeIsGroup ? "Delete this group message? Its replies will be kept." : "Delete this message for everyone in this chat?";
    if (!window.confirm(question)) return;
    try {
      await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(message.id)), { method: "DELETE" });
      await Promise.all([refreshMessages(false), refreshPinnedMessage()]);
    } catch (error) { setStatus(error.message || "Could not delete message.", "error"); }
  }

  // Block the click a lifting finger fires, from the long-press until just after the finger is up.
  function suppressLiftClick() {
    suppressClickUntil = Date.now() + 5000;
    const release = () => {
      suppressClickUntil = Date.now() + 350;
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("touchend", release, true);
    };
    document.addEventListener("pointerup", release, true);
    document.addEventListener("touchend", release, true);
  }

  function bindLongPress(list) {
    if (list.id !== "waMessageList" || list.dataset.longPressBound === "1") return;
    list.dataset.longPressBound = "1";
    const cancel = () => { if (longPress) { clearTimeout(longPress.timer); longPress.article?.classList.remove("pressing"); longPress = null; } };
    let lastPointerType = "";
    let longPressFingerDown = false;
    list.addEventListener("pointerdown", (event) => {
      lastPointerType = event.pointerType;
      longPressFingerDown = event.pointerType !== "mouse";
      if (event.button !== 0 || event.pointerType === "mouse") return;
      const article = event.target.closest(".wa-message[data-message-id]");
      if (!article || event.target.closest("a, video, audio, input, textarea, .wa-reaction, .wa-reaction-who, .wa-gm-replies, .wa-gm-seen, .wa-upload-cancel, .wa-upload-retry, .wa-retry-text, .wa-discard")) return;
      cancel();
      article.classList.add("pressing");
      longPress = {
        article, x: event.clientX, y: event.clientY,
        timer: setTimeout(() => {
          const target = longPress?.article;
          cancel();
          if (!target) return;
          suppressLiftClick();
          navigator.vibrate?.(12);
          openMessageMenu(target.dataset.messageId, target);
        }, 450)
      };
    }, { passive: true });
    list.addEventListener("pointermove", (event) => {
      if (longPress && Math.hypot(event.clientX - longPress.x, event.clientY - longPress.y) > 10) cancel();
    }, { passive: true });
    ["pointerup", "pointercancel", "pointerleave"].forEach((type) => list.addEventListener(type, (event) => {
      if (event.type !== "pointerleave") longPressFingerDown = false;
      cancel();
    }, { passive: true }));
    list.addEventListener("scroll", cancel, { passive: true });
    // Right-click on desktop, and the browser's own long-press event on touch screens
    list.addEventListener("contextmenu", (event) => {
      const article = event.target.closest(".wa-message[data-message-id]");
      if (!article || event.target.closest("a, video, audio")) return;
      event.preventDefault();
      cancel();
      if (document.getElementById("waMessageMenu")) return;
      if (lastPointerType !== "mouse" && longPressFingerDown) suppressLiftClick();
      openMessageMenu(article.dataset.messageId, article);
    });
    list.addEventListener("click", (event) => {
      if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); }
    }, true);
  }

  function bindReactions(list) {

    list.querySelectorAll("[data-message-menu]").forEach((button) => button.addEventListener("click", (event) => {
      event.stopPropagation();
      openMessageMenu(button.dataset.messageMenu, button.closest(".wa-message"));
    }));
    bindLongPress(list);
    list.querySelectorAll("[data-open-thread]").forEach((button) => button.addEventListener("click", () => { setActionsOpen(null); openMessageThread(button.dataset.openThread); }));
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
    list.querySelectorAll("[data-read-details]").forEach((button) => button.addEventListener("click", (event) => {
      event.stopPropagation();
      const article = button.closest(".wa-message");
      if (!article) return;
      article.querySelector(".wa-read-details")?.remove();
      const message = getCachedMessages(conversationId).find((item) => String(item.id) === String(button.dataset.readDetails));
      const createdAt = message?.created_at ? new Date(message.created_at) : null;
      const readers = lastReadReceipts.filter((item) => item.read_at && createdAt && new Date(item.read_at) >= createdAt);
      const panel = document.createElement("div");
      panel.className = "wa-reaction-details wa-read-details";
      panel.innerHTML = '<strong>Seen by</strong>' +
        (readers.length ? readers.map((item) => '<div class="wa-reaction-person"><span>' + escape(item.display_name || item.username || "Galaxy member") + '</span><small>@' + escape(item.username || "member") + '</small></div>').join("") : '<p>No members have read this message yet.</p>') +
        '<button type="button" class="wa-reaction-details-close" aria-label="Close read details">×</button>';
      article.append(panel);
      panel.querySelector(".wa-reaction-details-close")?.addEventListener("click", () => panel.remove());
    }));
    list.querySelectorAll("[data-reaction-details]").forEach((button) => button.addEventListener("click", async (event) => {
      event.stopPropagation();
      const article = button.closest(".wa-message");
      if (!article) return;
      article.querySelector(".wa-reaction-details")?.remove();
      const panel = document.createElement("div");
      panel.className = "wa-reaction-details";
      panel.textContent = "Loading reactions…";
      article.append(panel);
      try {
        const data = await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(button.dataset.reactionDetails) + "/reactions/details"));
        const reactors = (data.reactors || []).filter((item) => item.emoji === button.dataset.emoji);
        panel.innerHTML = '<strong>' + escape(button.dataset.emoji) + ' Reactions</strong>' +
          (reactors.length ? reactors.map((item) => '<div class="wa-reaction-person"><span>' + escape(item.display_name || item.username || "Galaxy member") + '</span><small>@' + escape(item.username || "member") + '</small></div>').join("") : '<p>No reactions yet.</p>') +
          '<button type="button" class="wa-reaction-details-close" aria-label="Close reaction details">×</button>';
        panel.querySelector(".wa-reaction-details-close")?.addEventListener("click", () => panel.remove());
      } catch (error) { panel.textContent = error.message || "Could not load reactions."; }
    }));
    list.querySelectorAll("[data-react]").forEach((button) => button.addEventListener("click", () => sendReaction(button.dataset.react, button.dataset.emoji)));
    list.querySelectorAll("[data-pin-message]").forEach((button) => button.addEventListener("click", (event) => {
      event.stopPropagation();
      const messageId = button.dataset.pinMessage;
      const pinned = button.dataset.pinned ? button.dataset.pinned === "true" : button.textContent.trim() === "Unpin";
      updatePinnedMessage(messageId, pinned);
    }));
    list.querySelectorAll("[data-edit-message]").forEach((button) => button.addEventListener("click", async () => {
      const article = button.closest(".wa-message");
      const current = article?.querySelector("p")?.textContent || "";
      const content = window.prompt("Edit your message", current);
      if (content === null || !content.trim()) return;
      button.disabled = true;
      try {
        await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(button.dataset.editMessage)), { method: "PATCH", body: JSON.stringify({ content: content.trim() }) });
        await refreshMessages(false);
      } catch (error) { setStatus(error.message || "Could not edit message.", "error"); }
      finally { button.disabled = false; }
    }));
    list.querySelectorAll("[data-delete-message]").forEach((button) => button.addEventListener("click", async () => {
      if (!window.confirm("Delete this group message? Its replies will be kept.")) return;
      button.disabled = true;
      try {
        await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(button.dataset.deleteMessage)), { method: "DELETE" });
        await Promise.all([refreshMessages(false), refreshPinnedMessage()]);
      } catch (error) { setStatus(error.message || "Could not delete message.", "error"); }
      finally { button.disabled = false; }
    }));
    list.querySelectorAll("[data-forward-message]").forEach((button) => button.addEventListener("click", () => { setActionsOpen(null); openForwardPicker(button.dataset.forwardMessage); }));
    list.querySelectorAll("[data-retry]").forEach((button) => button.addEventListener("click", () => retryMessage(button.dataset.retry)));
    list.querySelectorAll("[data-cancel-upload]").forEach((button) => button.addEventListener("click", () => cancelUpload(button.dataset.cancelUpload)));
    list.querySelectorAll("[data-discard]").forEach((button) => button.addEventListener("click", () => {
      const job = uploadJobs.get(button.dataset.discard);
      if (job) { job.cancelled = true; job.xhr?.abort(); uploadJobs.delete(button.dataset.discard); }
      removePending(conversationId, button.dataset.discard);
      renderMessageList(conversationId, getCachedMessages(conversationId));
    }));
  }

  function openForwardPicker(messageId) {
    const available = chats.filter((chat) => String(chat.id) !== String(conversationId));
    if (!available.length) { setStatus("Start another chat before forwarding.", "warn"); return; }
    document.getElementById("waForwardPicker")?.remove();
    const overlay = document.createElement("div");
    overlay.id = "waForwardPicker";
    overlay.className = "wa-forward-picker";
    overlay.innerHTML = '<section><header><strong>Forward message</strong><button type="button" data-forward-close aria-label="Close">✕</button></header><p>Select a conversation</p><div class="wa-forward-destinations">' +
      available.map((chat) => '<button type="button" data-forward-destination="' + escape(chat.id) + '"><strong>' + escape(chat.title || chat.other_user?.display_name || chat.other_user?.username || "Conversation") + '</strong><small>' + (chat.is_group ? "Group chat" : "Private chat") + '</small></button>').join("") +
      '</div></section>';
    document.body.append(overlay);
    overlay.querySelector("[data-forward-close]")?.addEventListener("click", () => overlay.remove());
    overlay.querySelectorAll("[data-forward-destination]").forEach((choice) => choice.addEventListener("click", async () => {
      choice.disabled = true;
      try {
        await apiRequest(featureUrl(conversationId, "/messages/" + encodeURIComponent(messageId) + "/forward"), {
          method: "POST", body: JSON.stringify({ destination_id: choice.dataset.forwardDestination })
        });
        overlay.remove();
        setStatus("Message forwarded.", "success");
      } catch (error) {
        setStatus(error.message || "Could not forward message.", "error");
        choice.disabled = false;
      }
    }));
  }

  async function updatePinnedMessage(messageId, unpin = false) {
    if (!conversationId || !canPinMessages()) return;
    try {
      const suffix = `/messages/${encodeURIComponent(messageId)}/pin`;
      await apiRequest(featureUrl(conversationId, suffix), { method: unpin ? "DELETE" : "PUT" });
      await Promise.all([refreshMessages(false), refreshPinnedMessage()]);
    } catch (error) { setStatus(error.message || "Could not update pinned message.", "error"); }
  }

  async function refreshPinnedMessage() {
    if (!conversationId) {
      lastPinnedMessage = null;
    currentThreadMessageId = null;
      const banner = document.getElementById("waPinnedMessageBanner");
      if (banner) banner.hidden = true;
      return;
    }
    const activeId = String(conversationId);
    try {
      const data = await apiRequest(featureUrl(activeId, "/pinned-message"));
      if (String(conversationId) !== activeId) return;
      lastPinnedMessage = data.message || null;
      const banner = document.getElementById("waPinnedMessageBanner");
      const preview = document.getElementById("waPinnedMessagePreview");
      if (!banner || !preview) return;
      banner.hidden = !lastPinnedMessage;
      preview.textContent = lastPinnedMessage
        ? (lastPinnedMessage.content || (lastPinnedMessage.message_type === "image" ? "Photo" : lastPinnedMessage.message_type === "video" ? "Video" : "Pinned message"))
        : "";
      banner.dataset.messageId = lastPinnedMessage?.id || "";
    } catch { }
  }

  async function sendReaction(messageId, emoji) {
    if (!conversationId) return;
    try {
      await apiRequest(featureUrl(conversationId, `/messages/${encodeURIComponent(messageId)}/reactions`), { method: "POST", body: JSON.stringify({ emoji }) });
      await refreshMessages(false);
    } catch (error) { setStatus(error.message, "error"); }
  }

  async function refreshMessages(allowScroll = true) {
    if (!conversationId || refreshInFlight) return false;
    const activeId = String(conversationId);
    const list = document.getElementById("waMessageList");
    if (!list) return false;
    refreshInFlight = true;
    try {
      const readRequest = apiRequest(featureUrl(activeId, "/read")).catch(() => ({ receipt: null }));
      const data = await apiRequest(`/api/chats/${encodeURIComponent(activeId)}/messages`);
      if (!list.isConnected || String(conversationId) !== activeId) return false;

      const messages = Array.isArray(data.messages) ? data.messages : [];

      // Clear any optimistic messages that the server has confirmed.
      const serverClientIds = new Set(messages.map((m) => m.client_message_id).filter(Boolean));
      const pending = (pendingMessages.get(activeId) || []).filter((m) => !serverClientIds.has(m.client_message_id));
      pendingMessages.set(activeId, pending);
      saveOutbox();

      setCachedMessages(activeId, messages);
      trackUnread(activeId, messages, data.my_read_at);

      // Show the messages the moment they arrive; ticks and reactions follow without a second wait.
      renderMessageList(activeId, messages, lastPeerRead, lastReactions, allowScroll && !list.dataset.userScrolled);

      const ids = messages.map((item) => item.id).filter(Boolean);
      const [readData, reactionData] = await Promise.all([
        readRequest,
        ids.length
          ? apiRequest(`${featureUrl(activeId, "/reactions")}?messages=${encodeURIComponent(ids.join(","))}`).catch(() => ({ reactions: lastReactions }))
          : { reactions: [] }
      ]);
      if (!list.isConnected || String(conversationId) !== activeId) return false;
      lastPeerRead = readData.receipt || null;
      lastReadReceipts = Array.isArray(readData.readers) ? readData.readers : (readData.receipt ? [readData.receipt] : []);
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
      return true;
    } catch (error) {
      if (!uploadInFlight && String(conversationId) === activeId) {
        setStatus(navigator.onLine ? (error.message || "Can't reach Galaxy — showing saved messages") : "You're offline — messages will send when you reconnect.", "warn");
      }
      return false;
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

    // Mount the ChatGPT-style Galaxy AI workspace (public/galaxy-ai.js).
    const dock = form.closest(".wa-composer-dock") || form.parentElement;
    window.GalaxyAI?.mount?.(dock, form, {
      getConversationId: () => conversationId,
      getUser: () => (typeof currentUser !== "undefined" ? currentUser : null),
      withBase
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
      // A photo or video that finishes loading makes the list taller: stay on the newest message
      // unless the reader has scrolled up.
      const stayAtBottom = () => { if (waList.dataset.userScrolled !== "true") waList.scrollTop = waList.scrollHeight; };
      waList.addEventListener("load", stayAtBottom, true);
      waList.addEventListener("loadedmetadata", stayAtBottom, true);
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
          <div class="wa-header-icons">
            <button id="waSearchToggle" class="wa-header-icon" type="button" aria-label="Search chats" aria-expanded="false" aria-controls="waSearchBar"><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg></button>
            <button id="waAddToggle" class="wa-header-icon wa-header-icon-add" type="button" aria-label="New chat or group" aria-haspopup="menu" aria-expanded="false" aria-controls="waAddMenu"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></button>
            <div id="waAddMenu" class="wa-add-menu" role="menu" hidden>
              <button type="button" role="menuitem" data-add="chat"><span aria-hidden="true">💬</span>New chat</button>
              <button id="waGroupCreateToggle" type="button" role="menuitem" data-add="group" aria-expanded="false" aria-controls="waGroupCreateForm"><span aria-hidden="true">👥</span>New group</button>
            </div>
          </div>
        </header>
        <form id="waNewChatForm" class="wa-new-chat" hidden>
          <input name="username" minlength="3" maxlength="30" placeholder="Start a chat by username" aria-label="Username" required>
          <button type="submit">Start</button>
          <button type="button" class="wa-panel-close" data-close-new-chat aria-label="Close new chat">×</button>
        </form>
        <form id="waGroupCreateForm" class="wa-group-create-form" hidden>
          <strong>Create a group</strong>
          <input name="title" maxlength="80" placeholder="Group name" aria-label="Group name" required>
          <label class="wa-group-picker-label">Select members from your chats</label>
          <div id="waGroupUserResults" class="wa-group-user-results" aria-live="polite">Your existing one-to-one chats will appear here.</div>
          <div class="wa-group-selected-heading"><strong>Selected members</strong><span id="waGroupSelectedCount">0 selected</span></div>
          <div id="waGroupSelectedUsers" class="wa-group-selected-users"><span class="wa-group-picker-empty">No members selected yet.</span></div>
          <button type="submit">Create group</button>
          <p id="waGroupCreateStatus" class="wa-group-create-status" role="status" aria-live="polite"></p>
          <p class="wa-group-create-hint">Select at least two other Galaxy members.</p>
        </form>
        <label class="wa-search" id="waSearchBar" hidden>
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
        form.hidden = true;
        await loadConversationData();
        await openStableConversation(result.conversation);
      } catch (error) { showMessage(error.message); }
      finally { button.disabled = false; }
    });

    const groupToggle = document.getElementById("waGroupCreateToggle");
    const groupForm = document.getElementById("waGroupCreateForm");
    groupToggle?.addEventListener("click", () => {
      const opening = groupForm.hidden;
      closeAddMenu();
      if (opening) form.hidden = true;
      groupForm.hidden = !opening;
      groupToggle.setAttribute("aria-expanded", String(opening));
      if (opening) groupForm.querySelector('input[name="title"]')?.focus();
    });

    // Header icons: search reveals the search field, + offers a new chat or a new group.
    const addToggle = document.getElementById("waAddToggle");
    const addMenu = document.getElementById("waAddMenu");
    const searchToggle = document.getElementById("waSearchToggle");
    const searchBar = document.getElementById("waSearchBar");
    const searchInput = document.getElementById("waSearch");
    function closeAddMenu() {
      if (!addMenu || addMenu.hidden) return;
      addMenu.hidden = true;
      addToggle?.setAttribute("aria-expanded", "false");
    }
    addToggle?.addEventListener("click", (event) => {
      event.stopPropagation();
      const opening = addMenu.hidden;
      addMenu.hidden = !opening;
      addToggle.setAttribute("aria-expanded", String(opening));
      if (opening) addMenu.querySelector("button")?.focus();
    });
    document.addEventListener("click", (event) => {
      if (addMenu && !addMenu.hidden && !addMenu.contains(event.target) && !addToggle?.contains(event.target)) closeAddMenu();
    });
    addMenu?.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { closeAddMenu(); addToggle?.focus(); }
    });
    addMenu?.querySelector('[data-add="chat"]')?.addEventListener("click", () => {
      closeAddMenu();
      groupForm.hidden = true;
      groupToggle?.setAttribute("aria-expanded", "false");
      form.hidden = false;
      form.querySelector("input")?.focus();
    });
    form.querySelector("[data-close-new-chat]")?.addEventListener("click", () => { form.reset(); form.hidden = true; addToggle?.focus(); });
    const setSearchOpen = (open) => {
      searchBar.hidden = !open;
      searchToggle?.setAttribute("aria-expanded", String(open));
      searchToggle?.classList.toggle("active", open);
      if (open) searchInput?.focus();
      else if (searchInput?.value) { searchInput.value = ""; searchInput.dispatchEvent(new Event("input")); }
    };
    searchToggle?.addEventListener("click", () => setSearchOpen(searchBar.hidden));
    searchInput?.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { setSearchOpen(false); searchToggle?.focus(); }
    });
    const groupUserResults = document.getElementById("waGroupUserResults");
    const groupSelectedUsers = document.getElementById("waGroupSelectedUsers");
    const groupSelectedCount = document.getElementById("waGroupSelectedCount");
    const groupStatus = document.getElementById("waGroupCreateStatus");
    const selectedGroupUsers = new Map();

    const availableGroupUsers = () => {
      const people = new Map();
      chats.forEach((conversation) => {
        const person = conversation.other_user;
        if (!person?.id || !person?.username || String(person.id) === String(currentUser?.id)) return;
        people.set(String(person.id), person);
      });
      return [...people.values()].sort((a, b) =>
        String(a.display_name || a.username).localeCompare(String(b.display_name || b.username))
      );
    };

    const renderSelectedGroupUsers = () => {
      if (groupSelectedCount) groupSelectedCount.textContent = `${selectedGroupUsers.size} selected`;
      if (!groupSelectedUsers) return;
      groupSelectedUsers.innerHTML = selectedGroupUsers.size
        ? [...selectedGroupUsers.values()].map((person) => `<span class="wa-group-selected-chip">${avatarMarkup(person, person.display_name || person.username)}<span><strong>${escape(person.display_name || person.username)}</strong><small>@${escape(person.username)}</small></span><button type="button" data-remove-group-user="${escape(person.id)}" aria-label="Remove @${escape(person.username)}">×</button></span>`).join("")
        : '<span class="wa-group-picker-empty">No members selected yet.</span>';
    };

    const renderGroupUserResults = () => {
      if (!groupUserResults) return;
      const people = availableGroupUsers();
      groupUserResults.innerHTML = people.length
        ? people.map((person) => {
            const selected = selectedGroupUsers.has(String(person.id));
            return `<button type="button" class="wa-group-user-option wa-group-chat-option ${selected ? "selected" : ""}" data-toggle-group-user="${escape(person.id)}" aria-pressed="${selected}">${avatarMarkup(person, person.display_name || person.username)}<span class="wa-group-user-option-copy"><strong>${escape(person.display_name || person.username)}</strong><small>@${escape(person.username)}</small></span><span class="wa-group-user-add-mark">${selected ? "✓" : "＋"}</span></button>`;
          }).join("")
        : '<p class="wa-group-picker-empty">No one-to-one chats yet. Start a chat first, then return here to select that person.</p>';
    };

    groupUserResults?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-toggle-group-user]");
      if (!button) return;
      const id = String(button.dataset.toggleGroupUser);
      const person = availableGroupUsers().find((item) => String(item.id) === id);
      if (!person) return;
      if (selectedGroupUsers.has(id)) selectedGroupUsers.delete(id);
      else if (selectedGroupUsers.size >= 49) {
        if (groupStatus) groupStatus.textContent = "A group can have up to 50 members including you.";
        return;
      } else selectedGroupUsers.set(id, person);
      if (groupStatus) groupStatus.textContent = "";
      renderSelectedGroupUsers();
      renderGroupUserResults();
    });

    groupSelectedUsers?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-group-user]");
      if (!button) return;
      selectedGroupUsers.delete(String(button.dataset.removeGroupUser));
      renderSelectedGroupUsers();
      renderGroupUserResults();
    });

    renderGroupUserResults();
    groupUserResults?.addEventListener("galaxy-chats-updated", renderGroupUserResults);
    groupToggle?.addEventListener("click", () => {
      if (!groupForm.hidden) return;
      renderGroupUserResults();
    });

    groupForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = String(new FormData(groupForm).get("title") || "").trim();
      const usernames = [...selectedGroupUsers.values()].map((person) => person.username);
      if (usernames.length < 2) {
        if (groupStatus) groupStatus.textContent = "Select at least two other members before creating the group.";
        return;
      }
      const submit = groupForm.querySelector('button[type="submit"]');
      submit.disabled = true;
      submit.textContent = "Creating group…";
      if (groupStatus) groupStatus.textContent = "Creating your group…";
      try {
        const result = await apiRequest("/api/chats/groups", {
          method: "POST",
          body: JSON.stringify({ title, usernames })
        });
        if (!result?.conversation?.id) throw new Error("The server did not return the new group. Please refresh Chats and check before trying again.");
        groupForm.reset();
        selectedGroupUsers.clear();
        renderSelectedGroupUsers();
        groupForm.hidden = true;
        groupToggle?.setAttribute("aria-expanded", "false");
        if (groupStatus) groupStatus.textContent = "";
        await loadConversationData();
        await openStableConversation(result.conversation);
      } catch (error) {
        if (groupStatus) groupStatus.textContent = error.message || "Could not create the group. Please try again.";
      } finally {
        submit.disabled = false;
        submit.textContent = "Create group";
      }
    });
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
    activeIsGroup = conversation.is_group === true;
    activeGroup = activeIsGroup ? conversation : null;
    openActionsId = null;
    const myGroupMember = Array.isArray(conversation.group_members)
      ? conversation.group_members.find((member) => String(member.id) === String(currentUser?.id))
      : null;
    activeGroupRole = myGroupMember?.role || "member";
    lastPinnedMessage = null;
    lastGroupPolls = [];
    groupPollsExpanded = false;
    lastPeerRead = null;
    lastReadReceipts = [];
    lastReactions = [];
    unreadState = activeIsGroup
      ? { id: String(conversation.id), ready: false, pendingJump: true, firstNewId: null, count: 0, newIds: new Set(), knownIds: new Set() }
      : null;
    const listed = chats.find((item) => String(item.id) === String(conversation.id));
    if (listed && listed.unread_count) { listed.unread_count = 0; writeJsonCache(CHATS_CACHE_KEY, chats.slice(0, 60)); }

    const person = conversation.other_user || {};
    activePeer = person;
    const name = activeIsGroup ? (conversation.title || "Group") : (person.display_name || person.username || conversation.title || "Conversation");
    const panel = document.getElementById("waThreadPanel");
    if (!panel) return;
    const memberCount = Number(conversation.member_count || conversation.group_members?.length || 0);

    panel.innerHTML = `<section class="wa-thread${activeIsGroup ? " is-group" : ""}">
      <header class="wa-thread-header" data-conversation-id="${escape(conversation.id)}" data-peer-name="${escape(name)}"${activeIsGroup ? ' data-is-group="true"' : ""}>
        <button id="waMobileBack" class="wa-icon-btn wa-mobile-back" type="button" aria-label="Back to chats">‹</button>
        ${activeIsGroup ? `<button type="button" class="wa-group-title" id="waGroupTitle" aria-label="Show group members">${groupAvatarMarkup(conversation)}<span class="wa-thread-name"><strong>${escape(name)}</strong><small id="waGroupSubtitle">${escape(groupSubtitle(conversation))}</small></span></button>` : `${avatarMarkup(person, name)}
        <div class="wa-thread-name">
          <strong>${escape(name)}</strong>
          <small id="waOnlineStatus">${person.online ? '<i class="wa-online-dot"></i> online' : "Galaxy chat"}</small>
        </div>`}
        <span class="wa-typing" id="waTypingStatus" aria-live="polite"></span>
      </header>
      <button type="button" class="wa-pinned-message-banner" id="waPinnedMessageBanner" hidden>
        <span class="wa-pinned-icon" aria-hidden="true">📌</span>
        <span><strong>Pinned message</strong><small id="waPinnedMessagePreview"></small></span>
        <span class="wa-pinned-open" aria-hidden="true">›</span>
      </button>
      ${activeIsGroup ? `<nav class="wa-group-bar" aria-label="Group tools">
        <button type="button" class="wa-group-chip" id="waAnnouncementsToggle" aria-expanded="false" aria-controls="waAnnouncementsArea"><span aria-hidden="true">📢</span><span class="wa-group-chip-text" id="waAnnouncementsLatest">Announcements</span><b id="waAnnouncementsCount">0</b></button>
        <button type="button" class="wa-group-chip" id="waPollsToggle" aria-expanded="false" aria-controls="waPollsPanel"><span aria-hidden="true">📊</span><span class="wa-group-chip-text">Polls</span><b id="waPollsCount">0</b></button>
        <button type="button" class="wa-group-chip" id="waMembersToggle" aria-expanded="false" aria-controls="waMembersSheet"><span aria-hidden="true">👥</span><span class="wa-group-chip-text">Members</span><b>${memberCount}</b></button>
      </nav>
      <div class="wa-group-sheet-backdrop" id="waGroupSheetBackdrop" hidden></div>
      <section class="wa-group-sheet" id="waAnnouncementsArea" aria-label="Group announcements" hidden>
        <header><span class="wa-group-sheet-grip" aria-hidden="true"></span><strong>📢 Announcements</strong><button type="button" data-sheet-close aria-label="Close">✕</button></header>
        <div class="wa-group-sheet-body">
          <div class="wa-announcements-list" id="waAnnouncementsList"><p class="wa-announcements-empty">Loading announcements…</p></div>
          <button type="button" class="wa-group-sheet-new" id="waAnnouncementNewBtn" hidden>＋ New announcement</button>
          <form class="wa-announcement-create" id="waAnnouncementCreateForm" hidden><input id="waAnnouncementTitle" maxlength="120" placeholder="Announcement title" aria-label="Announcement title" required><textarea id="waAnnouncementBody" maxlength="2000" rows="3" placeholder="Write an important notice…" aria-label="Announcement" required></textarea><button type="submit">Publish announcement</button><p id="waAnnouncementStatus" role="status"></p></form>
        </div>
      </section>
      <section class="wa-group-sheet" id="waPollsPanel" aria-label="Group polls" hidden>
        <header><span class="wa-group-sheet-grip" aria-hidden="true"></span><strong>📊 Polls</strong><button type="button" data-sheet-close aria-label="Close">✕</button></header>
        <div class="wa-group-sheet-body">
          <div class="wa-poll-list" id="waPollList"><p class="wa-polls-empty">Loading polls…</p></div>
          <button type="button" class="wa-group-sheet-new" id="waPollNewBtn">＋ New poll</button>
          <form class="wa-poll-create" id="waPollCreateForm" hidden><strong>Create a poll</strong><input id="waPollQuestion" maxlength="300" placeholder="Ask a question…" required aria-label="Poll question"><input class="wa-poll-option-input" maxlength="160" placeholder="Option 1" required aria-label="Poll option 1"><input class="wa-poll-option-input" maxlength="160" placeholder="Option 2" required aria-label="Poll option 2"><input class="wa-poll-option-input" maxlength="160" placeholder="Option 3 (optional)" aria-label="Poll option 3"><input class="wa-poll-option-input" maxlength="160" placeholder="Option 4 (optional)" aria-label="Poll option 4"><button type="submit">Create poll</button><p class="wa-poll-status" id="waPollStatus" role="status"></p></form>
        </div>
      </section>
      <section class="wa-group-sheet" id="waMembersSheet" aria-label="Group members" hidden>
        <header><span class="wa-group-sheet-grip" aria-hidden="true"></span><strong>👥 ${memberCount} member${memberCount === 1 ? "" : "s"}</strong><button type="button" data-sheet-close aria-label="Close">✕</button></header>
        <div class="wa-group-sheet-body">${conversation.description ? `<p class="wa-group-description">${escape(conversation.description)}</p>` : ""}<div class="wa-group-members" id="waGroupMembersList">${groupMembersMarkup(conversation)}</div></div>
      </section>` : ''}
      <div class="wa-message-list" id="waMessageList" aria-live="polite"></div>
      ${activeIsGroup ? '<section class="wa-group-search-overlay" id="waGroupSearchOverlay" hidden><header><button type="button" id="waGroupSearchClose" aria-label="Close search">‹</button><strong>Search messages</strong></header><form id="waGroupSearchForm"><input id="waGroupSearchInput" type="search" minlength="2" maxlength="100" placeholder="Search this group…" autocomplete="off" aria-label="Search messages"><button type="submit">Search</button></form><p class="wa-group-search-status" id="waGroupSearchStatus" role="status">Enter at least 2 characters.</p><div class="wa-group-search-results" id="waGroupSearchResults"></div></section>' : ''}
      ${true ? '<section class="wa-thread-replies-overlay" id="waThreadRepliesOverlay" hidden><header><button type="button" id="waThreadRepliesClose" aria-label="Close thread">‹</button><strong>Message thread</strong></header><div class="wa-thread-parent" id="waThreadParent"></div><div class="wa-thread-replies-list" id="waThreadRepliesList"></div><form id="waThreadReplyForm" class="wa-thread-reply-form"><textarea id="waThreadReplyInput" rows="2" maxlength="2000" placeholder="Reply in thread…" aria-label="Reply in thread" required></textarea><button type="submit">Send</button></form></section>' : ''}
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
    bindGroupPolls();
    bindGroupAnnouncements();
    bindMessageThreads();
    bindGroupMessageSearch();
    bindGroupSheets();
    if (activeIsGroup) {
      document.getElementById("waMessageList")?.insertAdjacentHTML("afterend", '<button type="button" class="wa-new-pill" id="waNewPill" hidden><b aria-hidden="true">↓</b><span></span></button>');
      bindNewPill();
    }
    document.getElementById("waPinnedMessageBanner")?.addEventListener("click", () => {
      if (!lastPinnedMessage?.id) return;
      const target = document.querySelector(`#waMessageList [data-message-id="${CSS.escape(String(lastPinnedMessage.id))}"]`);
      if (!target && lastPinnedMessage) {
        const list = document.getElementById("waMessageList");
        if (list) {
          list.insertAdjacentHTML("afterbegin", messageMarkup(lastPinnedMessage, lastPeerRead, lastReactions));
          if (list.firstElementChild) bindReactions(list.firstElementChild);
        }
      }
      const pinnedTarget = document.querySelector(`#waMessageList [data-message-id="${CSS.escape(String(lastPinnedMessage.id))}"]`);
      if (pinnedTarget) {
        pinnedTarget.scrollIntoView({ behavior: "smooth", block: "center" });
        pinnedTarget.classList.add("wa-message-pin-highlight");
        setTimeout(() => pinnedTarget.classList.remove("wa-message-pin-highlight"), 1800);
      }
    });

    // Instant cached messages render (0ms), then refresh in background.
    const cached = getCachedMessages(conversationId);
    renderMessageList(conversationId, cached, null, [], true);

    refreshMessages(true);
    refreshPinnedMessage();
    if (activeIsGroup) { refreshGroupPolls(); refreshGroupAnnouncements(); }
    refreshIndicators();
    startRefresh();
    flushOutbox(conversationId);
  }

  function groupMembersMarkup(conversation) {
    const order = { owner: 0, admin: 1, member: 2 };
    const members = [...(conversation.group_members || [])].sort((a, b) => (order[a.role] ?? 3) - (order[b.role] ?? 3) || memberName(a).localeCompare(memberName(b)));
    if (!members.length) return '<p class="wa-announcements-empty">Members could not be loaded.</p>';
    return members.map((member) => {
      const me = String(member.id) === String(currentUser?.id);
      const role = member.role === "owner" ? "Owner" : member.role === "admin" ? "Admin" : "";
      return `<div class="wa-group-member" style="--sender:${senderColor(member.id)}">${avatarMarkup(member, memberName(member))}<span><strong>${escape(memberName(member))}${me ? " (You)" : ""}</strong><small>@${escape(member.username || "")}</small></span>${role ? `<em class="wa-role-badge ${member.role}">${role}</em>` : ""}</div>`;
    }).join("");
  }

  // Announcements, polls and members open as one sheet at a time over the conversation.
  function openGroupSheet(id) {
    const sheets = ["waAnnouncementsArea", "waPollsPanel", "waMembersSheet"];
    const toggles = { waAnnouncementsArea: "waAnnouncementsToggle", waPollsPanel: "waPollsToggle", waMembersSheet: "waMembersToggle" };
    for (const sheetId of sheets) {
      const sheet = document.getElementById(sheetId);
      if (sheet) sheet.hidden = sheetId !== id;
      document.getElementById(toggles[sheetId])?.setAttribute("aria-expanded", String(sheetId === id));
    }
    const backdrop = document.getElementById("waGroupSheetBackdrop");
    if (backdrop) backdrop.hidden = !id;
    groupPollsExpanded = id === "waPollsPanel";
    if (groupPollsExpanded) refreshGroupPolls();
    if (id === "waAnnouncementsArea") refreshGroupAnnouncements();
  }

  function bindGroupSheets() {
    const thread = document.querySelector(".wa-thread.is-group");
    if (!thread) return;
    const toggle = (id) => openGroupSheet(document.getElementById(id)?.hidden === false ? null : id);
    document.getElementById("waAnnouncementsToggle")?.addEventListener("click", () => toggle("waAnnouncementsArea"));
    document.getElementById("waMembersToggle")?.addEventListener("click", () => toggle("waMembersSheet"));
    document.getElementById("waGroupTitle")?.addEventListener("click", (event) => {
      if (event.target.closest("[data-profile-username]")) return;
      toggle("waMembersSheet");
    });
    document.getElementById("waGroupSheetBackdrop")?.addEventListener("click", () => openGroupSheet(null));
    thread.querySelectorAll("[data-sheet-close]").forEach((button) => button.addEventListener("click", () => openGroupSheet(null)));
    const revealForm = (buttonId, formId) => document.getElementById(buttonId)?.addEventListener("click", (event) => {
      const form = document.getElementById(formId);
      if (!form) return;
      form.hidden = false;
      event.currentTarget.hidden = true;
      form.querySelector("input, textarea")?.focus();
    });
    revealForm("waAnnouncementNewBtn", "waAnnouncementCreateForm");
    revealForm("waPollNewBtn", "waPollCreateForm");
  }

  function bindGroupAnnouncements() {
    const form = document.getElementById("waAnnouncementCreateForm");
    if (!form) return;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = document.getElementById("waAnnouncementTitle")?.value.trim() || "";
      const body = document.getElementById("waAnnouncementBody")?.value.trim() || "";
      const status = document.getElementById("waAnnouncementStatus");
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      if (status) status.textContent = "Publishing…";
      try {
        await apiRequest(featureUrl(conversationId, "/announcements"), { method: "POST", body: JSON.stringify({ title, body }) });
        form.reset();
        if (status) status.textContent = "Announcement published.";
        form.hidden = true;
        const newAnnouncement = document.getElementById("waAnnouncementNewBtn");
        if (newAnnouncement) newAnnouncement.hidden = false;
        await refreshGroupAnnouncements();
      } catch (error) { if (status) status.textContent = error.message || "Could not publish announcement."; }
      finally { submit.disabled = false; }
    });
  }

  function renderGroupAnnouncements(announcements, canManage) {
    const list = document.getElementById("waAnnouncementsList");
    const count = document.getElementById("waAnnouncementsCount");
    const form = document.getElementById("waAnnouncementCreateForm");
    if (!list) return;
    const newButton = document.getElementById("waAnnouncementNewBtn");
    if (!canManage && form) form.hidden = true;
    if (newButton) newButton.hidden = !canManage || (form && !form.hidden);
    if (count) count.textContent = String(announcements.length);
    const latest = document.getElementById("waAnnouncementsLatest");
    if (latest) latest.textContent = announcements[0]?.title || "Announcements";
    document.getElementById("waAnnouncementsToggle")?.classList.toggle("has-news", announcements.length > 0);
    if (!announcements.length) { list.innerHTML = '<p class="wa-announcements-empty">No announcements yet.</p>'; return; }
    list.innerHTML = announcements.map((item) =>
      '<article class="wa-announcement-card"><div class="wa-announcement-card-top"><strong>' + escape(item.title) +
      '</strong>' + (canManage ? '<button type="button" data-announcement-archive="' + escape(item.id) + '">Archive</button>' : '') +
      '</div><p>' + escape(item.body).replace(/\\n/g, "<br>") + '</p><small>By ' +
      escape(item.author_name || item.author_username || "Group admin") + ' · ' +
      escape(new Date(item.created_at).toLocaleString()) + '</small></article>'
    ).join("");
    list.querySelectorAll("[data-announcement-archive]").forEach((button) => button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await apiRequest(featureUrl(conversationId, "/announcements/" + encodeURIComponent(button.dataset.announcementArchive)), { method: "DELETE" });
        await refreshGroupAnnouncements();
      } catch (error) { setStatus(error.message || "Could not archive announcement.", "error"); }
      finally { button.disabled = false; }
    }));
  }

  async function refreshGroupAnnouncements() {
    if (!conversationId || !activeIsGroup) return;
    const activeId = String(conversationId);
    try {
      const data = await apiRequest(featureUrl(activeId, "/announcements"));
      if (String(conversationId) !== activeId) return;
      renderGroupAnnouncements(Array.isArray(data.announcements) ? data.announcements : [], data.can_manage === true);
    } catch (error) {
      const list = document.getElementById("waAnnouncementsList");
      if (list) list.innerHTML = '<p class="wa-announcements-empty">Announcements could not be loaded.</p>';
    }
  }

  function bindGroupPolls() {
    const toggle = document.getElementById("waPollsToggle");
    const panel = document.getElementById("waPollsPanel");
    if (!toggle || !panel) return;
    toggle.addEventListener("click", () => openGroupSheet(panel.hidden ? "waPollsPanel" : null));
    document.getElementById("waPollCreateForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const question = document.getElementById("waPollQuestion")?.value.trim() || "";
      const options = [...form.querySelectorAll(".wa-poll-option-input")].map((input) => input.value.trim()).filter(Boolean);
      const status = document.getElementById("waPollStatus");
      const submit = form.querySelector('button[type="submit"]');
      if (options.length < 2) { if (status) status.textContent = "Add at least two options."; return; }
      submit.disabled = true;
      if (status) status.textContent = "Creating poll…";
      try {
        await apiRequest(featureUrl(conversationId, "/polls"), { method: "POST", body: JSON.stringify({ question, options }) });
        form.reset();
        if (status) status.textContent = "Poll created.";
        form.hidden = true;
        const newPoll = document.getElementById("waPollNewBtn");
        if (newPoll) newPoll.hidden = false;
        await refreshGroupPolls();
      } catch (error) {
        if (status) status.textContent = error.message || "Could not create poll.";
      } finally { submit.disabled = false; }
    });
  }

  function renderGroupPolls(polls) {
    const list = document.getElementById("waPollList");
    const count = document.getElementById("waPollsCount");
    if (!list) return;
    if (count) count.textContent = String(polls.length);
    if (!polls.length) {
      list.innerHTML = '<p class="wa-polls-empty">No polls yet. Create the first one.</p>';
      return;
    }
    list.innerHTML = polls.map((poll) => {
      const total = Number(poll.total_votes || 0);
      const options = (poll.options || []).map((option) => {
        const votes = Number(option.votes || 0);
        const percent = total ? Math.round(votes * 100 / total) : 0;
        const selected = String(poll.my_vote_option_id || "") === String(option.id);
        return '<button type="button" class="wa-poll-option ' + (selected ? "selected" : "") +
          '" data-poll-vote="' + escape(poll.id) + '" data-option-id="' + escape(option.id) + '" ' +
          (poll.closed_at ? "disabled" : "") + '><span class="wa-poll-option-line"><strong>' +
          escape(option.text) + '</strong><small>' + votes + " · " + percent + "%" +
          (selected ? " · Your vote" : "") + '</small></span><span class="wa-poll-bar"><i style="width:' +
          percent + '%"></i></span></button>';
      }).join("");
      return '<article class="wa-poll-card" data-poll-id="' + escape(poll.id) +
        '"><strong class="wa-poll-question">' + escape(poll.question) +
        '</strong><small class="wa-poll-meta">By ' + escape(poll.creator_name || "Group member") +
        " · " + total + " vote" + (total === 1 ? "" : "s") +
        '</small><div class="wa-poll-options">' + options +
        '</div><small class="wa-poll-hint">' +
        (poll.closed_at ? "Poll closed" : poll.my_vote_option_id ? "Tap another option to change your vote" : "Choose an option to vote") +
        '</small></article>';
    }).join("");
    list.querySelectorAll("[data-poll-vote]").forEach((button) => button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await apiRequest(featureUrl(conversationId, "/polls/" + encodeURIComponent(button.dataset.pollVote) + "/vote"), {
          method: "POST", body: JSON.stringify({ option_id: button.dataset.optionId })
        });
        await refreshGroupPolls();
      } catch (error) { setStatus(error.message || "Could not record your vote.", "error"); }
      finally { button.disabled = false; }
    }));
  }

  async function refreshGroupPolls() {
    if (!conversationId || !activeIsGroup) return;
    const activeId = String(conversationId);
    try {
      const data = await apiRequest(featureUrl(activeId, "/polls"));
      if (String(conversationId) !== activeId) return;
      lastGroupPolls = Array.isArray(data.polls) ? data.polls : [];
      renderGroupPolls(lastGroupPolls);
    } catch (error) {
      const list = document.getElementById("waPollList");
      if (list && groupPollsExpanded) list.innerHTML = '<p class="wa-polls-empty">Polls could not be loaded. Try again.</p>';
    }
  }

  // Poll while the chat is on screen; pause in the background to save battery and data.
  function startRefresh() {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
    refreshFailures = 0;
    const poll = async () => {
      refreshTimer = null;
      if (!conversationId || !document.getElementById("waMessageList")) return;
      if (document.visibilityState !== "visible" || !navigator.onLine) {
        refreshTimer = setTimeout(poll, document.visibilityState === "visible" ? 15000 : 30000);
        return;
      }
      const refreshed = await refreshMessages(false);
      if (refreshed) {
        refreshFailures = 0;
        refreshPinnedMessage();
        if (activeIsGroup) {
          refreshGroupAnnouncements();
          if (groupPollsExpanded) refreshGroupPolls();
          if (currentThreadMessageId) refreshMessageThread();
        }
        refreshIndicators();
      } else {
        refreshFailures = Math.min(refreshFailures + 1, 5);
      }
      const delay = refreshed ? 4000 : Math.min(30000, 3000 * (2 ** refreshFailures));
      refreshTimer = setTimeout(poll, delay);
    };
    refreshTimer = setTimeout(poll, 0);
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
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = null;
      refreshMessages(false);
      refreshPinnedMessage();
      refreshIndicators();
      startRefresh();
    }
  });
  window.addEventListener("online", () => {
    if (!conversationId) return;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
    setStatus("");
    flushOutbox(conversationId);
    refreshMessages(false);
    startRefresh();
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

  document.addEventListener("click", (event) => {
    if (openActionsId && !event.target.closest(".wa-gm.actions-open, .wa-reaction-picker")) setActionsOpen(null);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    closeMessageMenu();
    if (openActionsId) setActionsOpen(null);
    if (document.querySelector(".wa-thread.is-group .wa-group-sheet:not([hidden])")) openGroupSheet(null);
  });

  async function loadChatsStable() {
    stopRefresh();
    conversationId = null;

    if (!currentUser) {
      const session = await apiRequest("/api/auth/me").catch(() => null);
      if (!session?.user) { showAccountForm("login", "chats"); return; }
      currentUser = session.user;
    }

    renderChatShell();

    // Revalidate after the Chats screen is mounted. A slow session check must
    // never replace a screen the user has navigated to in the meantime.
    if (currentUser) {
      const screenAtCheck = window.galaxyScreenSeq;
      apiRequest("/api/auth/me").then((session) => {
        if (screenAtCheck !== window.galaxyScreenSeq ||
            !document.querySelector(".wa-chat-shell")) return;
        if (!session?.user) showAccountForm("login", "chats");
        else currentUser = session.user;
      }).catch(() => {});
    }

    await loadConversationData();
  }

  async function loadConversationData() {
    const list = document.getElementById("waConversationList");
    if (!list) return;
    try {
      const result = await apiRequest("/api/chats");
      saveChats(Array.isArray(result.conversations) ? result.conversations : []);
      renderChatList();
      document.getElementById("waGroupUserResults") && document.getElementById("waGroupUserResults").isConnected && document.getElementById("waGroupUserResults").dispatchEvent(new CustomEvent("galaxy-chats-updated"));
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
    setTimeout(() => {
      const newChat = document.getElementById("waNewChatForm");
      if (newChat) newChat.hidden = false;
      newChat?.querySelector("input")?.focus();
    }, 40);
  },

  getActiveConversationId: () => conversationId,
  refreshChats: loadConversationData
};
})();
