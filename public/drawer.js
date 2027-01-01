/* GALAXY SWIPE-RIGHT CHATS DRAWER CONTROLLER */
(() => {
  const drawer = document.getElementById("galaxyDrawer");
  const backdrop = document.getElementById("galaxyDrawerBackdrop");
  const closeBtn = document.getElementById("galaxyDrawerClose");
  const recentContainer = document.getElementById("drawerRecentChats");
  const searchInput = document.getElementById("drawerChatSearch");

  if (!drawer || !backdrop) return;

  const CHATS_CACHE_KEY = "galaxy_chats_cache_v1";
  let cachedChats = loadCachedChats();
  let drawerSearch = "";

  // Touch drag state
  let touchStartX = 0;
  let touchStartY = 0;
  let tracking = false;
  let dragging = false;
  let startOpen = false;
  let drawerWidth = 310;

  function loadCachedChats() {
    try {
      const raw = localStorage.getItem(CHATS_CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveCachedChats(list) {
    try {
      localStorage.setItem(CHATS_CACHE_KEY, JSON.stringify(list.slice(0, 60)));
    } catch {
      // Ignore storage quota issues.
    }
  }

  function formatPreview(lastMessage) {
    if (!lastMessage) return "Tap to chat";
    if (lastMessage.message_type === "image") return lastMessage.content ? `📷 ${lastMessage.content}` : "📷 Photo";
    if (lastMessage.message_type === "video") return lastMessage.content ? `🎥 ${lastMessage.content}` : "🎥 Video";
    if (lastMessage.message_type === "audio") return "🎵 Audio";
    if (lastMessage.message_type === "file") return lastMessage.content ? `📎 ${lastMessage.content}` : "📎 File";
    return lastMessage.content || "Tap to chat";
  }

  function formatShortTime(value) {
    if (!value) return "";
    const date = new Date(value);
    const now = new Date();
    const diffMs = now - date;
    if (diffMs < 24 * 60 * 60 * 1000 && date.getDate() === now.getDate()) {
      return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    if (diffMs < 7 * 24 * 60 * 60 * 1000) {
      return date.toLocaleDateString([], { weekday: "short" });
    }
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function renderRecentChats(list = cachedChats) {
    if (!recentContainer) return;
    recentContainer.replaceChildren();

    const query = drawerSearch.trim().toLowerCase();
    const filtered = query
      ? list.filter((c) => {
          const name = (c.other_user?.display_name || c.other_user?.username || c.title || "").toLowerCase();
          const username = (c.other_user?.username || "").toLowerCase();
          const preview = (c.last_message?.content || "").toLowerCase();
          return name.includes(query) || username.includes(query) || preview.includes(query);
        })
      : list;

    if (!filtered.length) {
      const empty = document.createElement("p");
      empty.className = "drawer-empty-chats";
      empty.textContent = query ? "No matching chats." : "No recent chats yet.";
      recentContainer.append(empty);
      return;
    }

    const activeId = window.galaxyChats?.getActiveConversationId?.();
    const frag = document.createDocumentFragment();

    for (const chat of filtered) {
      const person = chat.other_user || {};
      const title = person.display_name || person.username || chat.title || "Conversation";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "drawer-chat-item" + (activeId && String(activeId) === String(chat.id) ? " active" : "");

      const avatar = document.createElement("span");
      avatar.className = "drawer-chat-avatar";
      avatar.setAttribute("aria-hidden", "true");
      const photo = /^https:\/\//i.test(String(person.avatar_url || "")) ? person.avatar_url : "";
      if (photo) {
        const img = document.createElement("img");
        img.src = photo; img.alt = ""; img.loading = "lazy"; img.decoding = "async";
        avatar.append(img);
      } else {
        avatar.textContent = (title.trim()[0] || "G").toUpperCase();
      }
      if (person.username) {
        avatar.dataset.presence = person.username;
        if (typeof person.online === "boolean") avatar.dataset.online = String(person.online);
      }

      const copy = document.createElement("span");
      copy.className = "drawer-chat-copy";

      const top = document.createElement("span");
      top.className = "drawer-chat-top";

      const strong = document.createElement("strong");
      strong.textContent = title;

      const time = document.createElement("time");
      time.textContent = formatShortTime(chat.last_message?.created_at);

      top.append(strong, time);

      const preview = document.createElement("small");
      preview.textContent = formatPreview(chat.last_message);

      copy.append(top, preview);
      btn.append(avatar, copy);

      btn.addEventListener("click", async () => {
        closeDrawer();
        if (window.galaxyChats?.openChat) {
          await window.galaxyChats.openChat(chat);
        } else if (typeof window.openConversation === "function") {
          await window.openConversation(chat);
        } else {
          document.getElementById("chatBtn")?.click();
        }
      });

      frag.append(btn);
    }

    recentContainer.append(frag);
  }

  let refreshInFlight = false;
  async function refreshChats() {
    if (refreshInFlight) return;
    refreshInFlight = true;
    try {
      const base = typeof GALAXY_API_BASE === "string" ? GALAXY_API_BASE : "";
      const res = await fetch(`${base}/api/chats`, { credentials: "include" });
      if (res.status === 401) {
        cachedChats = [];
        saveCachedChats([]);
        renderRecentChats([]);
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.conversations)) {
        cachedChats = data.conversations;
        saveCachedChats(cachedChats);
        renderRecentChats(cachedChats);
      }
    } catch {
      // Keep cached chats visible when offline.
    } finally {
      refreshInFlight = false;
    }
  }

  function syncDrawerState(isOpen) {
    drawer.classList.toggle("open", isOpen);
    backdrop.classList.toggle("open", isOpen);
    drawer.setAttribute("aria-hidden", String(!isOpen));
    backdrop.setAttribute("aria-hidden", String(!isOpen));
    drawer.style.transform = "";
    drawer.style.transition = "";
    backdrop.style.opacity = "";
    backdrop.style.transition = "";
  }

  // Inside an open conversation the drawer is a quick chat switcher:
  // it shows only the chats, without the menu, label, search or New Chat.
  function inConversation() {
    return Boolean(document.querySelector(".wa-chat-shell.has-conversation .wa-thread"));
  }

  function setDrawerMode(chatsOnly) {
    drawer.classList.toggle("chats-only", chatsOnly);
    drawer.setAttribute("aria-label", chatsOnly ? "Chats" : "Galaxy navigation drawer");
  }

  function openDrawer(options = {}) {
    setDrawerMode(options.chatsOnly ?? inConversation());
    renderRecentChats(cachedChats);
    syncDrawerState(true);
    refreshChats();
  }

  function closeDrawer() {
    syncDrawerState(false);
  }

  function canStartSwipe(target, clientX) {
    if (drawer.classList.contains("open")) return true;
    // Always allow edge swipe from the left 40px of the screen.
    if (clientX <= 40) return true;
    // Ignore drags inside inputs, videos, or horizontally scrollable feeds.
    if (target.closest("input, textarea, video, .video-feed, [contenteditable]")) return false;
    // Like ChatGPT: inside an open chat thread, swiping right anywhere opens the chats drawer.
    if (target.closest(".wa-thread-panel")) return true;
    return false;
  }

  document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    if (!canStartSwipe(e.target, t.clientX)) {
      tracking = false;
      return;
    }
    tracking = true;
    dragging = false;
    startOpen = drawer.classList.contains("open");
    drawerWidth = drawer.getBoundingClientRect().width || 310;
    touchStartX = t.clientX;
    touchStartY = t.clientY;
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!tracking || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;

    if (!dragging) {
      if (Math.abs(dy) > 18 && Math.abs(dy) > Math.abs(dx)) {
        tracking = false;
        return;
      }
      if (Math.abs(dx) < 12) return;
      if (!startOpen && dx <= 0) {
        tracking = false;
        return;
      }
      if (startOpen && dx >= 0) return;
      dragging = true;
      drawer.style.transition = "none";
      backdrop.style.transition = "none";
      if (!startOpen) {
        setDrawerMode(inConversation());
        renderRecentChats(cachedChats);
      }
    }

    const base = startOpen ? 0 : -drawerWidth;
    const nextX = Math.max(-drawerWidth, Math.min(0, base + dx));
    const progress = (nextX + drawerWidth) / drawerWidth;
    drawer.style.transform = `translateX(${nextX}px)`;
    backdrop.style.opacity = String(progress);
  }, { passive: true });

  document.addEventListener("touchend", (e) => {
    if (!tracking) return;
    tracking = false;
    if (!dragging || e.changedTouches.length !== 1) return;
    dragging = false;

    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = Math.abs(e.changedTouches[0].clientY - touchStartY);
    if (dy > 90 && Math.abs(dx) < dy) {
      syncDrawerState(startOpen);
      return;
    }

    if (!startOpen && dx > 65) {
      openDrawer();
    } else if (startOpen && dx < -55) {
      closeDrawer();
    } else {
      syncDrawerState(startOpen);
    }
  }, { passive: true });

  document.addEventListener("touchcancel", () => {
    if (!tracking && !dragging) return;
    tracking = false;
    dragging = false;
    syncDrawerState(startOpen);
  }, { passive: true });

  backdrop.addEventListener("click", closeDrawer);
  closeBtn?.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && drawer.classList.contains("open")) closeDrawer();
  });

  searchInput?.addEventListener("input", () => {
    drawerSearch = searchInput.value;
    renderRecentChats(cachedChats);
  });

  drawer.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.nav;
      closeDrawer();

      if (target === "home") {
        window.location.href = "/";
      } else if (target === "feed") {
        window.showSocialFeed?.();
      } else if (target === "videos") {
        document.getElementById("exploreBtn")?.click();
      } else if (target === "discover") {
        document.getElementById("discoverBtn")?.click();
      } else if (target === "chats") {
        document.getElementById("chatBtn")?.click();
      } else if (target === "profile") {
        document.getElementById("profileBtn")?.click();
      } else if (target === "global") {
        window.showGalaxyWorld?.();
      }
    });
  });

  document.getElementById("drawerNewChatBtn")?.addEventListener("click", async () => {
    closeDrawer();
    if (window.galaxyChats?.focusNewChat) {
      await window.galaxyChats.focusNewChat();
    } else if (typeof window.loadChats === "function") {
      await window.loadChats();
      setTimeout(() => { const f = document.getElementById("waNewChatForm"); if (f) f.hidden = false; f?.querySelector("input")?.focus(); }, 80);
    } else {
      document.getElementById("chatBtn")?.click();
    }
  });

  // Render cached chats immediately so the first swipe feels instant.
  renderRecentChats(cachedChats);

  window.galaxyDrawer = {
    open: openDrawer,
    close: closeDrawer,
    setChats(list) {
      if (!Array.isArray(list)) return;
      cachedChats = list;
      saveCachedChats(list);
      renderRecentChats(cachedChats);
    },
    refreshChats
  };
  window.closeGalaxyDrawer = closeDrawer;
})();
