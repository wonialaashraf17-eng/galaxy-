
const CACHE_NAME = "galaxy-v8";

const APP_FILES = [
  "/",
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/watch-later.html",

  // Stylesheets
  "/styles.css",
  "/back-arrow.css",
  "/video-features.css",
  "/video-feed-tabs.css",
  "/creator-profiles.css",
  "/community.css",
  "/chat-features.css",
  "/chat-stability.css?v=2",
  "/chat-composer.css?v=2",
  "/responsive.css",
  "/galaxy-videos.css?v=1",
  "/watch-later.css",

  // Application scripts
  "/app.js?v=3",
  "/drawer.js?v=2",
  "/chat-stability.js?v=3",
  "/chat-features.js?v=1",
  "/video-personalization.js?v=4",
  "/videos.js?v=3",
  "/community.js?v=1",
  "/video-playback.js",
  "/notifications.js?v=2",
  "/watch-later.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      await Promise.allSettled(
        APP_FILES.map(async (file) => {
          const response = await fetch(file, {
            cache: "no-store"
          });

          if (response.ok) {
            await cache.put(file, response);
          }
        })
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();

      await Promise.all(
        keys
          .filter(
            (key) =>
              key.startsWith("galaxy-") &&
              key !== CACHE_NAME
          )
          .map((key) => caches.delete(key))
      );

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

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request, {
            cache: "no-store"
          });

          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
          }

          return response;
        } catch {
          return (
            await caches.match(request) ||
            await caches.match("/") ||
            new Response("You are offline. Please reconnect.", {
              headers: {
                "Content-Type": "text/plain"
              }
            })
          );
        }
      })()
    );

    return;
  }

  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request, {
          cache: "no-store"
        });

        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }

        return response;
      } catch {
        return (
          await caches.match(request) ||
          new Response("Resource unavailable offline.", {
            status: 503,
            headers: {
              "Content-Type": "text/plain"
            }
          })
        );
      }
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

