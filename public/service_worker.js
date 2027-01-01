const CACHE_NAME = "galaxy-v68";
const RUNTIME_CACHE = "galaxy-runtime-v1";
const MAX_RUNTIME_ENTRIES = 60;
const OFFLINE_URL = "/offline.html";

// Minimum files required for the app shell and offline fallback to work reliably.
const CRITICAL_FILES = [
  "/",
  OFFLINE_URL,
  "/manifest.json"
];

// Core files cached at install so the app opens instantly and works offline.
const APP_FILES = [
  "/",
  OFFLINE_URL,
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/badge-96.png",
  "/watch-later.html",

  // Stylesheets
  "/styles.css?v=5",
  "/video-features.css",
  "/video-feed-tabs.css?v=2",
  "/video-buttons.css?v=2",
  "/creator-profiles.css",
  "/profile-page.css?v=4",
  "/community.css?v=2",
  "/communities.css?v=1",
  "/global-experience.css?v=1",
  "/chat-features.css",
  "/chat-stability.css?v=16",
  "/chat-composer.css?v=6",
  "/galaxy-ai.css?v=4",
  "/chat-voice-notes.css?v=1",
  "/chat-calls.css?v=4",
  "/chat-galaxy-theme.css?v=1",
  "/presence.css?v=1",
  "/group-chat.css?v=2",
  "/responsive.css?v=3",
  "/pwa.css?v=2",
  "/discover.css?v=4",
  "/discover-posts.css?v=1",
  "/video-home.css?v=4",
  "/galaxy-settings.css?v=1",
  "/notification-bell.css?v=1",
  "/scroll-performance.css?v=2",
  "/social-feed.css?v=6",
  "/social-feed-media.css?v=3",
  "/stories-fullscreen.css?v=2",
  "/galaxy-polish.css?v=5",
  "/chat-space-float.css?v=1",
  "/chat-message-menu.css?v=1",
  "/chat-header-icons.css?v=2",
  "/watch-later.css?v=4",

  // Application scripts
  "/socket.io/socket.io.js",
  "/app.js?v=21",
  "/drawer.js?v=7",
  "/galaxy-ai.js?v=3",
  "/chat-space-float.js?v=1",
  "/chat-stability.js?v=31",
  "/chat-features.js?v=3",
  "/chat-voice-notes.js?v=1",
  "/chat-calls.js?v=4",
  "/galaxy-settings.js?v=5",
  "/media-delivery.js?v=4",
  "/video-personalization.js?v=15",
  "/videos.js?v=12",
  "/community.js?v=7",
  "/communities.js?v=1",
  "/social-feed.js?v=8",
  "/social-stories.js?v=9",
  "/stories-fullscreen.js?v=2",
  "/stories-fullscreen.css?v=2",
  "/profile-page.js?v=9",
  "/discover.js?v=4",
  "/video-playback.js?v=3",
  "/notifications.js?v=5",
  "/watch-later.js?v=3",
  "/presence.js?v=1",
  "/galaxy-nav.js?v=1",
  "/pwa.js?v=6",
  "/global-experience.js?v=1"
];

function isCacheableResponse(response) {
  if (!response || !response.ok || response.type !== "basic" || response.redirected) {
    return false;
  }
  const cacheControl = response.headers.get("Cache-Control") || "";
  return !/\b(?:no-store|private)\b/i.test(cacheControl);
}

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  const excess = keys.length - maxEntries;
  if (excess <= 0) return;
  await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
}

