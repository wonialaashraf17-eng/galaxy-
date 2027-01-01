// =====================================
// GALAXY PWA: service worker, updates,
// install prompt, offline status, shortcuts
// =====================================
(() => {
  const SW_URL = "/service_worker.js";
  const DISMISS_KEY = "galaxy-install-dismissed-at";
  const DISMISS_DAYS = 14;
  const SHORTCUT_BUTTONS = {
    chats: "chatBtn",
    videos: "exploreBtn",
    profile: "profileBtn",
    discover: "discoverBtn"
  };
  const SHORTCUT_TARGETS = new Set([...Object.keys(SHORTCUT_BUTTONS), "community"]);

  const isStandalone = () =>
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;

  let swRegistrationPromise = null;
  let deferredInstallPrompt = null;
  let backOnlineTimer = null;
  const installListeners = new Set();

  function notifyInstallListeners() {
    const available = canInstall();
    installListeners.forEach((fn) => {
      try { fn(available); } catch {}
    });
  }

  function canInstall() {
    return Boolean(deferredInstallPrompt) && !isStandalone();
  }

  async function promptInstall() {
    if (!deferredInstallPrompt) return "unavailable";
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    notifyInstallListeners();
    document.getElementById("galaxyInstallToast")?.remove();

    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome !== "accepted") rememberDismiss();
      return outcome;
    } catch {
      return "dismissed";
    }
  }

  function setAppBadge(count) {
    const value = Math.max(0, Number(count) || 0);
    if (value > 0 && typeof navigator.setAppBadge === "function") {
      navigator.setAppBadge(value).catch(() => {});
    } else if (value === 0 && typeof navigator.clearAppBadge === "function") {
      navigator.clearAppBadge().catch(() => {});
    }
  }

  // ---------- Small toast UI ----------
  function toast({ id, text, actionLabel, onAction, dismissible = true, onDismiss, autoHideMs = 0 }) {
    document.getElementById(id)?.remove();

    const el = document.createElement("div");
    el.id = id;
    el.className = "galaxy-pwa-toast";
    el.setAttribute("role", "status");

    const msg = document.createElement("span");
    msg.className = "galaxy-pwa-toast-text";
    msg.textContent = text;
    el.appendChild(msg);

    if (actionLabel) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "galaxy-pwa-toast-action";
      btn.textContent = actionLabel;
      btn.addEventListener("click", () => onAction?.(el));
      el.appendChild(btn);
    }

    if (dismissible) {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "galaxy-pwa-toast-close";
      close.setAttribute("aria-label", "Dismiss");
      close.textContent = "✕";
      close.addEventListener("click", () => {
        el.remove();
        onDismiss?.();
      });
      el.appendChild(close);
    }

    let stack = document.getElementById("galaxyPwaToasts");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "galaxyPwaToasts";
      stack.className = "galaxy-pwa-toasts";
      document.body.appendChild(stack);
    }
    stack.appendChild(el);

    if (autoHideMs > 0) {
      setTimeout(() => {
        if (el.isConnected) el.remove();
      }, autoHideMs);
    }
    return el;
  }

  // ---------- Service worker + update prompt ----------
  function showUpdatePrompt(worker) {
    toast({
      id: "galaxyUpdateToast",
      text: "A new version of Galaxy is ready.",
      actionLabel: "Update",
      onAction: (el) => {
        const button = el.querySelector(".galaxy-pwa-toast-action");
        if (button) button.disabled = true;
        worker.postMessage({ type: "SKIP_WAITING" });
      }
    });
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return Promise.resolve(null);
    if (swRegistrationPromise) return swRegistrationPromise;

    swRegistrationPromise = (async () => {
      try {
        const registration = await navigator.serviceWorker.register(SW_URL, {
          updateViaCache: "none"
        });

        // A new version may already be waiting from an earlier visit.
        if (registration.waiting && navigator.serviceWorker.controller) {
          showUpdatePrompt(registration.waiting);
        }

        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            // Only prompt when replacing an existing version, not on first install.
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              showUpdatePrompt(worker);
            }
          });
        });

        // Check for updates when the app comes back to the foreground.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") registration.update().catch(() => {});
        });

        // The very first visit also fires this event. Nothing was replaced then,
        // so reloading would only interrupt the video being watched.
        let replacing = Boolean(navigator.serviceWorker.controller);
        let reloading = false;
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          if (!replacing) { replacing = true; return; }
          if (reloading) return;
          reloading = true;
          window.location.reload();
        });

        return registration;
      } catch (error) {
        swRegistrationPromise = null;
        console.warn("Galaxy service worker registration failed:", error);
        return null;
      }
    })();

    return swRegistrationPromise;
  }

  // ---------- Install prompt ----------
  function recentlyDismissed() {
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
      return Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
    } catch {
      return false;
    }
  }

  function rememberDismiss() {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch {}
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    notifyInstallListeners();
    if (isStandalone() || recentlyDismissed()) return;

    toast({
      id: "galaxyInstallToast",
      text: "Install Galaxy for quick access from your home screen.",
      actionLabel: "Install",
      onDismiss: rememberDismiss,
      onAction: () => { promptInstall(); }
    });
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    notifyInstallListeners();
    document.getElementById("galaxyInstallToast")?.remove();
  });

  // iOS browsers use the Share menu for home-screen installation.
  function maybeShowIosHint() {
    const ua = navigator.userAgent;
    const isIos = /iphone|ipad|ipod/i.test(ua) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (!isIos || isStandalone() || recentlyDismissed()) return;

    setTimeout(() => {
      toast({
        id: "galaxyInstallToast",
        text: "Install Galaxy: tap Share, then \u201cAdd to Home Screen\u201d.",
        onDismiss: rememberDismiss
      });
    }, 4000);
  }

  // ---------- Online / offline status ----------
  function watchConnection() {
    const showOffline = () => {
      clearTimeout(backOnlineTimer);
      document.getElementById("galaxyOnlineToast")?.remove();
      toast({
        id: "galaxyOfflineToast",
        text: "You're offline. Galaxy will reconnect automatically.",
        dismissible: true
      });
    };

    window.addEventListener("offline", showOffline);
    window.addEventListener("online", () => {
      const hadOfflineToast = Boolean(document.getElementById("galaxyOfflineToast"));
      document.getElementById("galaxyOfflineToast")?.remove();
      if (!hadOfflineToast) return;
      clearTimeout(backOnlineTimer);
      toast({
        id: "galaxyOnlineToast",
        text: "You're back online.",
        dismissible: false,
        autoHideMs: 2600
      });
    });

    if (!navigator.onLine) showOffline();
  }

  // ---------- Home screen shortcuts (?open=chats|videos|profile|discover) ----------
  async function openShortcutTarget(target) {
    if (target === "community") {
      if (window.galaxySessionReady) {
        await Promise.race([window.galaxySessionReady, new Promise((resolve) => setTimeout(resolve, 8000))]);
      }
      window.showCommunity?.();
      return;
    }
    const buttonId = SHORTCUT_BUTTONS[target];
    if (!buttonId) return;

    // Wait until the saved login has been checked (max 8s), then open the screen.
    if (window.galaxySessionReady) {
      await Promise.race([window.galaxySessionReady, new Promise((r) => setTimeout(r, 8000))]);
    }
    document.getElementById(buttonId)?.click();
  }

  async function handleShortcut(targetUrl = window.location.href) {
    const parsed = new URL(targetUrl, window.location.origin);
    const params = parsed.searchParams;

    // Web Share Target (?share=1&title=...&text=...&url=...)
    if (params.get("share") === "1") {
      const payload = {
        title: params.get("title") || "",
        text: params.get("text") || "",
        url: params.get("url") || ""
      };
      ["share", "title", "text", "url"].forEach((k) => params.delete(k));
      const clean = window.location.pathname + (params.toString() ? "?" + params : "") + parsed.hash;
      history.replaceState(history.state, "", clean);
      window.galaxyIncomingShare = payload;
      window.dispatchEvent(new CustomEvent("galaxy:incoming-share", { detail: payload }));
      const combined = [payload.title, payload.text, payload.url].filter(Boolean).join(" ").trim();
      if (combined) {
        toast({
          id: "galaxyShareToast",
          text: "Ready to share to a Galaxy chat.",
          actionLabel: "Copy",
          autoHideMs: 8000,
          onAction: async (el) => {
            try { await navigator.clipboard.writeText(combined); } catch {}
            el.remove();
          }
        });
      }
      await openShortcutTarget("chats");
      return;
    }

    const target = params.get("open");
    if (!SHORTCUT_TARGETS.has(target)) return;

    if (parsed.pathname === window.location.pathname) {
      params.delete("open");
      const clean = window.location.pathname + (params.toString() ? "?" + params : "") + parsed.hash;
      history.replaceState(history.state, "", clean);
      await openShortcutTarget(target);
    }
  }

  // Handle launches routed to an existing app window (launch_handler + SW messages).
  if ("launchQueue" in window && typeof window.launchQueue.setConsumer === "function") {
    window.launchQueue.setConsumer((launchParams) => {
      if (launchParams?.targetURL) handleShortcut(launchParams.targetURL);
    });
  }

  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (event.data?.type === "galaxy:open-shortcut" && event.data.target) {
      openShortcutTarget(event.data.target);
    } else if (event.data?.type === "galaxy:notification-click") {
      const conversationId = event.data.data?.conversation_id;
      if (conversationId && window.galaxyChats?.openConversationById) {
        window.galaxyChats.openConversationById(conversationId).catch(() => {});
      }
    }
  });

  window.GalaxyPWA = {
    register: registerServiceWorker,
    isStandalone,
    canInstall,
    promptInstall,
    setAppBadge,
    onInstallChange(fn) {
      installListeners.add(fn);
      return () => installListeners.delete(fn);
    }
  };

  window.addEventListener("load", () => {
    registerServiceWorker();
    handleShortcut();
  });
  maybeShowIosHint();
  watchConnection();
})();
