/* Galaxy Chats: stable split-pane messenger with lightweight, incremental refresh. */
(function () {
  const EMOJIS = ["❤️", "😂", "👍", "😮", "😢", "🔥"];
  let currentConversationId = null;
  let currentConversation = null;
  let refreshTimer = null;
  let refreshInFlight = false;
  let lastPresencePing = 0;
  let typingTimer = null;
  let typingSentAt = 0;
  let knownMessageIds = new Set();
  let chats = [];

  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const chatApi = (id, suffix) => `/api/chat-features/${encodeURIComponent(id)}${suffix}`;
  const localTime = (date) => new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  function stopRefresh() {
    if (refreshTimer) window.clearInterval(refreshTimer);
    refreshTimer = null;
    window.clearTimeout(typingTimer);
  }

  function chatMarkup(conversation) {
    const person = conversation.other_user || {};
    const title = person.display_name || person.username || conversation.title || "Conversation";
    const preview = conversation.last_message?.content || "Tap to start a conversation";
    const isActive = String(conversation.id) === String(currentConversationId);
    const avatar = (title.trim()[0] || "G").toUpperCase();
    const time = conversation.last_message?.created_at ? localTime(conversation.last_message.created_at) : "";
    return `<button type="button" class="wa-chat-row ${isActive ? "selected" : ""}" data-chat-id="${escape(conversation.id)}">
      <span class="wa-avatar" aria-hidden="true">${escape(avatar)}</span>
      <span class="wa-chat-copy"><strong>${escape(title)}</strong><small>${escape(preview)}</small></span>
      <time>${escape(time)}</time>
    </button>`;
  }

  function renderConversationList() {
    const list = document.getElementById("waConversationList");
    if (!list) return;
    if (!chats.length) {
      list.innerHTML = '<div class="wa-empty-list">No chats yet. Start one with a username above.</div>';
      return;
    }
    list.innerHTML = chats.map(chatMarkup).join("");
    list.querySelectorAll("[data-chat-id]").forEach((button) => {
      button.addEventListener("click", () => {
        const conversation = chats.find((item) => String(item.id) === button.dataset.chatId);
        if (conversation) openStableConversation(conversation);
      });
    });
  }

  function renderMessage(message, receipt, reactionRows) {
    const own = message.is_own === true || (currentUser && String(message.sender_id) === String(currentUser.id));
    const media = message.media_url ? (message.message_type === "image"
      ? `<a class="wa-image-link" href="${escape(message.media_url)}" target="_blank" rel="noopener"><img src="${escape(message.media_url)}" alt="${escape(message.content || "Shared image")}" loading="lazy"></a>`
      : `<a class="wa-file-link" href="${escape(message.media_url)}" target="_blank" rel="noopener">📎 ${escape(message.content || "Download attachment")}</a>`) : "";
    const reactions = reactionRows.filter((item) => String(item.message_id) === String(message.id));
    const read = own && receipt?.read_at && new Date(receipt.read_at) >= new Date(message.created_at);
    return `<article class="wa-message ${own ? "own" : "received"}" data-message-id="${escape(message.id)}">
      ${!own ? `<strong class="wa-sender">${escape(message.sender_display_name || message.sender_username || "User")}</strong>` : ""}
      ${media}${message.content && !message.media_url ? `<p>${escape(message.content)}</p>` : ""}
      ${message.media_url ? `<p class="wa-file-caption">${escape(message.content || "")}</p>` : ""}
      <footer><time datetime="${escape(message.created_at)}">${escape(localTime(message.created_at))}</time>${read ? '<span class="wa-read" title="Read">✓✓</span>' : ""}</footer>
      <div class="wa-reactions">${reactions.map((reaction) => `<button type="button" class="wa-reaction ${reaction.mine ? "mine" : ""}" data-react="${escape(message.id)}" data-emoji="${escape(reaction.emoji)}">${escape(reaction.emoji)} <small>${reaction.count}</small></button>`).join("")}<button type="button" class="wa-add-reaction" data-reaction-picker="${escape(message.id)}" aria-label="Add reaction">＋</button></div>
    </article>`;
  }

  async function refreshMessages() {
    if (!currentConversationId || refreshInFlight) return;
    const list = document.getElementById("waMessageList");
    if (!list) return;
    refreshInFlight = true;
    const wasNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
    try {
      const [messageData, readData] = await Promise.all([
        apiRequest(`/api/chats/${encodeURIComponent(currentConversationId)}/messages`),
        apiRequest(chatApi(currentConversationId, "/read"))
      ]);
      if (!list.isConnected) return;
      const messages = Array.isArray(messageData.messages) ? messageData.messages : [];
      const ids = messages.map((message) => message.id);
      const changed = ids.length !== knownMessageIds.size || ids.some((id) => !knownMessageIds.has(id));
      let reactions = { reactions: [] };
      if (ids.length) reactions = await apiRequest(`${chatApi(currentConversationId, "/reactions")}?messages=${encodeURIComponent(ids.join(","))}`);
      if (!list.isConnected) return;

      // Avoid replacing the DOM when nothing changed: this keeps selection, scroll and assistive focus stable.
      if (changed || !knownMessageIds.size || list.dataset.renderedConversation !== String(currentConversationId)) {
        list.innerHTML = messages.length
          ? messages.map((message) => renderMessage(message, readData.receipt, reactions.reactions || [])).join("")
          : '<div class="wa-empty-thread">Start the conversation with a friendly hello ✨</div>';
        list.dataset.renderedConversation = String(currentConversationId);
        knownMessageIds = new Set(ids);
        bindReactionButtons(list);
        if (wasNearBottom || !list.dataset.userScrolled) list.scrollTop = list.scrollHeight;
      } else {
        // Refresh receipt and reaction indicators only when their small section has changed.
        const fresh = messages.map((message) => renderMessage(message, readData.receipt, reactions.reactions || [])).join("");
        if (list.dataset.reactionHtml !== fresh) {
          const scrollTop = list.scrollTop;
          list.innerHTML = fresh;
          list.scrollTop = scrollTop;
          bindReactionButtons(list);
        }
      }
      list.dataset.reactionHtml = messages.map((message) => renderMessage(message, readData.receipt, reactions.reactions || [])).join("");
      await apiRequest(chatApi(currentConversationId, "/read"), { method: "POST" });
      const active = chats.find((item) => String(item.id) === String(currentConversationId));
      if (active && messages.length) active.last_message = messages[messages.length - 1];
      renderConversationList();
    } catch (error) {
      const status = document.getElementById("waChatStatus");
      if (status) status.textContent = error.message || "Connection interrupted. Retrying…";
    } finally { refreshInFlight = false; }
  }

  function bindReactionButtons(list) {
    list.querySelectorAll("[data-reaction-picker]").forEach((button) => button.addEventListener("click", () => {
      document.querySelector(".wa-reaction-picker")?.remove();
      const picker = document.createElement("div");
      picker.className = "wa-reaction-picker";
      picker.innerHTML = EMOJIS.map((emoji) => `<button type="button" data-pick="${escape(emoji)}" aria-label="React ${escape(emoji)}">${emoji}</button>`).join("");
      button.closest(".wa-message").append(picker);
      picker.querySelectorAll("[data-pick]").forEach((choice) => choice.addEventListener("click", () => sendReaction(button.dataset.reactionPicker, choice.dataset.pick)));
    }));
    list.querySelectorAll("[data-react]").forEach((button) => button.addEventListener("click", () => sendReaction(button.dataset.react, button.dataset.emoji)));
  }

  async function sendReaction(messageId, emoji) {
    try {
      await apiRequest(chatApi(currentConversationId, `/messages/${encodeURIComponent(messageId)}/reactions`), { method: "POST", body: JSON.stringify({ emoji }) });
      await refreshMessages();
    } catch (error) { setChatStatus(error.message); }
  }

  function setChatStatus(text) {
    const status = document.getElementById("waChatStatus");
    if (status) status.textContent = text;
  }

  async function refreshIndicators() {
    if (!currentConversationId) return;
    try {
      const [presence, typing] = await Promise.all([
        apiRequest(chatApi(currentConversationId, "/presence")),
        apiRequest(chatApi(currentConversationId, "/typing"))
      ]);
      const online = document.getElementById("waOnlineStatus");
      if (online) online.innerHTML = presence.peer?.online
        ? '<i class="wa-online-dot"></i> online'
        : `last seen ${presence.peer?.last_seen ? escape(new Date(presence.peer.last_seen).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) : "offline"}`;
      const typingNode = document.getElementById("waTypingStatus");
      if (typingNode) typingNode.textContent = typing.typing ? `${typing.username} is typing…` : "";
      if (Date.now() - lastPresencePing > 10000) {
        lastPresencePing = Date.now();
        await apiRequest(chatApi(currentConversationId, "/presence"), { method: "POST" });
      }
    } catch (_) { /* transient network errors are retried on the next poll */ }
  }

  function bindComposer() {
    const input = document.getElementById("waMessageInput");
    const form = document.getElementById("waSendForm");
    const attach = document.getElementById("waAttachInput");
    if (!input || !form) return;
    input.addEventListener("input", () => {
      if (Date.now() - typingSentAt > 1200) {
        typingSentAt = Date.now();
        apiRequest(chatApi(currentConversationId, "/typing"), { method: "POST", body: JSON.stringify({ typing: true }) }).catch(() => {});
      }
      window.clearTimeout(typingTimer);
      typingTimer = window.setTimeout(() => apiRequest(chatApi(currentConversationId, "/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {}), 2500);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const content = input.value.trim();
      if (!content) return;
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      try {
        await apiRequest(`/api/chats/${encodeURIComponent(currentConversationId)}/messages`, { method: "POST", body: JSON.stringify({ content }) });
        input.value = "";
        window.clearTimeout(typingTimer);
        apiRequest(chatApi(currentConversationId, "/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {});
        setChatStatus("");
        await refreshMessages();
      } catch (error) { setChatStatus(error.message); }
      finally { button.disabled = false; input.focus(); }
    });
    document.getElementById("waAttachButton")?.addEventListener("click", () => attach?.click());
    attach?.addEventListener("change", async () => {
      const file = attach.files?.[0];
      if (!file) return;
      if (file.size > 15 * 1024 * 1024) { setChatStatus("Attachments must be 15 MB or smaller."); attach.value = ""; return; }
      const data = new FormData(); data.append("file", file);
      setChatStatus("Uploading attachment…");
      try {
        const response = await fetch(chatApi(currentConversationId, "/media"), { method: "POST", credentials: "same-origin", body: data });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Could not upload attachment.");
        setChatStatus(""); await refreshMessages();
      } catch (error) { setChatStatus(error.message); }
      finally { attach.value = ""; }
    });
  }

  async function openStableConversation(conversation) {
    stopRefresh();
    currentConversation = conversation;
    currentConversationId = String(conversation.id);
    knownMessageIds = new Set();
    const person = conversation.other_user || {};
    const name = person.display_name || person.username || conversation.title || "Conversation";
    const avatar = (name.trim()[0] || "G").toUpperCase();
    const panel = document.getElementById("waThreadPanel");
    if (!panel) return;
    panel.innerHTML = `<section class="wa-thread"><header class="wa-thread-header"><span class="wa-avatar">${escape(avatar)}</span><div class="wa-thread-name"><strong>${escape(name)}</strong><small id="waOnlineStatus">Checking status…</small></div><span class="wa-typing" id="waTypingStatus" aria-live="polite"></span></header>
      <div class="wa-message-list" id="waMessageList" aria-live="polite" aria-label="Messages"></div><p class="wa-status" id="waChatStatus" role="status" aria-live="polite"></p>
      <form class="wa-composer" id="waSendForm"><button class="wa-attach" id="waAttachButton" type="button" aria-label="Attach an image or file">＋</button><input id="waAttachInput" type="file" accept="image/jpeg,image/png,image/gif,image/webp,.pdf,.txt,.zip,.docx,.xlsx" hidden><textarea id="waMessageInput" rows="1" maxlength="4000" placeholder="Message" aria-label="Message" required></textarea><button class="wa-send" type="submit" aria-label="Send message">➤</button></form></section>`;
    document.querySelectorAll(".wa-chat-row").forEach((row) => row.classList.toggle("selected", row.dataset.chatId === currentConversationId));
    bindComposer();
    await refreshMessages();
    await refreshIndicators();
    refreshTimer = window.setInterval(() => { refreshMessages(); refreshIndicators(); }, 3500);
    document.querySelector(".wa-chat-shell")?.classList.add("has-conversation");
  }

  async function loadChatsStable() {
    stopRefresh();
    currentConversationId = null;
    currentConversation = null;
    const session = await apiRequest("/api/auth/me").catch(() => null);
    if (!session?.user) { showAccountForm("login"); return; }
    currentUser = session.user;
    showScreen("Chats", `<section class="wa-chat-shell"><aside class="wa-sidebar"><header class="wa-sidebar-header"><div><span class="wa-brand-mark">✦</span><strong>Galaxy Chats</strong></div><button id="waNewChatToggle" type="button" aria-label="New conversation">＋</button></header><form id="waNewChatForm" class="wa-new-chat"><input name="username" minlength="3" maxlength="30" placeholder="Start a chat by username" aria-label="Username" required><button type="submit">Start</button></form><label class="wa-search"><span>⌕</span><input id="waSearch" type="search" placeholder="Search conversations" aria-label="Search conversations"></label><nav class="wa-conversation-list" id="waConversationList" aria-label="Your conversations">Loading chats…</nav></aside><main class="wa-thread-panel" id="waThreadPanel"><div class="wa-welcome"><span class="wa-welcome-icon">✦</span><h2>Your conversations</h2><p>Select a chat or start a new one. Your messages stay with you.</p></div></main></section>`);
    const newChatForm = document.getElementById("waNewChatForm");
    newChatForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const username = new FormData(newChatForm).get("username").trim();
      const button = newChatForm.querySelector("button"); button.disabled = true;
      try {
        const result = await apiRequest("/api/chats", { method: "POST", body: JSON.stringify({ username }) });
        await loadConversationData();
        await openStableConversation(result.conversation);
      } catch (error) { showMessage(error.message); }
      finally { button.disabled = false; }
    });
    document.getElementById("waNewChatToggle").addEventListener("click", () => document.querySelector("#waNewChatForm input")?.focus());
    document.getElementById("waSearch").addEventListener("input", (event) => {
      const query = event.target.value.trim().toLowerCase();
      document.querySelectorAll(".wa-chat-row").forEach((row) => { row.hidden = !row.textContent.toLowerCase().includes(query); });
    });
    await loadConversationData();
  }

  async function loadConversationData() {
    const list = document.getElementById("waConversationList");
    if (!list) return;
    try {
      const result = await apiRequest("/api/chats");
      chats = Array.isArray(result.conversations) ? result.conversations : [];
      renderConversationList();
    } catch (error) { list.textContent = error.message || "Could not load chats."; }
  }

  window.loadChats = loadChatsStable;
  window.openConversation = openStableConversation;
})();