function getNavigationCacheKey(url) {
  return new Request(`${url.origin}${url.pathname}`, { method: "GET" });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      // Fail installation if core shell/offline files cannot be cached.
      await Promise.all(
        CRITICAL_FILES.map(async (file) => {
          const response = await fetch(file, { cache: "no-store" });
          if (!response.ok) {
            throw new Error(`Failed to precache critical file: ${file} (${response.status})`);
          }
          await cache.put(file, response);
        })
      );

      // Cache the remaining assets best-effort so one missing file never blocks updates.
      const remaining = APP_FILES.filter((file) => !CRITICAL_FILES.includes(file));
      await Promise.allSettled(
        remaining.map(async (file) => {
          const response = await fetch(file, { cache: "no-store" });
          if (response.ok && !response.redirected) await cache.put(file, response);
        })
      );

      // On first install there is nothing to replace, so take over right away.
      // Updates wait until the user taps "Update" (see SKIP_WAITING below),
      // so a new version never swaps in mid-chat.
      const hasActiveWorker = Boolean(self.registration.active);
      if (!hasActiveWorker) await self.skipWaiting();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const keep = new Set([CACHE_NAME, RUNTIME_CACHE]);

      await Promise.all(
        keys
          .filter((key) => key.startsWith("galaxy-") && !keep.has(key))
          .map((key) => caches.delete(key))
      );

      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable();
      }

      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;
  if (request.method !== "GET") return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/service_worker.js") return;
  if (request.headers.has("range")) return;

  // Never cache Socket.IO's live connection (polling/websocket); only its client script.
  if (url.pathname.startsWith("/socket.io/") && url.pathname !== "/socket.io/socket.io.js") return;

  // Pages: network first so content is fresh, cached copy or offline page when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const navKey = getNavigationCacheKey(url);
        try {
          const preloaded = await event.preloadResponse;
          const response = preloaded || await fetch(request);

          if (isCacheableResponse(response)) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(navKey, response.clone());
          }

          return response;
        } catch {
          return (
            await caches.match(navKey) ||
            await caches.match(request, { ignoreSearch: true }) ||
            await caches.match(OFFLINE_URL) ||
            new Response("You are offline. Please reconnect.", {
              headers: { "Content-Type": "text/plain" }
            })
          );
        }
      })()
    );
    return;
  }

  // Static files: serve from cache instantly, refresh in the background.
  event.respondWith(
    (async () => {
      const appCache = await caches.open(CACHE_NAME);
      const cachedInApp = await appCache.match(request);
      const runtimeCache = await caches.open(RUNTIME_CACHE);
      const cached = cachedInApp || await runtimeCache.match(request);

      const network = fetch(request)
        .then(async (response) => {
          if (isCacheableResponse(response)) {
            if (cachedInApp) {
              await appCache.put(request, response.clone());
            } else {
              await runtimeCache.put(request, response.clone());
              await trimCache(RUNTIME_CACHE, MAX_RUNTIME_ENTRIES);
            }
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(network);
        return cached;
      }

      return (
        await network ||
        new Response("Resource unavailable offline.", {
          status: 503,
          headers: { "Content-Type": "text/plain" }
        })
      );
    })()
  );
});


 // =====================================
 // GALAXY PUSH NOTIFICATIONS V2
 // =====================================

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let data = {};

      try {
        data = event.data ? event.data.json() : {};
      } catch {
        data = {
          body: event.data ? event.data.text() : ""
        };
      }

      const title = data.title || "Galaxy";

      const options = {
        body: data.body || "You have a new notification.",

        icon: "/icon-192.png",
        badge: "/badge-96.png",

        tag: data.tag || "galaxy-notification",

        renotify: Boolean(data.renotify),

        data: {
          url: data.url || "/",
          notificationId: data.notificationId || null,
          type: data.type || "general"
        },

        actions: [
          {
            action: "open",
            title: "Open Galaxy"
          }
        ]
      };

      await self.registration.showNotification(
        title,
        options
      );

      // Keep the home-screen app badge in sync when the server includes an unread count.
      if (typeof data.unreadCount === "number" && typeof self.registration.setAppBadge === "function") {
        try {
          if (data.unreadCount > 0) await self.registration.setAppBadge(data.unreadCount);
          else if (typeof self.registration.clearAppBadge === "function") await self.registration.clearAppBadge();
        } catch {}
      }

      // Tell open Galaxy tabs, so the bell appears straight away.
      const openTabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      openTabs.forEach((tab) => tab.postMessage({ type: "galaxy:notification" }));
    })()
  );
});

// =====================================
// GALAXY NOTIFICATION CLICK V2
// =====================================

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  event.waitUntil(
    (async () => {
      const notificationData =
        event.notification.data || {};

      const targetUrl = new URL(
        notificationData.url || "/",
        self.location.origin
      );

      // Only allow internal Galaxy navigation.
      if (targetUrl.origin !== self.location.origin) {
        return;
      }

      const clientsList = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true
      });

      const sameOriginClients = clientsList.filter((client) => {
        try {
          return new URL(client.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });

      // Prefer a tab already on the target page to avoid reloading active chats/videos.
      const exactMatch = sameOriginClients.find((client) => client.url === targetUrl.href);
      if (exactMatch) {
        exactMatch.postMessage({
          type: "galaxy:notification-click",
          url: targetUrl.href,
          data: notificationData
        });
        return exactMatch.focus();
      }

      const rootClient = sameOriginClients.find((client) => {
        try {
          return new URL(client.url).pathname === "/";
        } catch {
          return false;
        }
      });

      // Route home-screen style ?open= targets inside the already-open SPA tab.
      const openParam = targetUrl.pathname === "/" ? targetUrl.searchParams.get("open") : null;
      if (rootClient && openParam) {
        rootClient.postMessage({
          type: "galaxy:open-shortcut",
          target: openParam
        });
        return rootClient.focus();
      }

      const existing = rootClient || sameOriginClients[0];
      if (existing) {
        if (typeof existing.navigate === "function") {
          try {
            const navigated = await existing.navigate(targetUrl.href);
            return (navigated || existing).focus();
          } catch {}
        }
        return existing.focus();
      }

      return self.clients.openWindow(targetUrl.href);
    })()
  );
});

console.log("Galaxy Push Notifications V2 loaded.");
