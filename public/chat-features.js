/* Galaxy messenger enhancements: receipts, active presence, typing, reactions and private attachments. */
(function () {
  const emojiSet = ["❤️", "😂", "👍", "😮", "😢", "🔥"];
  let activeConversation = null;
  let polling = null;
  let typingTimer = null;
  let lastMessageIds = "";
  let refreshing = false;

  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const endpoint = (suffix) => `/api/chat-features/${encodeURIComponent(activeConversation)}${suffix}`;
  const formatTime = (value) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  async function renderMessages() {
    if (!activeConversation || refreshing) return;
    const list = document.getElementById("messageList");
    if (!list) return;
    refreshing = true;
    try {
      const [data, receipt] = await Promise.all([
        apiRequest(`/api/chats/${encodeURIComponent(activeConversation)}/messages`),
        apiRequest(endpoint("/read"))
      ]);
      if (!list.isConnected) return;
      const messages = Array.isArray(data.messages) ? data.messages : [];
      lastMessageIds = messages.map((message) => message.id).join(",");
      const reactions = lastMessageIds ? await apiRequest(`${endpoint("/reactions")}?messages=${encodeURIComponent(lastMessageIds)}`) : { reactions: [] };
      const grouped = new Map();
      for (const reaction of reactions.reactions || []) {
        if (!grouped.has(reaction.message_id)) grouped.set(reaction.message_id, []);
        grouped.get(reaction.message_id).push(reaction);
      }
      if (!messages.length) {
        list.innerHTML = '<div class="chat-empty-state">Say hello and start the conversation ✨</div>';
      } else {
        list.innerHTML = messages.map((message) => {
          const own = message.is_own === true || (currentUser && String(message.sender_id) === String(currentUser.id));
          const attached = message.media_url ? (message.message_type === "image"
            ? `<a class="chat-attachment-image" href="${escape(message.media_url)}" target="_blank" rel="noopener"><img src="${escape(message.media_url)}" alt="${escape(message.content || "Shared image")}" loading="lazy"></a>`
            : message.message_type === "audio"
              ? `<div class="wa-audio-wrap"><audio src="${escape(message.media_url)}" controls preload="metadata"></audio></div>`
              : message.message_type === "video"
                ? `<div class="chat-attachment-video"><video src="${escape(message.media_url)}" controls playsinline preload="metadata"></video></div>`
                : `<a class="chat-attachment-file" href="${escape(message.media_url)}" target="_blank" rel="noopener">📎 ${escape(message.content || "Download file")}</a>`) : "";
          const pills = (grouped.get(message.id) || []).map((r) => `<button class="chat-reaction ${r.mine ? "mine" : ""}" data-react="${escape(message.id)}" data-emoji="${escape(r.emoji)}" type="button" aria-label="React ${escape(r.emoji)}; ${r.count} reactions">${escape(r.emoji)} <small>${r.count}</small></button>`).join("");
          return `<article class="chat-message ${own ? "own" : ""}" data-message-id="${escape(message.id)}"><strong>${own ? "You" : escape(message.sender_display_name || message.sender_username || "User")}</strong>${attached}<p>${escape(message.content || "")}</p><footer class="chat-message-meta"><time datetime="${escape(message.created_at)}">${formatTime(message.created_at)}</time>${own && receipt.receipt?.read_at && new Date(receipt.receipt.read_at) >= new Date(message.created_at) ? '<span class="chat-read-receipt" title="Read">✓✓</span>' : ""}</footer><div class="chat-reactions">${pills}<button class="chat-add-reaction" type="button" data-open-reactions="${escape(message.id)}" aria-label="Add reaction">＋</button></div></article>`;
        }).join("");
        list.scrollTop = list.scrollHeight;
        list.querySelectorAll("[data-open-reactions]").forEach((button) => {
          button.addEventListener("click", () => showReactionPicker(button.dataset.openReactions, button));
        });
        list.querySelectorAll("[data-react]").forEach((button) => button.addEventListener("click", () => react(button.dataset.react, button.dataset.emoji)));
      }
      await apiRequest(endpoint("/read"), { method: "POST" });
    } catch (error) { if (list.isConnected) console.warn("Chat refresh failed:", error.message); }
    finally { refreshing = false; }
  }

  async function react(messageId, emoji) {
    try { await apiRequest(`${endpoint(`/messages/${encodeURIComponent(messageId)}/reactions`)}`, { method: "POST", body: JSON.stringify({ emoji }) }); await renderMessages(); }
    catch (error) { window.alert(error.message); }
  }
  function showReactionPicker(messageId, anchor) {
    document.querySelector(".chat-reaction-picker")?.remove();
    const picker = document.createElement("div");
    picker.className = "chat-reaction-picker";
    picker.setAttribute("role", "group"); picker.setAttribute("aria-label", "Choose a reaction");
    picker.innerHTML = emojiSet.map((emoji) => `<button type="button" data-emoji-choice="${escape(emoji)}" aria-label="React ${escape(emoji)}">${emoji}</button>`).join("");
    anchor.closest(".chat-message").append(picker);
    picker.querySelectorAll("[data-emoji-choice]").forEach((button) => button.addEventListener("click", async () => { picker.remove(); await react(messageId, button.dataset.emojiChoice); }));
  }

  async function refreshIndicators() {
    if (!activeConversation) return;
    try {
      const [presence, typing] = await Promise.all([apiRequest(endpoint("/presence")), apiRequest(endpoint("/typing"))]);
      const status = document.getElementById("chatPresenceStatus");
      if (status) status.innerHTML = presence.peer?.online ? '<i class="chat-online-dot"></i> online' : `last seen ${presence.peer?.last_seen ? escape(new Date(presence.peer.last_seen).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) : "offline"}`;
      const typingNode = document.getElementById("chatTypingStatus");
      if (typingNode) typingNode.textContent = typing.typing ? `${typing.username} is typing…` : "";
      await apiRequest(endpoint("/presence"), { method: "POST" });
    } catch (_) { }
  }

  async function uploadFile(file) {
    const form = document.getElementById("sendMessageForm");
    const status = document.getElementById("chatFeatureStatus");
    const body = new FormData(); body.append("file", file);
    status.textContent = "Sharing attachment…";
    try {
      const response = await fetch(endpoint("/media"), { method: "POST", credentials: "same-origin", body });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not share file.");
      status.textContent = "";
      await renderMessages();
    } catch (error) { status.textContent = error.message; }
    finally { form?.querySelector("[type=submit]")?.removeAttribute("disabled"); }
  }

  let aiRequestSequence = 0;
  function mountConversationAI(form) {
    let trigger = form.querySelector("#chatAiTrigger");
    if (!trigger) {
      let tools = form.querySelector(".chat-feature-tools");
      if (!tools) {
        tools = document.createElement("div");
        tools.className = "chat-feature-tools";
        form.prepend(tools);
      }
      trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "chat-ai-trigger";
      trigger.id = "chatAiTrigger";
      trigger.setAttribute("aria-label", "Open Galaxy AI assistant");
      trigger.innerHTML = '✦ <span>Galaxy AI</span>';
      tools.append(trigger);
    }

    let panel = form.nextElementSibling?.id === "galaxyAiPanel"
      ? form.nextElementSibling
      : null;
    if (!panel) {
      panel = document.createElement("section");
      panel.className = "galaxy-ai-panel";
      panel.id = "galaxyAiPanel";
      panel.hidden = true;
      panel.setAttribute("aria-label", "Galaxy AI assistant");
      panel.innerHTML = '<header><div><strong>✦ Galaxy AI</strong><small>Your private AI assistant</small></div><button type="button" id="galaxyAiClose" aria-label="Close Galaxy AI">×</button></header><p class="galaxy-ai-privacy">Only the prompt you send is shared with the AI provider. Your chat messages are not automatically shared.</p><div class="galaxy-ai-transcript" id="galaxyAiTranscript" aria-live="polite"><p class="galaxy-ai-welcome">Hello! I can answer questions, explain things, or help you write a message.</p></div><form id="galaxyAiForm"><textarea id="galaxyAiPrompt" maxlength="4000" rows="2" placeholder="Ask Galaxy AI…" required></textarea><button type="submit" id="galaxyAiSend">Ask</button></form><p class="galaxy-ai-status" id="galaxyAiStatus" role="status"></p>';
      form.insertAdjacentElement("afterend", panel);
    }

    const setConversation = (conversationId) => {
      const id = String(conversationId || "");
      if (panel.dataset.conversationId === id) return;
      panel.dataset.conversationId = id;
      panel.dataset.requestId = "";
      panel.querySelector("#galaxyAiTranscript").innerHTML = '<p class="galaxy-ai-welcome">Hello! I can answer questions, explain things, or help you write a message.</p>';
      panel.querySelector("#galaxyAiStatus").textContent = "";
      panel.querySelector("#galaxyAiPrompt").value = "";
      panel.querySelector("#galaxyAiSend").disabled = false;
    };
    setConversation(activeConversation);

    if (trigger.dataset.aiBound !== "true") {
      trigger.dataset.aiBound = "true";
      trigger.addEventListener("click", () => {
        setConversation(activeConversation);
        panel.hidden = !panel.hidden;
        if (!panel.hidden) panel.querySelector("#galaxyAiPrompt").focus();
      });
    }
    const close = panel.querySelector("#galaxyAiClose");
    if (close.dataset.aiBound !== "true") {
      close.dataset.aiBound = "true";
      close.addEventListener("click", () => { panel.hidden = true; });
    }
    const aiForm = panel.querySelector("#galaxyAiForm");
    if (aiForm.dataset.aiBound !== "true") {
      aiForm.dataset.aiBound = "true";
      aiForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const prompt = panel.querySelector("#galaxyAiPrompt").value.trim();
        if (!prompt) return;
        const conversationId = panel.dataset.conversationId;
        if (!conversationId) {
          panel.querySelector("#galaxyAiStatus").textContent = "Open a chat before asking Galaxy AI.";
          return;
        }
        const transcript = panel.querySelector("#galaxyAiTranscript");
        const status = panel.querySelector("#galaxyAiStatus");
        const send = panel.querySelector("#galaxyAiSend");
        const requestId = String(++aiRequestSequence);
        panel.dataset.requestId = requestId;
        const question = document.createElement("p");
        question.className = "galaxy-ai-question";
        question.textContent = prompt;
        transcript.append(question);
        panel.querySelector("#galaxyAiPrompt").value = "";
        send.disabled = true;
        status.textContent = "Galaxy AI is thinking…";
        try {
          const answer = await apiRequest(`/api/ai/chat/${encodeURIComponent(conversationId)}`, {
            method: "POST",
            body: JSON.stringify({ prompt })
          });
          if (panel.dataset.conversationId !== conversationId || panel.dataset.requestId !== requestId) return;
          const reply = document.createElement("p");
          reply.className = "galaxy-ai-answer";
          reply.textContent = answer.reply || "I couldn't generate a reply. Please try again.";
          transcript.append(reply);
          status.textContent = "";
        } catch (error) {
          if (panel.dataset.conversationId === conversationId && panel.dataset.requestId === requestId) {
            status.textContent = error.message || "Galaxy AI is temporarily unavailable.";
          }
        } finally {
          if (panel.dataset.conversationId === conversationId && panel.dataset.requestId === requestId) {
            send.disabled = false;
            transcript.scrollTop = transcript.scrollHeight;
          }
        }
      });
    }
  }

  function enhanceConversation() {
    const list = document.getElementById("messageList");
    const form = document.getElementById("sendMessageForm");
    if (!list || !form || !activeConversation) return;
    if (form.dataset.galaxyEnhanced === "true") {
      mountConversationAI(form);
      return;
    }
    form.dataset.galaxyEnhanced = "true";
    const header = document.createElement("div");
    header.className = "chat-status-bar";
    header.innerHTML = '<span id="chatPresenceStatus">Checking status…</span><span id="chatTypingStatus" aria-live="polite"></span>';
    list.before(header);
    form.insertAdjacentHTML("afterbegin", '<div class="chat-feature-tools"><button type="button" class="chat-attach-button" id="chatAttachButton" aria-label="Attach image or file">＋</button><button type="button" class="chat-ai-trigger" id="chatAiTrigger" aria-label="Open Galaxy AI assistant">✦ <span>Galaxy AI</span></button><input id="chatAttachmentInput" type="file" accept="image/*,.pdf,.txt,.zip,.docx,.xlsx" hidden><span>Messages are private to conversation members</span></div>');
    mountConversationAI(form);
    form.insertAdjacentHTML("beforeend", '<p id="chatFeatureStatus" class="status-message" role="status" aria-live="polite"></p>');
    document.getElementById("chatAttachButton").addEventListener("click", () => document.getElementById("chatAttachmentInput").click());
    document.getElementById("chatAttachmentInput").addEventListener("change", (event) => { const file = event.target.files?.[0]; if (file) uploadFile(file); event.target.value = ""; });

    const input = document.getElementById("messageContent");
    let lastTypingSent = 0;
    input?.addEventListener("input", () => {
      const now = Date.now();
      if (now - lastTypingSent > 1500) {
        lastTypingSent = now;
        apiRequest(endpoint("/typing"), { method: "POST", body: JSON.stringify({ typing: true }) }).catch(() => {});
      }
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => apiRequest(endpoint("/typing"), { method: "POST", body: JSON.stringify({ typing: false }) }).catch(() => {}), 2500);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); event.stopImmediatePropagation();
      const text = input?.value.trim();
      if (!text) return;
      const submit = form.querySelector("[type=submit]"); submit.disabled = true;
      try {
        await apiRequest(
  `/api/chats/${encodeURIComponent(activeConversation)}/messages`,
  {
    method: "POST",
    body: JSON.stringify({
      content: text,
      clientMessageId: crypto.randomUUID()
    })
  }
);
        input.value = "";
        await apiRequest(endpoint("/typing"), { method: "POST", body: JSON.stringify({ typing: false }) });
        await renderMessages();
      } catch (error) { document.getElementById("chatFeatureStatus").textContent = error.message; }
      finally { submit.disabled = false; }
    }, true);
    renderMessages(); refreshIndicators();
    clearInterval(polling);
    polling = setInterval(() => { renderMessages(); refreshIndicators(); }, 3500);
  }

  const originalFetch = window.fetch.bind(window);
  window.fetch = function (resource, options) {
    const url = typeof resource === "string" ? resource : resource?.url || "";
    const match = url.match(/\/api\/chats\/([0-9a-f-]+)\/messages(?:\?|$)/i);
    if (match) {
      activeConversation = match[1];
      setTimeout(enhanceConversation, 0);
    }
    return originalFetch(resource, options);
  };

  const observer = new MutationObserver(() => {
    if (document.getElementById("messageList") && activeConversation) setTimeout(enhanceConversation, 0);
    if (!document.getElementById("messageList")) { clearInterval(polling); polling = null; activeConversation = null; }
  });
  observer.observe(document.querySelector(".welcome"), { childList: true, subtree: true });
})();
