function renderNotifications(notifications) {
  const panel = document.getElementById('notificationPanel');
  const count = document.getElementById('notificationCount');
  if (!panel || !count) return;

  const list = Array.isArray(notifications) ? notifications : [];
  const unread = list.filter((n) => !n.is_read).length;
  count.textContent = String(unread);

  panel.replaceChildren();

  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'notification';
    empty.textContent = 'No notifications yet.';
    panel.append(empty);
    return;
  }

  for (const n of list) {
    const item = document.createElement('div');
    item.className = n.is_read ? 'notification' : 'notification unread';
    item.textContent = n.data?.message || n.type || 'New notification';
    panel.append(item);
  }
}

async function loadNotifications() {
  const panel = document.getElementById('notificationPanel');
  const count = document.getElementById('notificationCount');
  if (!panel || !count) return;

  try {
    const response = await fetch('/api/notifications', {
      credentials: 'same-origin'
    });

    if (response.status === 401) {
      count.textContent = '0';
      panel.replaceChildren();
      const notice = document.createElement('div');
      notice.className = 'notification';
      notice.textContent = 'Log in to view your notifications.';
      panel.append(notice);
      return;
    }

    if (!response.ok) {
      throw new Error(`Request failed (${response.status})`);
    }

    const notifications = await response.json();
    renderNotifications(notifications);
  } catch (err) {
    console.error('Could not load notifications:', err);
  }
}

(() => {
  const btn = document.getElementById('notificationBtn');
  const panel = document.getElementById('notificationPanel');

  if (btn && panel) {
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const willOpen = panel.hidden;
      panel.hidden = !willOpen;
      btn.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) loadNotifications();
    });

    document.addEventListener('click', (event) => {
      if (panel.hidden) return;
      if (!panel.contains(event.target) && !btn.contains(event.target)) {
        panel.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !panel.hidden) {
        panel.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  loadNotifications();
})();
