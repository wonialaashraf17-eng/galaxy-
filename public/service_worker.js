const CACHE_NAME = "galaxy-v19";
const OFFLINE_URL = "/offline.html";

// Core files cached at install so the app opens instantly and works offline.
const APP_FILES = [
  "/",
  OFFLINE_URL,
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/watch-later.html",

  // Stylesheets
  "/styles.css?v=3",
  "/back-arrow.css",
  "/video-features.css",
  "/video-feed-tabs.css",
  "/creator-profiles.css",
  "/profile-page.css?v=2",
  "/community.css",
  "/chat-features.css",
  "/chat-stability.css?v=3",
  "/chat-composer.css?v=2",
  "/chat-galaxy-theme.css?v=1",
  "/presence.css?v=1",
  "/galaxy-chat-space-sm.webp",
  "/responsive.css?v=2",
  "/watch-later.css?v=2",
  "/pwa.css?v=1",
  "/video-buttons.css?v=1",
  "/discover.css?v=2",
  "/discover-posts.css?v=1",
  "/video-home.css?v=1",
  "/scroll-performance.css?v=1",
  "/galaxy-settings.css?v=1",
  "/notification-bell.css?v=1",

  // Application scripts
  "/socket.io/socket.io.js",
  "/app.js?v=5",
  "/drawer.js?v=4",
  "/chat-stability.js?v=6",
  "/chat-features.js?v=1",
  "/galaxy-settings.js?v=1",
  "/video-personalization.js?v=7",
  "/videos.js?v=6",
  "/community.js?v=4",
  "/profile-page.js?v=7",
  "/discover.js?v=3",
  "/video-playback.js?v=3",
  "/notifications.js?v=4",
  "/watch-later.js?v=2",
  "/presence.js?v=1",
  "/pwa.js?v=2"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      await Promise.allSettled(
        APP_FILES.map(async (file) => {
          const response = await fetch(file, { cache: "no-store" });
          if (response.ok) await cache.put(file, response);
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

      await Promise.all(
        keys
          .filter((key) => key.startsWith("galaxy-") && key !== CACHE_NAME)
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
  if (request.headers.has("range")) return;

  // Never cache Socket.IO's live connection (polling/websocket); only its client script.
  if (url.pathname.startsWith("/socket.io/") && url.pathname !== "/socket.io/socket.io.js") return;

  // Pages: network first so content is fresh, cached copy or offline page when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const preloaded = await event.preloadResponse;
          const response = preloaded || await fetch(request);

          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
          }

          return response;
        } catch {
          return (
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

  // Static files: serve from cache instantly, refresh the cache in the background.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);

      const network = fetch(request)
        .then(async (response) => {
          if (response.ok) await cache.put(request, response.clone());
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
        badge: "/icon-192.png",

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

      for (const client of clientsList) {
        if (
          new URL(client.url).origin === self.location.origin
        ) {
          await client.navigate(targetUrl.href);
          return client.focus();
        }
      }

      return self.clients.openWindow(targetUrl.href);
    })()
  );
});

console.log("Galaxy Push Notifications V2 loaded.");

