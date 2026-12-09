async function loadNotifications() {
  try {
    const response = await fetch('/api/notifications');
    const notifications = await response.json();

    const panel =
      document.getElementById('notificationPanel');

    const count =
      document.getElementById('notificationCount');

    count.textContent = notifications.length;

    panel.innerHTML = notifications
      .map(n => `
        <div class="notification">
          ${n.data?.message || n.type}
        </div>
      `)
      .join('');

  } catch (err) {
    console.error(err);
  }
}

loadNotifications();
