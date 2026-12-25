
let galaxyNotifications = [];
const notificationsApi = (path) => `${typeof GALAXY_API_BASE === "string" ? GALAXY_API_BASE : ""}${path}`;

function notificationMessage(n) {
  return (
    n.data?.message ||
    n.data?.body ||
    n.type ||
    "New notification"
  );
}

function renderNotifications(notifications, unreadCount) {
  const panel = document.getElementById("notificationPanel");
  const count = document.getElementById("notificationCount");

  if (!panel || !count) return;

  galaxyNotifications = Array.isArray(notifications)
    ? notifications
    : [];

  setBellCount(unreadCount ?? 0);

  panel.replaceChildren();

  if (!galaxyNotifications.length) {
    const empty = document.createElement("div");
    empty.className = "notification";
    empty.textContent = "No notifications yet.";
    panel.append(empty);
    return;
  }

  const header = document.createElement("div");
  header.className = "notification-header";

  const heading = document.createElement("strong");
  heading.textContent = "Notifications";

  const markAll = document.createElement("button");
  markAll.type = "button";
  markAll.textContent = "Mark all as read";

  markAll.addEventListener("click", async () => {
    try {
      const response = await fetch(notificationsApi("/api/notifications/read-all"), {
        method: "POST",
        credentials: "include"
      });

      if (!response.ok) throw new Error("Could not update notifications.");

      galaxyNotifications = galaxyNotifications.map(n => ({
        ...n,
        is_read: true
      }));

      renderNotifications(galaxyNotifications, 0);
    } catch (error) {
      console.error(error);
    }
  });

  header.append(heading, markAll);
  panel.append(header);

  for (const n of galaxyNotifications) {
    const item = document.createElement("button");

    item.type = "button";
    item.className = n.is_read
      ? "notification"
      : "notification unread";

    item.textContent = notificationMessage(n);

    
item.addEventListener("click", async () => {
  if (!n.is_read) {
    try {
      const response = await fetch(
        notificationsApi(`/api/notifications/${encodeURIComponent(n.id)}/read`),
        {
          method: "POST",
          credentials: "include"
        }
      );

      if (!response.ok) {
        throw new Error("Could not mark notification as read.");
      }

      n.is_read = true;

      // Update unread count immediately.
      const unread = galaxyNotifications.filter(
        notification => !notification.is_read
      ).length;

      renderNotifications(galaxyNotifications, unread);

    } catch (error) {
      console.error(error);
      return;
    }
  }

  // Open the exact conversation when this is a chat notification.
  const conversationId = n.data?.conversation_id;

  if (conversationId && window.galaxyChats?.openConversationById) {
    try {
      const opened = await window.galaxyChats.openConversationById(
        conversationId
      );

      if (opened) {
        closeNotificationPanel();
        return;
      }
    } catch (error) {
      console.error("Could not open conversation:", error);
    }
  }

  // Fallback for other notification types.
  const target = n.data?.url || "/";

  try {
    const url = new URL(target, window.location.origin);

    if (url.origin !== window.location.origin) return;

    window.location.assign(url.href);
  } catch (error) {
    console.error("Invalid notification URL:", error);
  }
});

    panel.append(item);
  }
}

async function loadNotifications() {
  const panel = document.getElementById("notificationPanel");
  const count = document.getElementById("notificationCount");

  if (!panel || !count) return;

  try {
    const response = await fetch(notificationsApi("/api/notifications"), {
      credentials: "include"
    });

    if (response.status === 401) {
      setBellCount(0);
      panel.replaceChildren();

      const notice = document.createElement("div");
      notice.className = "notification";
      notice.textContent = "Log in to view your notifications.";

      panel.append(notice);
      return;
    }

    if (!response.ok) {
      throw new Error(`Request failed (${response.status})`);
    }

    const result = await response.json();

    renderNotifications(
      result.notifications,
      result.unread_count
    );

  } catch (error) {
    console.error("Could not load notifications:", error);
  }
}

// ---------- Bell: only shown when there's something new ----------
let galaxyBellCount = 0;

function setBellCount(value) {
  const btn = document.getElementById("notificationBtn");
  const count = document.getElementById("notificationCount");
  const panel = document.getElementById("notificationPanel");
  if (!btn || !count) return;

  const next = Math.max(0, Number(value) || 0);
  const grew = next > galaxyBellCount;
  galaxyBellCount = next;

  count.textContent = next > 99 ? "99+" : String(next);
  btn.setAttribute("aria-label", next ? `Notifications, ${next} new` : "Notifications");
  btn.classList.toggle("has-new", next > 0);

  // Keep it on screen while the panel is open, even after everything is read.
  btn.hidden = next === 0 && (!panel || panel.hidden);
  window.GalaxyPWA?.setAppBadge?.(next);

  if (grew) {
    btn.classList.remove("bell-pop");
    void btn.offsetWidth;
    btn.classList.add("bell-pop");
  }
}

async function markNotificationsSeen() {
  if (!galaxyBellCount) return;
  try {
    const response = await fetch(notificationsApi("/api/notifications/read-all"), { method: "POST", credentials: "include" });
    if (response.ok) {
      galaxyBellCount = 0;
      window.GalaxyPWA?.setAppBadge?.(0);
    }
  } catch {}
}

function closeNotificationPanel() {
  const btn = document.getElementById("notificationBtn");
  const panel = document.getElementById("notificationPanel");
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  btn?.setAttribute("aria-expanded", "false");
  setBellCount(galaxyBellCount);
}

let galaxyBellTimer = null;
let galaxyBellSignedOut = false;

async function checkNewNotifications() {
  if (document.visibilityState === "hidden") return;
  try {
    const response = await fetch(notificationsApi("/api/notifications/unread-count"), { credentials: "include" });
    if (response.status === 401) {
      galaxyBellSignedOut = true;
      setBellCount(0);
      return;
    }
    galaxyBellSignedOut = false;
    if (!response.ok) return;
    const result = await response.json();
    setBellCount(result.unread_count);
  } catch (_error) {
    // Offline or the server is waking up; try again on the next tick.
  }
}

function scheduleBellChecks() {
  clearTimeout(galaxyBellTimer);
  // Check often while signed in, rarely while signed out (in case they log in).
  galaxyBellTimer = setTimeout(async () => {
    await checkNewNotifications();
    scheduleBellChecks();
  }, galaxyBellSignedOut ? 120000 : 30000);
}

(() => {
  const btn = document.getElementById("notificationBtn");
  const panel = document.getElementById("notificationPanel");

  if (btn && panel) {
    btn.hidden = true;
    btn.setAttribute("aria-expanded", "false");

    btn.addEventListener("click", event => {
      event.stopPropagation();

      if (!panel.hidden) return closeNotificationPanel();

      panel.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      // Opening the bell counts as seeing what's new, so it hides again once the panel closes.
      loadNotifications().finally(markNotificationsSeen);
    });

    document.addEventListener("click", event => {
      if (panel.hidden) return;

      if (!panel.contains(event.target) && !btn.contains(event.target)) {
        closeNotificationPanel();
      }
    });

    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !panel.hidden) {
        closeNotificationPanel();
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkNewNotifications();
  });
  window.addEventListener("focus", checkNewNotifications);
  window.addEventListener("online", checkNewNotifications);
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (event.data?.type === "galaxy:notification") checkNewNotifications();
  });

  // After log in or log out, check again once the session settles.
  Promise.resolve(window.galaxySessionReady).then(checkNewNotifications);
  checkNewNotifications();
  scheduleBellChecks();
  window.GalaxyNotifications = { refresh: checkNewNotifications };
})();
