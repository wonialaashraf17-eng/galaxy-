/* Galaxy presence: keeps you "online" while the app is open and puts a green dot on the
   profile picture of anyone who is online. Tag any avatar with data-presence="<username>". */
(function () {
  const HEARTBEAT_MS = 30000;
  const REFRESH_MS = 30000;
  const base = () => (typeof GALAXY_API_BASE !== "undefined" ? GALAXY_API_BASE : "");
  const me = () => (typeof currentUser !== "undefined" && currentUser) ? currentUser : null;

  const status = new Map(); // username -> { online, last_seen, at }
  let heartbeatTimer = null;
  let lastBeat = 0;
  let scanTimer = null;
  let refreshing = false;

  function post(path, keepalive) {
    return fetch(base() + path, { method: "POST", credentials: "include", keepalive: Boolean(keepalive) });
  }

  async function beat() {
    if (!me() || document.visibilityState !== "visible") return;
    lastBeat = Date.now();
    try {
      const response = await post("/api/presence/heartbeat");
      if (response.ok) setLocal(me().username, true);
    } catch { /* offline: try again on the next beat */ }
  }

  function away() {
    if (!me()) return;
    try { post("/api/presence/away", true).catch(() => {}); } catch { }
    setLocal(me().username, false);
  }

  function setLocal(username, online) {
    const key = String(username || "").toLowerCase();
    if (!key) return;
    status.set(key, { online, last_seen: new Date().toISOString(), at: Date.now() });
    paint();
  }

  function startHeartbeat() {
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => { beat(); refresh(); }, HEARTBEAT_MS);
    if (Date.now() - lastBeat > 5000) beat();
  }

  function paint(root = document) {
    root.querySelectorAll("[data-presence]").forEach((el) => {
      const info = status.get(String(el.dataset.presence).toLowerCase());
      if (!info) return; // keep any status the server sent with the page
      const online = Boolean(info?.online);
      if (el.dataset.online !== String(online)) {
        el.dataset.online = String(online);
        el.title = online ? "Online" : "";
      }
    });
  }

  async function refresh(force = false) {
    if (!me() || refreshing || !navigator.onLine) return;
    const names = new Set();
    document.querySelectorAll("[data-presence]").forEach((el) => {
      const key = String(el.dataset.presence || "").toLowerCase();
      const info = status.get(key);
      if (key && (force || !info || Date.now() - info.at > REFRESH_MS - 2000)) names.add(key);
    });
    if (!names.size) return paint();
    refreshing = true;
    try {
      const list = [...names].slice(0, 150);
      const response = await fetch(`${base()}/api/presence?u=${encodeURIComponent(list.join(","))}`, { credentials: "include" });
      if (!response.ok) return;
      const data = await response.json();
      const now = Date.now();
      for (const name of list) {
        const info = data.users?.[name];
        status.set(name, { online: Boolean(info?.online), last_seen: info?.last_seen || null, at: now });
      }
      // You are online on this device whenever the app is in front of you.
      if (me() && document.visibilityState === "visible") status.set(me().username.toLowerCase(), { online: true, at: now });
      paint();
    } catch { /* keep the last known dots */ }
    finally { refreshing = false; }
  }

  // New avatars appear whenever a screen renders; colour them from cache and look up the rest.
  const observer = new MutationObserver(() => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => { paint(); refresh(); }, 250);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { startHeartbeat(); refresh(true); }
    else { clearInterval(heartbeatTimer); away(); }
  });
  window.addEventListener("pagehide", away);
  window.addEventListener("online", () => { beat(); refresh(true); });

  // currentUser is filled in by app.js after the session check; wait for it.
  const waitForUser = setInterval(() => {
    if (me()) { clearInterval(waitForUser); startHeartbeat(); refresh(true); }
  }, 1000);

  window.galaxyPresence = {
    get: (username) => status.get(String(username || "").toLowerCase()) || null,
    refresh: () => refresh(true),
    markOnline: (username, online) => setLocal(username, online)
  };
})();
