/* =====================================================================
   Galaxy AI — ChatGPT-style Client Controller
   Features:
   - Collapsible Recent Chats sidebar (grouped by Pinned / Today / Yesterday / etc.)
   - Live search across titles and message contents
   - New chat, Pin/Unpin, inline Rename, Delete, Clear all (two-click confirm)
   - Per-user localStorage persistence
   - Rich XSS-safe Markdown (fenced code blocks with Copy, tables, lists, links)
   - SSE streaming with Stop generating (AbortController), Copy, Edit, Regenerate, Retry
   - Multi-turn history passed to /api/ai/chat/:id/stream
   - Auto-growing composer, starter prompts, scroll-to-bottom button, shortcuts
   ===================================================================== */
(() => {
  "use strict";

  const STORAGE_PREFIX = "galaxy_ai_threads_v1:";
  const SIDEBAR_PREF_KEY = "galaxy_ai_sidebar_collapsed_v1";
  const MAX_THREADS = 50;
  const MAX_MESSAGES_PER_THREAD = 100;
  const MAX_PROMPT_LENGTH = 4000;
  const MAX_HISTORY_SENT = 12;

  const STARTER_PROMPTS = [
    { title: "Write a friendly reply", subtitle: "Help me respond warmly without overthinking", prompt: "Help me write a short, friendly reply to a message asking to catch up this weekend." },
    { title: "Brainstorm video ideas", subtitle: "Short, engaging clips for Galaxy", prompt: "Give me 5 creative short-video ideas I can film with just my phone today." },
    { title: "Explain something simply", subtitle: "Break a complex topic down clearly", prompt: "Explain how end-to-end encryption works in simple, everyday language." },
    { title: "Plan my day", subtitle: "Turn a messy list into a clear schedule", prompt: "Help me organize a busy day into focused priorities with short breaks." }
  ];

  // Crisp inline SVG icons (Lucide-style, 1.8px stroke)
  const ICONS = {
    sidebar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/></svg>',
    newChat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    regen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>'
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function makeId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "gai-" + Date.now() + "-" + Math.random().toString(16).slice(2, 10);
  }

  function makeTitle(text) {
    const cleaned = String(text || "").replace(/\s+/g, " ").trim();
    if (!cleaned) return "New chat";
    return cleaned.length > 48 ? cleaned.slice(0, 48).trimEnd() + "…" : cleaned;
  }

  function safeHref(url) {
    const trimmed = String(url || "").trim();
    return /^https?:\/\/[^\s<>]+$/i.test(trimmed) ? trimmed : "";
  }

  // XSS-safe Markdown renderer supporting fenced code blocks, inline code,
  // headings, lists, blockquotes, horizontal rules, tables, links, bold/italic/strike.
  function renderMarkdown(source) {
    const raw = String(source || "").replace(/\r\n/g, "\n");
    const codeBlocks = [];

    // Pull fenced code blocks out before HTML escaping/inline parsing.
    const withTokens = raw.replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      const safeLang = escapeHtml((lang || "text").toLowerCase());
      const safeCode = escapeHtml(code.replace(/\n$/, ""));
      codeBlocks.push(
        `<div class="gai-code-block"><div class="gai-code-head"><span>${safeLang}</span>` +
        `<button type="button" class="gai-code-copy" data-copy-code="${idx}">${ICONS.copy}<span>Copy code</span></button></div>` +
        `<pre><code>${safeCode}</code></pre></div>`
      );
      return `\n\n\u0000CODEBLOCK_${idx}\u0000\n\n`;
    });

    // Also handle an unclosed streaming code fence gracefully.
    const finalSource = withTokens.replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*)$/, (_, lang, code) => {
      const idx = codeBlocks.length;
      const safeLang = escapeHtml((lang || "text").toLowerCase());
      const safeCode = escapeHtml(code);
      codeBlocks.push(
        `<div class="gai-code-block"><div class="gai-code-head"><span>${safeLang}</span>` +
        `<button type="button" class="gai-code-copy" data-copy-code="${idx}">${ICONS.copy}<span>Copy code</span></button></div>` +
        `<pre><code>${safeCode}</code></pre></div>`
      );
      return `\n\n\u0000CODEBLOCK_${idx}\u0000\n\n`;
    });

    function formatInline(text) {
      const inlineCodes = [];
      let s = escapeHtml(text).replace(/`([^`\n]+)`/g, (_, code) => {
        const i = inlineCodes.length;
        inlineCodes.push(`<code>${code}</code>`);
        return `\u0000IC_${i}\u0000`;
      });
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, url) => {
        const cleanUrl = url.replace(/&amp;/g, "&");
        return safeHref(cleanUrl)
          ? `<a href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`
          : m;
      });
      s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/~~(.+?)~~/g, "<del>$1</del>");
      s = s.replace(/(^|[^\*])\*([^\s*](?:[^*]*[^\s*])?)\*/g, "$1<em>$2</em>");
      return s.replace(/\u0000IC_(\d+)\u0000/g, (_, i) => inlineCodes[Number(i)] || "");
    }

    function renderTable(lines) {
      const splitRow = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      if (lines.length < 2) return null;
      const sep = lines[1].trim();
      if (!/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(sep)) return null;
      const headers = splitRow(lines[0]);
      const bodyRows = lines.slice(2).map(splitRow);
      return (
        `<div class="gai-table-wrap"><table><thead><tr>${headers.map((h) => `<th>${formatInline(h)}</th>`).join("")}</tr></thead>` +
        `<tbody>${bodyRows.map((row) => `<tr>${headers.map((_, idx) => `<td>${formatInline(row[idx] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      );
    }

    const blocks = finalSource.split(/\n{2,}/);
    const html = blocks.map((block) => {
      const trimmed = block.trim();
      if (!trimmed) return "";
      const tokenMatch = trimmed.match(/^\u0000CODEBLOCK_(\d+)\u0000$/);
      if (tokenMatch) return codeBlocks[Number(tokenMatch[1])] || "";
      if (/^([-*_]){3,}$/.test(trimmed)) return "<hr>";

      const lines = trimmed.split("\n");
      const tableHtml = renderTable(lines);
      if (tableHtml) return tableHtml;

      const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (heading && lines.length === 1) {
        const level = Math.min(5, heading[1].length + 1);
        return `<h${level}>${formatInline(heading[2])}</h${level}>`;
      }
      if (lines.every((l) => /^\s*>\s?/.test(l))) {
        return `<blockquote>${lines.map((l) => formatInline(l.replace(/^\s*>\s?/, ""))).join("<br>")}</blockquote>`;
      }
      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
        return `<ul>${lines.map((l) => `<li>${formatInline(l.replace(/^\s*[-*]\s+/, ""))}</li>`).join("")}</ul>`;
      }
      if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
        return `<ol>${lines.map((l) => `<li>${formatInline(l.replace(/^\s*\d+[.)]\s+/, ""))}</li>`).join("")}</ol>`;
      }
      return `<p>${lines.map((l) => {
        const subH = l.match(/^(#{1,4})\s+(.+)$/);
        if (subH) {
          const level = Math.min(5, subH[1].length + 1);
          return `</p><h${level}>${formatInline(subH[2])}</h${level}><p>`;
        }
        return formatInline(l);
      }).join("<br>")}</p>`
        .replace(/<p>(?:<br>)*<\/p>/g, "")
        .replace(/<p><br>/g, "<p>")
        .replace(/<br><\/p>/g, "</p>");
    }).join("");

    return html;
  }

  function groupThreads(list) {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayMs = 86400000;
    const groups = [
      { label: "Pinned", items: [] },
      { label: "Today", items: [] },
      { label: "Yesterday", items: [] },
      { label: "Previous 7 days", items: [] },
      { label: "Previous 30 days", items: [] },
      { label: "Older", items: [] }
    ];
    for (const thread of list) {
      if (thread.pinned) { groups[0].items.push(thread); continue; }
      const ts = Number(thread.updatedAt || thread.createdAt || 0);
      if (ts >= startOfToday) groups[1].items.push(thread);
      else if (ts >= startOfToday - dayMs) groups[2].items.push(thread);
      else if (ts >= startOfToday - 7 * dayMs) groups[3].items.push(thread);
      else if (ts >= startOfToday - 30 * dayMs) groups[4].items.push(thread);
      else groups[5].items.push(thread);
    }
    return groups.filter((g) => g.items.length > 0);
  }

  function mount(dock, form, helpers = {}) {
    const getConversationId = () => String(helpers.getConversationId?.() || "");
    const getUser = () => helpers.getUser?.() || (typeof currentUser !== "undefined" ? currentUser : null);
    const withBase = helpers.withBase || ((url) => url);
    const storageKey = () => `${STORAGE_PREFIX}${String(getUser()?.id || "guest")}`;

    let threads = [];
    let activeThreadId = null;
    let searchQuery = "";
    let streaming = false;
    let abortController = null;
    let userScrolledUp = false;
    let clearConfirmTimer = null;
    let menuThreadId = null;
    let toastTimer = null;
    let editingMessageId = null;
    let renamingThreadId = null;
    let loadedStorageKey = "";

    function loadThreads() {
      const key = storageKey();
      if (loadedStorageKey === key) return;
      loadedStorageKey = key;
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "[]");
        threads = Array.isArray(parsed) ? parsed.filter((t) => t && t.id && Array.isArray(t.messages)) : [];
      } catch {
        threads = [];
      }
      threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      activeThreadId = null;
    }

    function saveThreads() {
      const trimmed = threads
        .slice()
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, MAX_THREADS)
        .map((t) => ({ ...t, messages: t.messages.slice(-MAX_MESSAGES_PER_THREAD) }));
      threads = trimmed;
      try {
        localStorage.setItem(storageKey(), JSON.stringify(trimmed));
      } catch {
        // If quota is exceeded, drop oldest unpinned chats silently.
        while (threads.length > 5) {
          const dropIdx = [...threads].reverse().findIndex((t) => !t.pinned);
          if (dropIdx === -1) break;
          threads.splice(threads.length - 1 - dropIdx, 1);
          try {
            localStorage.setItem(storageKey(), JSON.stringify(threads));
            break;
          } catch {}
        }
      }
    }

    function getActiveThread() {
      return threads.find((t) => t.id === activeThreadId) || null;
    }

    function ensureThread(firstPrompt) {
      let thread = getActiveThread();
      if (!thread) {
        thread = {
          id: makeId(),
          title: makeTitle(firstPrompt),
          pinned: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          messages: []
        };
        threads.unshift(thread);
        activeThreadId = thread.id;
      } else if (!thread.messages.length && firstPrompt) {
        thread.title = makeTitle(firstPrompt);
      }
      return thread;
    }

    // Create launcher inside the Galaxy chat composer dock (re-used if already mounted)
    let aiDock = document.getElementById("waGalaxyAi");
    if (!aiDock) {
      aiDock = document.createElement("section");
      aiDock.className = "wa-galaxy-ai";
      aiDock.id = "waGalaxyAi";
      aiDock.setAttribute("aria-label", "Galaxy AI assistant");
      aiDock.innerHTML = `<button type="button" class="wa-ai-launch" id="waAiLaunch" aria-expanded="false" aria-controls="waAiPanel">✦ <span>Galaxy AI</span></button>`;
    }
    // The chat view replaces its composer dock when opening another conversation.
    // Reuse the launcher node (and its existing click handler), but move it into
    // the newly active dock so Galaxy AI remains available in every chat.
    if (aiDock.parentElement !== dock || aiDock.nextElementSibling !== form) {
      dock.insertBefore(aiDock, form);
    }

    // Mount the full-screen ChatGPT-style overlay once on document.body so switching
    // Galaxy peer chats keeps Recent Chats, scroll state, and active thread intact.
    let overlay = document.getElementById("waAiPanel");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.className = "gai-overlay";
      overlay.id = "waAiPanel";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Galaxy AI assistant");
      overlay.hidden = true;
      overlay.innerHTML = `
        <div class="gai-scrim" id="gaiScrim"></div>
        <aside class="gai-sidebar" id="gaiSidebar" aria-label="Recent Galaxy AI chats">
          <div class="gai-sidebar-top">
            <button type="button" class="gai-sidebar-brand" id="gaiBrandNew" title="Start a new chat">
              <span class="gai-spark" aria-hidden="true">✦</span>
              <span>Galaxy AI</span>
            </button>
            <button type="button" class="gai-icon-btn" id="gaiSidebarCollapse" aria-label="Close sidebar" title="Close sidebar">
              ${ICONS.sidebar}
            </button>
          </div>
          <button type="button" class="gai-new-chat-btn" id="gaiNewChatBtn">
            ${ICONS.newChat}
            <span>New chat</span>
            <kbd>Ctrl+⇧+O</kbd>
          </button>
          <div class="gai-search-wrap">
            ${ICONS.search}
            <input type="search" id="gaiSearchInput" class="gai-search-input" placeholder="Search chats…" aria-label="Search recent AI chats">
          </div>
          <nav class="gai-history" id="gaiHistory" aria-label="Chat history"></nav>
          <div class="gai-sidebar-footer">
            <div class="gai-user-row">
              <div class="gai-user-info">
                <div class="gai-user-avatar" id="gaiUserAvatar" aria-hidden="true">G</div>
                <div class="gai-user-meta">
                  <strong id="gaiUserName">Galaxy User</strong>
                  <small>Saved on this device</small>
                </div>
              </div>
              <button type="button" class="gai-clear-btn" id="gaiClearAllBtn" hidden>Clear all</button>
            </div>
          </div>
        </aside>

        <section class="gai-main">
          <header class="gai-header">
            <div class="gai-header-left">
              <button type="button" class="gai-icon-btn" id="gaiSidebarOpen" aria-label="Open recent chats sidebar" title="Recent chats">
                ${ICONS.sidebar}
              </button>
              <button type="button" class="gai-header-title-btn" id="gaiHeaderTitleBtn" title="Rename chat">
                <span class="gai-header-title-text" id="gaiHeaderTitle">Galaxy AI</span>
                <span class="gai-model-tag" id="gaiModelTag">Assistant</span>
              </button>
            </div>
            <div class="gai-header-right">
              <button type="button" class="gai-icon-btn" id="gaiHeaderNewBtn" aria-label="New chat" title="New chat">
                ${ICONS.newChat}
              </button>
              <button type="button" class="gai-icon-btn" id="waAiClose" aria-label="Close Galaxy AI" title="Close">
                ${ICONS.close}
              </button>
            </div>
          </header>

          <div class="gai-scroll" id="gaiScroll">
            <div class="gai-transcript" id="waAiTranscript" aria-live="polite"></div>
          </div>

          <button type="button" class="gai-scroll-down" id="gaiScrollDown" aria-label="Scroll to latest message" hidden>
            ${ICONS.down}
          </button>

          <div class="gai-composer-wrap">
            <form id="waAiForm" class="gai-composer" novalidate>
              <div class="gai-composer-row">
                <textarea id="waAiPrompt" maxlength="${MAX_PROMPT_LENGTH}" rows="1" placeholder="Message Galaxy AI…" aria-label="Message Galaxy AI"></textarea>
                <button type="submit" id="waAiSend" class="gai-send-btn" aria-label="Send message" disabled>${ICONS.send}</button>
              </div>
            </form>
            <p class="gai-composer-foot">
              <span id="waAiStatus" role="status">Galaxy AI can make mistakes. Your Galaxy chat messages aren't automatically shared.</span>
              <span id="gaiCharCount" class="gai-char-count" hidden></span>
            </p>
          </div>
        </section>

        <div class="gai-row-menu" id="gaiRowMenu" role="menu" hidden>
          <button type="button" role="menuitem" data-menu-action="pin">${ICONS.pin}<span data-pin-label>Pin chat</span></button>
          <button type="button" role="menuitem" data-menu-action="rename">${ICONS.edit}<span>Rename</span></button>
          <button type="button" role="menuitem" class="is-danger" data-menu-action="delete">${ICONS.trash}<span>Delete</span></button>
        </div>

        <div class="gai-toast" id="gaiToast" role="status" aria-live="polite" hidden></div>
      `;
      document.body.append(overlay);
    }

    const aiLaunch = aiDock.querySelector("#waAiLaunch");
    const sidebarOpenBtn = overlay.querySelector("#gaiSidebarOpen");
    const sidebarCollapseBtn = overlay.querySelector("#gaiSidebarCollapse");
    const scrim = overlay.querySelector("#gaiScrim");
    const searchInput = overlay.querySelector("#gaiSearchInput");
    const historyEl = overlay.querySelector("#gaiHistory");
    const headerTitle = overlay.querySelector("#gaiHeaderTitle");
    const headerTitleBtn = overlay.querySelector("#gaiHeaderTitleBtn");
    const modelTag = overlay.querySelector("#gaiModelTag");
    const scrollEl = overlay.querySelector("#gaiScroll");
    const transcriptEl = overlay.querySelector("#waAiTranscript");
    const scrollDownBtn = overlay.querySelector("#gaiScrollDown");
    const aiForm = overlay.querySelector("#waAiForm");
    const promptInput = overlay.querySelector("#waAiPrompt");
    const sendBtn = overlay.querySelector("#waAiSend");
    const statusEl = overlay.querySelector("#waAiStatus");
    const charCountEl = overlay.querySelector("#gaiCharCount");
    const rowMenu = overlay.querySelector("#gaiRowMenu");
    const clearAllBtn = overlay.querySelector("#gaiClearAllBtn");
    const userAvatarEl = overlay.querySelector("#gaiUserAvatar");
    const userNameEl = overlay.querySelector("#gaiUserName");
    const toastEl = overlay.querySelector("#gaiToast");

    // Avoid duplicate event bindings when switching peer conversations.
    if (overlay.dataset.bound === "true") {
      if (aiLaunch && aiLaunch.dataset.gaiBound !== "true") {
        aiLaunch.dataset.gaiBound = "true";
        aiLaunch.addEventListener("click", openOverlay);
      }
      return;
    }
    overlay.dataset.bound = "true";
    if (aiLaunch) aiLaunch.dataset.gaiBound = "true";

    const isMobile = () => window.matchMedia("(max-width: 768px)").matches;

    function showToast(message) {
      toastEl.textContent = message;
      toastEl.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2200);
    }

    function syncUserBadge() {
      const user = getUser();
      const name = user?.display_name || user?.username || "Galaxy User";
      userNameEl.textContent = name;
      const photo = /^https:\/\//i.test(String(user?.avatar_url || "")) ? user.avatar_url : "";
      if (photo) {
        userAvatarEl.innerHTML = `<img src="${escapeHtml(photo)}" alt="">`;
      } else {
        userAvatarEl.textContent = (name.trim()[0] || "G").toUpperCase();
      }
    }

    function applySidebarPref() {
      let collapsed = false;
      try { collapsed = localStorage.getItem(SIDEBAR_PREF_KEY) === "1"; } catch {}
      overlay.classList.toggle("is-sidebar-collapsed", collapsed && !isMobile());
      syncHeaderSidebarButton();
    }

    function syncHeaderSidebarButton() {
      const mobile = isMobile();
      const collapsed = overlay.classList.contains("is-sidebar-collapsed");
      sidebarOpenBtn.hidden = !mobile && !collapsed;
    }

    function closeRowMenu() {
      rowMenu.hidden = true;
      menuThreadId = null;
      historyEl.querySelectorAll(".menu-open").forEach((el) => el.classList.remove("menu-open"));
    }

    function openRowMenu(threadId, anchorBtn) {
      const thread = threads.find((t) => t.id === threadId);
      if (!thread) return;
      menuThreadId = threadId;
      historyEl.querySelectorAll(".menu-open").forEach((el) => el.classList.remove("menu-open"));
      anchorBtn.closest(".gai-thread-row")?.classList.add("menu-open");
      rowMenu.querySelector("[data-pin-label]").textContent = thread.pinned ? "Unpin chat" : "Pin chat";
      rowMenu.hidden = false;
      const rect = anchorBtn.getBoundingClientRect();
      const menuW = 166;
      const menuH = 128;
      let left = rect.right - menuW;
      let top = rect.bottom + 4;
      if (left < 8) left = 8;
      if (left + menuW > window.innerWidth - 8) left = window.innerWidth - menuW - 8;
      if (top + menuH > window.innerHeight - 8) top = rect.top - menuH - 4;
      rowMenu.style.left = `${left}px`;
      rowMenu.style.top = `${Math.max(8, top)}px`;
    }

    function updateSendButton() {
      if (streaming) {
        sendBtn.disabled = false;
        sendBtn.type = "button";
        sendBtn.classList.add("is-stop");
        sendBtn.setAttribute("aria-label", "Stop generating");
        sendBtn.innerHTML = ICONS.stop;
      } else {
        const len = promptInput.value.trim().length;
        sendBtn.type = "submit";
        sendBtn.disabled = len === 0;
        sendBtn.classList.remove("is-stop");
        sendBtn.setAttribute("aria-label", "Send message");
        sendBtn.innerHTML = ICONS.send;
      }
      const rawLen = promptInput.value.length;
      if (rawLen >= 3200) {
        charCountEl.hidden = false;
        charCountEl.textContent = `${rawLen.toLocaleString()} / ${MAX_PROMPT_LENGTH.toLocaleString()}`;
      } else {
        charCountEl.hidden = true;
      }
    }

    function autoGrowComposer() {
      promptInput.style.height = "auto";
      promptInput.style.height = `${Math.min(200, Math.max(28, promptInput.scrollHeight))}px`;
      updateSendButton();
    }

    function setDefaultStatus() {
      statusEl.textContent = "Galaxy AI can make mistakes. Your Galaxy chat messages aren't automatically shared.";
    }

    function scrollToBottom(force = false) {
      if (!force && userScrolledUp) return;
      scrollEl.scrollTop = scrollEl.scrollHeight;
      scrollDownBtn.hidden = true;
    }

    function updateScrollDownButton() {
      const dist = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
      userScrolledUp = dist > 110;
      scrollDownBtn.hidden = !userScrolledUp;
    }

    function renderSidebar() {
      clearAllBtn.hidden = threads.length === 0;
      const q = searchQuery.trim().toLowerCase();
      const filtered = q
        ? threads.filter((t) =>
            (t.title || "").toLowerCase().includes(q) ||
            t.messages.some((m) => (m.content || "").toLowerCase().includes(q))
          )
        : threads;

      if (!filtered.length) {
        historyEl.innerHTML = `<p class="gai-history-empty">${q ? "No chats match your search." : "Your recent Galaxy AI chats will appear here."}</p>`;
        return;
      }

      const groups = groupThreads(filtered);
      historyEl.innerHTML = groups.map((group) => `
        <div class="gai-history-group">
          <p class="gai-history-label">${escapeHtml(group.label)}</p>
          ${group.items.map((thread) => {
            const isActive = thread.id === activeThreadId;
            if (renamingThreadId === thread.id) {
              return `<div class="gai-thread-row${isActive ? " active" : ""}" data-thread-id="${escapeHtml(thread.id)}">
                <input type="text" class="gai-thread-rename-input" maxlength="80" value="${escapeHtml(thread.title)}" aria-label="Rename chat">
              </div>`;
            }
            return `<div class="gai-thread-row${isActive ? " active" : ""}" data-thread-id="${escapeHtml(thread.id)}">
              <button type="button" class="gai-thread-btn" data-select-thread="${escapeHtml(thread.id)}"${isActive ? ' aria-current="true"' : ""}>
                ${thread.pinned ? `<span class="gai-pin-icon">${ICONS.pin}</span>` : ""}
                <span class="gai-thread-title">${escapeHtml(thread.title || "New chat")}</span>
              </button>
              <button type="button" class="gai-thread-more" data-more-thread="${escapeHtml(thread.id)}" aria-label="Chat options">${ICONS.more}</button>
            </div>`;
          }).join("")}
        </div>
      `).join("");

      if (renamingThreadId) {
        const input = historyEl.querySelector(".gai-thread-rename-input");
        if (input) {
          input.focus();
          input.select();
          let committed = false;
          const commit = (save) => {
            if (committed) return;
            committed = true;
            const target = threads.find((t) => t.id === renamingThreadId);
            const nextTitle = input.value.trim();
            if (save && target && nextTitle) {
              target.title = nextTitle.slice(0, 80);
              saveThreads();
            }
            renamingThreadId = null;
            renderHeader();
            renderSidebar();
          };
          input.addEventListener("keydown", (event) => {
            if (event.key === "Enter") { event.preventDefault(); commit(true); }
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); commit(false); }
          });
          input.addEventListener("blur", () => commit(true));
        }
      }
    }

    function renderHeader() {
      const thread = getActiveThread();
      headerTitle.textContent = thread ? thread.title : "Galaxy AI";
      modelTag.hidden = Boolean(thread);
    }

    function renderWelcome() {
      transcriptEl.innerHTML = `
        <div class="gai-welcome">
          <div class="gai-welcome-head">
            <span class="gai-welcome-emblem" aria-hidden="true">✦</span>
            <h2>What can I help with?</h2>
            <p>Ask anything, brainstorm ideas, write messages, or pick up a recent chat.</p>
          </div>
          <div class="gai-suggestions">
            ${STARTER_PROMPTS.map((item, idx) => `
              <button type="button" class="gai-suggestion" data-suggestion="${idx}">
                <strong>${escapeHtml(item.title)}</strong>
                <span>${escapeHtml(item.subtitle)}</span>
              </button>
            `).join("")}
          </div>
        </div>`;
    }

    function buildMessageNode(msg, index, totalMessages) {
      const article = document.createElement("article");
      article.dataset.msgId = msg.id;

      if (msg.role === "user") {
        article.className = "gai-msg gai-msg-user";
        if (editingMessageId === msg.id) {
          article.innerHTML = `
            <div class="gai-edit-box">
              <textarea maxlength="${MAX_PROMPT_LENGTH}" aria-label="Edit message">${escapeHtml(msg.content)}</textarea>
              <div class="gai-edit-actions">
                <button type="button" class="gai-btn-secondary" data-edit-cancel>Cancel</button>
                <button type="button" class="gai-btn-solid" data-edit-send>Save &amp; Submit</button>
              </div>
            </div>`;
        } else {
          article.innerHTML = `
            <div class="gai-user-bubble">${escapeHtml(msg.content)}</div>
            <div class="gai-msg-actions">
              <button type="button" class="gai-action-btn" data-copy-msg="${escapeHtml(msg.id)}" aria-label="Copy prompt" title="Copy">${ICONS.copy}</button>
              ${!streaming ? `<button type="button" class="gai-action-btn" data-edit-msg="${escapeHtml(msg.id)}" aria-label="Edit prompt" title="Edit">${ICONS.edit}</button>` : ""}
            </div>`;
        }
        return article;
      }

      article.className = "gai-msg gai-msg-assistant";
      const isLastAssistant = index === totalMessages - 1;
      const bodyHtml = msg.error
        ? `<div class="gai-error-box"><span>${escapeHtml(msg.error)}</span>${isLastAssistant && !streaming ? `<button type="button" class="gai-btn-secondary" data-retry-last>Retry</button>` : ""}</div>`
        : msg.pending && !msg.content
          ? `<div class="gai-thinking"><span class="gai-thinking-dot"></span><span>Thinking…</span></div>`
          : `<div class="gai-answer">${renderMarkdown(msg.content)}</div>${msg.stopped ? `<p class="gai-stopped-note">Generation stopped.</p>` : ""}`;

      const actionsHtml = !msg.pending && !msg.error
        ? `<div class="gai-msg-actions">
            <button type="button" class="gai-action-btn" data-copy-msg="${escapeHtml(msg.id)}" aria-label="Copy response" title="Copy">${ICONS.copy}<span>Copy</span></button>
            ${isLastAssistant && !streaming ? `<button type="button" class="gai-action-btn" data-regen-msg aria-label="Regenerate response" title="Regenerate">${ICONS.regen}<span>Regenerate</span></button>` : ""}
          </div>`
        : "";

      article.innerHTML = `
        <div class="gai-assistant-avatar" aria-hidden="true">✦</div>
        <div class="gai-assistant-col">${bodyHtml}${actionsHtml}</div>`;
      return article;
    }

    function renderTranscript(forceScroll = false) {
      const thread = getActiveThread();
      if (!thread || !thread.messages.length) {
        renderWelcome();
        scrollDownBtn.hidden = true;
        return;
      }
      const frag = document.createDocumentFragment();
      thread.messages.forEach((msg, idx) => {
        frag.append(buildMessageNode(msg, idx, thread.messages.length));
      });
      transcriptEl.replaceChildren(frag);
      if (editingMessageId) {
        const ta = transcriptEl.querySelector(".gai-edit-box textarea");
        if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      }
      scrollToBottom(forceScroll);
    }

    function startNewChat() {
      if (streaming) stopStreaming();
      activeThreadId = null;
      editingMessageId = null;
      renamingThreadId = null;
      closeRowMenu();
      if (isMobile()) overlay.classList.remove("is-mobile-drawer-open");
      renderHeader();
      renderSidebar();
      renderTranscript(true);
      setDefaultStatus();
      promptInput.value = "";
      autoGrowComposer();
      promptInput.focus();
    }

    function selectThread(threadId) {
      if (streaming) stopStreaming();
      if (!threads.some((t) => t.id === threadId)) return;
      activeThreadId = threadId;
      editingMessageId = null;
      closeRowMenu();
      if (isMobile()) overlay.classList.remove("is-mobile-drawer-open");
      renderHeader();
      renderSidebar();
      userScrolledUp = false;
      renderTranscript(true);
      setDefaultStatus();
    }

    function stopStreaming() {
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      streaming = false;
      updateSendButton();
      setDefaultStatus();
    }

    async function streamReply(thread, userPrompt, historyMessages, assistantMsg) {
      const activeConvId = getConversationId();
      if (!activeConvId) {
        assistantMsg.pending = false;
        assistantMsg.error = "Open a Galaxy chat thread first so Galaxy AI can verify your session.";
        saveThreads();
        renderTranscript(false);
        return;
      }

      streaming = true;
      abortController = new AbortController();
      updateSendButton();
      statusEl.textContent = "Galaxy AI is thinking…";

      const historyPayload = historyMessages
        .filter((m) => (m.role === "user" || m.role === "assistant") && !m.error && m.content)
        .slice(-MAX_HISTORY_SENT)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));

      let receivedText = false;
      try {
        const response = await fetch(withBase(`/api/ai/chat/${encodeURIComponent(activeConvId)}/stream`), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
          body: JSON.stringify({ prompt: userPrompt, history: historyPayload }),
          signal: abortController.signal
        });

        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || `Galaxy AI request failed (${response.status}).`);
        }
        if (!response.body) {
          throw new Error("Your browser could not open a streamed response.");
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finished = false;

        // Grab live assistant column DOM node to avoid full re-renders on every chunk.
        const msgNode = transcriptEl.querySelector(`[data-msg-id="${CSS.escape(assistantMsg.id)}"] .gai-assistant-col`);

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
              assistantMsg.content += item.text;
              receivedText = true;
              statusEl.textContent = "Replying…";
              if (msgNode) {
                msgNode.innerHTML = `<div class="gai-answer">${renderMarkdown(assistantMsg.content)}</div>`;
              }
              scrollToBottom(false);
            }
          }
        }

        if (!receivedText) {
          throw new Error("Galaxy AI returned an empty reply. Please try again.");
        }
        assistantMsg.pending = false;
        thread.updatedAt = Date.now();
        saveThreads();
        setDefaultStatus();
      } catch (error) {
        assistantMsg.pending = false;
        if (error.name === "AbortError") {
          if (assistantMsg.content) {
            assistantMsg.stopped = true;
          } else {
            thread.messages = thread.messages.filter((m) => m.id !== assistantMsg.id);
          }
          thread.updatedAt = Date.now();
          saveThreads();
          setDefaultStatus();
        } else {
          if (!assistantMsg.content) {
            assistantMsg.error = error.message || "Galaxy AI is temporarily unavailable.";
          } else {
            showToast(error.message || "Stream interrupted.");
          }
          thread.updatedAt = Date.now();
          saveThreads();
          setDefaultStatus();
        }
      } finally {
        streaming = false;
        abortController = null;
        renderHeader();
        renderSidebar();
        renderTranscript(false);
        updateSendButton();
      }
    }

    async function sendPrompt(text) {
      const prompt = String(text || "").trim().slice(0, MAX_PROMPT_LENGTH);
      if (!prompt || streaming) return;

      const thread = ensureThread(prompt);
      const priorMessages = [...thread.messages];

      const userMsg = { id: makeId(), role: "user", content: prompt, createdAt: Date.now() };
      const assistantMsg = { id: makeId(), role: "assistant", content: "", pending: true, createdAt: Date.now() };
      thread.messages.push(userMsg, assistantMsg);
      thread.updatedAt = Date.now();
      saveThreads();

      promptInput.value = "";
      autoGrowComposer();
      userScrolledUp = false;
      renderHeader();
      renderSidebar();
      renderTranscript(true);

      await streamReply(thread, prompt, priorMessages, assistantMsg);
    }

    async function regenerateLast() {
      const thread = getActiveThread();
      if (!thread || streaming || !thread.messages.length) return;
      const lastUserIdx = [...thread.messages].map((m) => m.role).lastIndexOf("user");
      if (lastUserIdx === -1) return;
      const userMsg = thread.messages[lastUserIdx];
      const priorMessages = thread.messages.slice(0, lastUserIdx);
      const assistantMsg = { id: makeId(), role: "assistant", content: "", pending: true, createdAt: Date.now() };
      thread.messages = thread.messages.slice(0, lastUserIdx + 1).concat(assistantMsg);
      thread.updatedAt = Date.now();
      saveThreads();
      userScrolledUp = false;
      renderTranscript(true);
      await streamReply(thread, userMsg.content, priorMessages, assistantMsg);
    }

    async function copyText(text, btn, labelEl) {
      try {
        await navigator.clipboard.writeText(text || "");
        if (btn) {
          const orig = btn.innerHTML;
          btn.innerHTML = labelEl ? `${ICONS.check}<span>Copied</span>` : ICONS.check;
          setTimeout(() => { if (btn.isConnected) btn.innerHTML = orig; }, 1500);
        } else {
          showToast("Copied to clipboard");
        }
      } catch {
        showToast("Copy unavailable here. Select text manually.");
      }
    }

    function openOverlay() {
      loadThreads();
      syncUserBadge();
      applySidebarPref();
      overlay.hidden = false;
      document.body.classList.add("wa-ai-open");
      document.getElementById("waAiLaunch")?.setAttribute("aria-expanded", "true");
      renderHeader();
      renderSidebar();
      renderTranscript(true);
      updateSendButton();
      setTimeout(() => promptInput.focus(), 40);
    }

    function closeOverlay() {
      closeRowMenu();
      overlay.classList.remove("is-mobile-drawer-open");
      overlay.hidden = true;
      document.body.classList.remove("wa-ai-open");
      document.getElementById("waAiLaunch")?.setAttribute("aria-expanded", "false");
    }

    // Bind launcher & chrome controls
    aiLaunch?.addEventListener("click", openOverlay);
    overlay.querySelector("#waAiClose").addEventListener("click", closeOverlay);
    overlay.querySelector("#gaiNewChatBtn").addEventListener("click", startNewChat);
    overlay.querySelector("#gaiHeaderNewBtn").addEventListener("click", startNewChat);
    overlay.querySelector("#gaiBrandNew").addEventListener("click", startNewChat);

    sidebarOpenBtn.addEventListener("click", () => {
      if (isMobile()) {
        overlay.classList.add("is-mobile-drawer-open");
      } else {
        overlay.classList.remove("is-sidebar-collapsed");
        try { localStorage.setItem(SIDEBAR_PREF_KEY, "0"); } catch {}
        syncHeaderSidebarButton();
      }
    });

    sidebarCollapseBtn.addEventListener("click", () => {
      if (isMobile()) {
        overlay.classList.remove("is-mobile-drawer-open");
      } else {
        overlay.classList.add("is-sidebar-collapsed");
        try { localStorage.setItem(SIDEBAR_PREF_KEY, "1"); } catch {}
        syncHeaderSidebarButton();
      }
    });

    scrim.addEventListener("click", () => overlay.classList.remove("is-mobile-drawer-open"));

    // Swipe right anywhere to view Recent chats, swipe left to put them away (like ChatGPT).
    // On phones the panel follows the finger; on wider touch screens a swipe toggles it.
    const sidebarEl = overlay.querySelector("#gaiSidebar");
    const swipe = { tracking: false, dragging: false, startOpen: false, x0: 0, y0: 0, width: 290, mobile: true, lastX: 0, lastT: 0, speed: 0 };

    const isRecentChatsOpen = () => (isMobile()
      ? overlay.classList.contains("is-mobile-drawer-open")
      : !overlay.classList.contains("is-sidebar-collapsed"));

    function setRecentChatsOpen(open) {
      if (isMobile()) {
        overlay.classList.toggle("is-mobile-drawer-open", open);
        if (open) { closeRowMenu(); promptInput.blur(); }
      } else if (open !== isRecentChatsOpen()) {
        (open ? sidebarOpenBtn : sidebarCollapseBtn).click();
      }
    }

    function canStartSwipe(target, clientX) {
      if (!(target instanceof Element)) return false;
      // A swipe from the left edge always counts.
      if (clientX <= 24) return true;
      // Leave typing, text selection and sideways-scrolling code or tables alone.
      if (target.closest("input, textarea, select, [contenteditable='true'], .gai-row-menu")) return false;
      const selection = window.getSelection ? window.getSelection() : null;
      if (selection && !selection.isCollapsed) return false;
      for (let node = target; node && node !== overlay; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth + 1) {
          const overflowX = getComputedStyle(node).overflowX;
          if (overflowX === "auto" || overflowX === "scroll") return false;
        }
      }
      return true;
    }

    function resetSwipeStyles() {
      overlay.classList.remove("is-drawer-dragging");
      sidebarEl.style.transition = "";
      sidebarEl.style.transform = "";
      scrim.style.opacity = "";
    }

    overlay.addEventListener("touchstart", (event) => {
      // Keep Galaxy's main navigation drawer from also reacting underneath the assistant.
      event.stopPropagation();
      swipe.tracking = false;
      swipe.dragging = false;
      if (overlay.hidden || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!canStartSwipe(event.target, touch.clientX)) return;
      swipe.tracking = true;
      swipe.mobile = isMobile();
      swipe.startOpen = isRecentChatsOpen();
      swipe.width = sidebarEl.getBoundingClientRect().width || 290;
      swipe.x0 = swipe.lastX = touch.clientX;
      swipe.y0 = touch.clientY;
      swipe.lastT = event.timeStamp;
      swipe.speed = 0;
    }, { passive: true });

    overlay.addEventListener("touchmove", (event) => {
      if (!swipe.tracking) return;
      if (event.touches.length !== 1) { swipe.tracking = false; swipe.dragging = false; resetSwipeStyles(); return; }
      const touch = event.touches[0];
      const dx = touch.clientX - swipe.x0;
      const dy = touch.clientY - swipe.y0;

      if (!swipe.dragging) {
        // Mostly up-and-down movement is ordinary scrolling.
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { swipe.tracking = false; return; }
        if (Math.abs(dx) < 12) return;
        // Only right opens and only left closes.
        if (swipe.startOpen ? dx > 0 : dx < 0) { swipe.tracking = false; return; }
        swipe.dragging = true;
        if (swipe.mobile) {
          overlay.classList.add("is-drawer-dragging");
          sidebarEl.style.transition = "none";
        }
      }

      if (event.cancelable) event.preventDefault();
      const elapsed = event.timeStamp - swipe.lastT;
      if (elapsed > 0) swipe.speed = (touch.clientX - swipe.lastX) / elapsed;
      swipe.lastX = touch.clientX;
      swipe.lastT = event.timeStamp;

      if (swipe.mobile) {
        const base = swipe.startOpen ? 0 : -swipe.width;
        const x = Math.max(-swipe.width, Math.min(0, base + dx));
        sidebarEl.style.transform = `translateX(${x}px)`;
        scrim.style.opacity = String((x + swipe.width) / swipe.width);
      }
    }, { passive: false });

    function finishSwipe(event, cancelled) {
      if (!swipe.tracking) return;
      swipe.tracking = false;
      if (!swipe.dragging) return;
      swipe.dragging = false;
      const touch = event.changedTouches && event.changedTouches[0];
      const dx = touch ? touch.clientX - swipe.x0 : 0;
      let open = swipe.startOpen;
      if (!cancelled) {
        const flick = Math.abs(swipe.speed) > 0.4;
        if (!swipe.startOpen && (dx > swipe.width * 0.35 || (flick && swipe.speed > 0 && dx > 24))) open = true;
        if (swipe.startOpen && (dx < -swipe.width * 0.35 || (flick && swipe.speed < 0 && dx < -24))) open = false;
      }
      resetSwipeStyles();
      setRecentChatsOpen(open);
    }

    overlay.addEventListener("touchend", (event) => finishSwipe(event, false), { passive: true });
    overlay.addEventListener("touchcancel", (event) => finishSwipe(event, true), { passive: true });
    window.addEventListener("resize", () => {
      if (!overlay.hidden) {
        if (!isMobile()) overlay.classList.remove("is-mobile-drawer-open");
        syncHeaderSidebarButton();
      }
    });

    headerTitleBtn.addEventListener("click", () => {
      const thread = getActiveThread();
      if (!thread) return;
      if (isMobile()) overlay.classList.add("is-mobile-drawer-open");
      else if (overlay.classList.contains("is-sidebar-collapsed")) {
        overlay.classList.remove("is-sidebar-collapsed");
        syncHeaderSidebarButton();
      }
      renamingThreadId = thread.id;
      renderSidebar();
    });

    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value;
      renderSidebar();
    });

    historyEl.addEventListener("click", (event) => {
      const moreBtn = event.target.closest("[data-more-thread]");
      if (moreBtn) {
        event.stopPropagation();
        const tid = moreBtn.dataset.moreThread;
        if (!rowMenu.hidden && menuThreadId === tid) closeRowMenu();
        else openRowMenu(tid, moreBtn);
        return;
      }
      const selectBtn = event.target.closest("[data-select-thread]");
      if (selectBtn) selectThread(selectBtn.dataset.selectThread);
    });

    rowMenu.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-menu-action]");
      if (!btn || !menuThreadId) return;
      const tid = menuThreadId;
      const thread = threads.find((t) => t.id === tid);
      const action = btn.dataset.menuAction;
      closeRowMenu();
      if (!thread) return;
      if (action === "pin") {
        thread.pinned = !thread.pinned;
        saveThreads();
        renderSidebar();
        showToast(thread.pinned ? "Chat pinned" : "Chat unpinned");
      } else if (action === "rename") {
        renamingThreadId = tid;
        renderSidebar();
      } else if (action === "delete") {
        threads = threads.filter((t) => t.id !== tid);
        if (activeThreadId === tid) {
          if (streaming) stopStreaming();
          activeThreadId = null;
        }
        saveThreads();
        renderHeader();
        renderSidebar();
        renderTranscript(true);
        showToast("Chat deleted");
      }
    });

    clearAllBtn.addEventListener("click", () => {
      if (clearAllBtn.dataset.armed !== "1") {
        clearAllBtn.dataset.armed = "1";
        clearAllBtn.textContent = "Confirm?";
        clearTimeout(clearConfirmTimer);
        clearConfirmTimer = setTimeout(() => {
          clearAllBtn.dataset.armed = "";
          clearAllBtn.textContent = "Clear all";
        }, 3000);
        return;
      }
      clearTimeout(clearConfirmTimer);
      clearAllBtn.dataset.armed = "";
      clearAllBtn.textContent = "Clear all";
      if (streaming) stopStreaming();
      threads = [];
      activeThreadId = null;
      saveThreads();
      renderHeader();
      renderSidebar();
      renderTranscript(true);
      showToast("All recent chats cleared");
    });

    // Transcript delegated events (suggestions, copy, code copy, edit, retry, regenerate)
    transcriptEl.addEventListener("click", async (event) => {
      const suggestion = event.target.closest("[data-suggestion]");
      if (suggestion) {
        const item = STARTER_PROMPTS[Number(suggestion.dataset.suggestion)];
        if (item) sendPrompt(item.prompt);
        return;
      }
      const codeCopy = event.target.closest("[data-copy-code]");
      if (codeCopy) {
        const codeText = codeCopy.closest(".gai-code-block")?.querySelector("pre code")?.textContent || "";
        await copyText(codeText, codeCopy, true);
        return;
      }
      const copyBtn = event.target.closest("[data-copy-msg]");
      if (copyBtn) {
        const thread = getActiveThread();
        const msg = thread?.messages.find((m) => m.id === copyBtn.dataset.copyMsg);
        if (msg) await copyText(msg.content, copyBtn, Boolean(copyBtn.querySelector("span")));
        return;
      }
      const editBtn = event.target.closest("[data-edit-msg]");
      if (editBtn) {
        editingMessageId = editBtn.dataset.editMsg;
        renderTranscript(false);
        return;
      }
      if (event.target.closest("[data-edit-cancel]")) {
        editingMessageId = null;
        renderTranscript(false);
        return;
      }
      if (event.target.closest("[data-edit-send]")) {
        const thread = getActiveThread();
        const editIdx = thread?.messages.findIndex((m) => m.id === editingMessageId) ?? -1;
        const ta = transcriptEl.querySelector(".gai-edit-box textarea");
        const newPrompt = ta?.value.trim();
        editingMessageId = null;
        if (editIdx === -1 || !newPrompt) { renderTranscript(false); return; }
        const priorMessages = thread.messages.slice(0, editIdx);
        const userMsg = { id: makeId(), role: "user", content: newPrompt, createdAt: Date.now() };
        const assistantMsg = { id: makeId(), role: "assistant", content: "", pending: true, createdAt: Date.now() };
        thread.messages = priorMessages.concat(userMsg, assistantMsg);
        if (editIdx === 0) thread.title = makeTitle(newPrompt);
        thread.updatedAt = Date.now();
        saveThreads();
        renderHeader();
        renderSidebar();
        userScrolledUp = false;
        renderTranscript(true);
        await streamReply(thread, newPrompt, priorMessages, assistantMsg);
        return;
      }
      if (event.target.closest("[data-regen-msg]") || event.target.closest("[data-retry-last]")) {
        await regenerateLast();
      }
    });

    scrollEl.addEventListener("scroll", updateScrollDownButton, { passive: true });
    scrollDownBtn.addEventListener("click", () => {
      userScrolledUp = false;
      scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: "smooth" });
    });

    // Composer events
    promptInput.addEventListener("input", autoGrowComposer);
    promptInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (!streaming && promptInput.value.trim()) sendPrompt(promptInput.value);
      }
    });
    sendBtn.addEventListener("click", (event) => {
      if (streaming) {
        event.preventDefault();
        stopStreaming();
      }
    });
    aiForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (streaming) { stopStreaming(); return; }
      sendPrompt(promptInput.value);
    });

    // Global keyboard shortcuts & outside clicks inside overlay
    overlay.addEventListener("click", (event) => {
      if (!rowMenu.hidden && !rowMenu.contains(event.target) && !event.target.closest("[data-more-thread]")) {
        closeRowMenu();
      }
    });
    overlay.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        startNewChat();
        return;
      }
      if (event.key === "Escape") {
        if (!rowMenu.hidden) { closeRowMenu(); return; }
        if (editingMessageId) { editingMessageId = null; renderTranscript(false); return; }
        if (isMobile() && overlay.classList.contains("is-mobile-drawer-open")) {
          overlay.classList.remove("is-mobile-drawer-open");
          return;
        }
        closeOverlay();
      }
    });
  }

  window.GalaxyAI = { mount };
})();
