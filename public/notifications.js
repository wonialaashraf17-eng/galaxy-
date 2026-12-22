
let galaxyNotifications = [];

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

  count.textContent = String(unreadCount ?? 0);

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
      const response = await fetch("/api/notifications/read-all", {
        method: "POST",
        credentials: "same-origin"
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
        `/api/notifications/${encodeURIComponent(n.id)}/read`,
        {
          method: "POST",
          credentials: "same-origin"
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
        document.getElementById("notificationPanel").hidden = true;
        document.getElementById("notificationBtn")
          ?.setAttribute("aria-expanded", "false");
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
    const response = await fetch("/api/notifications", {
      credentials: "same-origin"
    });

    if (response.status === 401) {
      count.textContent = "0";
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

(() => {
  const btn = document.getElementById("notificationBtn");
  const panel = document.getElementById("notificationPanel");

  if (btn && panel) {
    btn.setAttribute("aria-expanded", "false");

    btn.addEventListener("click", event => {
      event.stopPropagation();

      const willOpen = panel.hidden;

      panel.hidden = !willOpen;
      btn.setAttribute("aria-expanded", String(willOpen));

      if (willOpen) loadNotifications();
    });

    document.addEventListener("click", event => {
      if (panel.hidden) return;

      if (!panel.contains(event.target) && !btn.contains(event.target)) {
        panel.hidden = true;
        btn.setAttribute("aria-expanded", "false");
      }
    });

    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !panel.hidden) {
        panel.hidden = true;
        btn.setAttribute("aria-expanded", "false");
      }
    });
  }

  loadNotifications();
})();
