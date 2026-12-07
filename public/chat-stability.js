/* Galaxy Chats: stable split-pane messenger with incremental refresh. */
(function () {
  const EMOJIS = ["❤️", "😂", "👍", "😮", "😢", "🔥"];
  let conversationId = null;
  let refreshTimer = null;
  let refreshInFlight = false;
  let typingTimer = null;
  let typingSentAt = 0;
  let lastPresencePing = 0;
  let knownIds = new Set();
  let chats = [];

  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const featureUrl = (suffix) => `/api/chat-features/${encodeURIComponent(conversationId)}${suffix}`;
  const time = (value) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  function stopRefresh() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = null;
    clearTimeout(typingTimer);
  }

  function setStatus(text) {
    const status = document.getElementById("waChatStatus");
    if (status) status.textContent = text;
  }

  function rowMarkup(conversation) {
    const person = conversation.other_user || {};
    const title = person.display_name || person.username || conversation.title || "Conversation";
    const preview = conversation.last_message?.content || "Tap to open chat";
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
    list.innerHTML = chats.map(rowMarkup).join("");
    list.querySelectorAll("[data-chat-id]").forEach((button) => button.addEventListener("click", () => {
      const selected = chats.find((item) => String(item.id) === button.dataset.chatId);
      if (selected) openStableConversation(selected);
    }));
  }

  function messageMarkup(message, peerRead, reactionRows) {
    const own = message.is_own === true || (currentUser && String(message.sender_id) === String(currentUser.id));
    const media = message.media_url ? (message.message_type === "image"
      ? `<a class="wa-image-link" href="${escape(message.media_url)}" target="_blank" rel="noopener"><img src="${escape(message.media_url)}" alt="Shared image" loading="lazy"></a>`
      : `<a class="wa-file-link" href="${escape(message.media_url)}" target="_blank" rel="noopener">📎 ${escape(message.content || "Download attachment")}</a>`) : "";
    const reactions = reactionRows.filter((item) => String(item.message_id) === String(message.id));
    const read = own && peerRead?.read_at && new Date(peerRead.read_at) >= new Date(message.created_at);
    return `<article class="wa-message ${own ? "own" : "received"}" data-message-id="${escape(message.id)}">
      ${!own ? `<strong class="wa-sender">${escape(message.sender_display_name || message.sender_username || "User")}</strong>` : ""}${media}
      ${message.content && !message.media_url ? `<p>${escape(message.content)}</p>` : ""}
      ${message.media_url ? `<p class="wa-file-caption">${escape(message.content || "")}</p>` : ""}
      <footer><time datetime="${escape(message.created_at)}">${escape(time(message.created_at))}</time>${read ? '<span class="wa-read" title="Read">✓✓</span>' : ""}</footer>
      <div class="wa-reactions">${reactions.map((item) => `<button type="button" class="wa-reaction ${item.mine ? "mine" : ""}" data-react="${escape(message.id)}" data-emoji="${escape(item.emoji)}">${escape(item.emoji)} <small>${item.count}</small></button>`).join("")}<button type="button" class="wa-add-reaction" data-reaction-picker="${escape(message.id)}" aria-label="Add reaction">＋</button></div>
    </article>`;
  }

  function bindReactions(list) {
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
      await apiRequest(featureUrl(`/messages/${encodeURIComponent(messageId)}/reactions`), { method: "POST", body: JSON.stringify({ emoji }) });
      await refreshMessages();
    } catch (error) { setStatus(error.message); }
  }

  async function refreshMessages() {
    if (!conversationId || refreshInFlight) return;
    const list = document.getElementById("waMessageList");
    if (!list) return;
    refreshInFlight = true;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
    try {
      const [data, readData] = await Promise.all([
        apiRequest(`/api/chats/${encodeURIComponent(conversationId)}/messages`),
        apiRequest(featureUrl("/read"))
      ]);
      if (!list.isConnected) return;
      const messages = Array.isArray(data.messages) ? data.messages : [];
      const ids = messages.map((item) => item.id);
      const changed = ids.length !== knownIds.size || ids.some((id) => !knownIds.has(id));
      let reactionData = { reactions: [] };
      if (ids.length) reactionData = await apiRequest(`${featureUrl("/reactions")}?messages=${encodeURIComponent(ids.join(","))}`);
      if (!list.isConnected) return;

      const rendered = messages.length
        ? messages.map((message) => messageMarkup(message, readData.receipt, reactionData.reactions || [])).join("")
        : '<div class="wa-empty-thread">Start the conversation with a friendly hello ✨</div>';

      if (changed || list.dataset.renderedConversation !== String(conversationId) || list.innerHTML === "") {
        list.innerHTML = rendered;
        list.dataset.renderedConversation = String(conversationId);
        knownIds = new Set(ids);
        bindReactions(list);
        if (nearBottom || !list.dataset.userScrolled) list.scrollTop = list.scrollHeight;
      } else if (list.dataset.renderedHtml !== rendered) {
        const oldTop = list.scrollTop;
        list.innerHTML = rendered;
        list.scrollTop = oldTop;
        bindReactions(list);
      }
      list.dataset.renderedHtml = rendered;

      await apiRequest(featureUrl("/read"), { method: "POST" });
      if (messages.length) {
        const chat = chats.find((item) => String(item.id) === String(conversationId));
        if (chat) chat.last_message = messages[messages.length - 1];
        renderChatList();
      }
      setStatus("");
    } catch (error) {
      setStatus(error.message || "Connection interrupted. Retrying…");
    } finally { refreshInFlight = false; }
  }

  async function refreshIndicators() {
    if (!conversationId) return;
    try {
      const [presence, typing] = await Promise.all([apiRequest(featureUrl("/presence")), apiRequest(featureUrl("/typing"))]);
      const status = document.getElementById("waOnlineStatus");
      if (status) status.innerHTML = presence.peer?.online
        ? '<i class="wa-online-dot"></i> online'
        : `last seen ${presence.peer?.last_seen ? escape(new Date(presence.peer.last_seen).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) : "offline"}`;
      const typingStatus = document.getElementById("waTypingStatus");
      if (typingStatus) typingStatus.textContent = typing.typing ? `${typing.username} is typing…` : "";
      if (Date.now() - lastPresencePing > 10000) {
        lastPresencePing = Date.now();
        await apiRequest(featureUrl("/presence"), { method: "POST" });
      }
    } catch (_) { }
  }

  function bindComposer() {
    const input = document.getElementById("waMessageInput");
    const form = document.getElementById("waSendForm");
    const attachment = document.getElementById("waAttachInput");
    if (!input || !form) return;

    input.addEventListener("scroll", () => { input.style.height = "44px"; input.style.height = `${Math.min(input.scrollHeight, 120)}px`; });
    input.addEventListener("input", () => {
      if (Date.now() - typingSentAt > 1200) {
        typingSentAt = Date.now();
        apiRequest(featureUrl("/typing"), { method: "POST", body: JSON.stringify({ typing: true }) }).catch(() => {});
      }
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => apiRequest(featureUrl("/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {}), 2500);
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const content = input.value.trim();
      if (!content) return;
      const submit = form.querySelector("[type=submit]");
      submit.disabled = true;
      try {
        await apiRequest(`/api/chats/${encodeURIComponent(conversationId)}/messages`, { method: "POST", body: JSON.stringify({ content }) });
        input.value = "";
        input.style.height = "44px";
        clearTimeout(typingTimer);
        apiRequest(featureUrl("/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {});
        await refreshMessages();
      } catch (error) { setStatus(error.message); }
      finally { submit.disabled = false; input.focus(); }
    });

    document.getElementById("waAttachButton")?.addEventListener("click", () => attachment?.click());
    attachment?.addEventListener("change", async () => {
      const file = attachment.files?.[0];
      if (!file) return;
      if (file.size > 15 * 1024 * 1024) { setStatus("Attachments must be 15 MB or smaller."); attachment.value = ""; return; }
      const data = new FormData(); data.append("file", file);
      setStatus("Uploading attachment…");
      try {
        const response = await fetch(featureUrl("/media"), { method: "POST", credentials: "same-origin", body: data });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Could not upload attachment.");
        await refreshMessages();
      } catch (error) { setStatus(error.message); }
      finally { attachment.value = ""; }
    });

    document.getElementById("waMessageList")?.addEventListener("scroll", (event) => {
      const list = event.currentTarget;
      list.dataset.userScrolled = String(list.scrollHeight - list.scrollTop - list.clientHeight > 100);
    });
  }

  async function openStableConversation(conversation) {
    stopRefresh();
    conversationId = String(conversation.id);
    knownIds = new Set();
    const person = conversation.other_user || {};
    const name = person.display_name || person.username || conversation.title || "Conversation";
    const panel = document.getElementById("waThreadPanel");
    if (!panel) return;
    panel.innerHTML = `<section class="wa-thread"><header class="wa-thread-header"><span class="wa-avatar">${escape((name.trim()[0] || "G").toUpperCase())}</span><div class="wa-thread-name"><strong>${escape(name)}</strong><small id="waOnlineStatus">Checking status…</small></div><span class="wa-typing" id="waTypingStatus" aria-live="polite"></span></header><div class="wa-message-list" id="waMessageList" aria-live="polite"></div><p class="wa-status" id="waChatStatus" role="status"></p><form class="wa-composer" id="waSendForm"><button class="wa-attach" id="waAttachButton" type="button" aria-label="Attach image or file">＋</button><input id="waAttachInput" type="file" accept="image/*,.pdf,.txt,.zip,.docx,.xlsx" hidden><textarea id="waMessageInput" rows="1" maxlength="4000" placeholder="Message" aria-label="Message" required></textarea><button class="wa-send" type="submit" aria-label="Send message">➤</button></form></section>`;
    renderChatList();
    bindComposer();
    await refreshMessages();
    await refreshIndicators();
    refreshTimer = setInterval(() => { refreshMessages(); refreshIndicators(); }, 3500);
    document.querySelector(".wa-chat-shell")?.classList.add("has-conversation");
  }

  async function loadChatsStable() {
    stopRefresh();
    conversationId = null;
    const session = await apiRequest("/api/auth/me").catch(() => null);
    if (!session?.user) { showAccountForm("login"); return; }
    currentUser = session.user;
    showScreen("Chats", `<section class="wa-chat-shell"><aside class="wa-sidebar"><header class="wa-sidebar-header"><div><span class="wa-brand-mark">✦</span><strong>Galaxy Chats</strong></div><button id="waNewChatToggle" type="button" aria-label="New conversation">＋</button></header><form id="waNewChatForm" class="wa-new-chat"><input name="username" minlength="3" maxlength="30" placeholder="Start a chat by username" aria-label="Username" required><button type="submit">Start</button></form><label class="wa-search"><span>⌕</span><input id="waSearch" type="search" placeholder="Search conversations" aria-label="Search conversations"></label><nav class="wa-conversation-list" id="waConversationList" aria-label="Your conversations">Loading chats…</nav></aside><main class="wa-thread-panel" id="waThreadPanel"><div class="wa-welcome"><span class="wa-welcome-icon">✦</span><h2>Your conversations</h2><p>Select a chat or start a new one.</p></div></main></section>`);

    const form = document.getElementById("waNewChatForm");
    form.addEventListener("submit", async (event) => {
      event.preventEvent?.();
      event.preventDefault();
      const username = new FormData(form).get("username").trim();
      const button = form.querySelector("button");
      button.disabled = true;
      try {
        const result = await apiRequest("/api/chats", { method: "POST", body: JSON.stringify({ username }) });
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
    await loadConversationData();
  }

  async function loadConversationData() {
    const list = document.getElementById("waConversationList");
    if (!list) return;
    try {
      const result = await apiRequest("/api/chats");
      chats = Array.isArray(result.conversations) ? result.conversations : [];
      renderChatList();
    } catch (error) { list.textContent = error.message || "Could not load chats."; }
  }

  window.loadChats = loadChatsStable;
  window.openConversation = openStableConversation;
})();
