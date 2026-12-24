// =====================================
// GALAXY PWA: service worker, updates,
// install prompt, offline status, shortcuts
// =====================================
(() => {
  const SW_URL = "/service_worker.js";
  const DISMISS_KEY = "galaxy-install-dismissed-at";
  const DISMISS_DAYS = 14;

  const isStandalone = () =>
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;

  // ---------- Small toast UI ----------
  function toast({ id, text, actionLabel, onAction, dismissible = true, onDismiss }) {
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
    return el;
  }

  // ---------- Service worker + update prompt ----------
  function showUpdatePrompt(worker) {
    toast({
      id: "galaxyUpdateToast",
      text: "A new version of Galaxy is ready.",
      actionLabel: "Update",
      onAction: (el) => {
        el.querySelector(".galaxy-pwa-toast-action").disabled = true;
        worker.postMessage({ type: "SKIP_WAITING" });
      }
    });
  }

  async function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;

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

      let reloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloading) return;
        reloading = true;
        window.location.reload();
      });
    } catch (error) {
      console.warn("Galaxy service worker registration failed:", error);
    }
  }

  // ---------- Install prompt ----------
  function recentlyDismissed() {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  }

  function rememberDismiss() {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch {}
  }

  let deferredInstallPrompt = null;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    if (isStandalone() || recentlyDismissed()) return;

    toast({
      id: "galaxyInstallToast",
      text: "Install Galaxy for quick access from your home screen.",
      actionLabel: "Install",
      onDismiss: rememberDismiss,
      onAction: async (el) => {
        el.remove();
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        if (outcome !== "accepted") rememberDismiss();
        deferredInstallPrompt = null;
      }
    });
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    document.getElementById("galaxyInstallToast")?.remove();
  });

  // iOS Safari has no install prompt: show a one-time hint instead.
  function maybeShowIosHint() {
    const ua = navigator.userAgent;
    const isIos = /iphone|ipad|ipod/i.test(ua) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isSafari = /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua);
    if (!isIos || !isSafari || isStandalone() || recentlyDismissed()) return;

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
    const showOffline = () => toast({
      id: "galaxyOfflineToast",
      text: "You're offline. Galaxy will reconnect automatically.",
      dismissible: true
    });
    window.addEventListener("offline", showOffline);
    window.addEventListener("online", () => {
      document.getElementById("galaxyOfflineToast")?.remove();
    });
    if (!navigator.onLine) showOffline();
  }

  // ---------- Home screen shortcuts (?open=chats|videos|profile|discover) ----------
  async function handleShortcut() {
    const params = new URLSearchParams(window.location.search);
    const target = params.get("open");
    const buttons = { chats: "chatBtn", videos: "exploreBtn", profile: "profileBtn", discover: "discoverBtn" };
    if (!target || !buttons[target]) return;

    params.delete("open");
    const clean = window.location.pathname + (params.toString() ? "?" + params : "") + window.location.hash;
    history.replaceState(history.state, "", clean);

    // Wait until the saved login has been checked (max 8s), then open the screen.
    if (window.galaxySessionReady) await Promise.race([window.galaxySessionReady, new Promise((r) => setTimeout(r, 8000))]);
    document.getElementById(buttons[target])?.click();
  }

  window.addEventListener("load", () => {
    registerServiceWorker();
    handleShortcut();
  });
  maybeShowIosHint();
  watchConnection();
})();
