console.log("GALAXY APP.JS LOADED");
const welcome = document.querySelector(".welcome");
let currentUser = null;

// Stories and other independently loaded modules read the authenticated user
// through this shared window property. Keep it linked to the canonical state.
Object.defineProperty(window, "galaxyCurrentUser", {
  configurable: true,
  get: () => currentUser,
  set: (user) => { currentUser = user || null; }
});

async function handleGalaxyGroupInvite() {
  const params=new URLSearchParams(window.location.search);const token=params.get("group_invite");if(!token)return;
  params.delete("group_invite");const rest=params.toString();window.history.replaceState({},"",window.location.pathname+(rest?`?${rest}`:"")+window.location.hash);
  const info=await apiRequest(`/api/chats/invite/${encodeURIComponent(token)}`);
  if(!confirm(`You have been invited to request access to "${info.group.title}" (${info.group.member_count}/50 members). Send a join request to its admins?`))return;
  const result=await apiRequest(`/api/chats/invite/${encodeURIComponent(token)}/request`,{method:"POST"});alert(result.message||"Your join request was sent.");
}

async function restoreGalaxySession() {
  try {
    const result = await apiRequest("/api/auth/me");

     if (result.user) {
  currentUser = result.user;
  console.log("Galaxy session restored.");
  handleGalaxyGroupInvite().catch((error) => console.warn("Group invitation failed:", error.message));
  return true;
}

    currentUser = null;
    return false;
  } catch (error) {
    currentUser = null;
    console.log("No active Galaxy session:", error.message);
    return false;
  }
}


// =====================================
// GALAXY OFFLINE DATABASE
// =====================================

const GALAXY_DB_NAME = "galaxy_offline";
const GALAXY_DB_VERSION = 3;

let galaxyDBPromise = null;

function openGalaxyDB() {
  if (galaxyDBPromise) return galaxyDBPromise;

  galaxyDBPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(
      GALAXY_DB_NAME,
      GALAXY_DB_VERSION
    );

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains("conversations")) {
        db.createObjectStore("conversations", {
          keyPath: "cacheKey"
        });
      }

      if (!db.objectStoreNames.contains("messages")) {
        db.createObjectStore("messages", {
          keyPath: "cacheKey"
        });
      }

      if (!db.objectStoreNames.contains("outbox")) {
        db.createObjectStore("outbox", {
          keyPath: "id"
        });
      }

      if (!db.objectStoreNames.contains("videos")) {
        db.createObjectStore("videos", {
          keyPath: "mode"
        });
      }

      if (!db.objectStoreNames.contains("videoFiles")) {
        db.createObjectStore("videoFiles", {
          keyPath: "videoId"
        });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      galaxyDBPromise = null;
      reject(request.error);
    };
  });

  return galaxyDBPromise;
}

// =====================================
// GALAXY OFFLINE VIDEO STORAGE
// =====================================

async function saveOfflineVideos(mode, videos) {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction("videos", "readwrite");

    transaction.objectStore("videos").put({
      mode,
      videos,
      savedAt: Date.now()
    });

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
  });
}

async function getOfflineVideos(mode = "popular") {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction("videos", "readonly");
    const request = transaction.objectStore("videos").get(mode);

    request.onsuccess = () => {
      resolve(request.result?.videos || []);
    };

    request.onerror = () => reject(request.error);
  });
}

async function saveOfflineVideoFile(videoId, videoUrl, blob) {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction("videoFiles", "readwrite");

    transaction.objectStore("videoFiles").put({
      videoId,
      videoUrl,
      blob,
      savedAt: Date.now()
    });

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
  });
}

async function getOfflineVideoFile(videoId) {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction("videoFiles", "readonly");
    const request = transaction.objectStore("videoFiles").get(videoId);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

function offlineAccountId() {
  if (!currentUser?.id) {
    throw new Error("Please sign in to access your conversations.");
  }

  return String(currentUser.id);
}

async function offlineSave(storeName, value) {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");

    transaction.objectStore(storeName).put(value);

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function offlineGet(storeName, key) {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).get(key);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function offlineDelete(storeName, key) {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");

    transaction.objectStore(storeName).delete(key);

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function offlineGetAll(storeName) {
  const db = await openGalaxyDB();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).getAll();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

async function cacheGalaxyConversations(conversations) {
  const accountId = offlineAccountId();

  for (const conversation of conversations) {
    await offlineSave("conversations", {
      cacheKey: `${accountId}:${conversation.id}`,
      accountId,
      conversationId: String(conversation.id),
      conversation,
      savedAt: Date.now()
    });
  }
}

async function getCachedGalaxyConversations() {
  const accountId = offlineAccountId();
  const records = await offlineGetAll("conversations");

  return records
    .filter(record => record.accountId === accountId)
    .map(record => record.conversation);
}

async function cacheGalaxyMessages(conversationId, messages) {
  const accountId = offlineAccountId();

  await offlineSave("messages", {
    cacheKey: `${accountId}:${conversationId}`,
    accountId,
    conversationId: String(conversationId),
    messages,
    savedAt: Date.now()
  });
}

async function getCachedGalaxyMessages(conversationId) {
  const accountId = offlineAccountId();

  const record = await offlineGet(
    "messages",
    `${accountId}:${conversationId}`
  );

  return record?.messages || null;
}

// =====================================
// GALAXY OFFLINE STATUS
// =====================================

function galaxyIsOnline() {
  return navigator.onLine;
}

window.addEventListener("online", () => {
  console.log("Galaxy connection restored.");
  window.dispatchEvent(new Event("galaxy:online"));
});

window.addEventListener("offline", () => {
  console.log("Galaxy is now offline.");
});

// The server supplies the active VAPID public key so browser subscriptions
// always use the same key pair as push delivery.

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

// Bumped on every screen change so slow async loads never replace a screen the user already opened.
window.galaxyScreenSeq = 0;

function showScreen(title, content) {
  window.galaxyScreenSeq += 1;
  document.body.classList.remove("video-mode");
  welcome.innerHTML = `
    <span class="galaxy-screen-mark" hidden></span>
    <p class="eyebrow">GALAXY</p>
    <h1>${escapeHtml(title)}</h1>
    ${content}
  `;
}

function showMessage(message) {
  const status = document.getElementById("formMessage");
  if (status) status.textContent = message;
}


const GALAXY_API_BASE =
  window.location.hostname === "localhost"
    ? "https://galaxy-i262.onrender.com"
    : "";

async function apiRequest(url, options = {}) {
  const apiUrl = /^https?:\/\//i.test(url)
    ? url
    : `${GALAXY_API_BASE}${url}`;

  const response = await fetch(apiUrl, {
    ...options,
    credentials: "include",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      result.error || "Request failed. Please try again."
    );
  }

  return result;
}


// Short explanation shown above the form, based on what the visitor was trying to open.
const ACCOUNT_FORM_REASONS = {
  chats: "Log in or create an account to message people on Galaxy.",
  community: "Log in or create an account to find people and connect with them."
};

function showAccountForm(mode = "login", reason = "") {
  const registering = mode === "register";
  const intro = ACCOUNT_FORM_REASONS[reason] || (registering
    ? "Join Galaxy to like, comment, chat and share your own videos."
    : "Log in to like, comment, chat and share your own videos.");

  showScreen(
    registering ? "Create account" : "Log in",
    `
      <p class="account-intro">${intro}</p>
      <form id="accountForm">
        ${registering ? `
          <label for="displayName">Display name</label>
          <input id="displayName" name="display_name" maxlength="80" autocomplete="name">
          <label for="username">Username</label>
          <input id="username" name="username" minlength="3" maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" required>
        ` : `
          <label for="login">Username or email</label>
          <input id="login" name="login" autocomplete="username" autocapitalize="none" spellcheck="false" required>
        `}
        ${registering ? `
          <label for="email">Email</label>
          <input id="email" name="email" type="email" maxlength="255" autocomplete="email" required>
        ` : ""}
        <label for="password">Password</label>
        <input id="password" name="password" type="password" minlength="8" maxlength="128" autocomplete="${registering ? "new-password" : "current-password"}" required>
        <button class="primary-button" type="submit">${registering ? "Create account" : "Log in"}</button>
        <p id="formMessage" class="status-message" role="status"></p>
      </form>
      <p>${registering
        ? `Already registered? <button id="switchMode" class="secondary" type="button">Log in</button>`
        : `New to Galaxy? <button id="switchMode" class="secondary" type="button">Create account</button>`}
      </p>
    `
  );

  document.getElementById("switchMode").addEventListener("click", () => {
    showAccountForm(registering ? "login" : "register", reason);
  });

  document.getElementById("accountForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());

    try {
      const result = await apiRequest(registering ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        body: JSON.stringify(data)
      });
      currentUser = result.user;
      updateHomeNav();
      showSignedInScreen();
    } catch (error) {
      showMessage(error.message || "Could not reach Galaxy. Please try again.");
    }
  });
}

function showSignedInScreen() {
  showScreen(
    "Your Galaxy",
    `
      <section class="profile-layout">
        <div>
          <article class="profile-card">
            <div class="profile-heading">
              <div class="profile-avatar" aria-hidden="true">${escapeHtml((currentUser.display_name || currentUser.username || "G").charAt(0).toUpperCase())}</div>
              <div><h2>${escapeHtml(currentUser.display_name || currentUser.username)}</h2><p>@${escapeHtml(currentUser.username)}</p></div>
            </div>
            <p class="profile-bio">Welcome to your Galaxy. Share a video, start a conversation, and connect with your community.</p>
            <div class="profile-actions">
              <button id="profileVideosBtn" class="primary-button" type="button">▶ Share a video</button>
             <button
  id="profileWatchLaterBtn"
  class="secondary"
  type="button">
  🔖 Watch Later
</button>
              <button id="enableNotificationsBtn" class="secondary" type="button">♧ Notifications</button>
              <button id="logoutBtn" class="secondary" type="button">Log out</button>
            </div>
            <div class="profile-stats">
              <div class="profile-stat"><strong>0</strong><span>Videos</span></div>
              <div class="profile-stat"><strong>0</strong><span>Followers</span></div>
              <div class="profile-stat"><strong>0</strong><span>Following</span></div>
            </div>
          </article>
          <article class="profile-card" style="margin-top:16px">
            <h3>Your activity</h3>
            <p class="section-hint">Your weekly insights will appear here as you share and connect.</p>
            <div class="chart-wrap" role="img" aria-label="Activity chart, no activity data yet">
              <div class="chart-empty">Start sharing to build your activity chart</div>
            </div>
            <div class="chart-axis"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>
          </article>
        </div>
        <aside class="profile-card">
          <h3>Creator space</h3>
          <p class="section-hint">Everything you need to get started in your corner of Galaxy.</p>
          <div class="profile-side-list">
            <div class="profile-side-item"><span class="profile-side-icon">▶</span><span><strong>Your videos</strong><small>Build your personal video feed</small></span></div>
            <div class="profile-side-item"><span class="profile-side-icon">◉</span><span><strong>Conversations</strong><small>Catch up with your people</small></span></div>
            <div class="profile-side-item"><span class="profile-side-icon">✧</span><span><strong>Community</strong><small>Your Galaxy is just beginning</small></span></div>
          </div>
          <button id="profileChatsBtn" class="secondary" type="button" style="width:100%;margin-top:16px">Open conversations</button>
          <p id="formMessage" class="status-message" role="status"></p>
        </aside>
      </section>
    `
  );

  document.getElementById("profileVideosBtn").onclick = function () {
  console.log("Galaxy: Opening personalized feed");
  window.showVideoFeed();
};
document.getElementById("profileWatchLaterBtn")
  ?.addEventListener("click", () => {
    window.location.href = "/watch-later.html";
  });
  document.getElementById("profileChatsBtn").addEventListener("click", () => loadChats());
  document.getElementById("enableNotificationsBtn").addEventListener("click", enablePushNotifications);
  document.getElementById("logoutBtn").addEventListener("click", async () => {
    try { await apiRequest("/api/auth/logout", { method: "POST" }); }
    finally { window.location.reload(); }
  });
}

function showVideoFeed() {
  showScreen("Videos", `
    <div class="video-feed" id="videoFeed" aria-label="Full-screen vertical video feed">
      <section class="video-card video-empty">
        <div class="video-top-label">GALAXY VIDEOS</div>
        <div class="video-empty-content">
          <div class="video-empty-icon" aria-hidden="true">▶</div>
          <h2>Your feed, your universe.</h2>
          <p>Galaxy videos are designed for the full screen. Add a clip to preview the immersive vertical player on this device.</p>
          <label class="video-picker"><span aria-hidden="true">＋</span> Choose a video
            <input id="videoPicker" type="file" accept="video/*" aria-label="Choose a video to preview">
          </label>
          <p id="formMessage" class="video-feed-status" role="status"></p>
        </div>
      </section>
    </div>
  `);
  document.body.classList.add("video-mode");

  const picker = document.getElementById("videoPicker");
  picker.addEventListener("change", () => {
    const file = picker.files && picker.files[0];
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      showMessage("Please choose a video file.");
      return;
    }

    const feed = document.getElementById("videoFeed");
    const card = document.createElement("section");
    card.className = "video-card";
    const video = document.createElement("video");
    video.src = URL.createObjectURL(file);
    video.playsInline = true;
    video.loop = true;
    video.muted = true;
    video.setAttribute("aria-label", `Video preview: ${file.name}`);

    const label = document.createElement("div");
    label.className = "video-top-label";
    label.textContent = "GALAXY VIDEOS";
    const meta = document.createElement("div");
    meta.className = "video-meta";
    const title = document.createElement("strong");
    title.textContent = `@${currentUser?.username || "you"}`;
    const caption = document.createElement("p");
    caption.textContent = file.name;
    meta.append(title, caption);

    const controls = document.createElement("div");
    controls.className = "video-controls";
    const likeButton = document.createElement("button");
    likeButton.className = "video-action";
    likeButton.type = "button";
    likeButton.textContent = "♡";
    likeButton.setAttribute("aria-label", "Like video preview");
    likeButton.addEventListener("click", () => {
      const liked = likeButton.classList.toggle("liked");
      likeButton.textContent = liked ? "♥" : "♡";
    });
    controls.append(likeButton);
    card.append(video, label, meta, controls);
    feed.insertBefore(card, feed.firstChild);
    card.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}



let galaxyNativePushListenersReady = false;

async function enableNativePushNotifications(onStatus) {
  const status = (message) => { showMessage(message); try { onStatus?.(message); } catch {} };
  if (!currentUser) throw new Error("Please log in to Galaxy first.");

  const PushNotifications = window.Capacitor?.Plugins?.PushNotifications;
  if (!window.Capacitor?.isNativePlatform?.() || !PushNotifications) {
    throw new Error("Native Galaxy notifications are only available in the installed Android app.");
  }

  status("Checking Android notification permission…");
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive === "prompt" || permission.receive === "prompt-with-rationale") {
    permission = await PushNotifications.requestPermissions();
  }
  if (permission.receive !== "granted") {
    throw new Error("Android notification permission was not granted.");
  }

  if (!galaxyNativePushListenersReady) {
    if (typeof PushNotifications.createChannel === "function") {
      await PushNotifications.createChannel({
        id: "galaxy_messages",
        name: "Galaxy messages",
        description: "New Galaxy messages and call alerts",
        importance: 5,
        visibility: 1,
        sound: "default",
        vibration: true
      });
    }
    await PushNotifications.addListener("pushNotificationReceived", (notification) => {
      const title = notification?.title || "Galaxy";
      const body = notification?.body || "You have a new notification.";
      showMessage(title + ": " + body);
    });
    await PushNotifications.addListener("registration", async (token) => {
      try {
        const value = String(token?.value || "").trim();
        if (!value) throw new Error("Firebase returned an empty device token.");
        const result = await apiRequest("/api/chats/fcm-token", {
          method: "POST",
          body: JSON.stringify({ token: value, platform: "android" })
        });
        if (!result?.ok) throw new Error("Galaxy could not save this Android device.");
        console.log("GALAXY ANDROID PUSH TOKEN REGISTERED.");
        showMessage("Galaxy Android notifications enabled.");
      } catch (error) {
        console.error("Save Android push token failed:", error);
        showMessage("Could not register Android notifications: " + (error.message || String(error)));
      }
    });
    await PushNotifications.addListener("registrationError", (error) => {
      console.error("Firebase device registration failed:", error);
      showMessage("Firebase notification registration failed. Please try again.");
    });
    await PushNotifications.addListener("pushNotificationActionPerformed", (event) => {
      const target = event?.notification?.data?.url;
      if (typeof target === "string" && target.startsWith("/") && !target.startsWith("//")) {
        window.location.assign(target);
      }
    });
    galaxyNativePushListenersReady = true;
  }

  status("Registering this Android device with Firebase…");
  await PushNotifications.register();
  status("Firebase registration started. Galaxy will save your device token when it arrives.");
}

async function enablePushNotifications(onStatus) {
  if (window.Capacitor?.isNativePlatform?.()) {
    try { await enableNativePushNotifications(onStatus); }
    catch (error) {
      console.error("Enable native notifications failed:", error);
      const message = "Notification setup failed: " + (error.message || String(error));
      showMessage(message); try { onStatus?.(message); } catch {}
    }
    return;
  }
  const status = (message) => { showMessage(message); try { onStatus?.(message); } catch {} };
  status("Starting Galaxy notification setup…");

  try {
    if (!("serviceWorker" in navigator)) {
      throw new Error("Service workers are not supported.");
    }

    if (!("PushManager" in window)) {
      throw new Error("Push notifications are not supported.");
    }

    if (!("Notification" in window)) {
      throw new Error("Notification API is unavailable.");
    }

    status("Checking your Galaxy session…");

    if (!currentUser) {
      throw new Error("Please log in to Galaxy first.");
    }

    status("Registering Galaxy service worker…");

    const registration =
      (await window.GalaxyPWA?.register?.()) ||
      (await navigator.serviceWorker.register(
        "/service_worker.js",
        { updateViaCache: "none" }
      ));

    if (!window.GalaxyPWA?.register) {
      await registration.update();
    }

    status("Waiting for Galaxy notification service…");
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Galaxy notification service did not become ready. Please refresh Galaxy and try again.")), 15000))
    ]);

    status("Loading Galaxy push configuration…");
    const pushConfig = await apiRequest("/api/chats/push-config");
    const vapidPublicKey = String(pushConfig?.publicKey || "").trim();
    if (!vapidPublicKey || /[^A-Za-z0-9_-]/.test(vapidPublicKey)) {
      throw new Error("Galaxy push notifications are not configured correctly on the server.");
    }

    status("Checking notification permission…");

    let permission = Notification.permission;

    if (permission === "default") {
      permission = await Notification.requestPermission();
    }

    if (permission !== "granted") {
      throw new Error(
        "Notification permission was not granted: " + permission
      );
    }

    status("Checking device subscription…");

    const applicationServerKey =
      urlBase64ToUint8Array(vapidPublicKey);

    let subscription =
      await registration.pushManager.getSubscription();

    // A browser subscription is bound to the VAPID key used when it was
    // created. Replace it if the server's active public key has changed.
    if (subscription) {
      const existingKey = subscription.options?.applicationServerKey;
      const existingBytes = existingKey ? new Uint8Array(existingKey) : null;
      const sameKey = existingBytes &&
        existingBytes.length === applicationServerKey.length &&
        existingBytes.every((value, index) => value === applicationServerKey[index]);
      if (!sameKey) {
        status("Refreshing this device's Galaxy push subscription…");
        await subscription.unsubscribe();
        subscription = null;
      }
    }

    if (!subscription) {
      status("Creating new device subscription…");

      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey
      });
    }

    status("Saving device subscription…");

    const result = await apiRequest(
      "/api/chats/push-subscription",
      {
        method: "POST",
        body: JSON.stringify(subscription)
      }
    );

    if (!result || result.ok !== true) {
      throw new Error("Galaxy could not confirm your subscription.");
    }

    status("Galaxy notifications enabled successfully!");

    console.log("GALAXY PUSH SUBSCRIPTION SAVED.");

  } catch (error) {
    console.error("Enable notifications failed:", error);

    status("Notification setup failed: " + (error.message || String(error)));
  }
}

// Expose the notification setup action for the separately loaded profile settings UI.
window.enablePushNotifications = enablePushNotifications;

async function loadChats() {
  showScreen("Galaxy Chats", `
    <div class="wa-chat-shell" id="waChatShell">

      <aside class="wa-sidebar">

        <header class="wa-sidebar-header">
          <div>
            <span class="wa-brand-mark">✦</span>
            <strong>Galaxy Chats</strong>
          </div>
          <span>Messages</span>
          <button type="button" class="wa-group-create-trigger wa-group-create-sidebar-trigger" id="waOpenGroupCreationFromList">＋ Create group</button>
        </header>

        <form class="wa-new-chat" id="newChatForm">
          <input
            id="chatUsername"
            name="username"
            placeholder="Username to start a chat"
            minlength="3"
            maxlength="30"
            required
          >
          <button type="submit">New chat</button>
        </form>

        <section class="wa-group-create" aria-labelledby="waCreateGroupHeading">
          <div class="wa-group-create-heading">
            <strong id="waCreateGroupHeading">Create a group chat</strong>
            <span>Chat with multiple people</span>
          </div>
          <form id="newGroupChatForm" class="wa-new-chat wa-group-form">
            <input id="groupChatTitle" name="title" placeholder="Group name" maxlength="80" aria-label="Group name" required>
            <textarea id="groupChatUsernames" name="usernames" rows="2" placeholder="Enter at least 2 usernames, separated by commas" aria-label="Group member usernames" required></textarea>
            <button type="submit">＋ Create group</button>
          </form>
        </section>

        <p id="formMessage" class="status-message"></p>
        <p id="offlineStatus" class="status-message"></p>

        <div class="wa-search">
          <span aria-hidden="true">⌕</span>
          <input
            id="chatSearch"
            type="search"
            placeholder="Search conversations"
            aria-label="Search conversations"
          >
        </div>

        <div class="wa-conversation-list" id="conversationList">
          <p class="wa-empty-list">Loading conversations…</p>
        </div>

      </aside>

      <section class="wa-thread-panel" id="waThreadPanel">
        <div class="wa-welcome">
          <div class="wa-welcome-icon">✦</div>
          <h2>Welcome to Galaxy Chats</h2>
          <p>
            Select a conversation to start messaging.
            Your conversations are all in one place.
          </p>
        </div>
      </section>

    </div>
  `);

  const list = document.getElementById("conversationList");
  const search = document.getElementById("chatSearch");
  const status = document.getElementById("offlineStatus");
  const newChatForm = document.getElementById("newChatForm");

  function showGroupCreation() {
    const shell = document.getElementById("waChatShell");
    const threadPanel = document.getElementById("waThreadPanel");
    shell?.classList.remove("has-conversation");
    if (threadPanel) {
      threadPanel.innerHTML = '<div class="wa-welcome"><div class="wa-welcome-icon">👥</div><h2>Create a group chat</h2><p>Choose a group name and add at least two Galaxy members in the form on the left.</p></div>';
    }
    const form = document.getElementById("newGroupChatForm");
    form?.scrollIntoView({ behavior: "smooth", block: "center" });
    document.getElementById("groupChatTitle")?.focus({ preventScroll: true });
  }

  document.getElementById("waOpenGroupCreationFromList")?.addEventListener("click", showGroupCreation);

  if (!navigator.onLine) {
    status.textContent =
      "Offline mode — showing saved conversations.";
  }

  // Start a new conversation.
  newChatForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (!navigator.onLine) {
      showMessage("You need internet to start a new conversation.");
      return;
    }

    const username =
      document.getElementById("chatUsername").value.trim();

    if (!username) return;

    const submitButton = newChatForm.querySelector("button");
    submitButton.disabled = true;

    try {
      const result = await apiRequest("/api/chats", {
        method: "POST",
        body: JSON.stringify({ username })
      });

      if (!result.conversation) {
        throw new Error("Conversation could not be created.");
      }

      await openConversation(result.conversation);

    } catch (error) {
      showMessage(error.message);
    } finally {
      submitButton.disabled = false;
    }
  });

  const newGroupChatForm = document.getElementById("newGroupChatForm");
  newGroupChatForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!navigator.onLine) {
      showMessage("You need internet to create a group.");
      return;
    }
    const title = document.getElementById("groupChatTitle").value.trim();
    const usernames = document.getElementById("groupChatUsernames").value
      .split(/[,\n]/).map((name) => name.trim()).filter(Boolean);
    const submit = newGroupChatForm.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
      const result = await apiRequest("/api/chats/groups", {
        method: "POST",
        body: JSON.stringify({ title, usernames })
      });
      if (!result.conversation) throw new Error("Group could not be created.");
      newGroupChatForm.reset();
      await openConversation(result.conversation);
    } catch (error) {
      showMessage(error.message);
    } finally {
      submit.disabled = false;
    }
  });

  let conversations = [];

  // Load conversations from the server or offline storage.
  try {
    if (!navigator.onLine) {
      throw new Error("Offline");
    }

    const result = await apiRequest("/api/chats");

    if (!Array.isArray(result.conversations)) {
      throw new Error("Invalid conversations response.");
    }

    conversations = result.conversations;

    try {
      await cacheGalaxyConversations(conversations);
    } catch (cacheError) {
      console.warn(
        "Conversation caching failed:",
        cacheError.message
      );
    }

  } catch (error) {
    console.log("Using cached conversations:", error.message);

    try {
      conversations = await getCachedGalaxyConversations();
    } catch (cacheError) {
      console.error(cacheError);
      conversations = [];
    }
  }

  if (!list.isConnected) return;

  // Render the conversation sidebar.
  function renderConversationList(filter = "") {
    const query = filter.trim().toLowerCase();

    const filtered = conversations.filter((conversation) => {
      const person = conversation.other_user;

      const name = conversation.is_group
        ? (conversation.title || "Group conversation")
        : (person?.display_name || person?.username || conversation.title || "Conversation");

      return name.toLowerCase().includes(query);
    });

    if (!filtered.length) {
      list.innerHTML = `
        <div class="wa-empty-list">
          ${
            conversations.length
              ? "No matching conversations found."
              : "No conversations yet. Start one above."
          }
        </div>
      `;
      return;
    }

    list.innerHTML = filtered.map((conversation) => {
      const person = conversation.other_user;

      const name = conversation.is_group
        ? (conversation.title || "Group conversation")
        : (person?.display_name || person?.username || conversation.title || "Conversation");

      const preview =
        conversation.last_message?.content ||
        "No messages yet";

      const initial = conversation.is_group
        ? (conversation.avatar_url ? `<img src="${escapeHtml(conversation.avatar_url)}" alt="" loading="lazy">` : "👥")
        : escapeHtml(name.charAt(0).toUpperCase());

      const time = conversation.last_message?.created_at
        ? new Date(
            conversation.last_message.created_at
          ).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit"
          })
        : "";

      return `
        <button
          class="wa-chat-row"
          type="button"
          data-conversation-id="${escapeHtml(conversation.id)}"
        >
          <span class="wa-avatar">${initial}</span>

          <span class="wa-chat-copy">
            <strong>${escapeHtml(name)}</strong>
            <small>${escapeHtml(preview)}</small>
          </span>

          <time>${escapeHtml(time)}</time>
        </button>
      `;
    }).join("");

    list.querySelectorAll("[data-conversation-id]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          const conversation = conversations.find(
            (item) =>
              String(item.id) === button.dataset.conversationId
          );

          if (conversation) {
            openConversation(conversation);
          }
        });
      });
  }

  // Search conversations.
  search.addEventListener("input", () => {
    renderConversationList(search.value);
  });

  renderConversationList();
}

let galaxySyncInProgress = false;

async function getGalaxyOutbox() {
  if (!currentUser?.id) return [];

  const records = await offlineGetAll("outbox");

  return records.filter(
    (item) => String(item.accountId) === String(currentUser.id)
  );
}

function isValidGalaxyMessageId(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(id || ""));
}

function createGalaxyMessageId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join("-");
}

async function saveGalaxyOutboxMessage(conversationId, content) {
  if (!currentUser?.id) {
    throw new Error("Please log in before sending messages.");
  }

  const message = {
    id: createGalaxyMessageId(),
    accountId: String(currentUser.id),
    conversationId: String(conversationId),
    content,
    createdAt: Date.now(),
    status: "pending",
    attempts: 0,
    lastError: null
  };

  await offlineSave("outbox", message);
  return message;
}

async function updateGalaxyOutboxMessage(id, changes) {
  const existing = await offlineGet("outbox", id);
  if (!existing) return;

  await offlineSave("outbox", {
    ...existing,
    ...changes
  });
}


async function syncGalaxyOutbox() {
  if (galaxySyncInProgress || !navigator.onLine || !currentUser?.id) {
    return;
  }

  galaxySyncInProgress = true;

  try {
    const messages = await getGalaxyOutbox();

    for (let message of messages) {
  if (message.status === "sent") continue;

  // Repair older queued messages with invalid IDs.
  if (!isValidGalaxyMessageId(message.id)) {
    const oldId = message.id;

    message = {
      ...message,
      id: createGalaxyMessageId(),
      status: "pending"
    };

    await offlineSave("outbox", message);
    await offlineDelete("outbox", oldId);
  }
      if (message.status === "sent") continue;

      await updateGalaxyOutboxMessage(message.id, {
        status: "sending",
        lastError: null
      });

      try {
        console.log("FRONTEND MESSAGE ID:", {
          id: message.id,
          validUUID: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(message.id)
        });

        await apiRequest(
          `/api/chats/${encodeURIComponent(message.conversationId)}/messages`,
          {
            method: "POST",
            body: JSON.stringify({
              content: message.content,
              client_message_id: message.id
            })
          }
        );

        await updateGalaxyOutboxMessage(message.id, {
          status: "sent",
          attempts: (message.attempts || 0) + 1,
          sentAt: Date.now(),
          lastError: null
        });

      } catch (error) {
        console.error("MESSAGE SYNC ERROR:", error);

        await updateGalaxyOutboxMessage(message.id, {
          status: "failed",
          attempts: (message.attempts || 0) + 1,
          lastError: error.message
        });

        if (!navigator.onLine) break;
      }
    }
  } finally {
    galaxySyncInProgress = false;
  }
}



async function openConversation(conversation) {
  const person = conversation.other_user;

  const name = conversation.is_group
    ? (conversation.title || "Group conversation")
    : (person?.display_name || person?.username || conversation.title || "Conversation");

  const shell = document.getElementById("waChatShell");
  const threadPanel = document.getElementById("waThreadPanel");

  if (!shell || !threadPanel) {
    console.error("Galaxy chat layout could not be found.");
    return;
  }

  shell.classList.add("has-conversation");

  const safeName = escapeHtml(name);
  const initial = conversation.is_group ? "👥" : escapeHtml(name.charAt(0).toUpperCase());
  const groupAvatar = conversation.avatar_url ? `<img src="${escapeHtml(conversation.avatar_url)}" alt="" loading="lazy">` : initial;

  threadPanel.innerHTML = `
    <section class="wa-thread">
      <header class="wa-thread-header" data-is-group="${conversation.is_group ? "true" : "false"}">
        <button
          class="wa-back-to-list"
          id="waBackToList"
          type="button"
          aria-label="Back to conversations"
        >‹</button>

        <span class="wa-avatar">${groupAvatar}</span>

        <div class="wa-thread-name">
          <strong id="waThreadTitle">${safeName}</strong>
          <small id="waThreadSubtitle">${conversation.is_group ? `Group · ${conversation.member_count || conversation.group_members?.length || "Several"} members` : "Galaxy conversation"}</small>
        </div>
        <button type="button" class="wa-group-create-trigger" id="waOpenGroupCreation">＋ Group</button>
        ${conversation.is_group ? '<button type="button" class="wa-group-manage-trigger" id="waManageGroup">Group info</button>' : ""}
      </header>

      ${conversation.is_group ? `
      <section class="wa-group-management" id="waGroupManagement" hidden>
        <form id="waGroupDetailsForm" class="wa-group-details-form">
          <label>Group name<input id="waGroupTitle" maxlength="80" required></label>
          <label>Description<textarea id="waGroupDescription" maxlength="500" rows="2" placeholder="What is this group about?"></textarea></label>
          <label>Group picture URL<input id="waGroupAvatarUrl" type="url" placeholder="https://…" inputmode="url"></label>
          <button type="submit" id="waSaveGroupDetails">Save group details</button>
        </form>
        <div class="wa-group-add">
          <strong>Add a member</strong>
          <form id="waAddGroupMemberForm"><input id="waAddGroupUsername" maxlength="30" placeholder="Galaxy username" required><button type="submit">Add</button></form>
        </div>
        <div class="wa-group-invitations">
          <strong>Invite people to this group</strong>
          <button type="button" id="waCreateGroupInvite">Create 7-day invitation link</button>
          <div id="waGroupInviteResult" hidden><input id="waGroupInviteUrl" type="url" readonly aria-label="Invitation link"><button type="button" id="waCopyGroupInvite">Copy link</button></div>
          <div id="waGroupInviteList" class="wa-group-members" aria-live="polite"></div>
        </div>
        <div class="wa-group-requests">
          <div class="wa-group-member-heading"><strong>Join requests</strong><span id="waGroupRequestCount">0</span></div>
          <div id="waGroupJoinRequests" class="wa-group-members" aria-live="polite"></div>
        </div>
        <div class="wa-group-member-heading"><strong>Members</strong><span id="waGroupMemberCount"></span></div>
        <div id="waGroupMembers" class="wa-group-members" aria-live="polite"></div>
        <div class="wa-group-audit"><strong>Management history</strong><div id="waGroupAuditLog" class="wa-group-members" aria-live="polite"></div></div>
        <p id="waGroupManagementStatus" role="status"></p>
      </section>
      ` : ""}

      <div class="wa-message-list" id="waMessageList">
        <p class="wa-empty-thread">Loading messages…</p>
      </div>

      <p class="wa-status" id="waChatStatus" aria-live="polite"></p>

      <section class="wa-galaxy-ai" id="waGalaxyAi" aria-label="Galaxy AI assistant">
        <button type="button" class="wa-ai-launch" id="waAiLaunch" aria-expanded="false" aria-controls="waAiPanel">✦ <span>Galaxy AI</span></button>
        <div class="wa-ai-panel" id="waAiPanel" hidden>
          <header><div><strong>✦ Galaxy AI</strong><small>Your private assistant</small></div><button type="button" id="waAiClose" aria-label="Close Galaxy AI">×</button></header>
          <p class="wa-ai-privacy">Only the question you send is shared with the AI. Your conversation history is not automatically shared.</p>
          <div class="wa-ai-transcript" id="waAiTranscript" aria-live="polite"><p class="wa-ai-welcome">Hi! Ask me a question or get help writing a message.</p></div>
          <form id="waAiForm"><textarea id="waAiPrompt" maxlength="4000" rows="2" placeholder="Ask Galaxy AI…" required></textarea><button type="submit" id="waAiSend">Ask</button></form>
          <p class="wa-ai-status" id="waAiStatus" role="status"></p>
        </div>
      </section>
      <form class="wa-composer" id="waComposer">
        <textarea
          id="waMessageInput"
          name="content"
          maxlength="4000"
          rows="1"
          placeholder="Message"
          aria-label="Write a message"
          required
        ></textarea>

        <button class="wa-send" type="submit" aria-label="Send message">
          ➤
        </button>
      </form>
    </section>
  `;

  const list = document.getElementById("waMessageList");
  const input = document.getElementById("waMessageInput");
  const composer = document.getElementById("waComposer");
  const status = document.getElementById("waChatStatus");
  const aiLaunch = document.getElementById("waAiLaunch");
  const aiPanel = document.getElementById("waAiPanel");
  const aiPrompt = document.getElementById("waAiPrompt");
  const aiTranscript = document.getElementById("waAiTranscript");
  const aiStatus = document.getElementById("waAiStatus");
  aiLaunch.addEventListener("click", () => {
    const opening = aiPanel.hidden;
    aiPanel.hidden = !opening;
    aiLaunch.setAttribute("aria-expanded", String(opening));
    if (opening) aiPrompt.focus();
  });
  document.getElementById("waAiClose").addEventListener("click", () => {
    aiPanel.hidden = true;
    aiLaunch.setAttribute("aria-expanded", "false");
  });
  document.getElementById("waAiForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const prompt = aiPrompt.value.trim();
    if (!prompt) return;
    const ask = document.getElementById("waAiSend");
    const question = document.createElement("p");
    question.className = "wa-ai-question";
    question.textContent = prompt;
    aiTranscript.append(question);
    aiPrompt.value = "";
    ask.disabled = true;
    aiStatus.textContent = "Galaxy AI is thinking…";
    try {
      const result = await apiRequest(`/api/ai/chat/${encodeURIComponent(conversation.id)}`, {
        method: "POST",
        body: JSON.stringify({ prompt })
      });
      const answer = document.createElement("p");
      answer.className = "wa-ai-answer";
      answer.textContent = result.reply || "I couldn't generate a reply. Please try again.";
      aiTranscript.append(answer);
      aiStatus.textContent = "";
    } catch (error) {
      aiStatus.textContent = error.message || "Galaxy AI is temporarily unavailable.";
    } finally {
      ask.disabled = false;
      aiTranscript.scrollTop = aiTranscript.scrollHeight;
    }
  });

  if (conversation.is_group) {
    const manageButton = document.getElementById("waManageGroup");
    const management = document.getElementById("waGroupManagement");
    const groupStatus = document.getElementById("waGroupManagementStatus");
    const groupMembers = document.getElementById("waGroupMembers");
    let groupInfo = null;

    async function loadGroupInvites() {
      const result = await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/invites`);
      const target = document.getElementById("waGroupInviteList");
      target.innerHTML = result.invites.length ? result.invites.map((invite) => {
        const expired = new Date(invite.expires_at).getTime() <= Date.now();
        const revoked = Boolean(invite.revoked_at);
        const status = revoked ? "Revoked" : expired ? "Expired" : "Active";
        return `<article class="wa-group-member"><div><strong>Invite · ${status}</strong><small>${Number(invite.use_count)} / ${Number(invite.max_uses)} requests · expires ${new Date(invite.expires_at).toLocaleDateString()}</small></div>${!revoked && !expired ? `<div class="wa-group-member-actions"><button type="button" data-group-revoke-invite="${escapeHtml(invite.id)}">Revoke</button></div>` : ""}</article>`;
      }).join("") : "<p>No invitation links created yet.</p>";
    }

    async function loadGroupJoinRequests() {
      const result = await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/join-requests`);
      document.getElementById("waGroupRequestCount").textContent = String(result.requests.length);
      document.getElementById("waGroupJoinRequests").innerHTML = result.requests.length ? result.requests.map((r) => `
        <article class="wa-group-member"><div><strong>${escapeHtml(r.display_name || r.username)}</strong><small>@${escapeHtml(r.username)}</small></div>
        <div class="wa-group-member-actions"><button type="button" data-group-request="${escapeHtml(r.id)}" data-decision="approve">Approve</button><button type="button" data-group-request="${escapeHtml(r.id)}" data-decision="reject">Reject</button></div></article>`).join("") : "<p>No pending join requests.</p>";
    }

    async function loadGroupAuditLog() {
      const result = await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/audit-log`);
      const target = document.getElementById("waGroupAuditLog");
      target.innerHTML = result.events.length ? result.events.map((event) => {
        const actor = event.actor_username || "Former member";
        const targetUser = event.target_username ? ` · @${escapeHtml(event.target_username)}` : "";
        const duration = event.details?.hours ? ` · ${Number(event.details.hours)} hours` : "";
        return `<article class="wa-group-member"><div><strong>${escapeHtml(actor)} · ${escapeHtml(String(event.action).replaceAll("_", " "))}</strong><small>${escapeHtml(new Date(event.created_at).toLocaleString())}${targetUser}${escapeHtml(duration)}</small></div></article>`;
      }).join("") : "<p>No management actions recorded yet.</p>";
    }

    async function loadGroupInfo() {
      const result = await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/group-info`);
      groupInfo = result.group;
      const ownerOrAdmin = ["owner", "admin"].includes(groupInfo.my_role);
      const isOwner = groupInfo.my_role === "owner";
      document.getElementById("waGroupTitle").value = groupInfo.title || "";
      document.getElementById("waGroupDescription").value = groupInfo.description || "";
      document.getElementById("waGroupAvatarUrl").value = groupInfo.avatar_url || "";
      document.getElementById("waGroupTitle").disabled = !ownerOrAdmin;
      document.getElementById("waGroupDescription").disabled = !ownerOrAdmin;
      document.getElementById("waGroupAvatarUrl").disabled = !ownerOrAdmin;
      document.getElementById("waSaveGroupDetails").hidden = !ownerOrAdmin;
      document.getElementById("waAddGroupMemberForm").hidden = !ownerOrAdmin;
      document.getElementById("waGroupMemberCount").textContent = `${groupInfo.member_count} members`;
      document.querySelector(".wa-group-invitations").hidden = !ownerOrAdmin;
      document.querySelector(".wa-group-requests").hidden = !ownerOrAdmin;
      document.querySelector(".wa-group-audit").hidden = !ownerOrAdmin;
      if (ownerOrAdmin) { await Promise.all([loadGroupJoinRequests(), loadGroupInvites(), loadGroupAuditLog()]); }
      document.getElementById("waThreadTitle").textContent = groupInfo.title;
      document.getElementById("waThreadSubtitle").textContent = `Group · ${groupInfo.member_count} members · ${groupInfo.my_role}`;
      const avatar = threadPanel.querySelector(".wa-thread-header .wa-avatar");
      avatar.innerHTML = groupInfo.avatar_url ? `<img src="${escapeHtml(groupInfo.avatar_url)}" alt="" loading="lazy">` : "👥";
      groupMembers.innerHTML = groupInfo.members.map((member) => {
        const isMe = String(member.id) === String(currentUser?.id);
        const canRemove = !isMe && (isOwner || (groupInfo.my_role === "admin" && member.role === "member"));
        const canChangeRole = isOwner && member.role !== "owner";
        const canTransfer = isOwner && !isMe;
        const muted = member.muted_until && new Date(member.muted_until) > new Date();
        const suspended = member.suspended_until && new Date(member.suspended_until) > new Date();
        const canRestrict = !isMe && (isOwner || (groupInfo.my_role === "admin" && member.role === "member"));
        const restrictionText = suspended ? ` · Suspended until ${new Date(member.suspended_until).toLocaleString()}` : muted ? ` · Muted until ${new Date(member.muted_until).toLocaleString()}` : "";
        return `
          <article class="wa-group-member">
            <span class="wa-avatar">${escapeHtml((member.display_name || member.username || "G").charAt(0).toUpperCase())}</span>
            <div><strong>${escapeHtml(member.display_name || member.username)}</strong><small>@${escapeHtml(member.username)} · ${escapeHtml(member.role)}${escapeHtml(restrictionText)}</small></div>
            <div class="wa-group-member-actions">
              ${canChangeRole ? `<button type="button" data-group-role="${escapeHtml(member.id)}" data-next-role="${member.role === "admin" ? "member" : "admin"}">${member.role === "admin" ? "Remove admin" : "Make admin"}</button>` : ""}
              ${canTransfer ? `<button type="button" data-group-transfer="${escapeHtml(member.id)}">Make owner</button>` : ""}
              ${canRestrict ? `<button type="button" data-group-restrict="${escapeHtml(member.id)}" data-action="mute">Mute 24h</button><button type="button" data-group-restrict="${escapeHtml(member.id)}" data-action="suspend">Suspend 24h</button>${muted || suspended ? `<button type="button" data-group-restrict="${escapeHtml(member.id)}" data-action="clear">Clear restriction</button>` : ""}` : ""}
              ${canRemove ? `<button type="button" data-group-remove="${escapeHtml(member.id)}">Remove</button>` : ""}
              ${isMe && !isOwner ? `<button type="button" data-group-remove="${escapeHtml(member.id)}">Leave group</button>` : ""}
            </div>
          </article>`;
      }).join("");
    }

    document.getElementById("waCreateGroupInvite").addEventListener("click", async (event) => {
      const button=event.currentTarget;button.disabled=true;groupStatus.textContent="Creating invitation…";
      try{const r=await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/invites`,{method:"POST"});document.getElementById("waGroupInviteUrl").value=r.invite.url;document.getElementById("waGroupInviteResult").hidden=false;groupStatus.textContent="Invitation link created. It expires in 7 days.";}
      catch(e){groupStatus.textContent=e.message||"Could not create invitation.";}finally{button.disabled=false;}
    });
    document.getElementById("waGroupInviteList").addEventListener("click",async(event)=>{
      const button=event.target.closest("[data-group-revoke-invite]");if(!button)return;
      if(!confirm("Revoke this invitation link?"))return;button.disabled=true;
      try{await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/invites/${encodeURIComponent(button.dataset.groupRevokeInvite)}`,{method:"DELETE"});groupStatus.textContent="Invitation revoked.";await loadGroupInvites();}
      catch(e){groupStatus.textContent=e.message||"Could not revoke invitation.";button.disabled=false;}
    });
    document.getElementById("waCopyGroupInvite").addEventListener("click",async()=>{
      const input=document.getElementById("waGroupInviteUrl");try{await navigator.clipboard.writeText(input.value);groupStatus.textContent="Invitation link copied.";}catch{input.select();groupStatus.textContent="Select and copy the invitation link.";}
    });
    document.getElementById("waGroupJoinRequests").addEventListener("click",async(event)=>{
      const button=event.target.closest("[data-group-request]");if(!button)return;button.disabled=true;
      try{await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/join-requests/${encodeURIComponent(button.dataset.groupRequest)}`,{method:"PATCH",body:JSON.stringify({decision:button.dataset.decision})});groupStatus.textContent=button.dataset.decision==="approve"?"Join request approved.":"Join request rejected.";await loadGroupInfo();}
      catch(e){groupStatus.textContent=e.message||"Could not review request.";button.disabled=false;}
    });

    manageButton.addEventListener("click", async () => {
      management.hidden = !management.hidden;
      if (!management.hidden) {
        groupStatus.textContent = "Loading group details…";
        try { await loadGroupInfo(); groupStatus.textContent = ""; }
        catch (error) { groupStatus.textContent = error.message || "Could not load group details."; }
      }
    });

    document.getElementById("waGroupDetailsForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = document.getElementById("waSaveGroupDetails");
      button.disabled = true;
      groupStatus.textContent = "Saving…";
      try {
        const result = await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/group-info`, {
          method: "PATCH",
          body: JSON.stringify({
            title: document.getElementById("waGroupTitle").value.trim(),
            description: document.getElementById("waGroupDescription").value.trim(),
            avatar_url: document.getElementById("waGroupAvatarUrl").value.trim()
          })
        });
        conversation.title = result.group.title;
        conversation.description = result.group.description;
        conversation.avatar_url = result.group.avatar_url;
        await loadGroupInfo();
        groupStatus.textContent = "Group details saved.";
      } catch (error) { groupStatus.textContent = error.message || "Could not save group details."; }
      finally { button.disabled = false; }
    });

    document.getElementById("waAddGroupMemberForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = event.currentTarget.querySelector("button");
      button.disabled = true;
      groupStatus.textContent = "Adding member…";
      try {
        await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/group-members`, {
          method: "POST",
          body: JSON.stringify({ username: document.getElementById("waAddGroupUsername").value.trim() })
        });
        document.getElementById("waAddGroupUsername").value = "";
        await loadGroupInfo();
        groupStatus.textContent = "Member added.";
      } catch (error) { groupStatus.textContent = error.message || "Could not add member."; }
      finally { button.disabled = false; }
    });

    groupMembers.addEventListener("click", async (event) => {
      const roleButton = event.target.closest("[data-group-role]");
      const removeButton = event.target.closest("[data-group-remove]");
      const transferButton = event.target.closest("[data-group-transfer]");
      const restrictionButton = event.target.closest("[data-group-restrict]");
      try {
        if (roleButton) {
          await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/group-members/${encodeURIComponent(roleButton.dataset.groupRole)}/role`, {
            method: "PATCH", body: JSON.stringify({ role: roleButton.dataset.nextRole })
          });
          groupStatus.textContent = "Member role updated.";
        } else if (removeButton) {
          const isSelf = removeButton.dataset.groupRemove === String(currentUser?.id);
          if (!confirm(isSelf ? "Leave this group?" : "Remove this member from the group?")) return;
          await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/group-members/${encodeURIComponent(removeButton.dataset.groupRemove)}`, { method: "DELETE" });
          if (isSelf) { shell.classList.remove("has-conversation"); threadPanel.innerHTML = ""; return; }
          groupStatus.textContent = "Member removed.";
        } else if (restrictionButton) {
          const action = restrictionButton.dataset.action;
          const label = action === "clear" ? "Clear this member's restrictions?" : `${action === "mute" ? "Mute" : "Suspend"} this member for 24 hours?`;
          if (!confirm(label)) return;
          await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/group-members/${encodeURIComponent(restrictionButton.dataset.groupRestrict)}/restriction`, { method: "PATCH", body: JSON.stringify({ action, hours: 24 }) });
          groupStatus.textContent = action === "clear" ? "Member restriction cleared." : `Member ${action}d for 24 hours.`;
        } else if (transferButton) {
          if (!confirm("Transfer group ownership to this member? You will become an administrator.")) return;
          await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/transfer-ownership`, {
            method: "POST", body: JSON.stringify({ user_id: transferButton.dataset.groupTransfer })
          });
          groupStatus.textContent = "Group ownership transferred.";
        } else return;
        await loadGroupInfo();
      } catch (error) { groupStatus.textContent = error.message || "Group action failed."; }
    });
  }

  const sendButton = composer.querySelector(".wa-send");

  document.getElementById("waBackToList").addEventListener("click", () => {
    shell.classList.remove("has-conversation");

    threadPanel.innerHTML = `
      <div class="wa-welcome">
        <div class="wa-welcome-icon">✦</div>
        <h2>Welcome to Galaxy Chats</h2>
        <p>Select a conversation to start messaging. Your conversations are all in one place.</p>
      </div>
    `;
  });

  document.getElementById("waOpenGroupCreation").addEventListener("click", showGroupCreation);

  let serverMessages = [];

  async function renderMessages(messages) {
    if (!list.isConnected) return;

    const queued = await getGalaxyOutbox();

    const chatQueue = queued.filter(
      item => String(item.conversationId) === String(conversation.id)
    );

    const serverIds = new Set(
      messages.map(message => message.client_message_id).filter(Boolean)
    );

    for (const item of chatQueue) {
      if (item.status === "sent" && serverIds.has(item.id)) {
        await updateGalaxyOutboxMessage(item.id, {
          removeAfterConfirmation: true
        });
      }
    }

    const combined = messages.map(message => ({
      ...message,
      local: false
    }));

    for (const item of chatQueue) {
      if (serverIds.has(item.id)) continue;

      combined.push({
        id: item.id,
        client_message_id: item.id,
        sender_id: currentUser?.id,
        content: item.content,
        created_at: new Date(item.createdAt).toISOString(),
        local: true,
        localStatus: item.status
      });
    }

    combined.sort(
      (a, b) =>
        new Date(a.created_at).getTime() -
        new Date(b.created_at).getTime()
    );

    if (!combined.length) {
      list.innerHTML = `
        <p class="wa-empty-thread">
          No messages yet. Send the first one.
        </p>
      `;
      return;
    }

    list.innerHTML = combined.map(message => {
      const ownMessage =
        message.local ||
        message.is_own === true ||
        String(message.sender_id) === String(currentUser?.id);

      const sender =
        message.sender_display_name ||
        message.sender_username ||
        "User";

      const time = message.created_at
        ? new Date(message.created_at).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit"
          })
        : "";

      const localStatus = message.local
        ? escapeHtml(message.localStatus || "Pending")
        : "";

      return `
        <article class="wa-message ${ownMessage ? "own" : ""}">
          ${ownMessage ? "" : `
            <strong class="wa-sender">${escapeHtml(sender)}</strong>
          `}

          <p>${escapeHtml(message.content || "")}</p>

          <footer>
            ${localStatus ? `<small>${localStatus}</small>` : ""}
            <time>${escapeHtml(time)}</time>
          </footer>
        </article>
      `;
    }).join("");

    
requestAnimationFrame(() => {
  if (list.isConnected) {
    list.scrollTo({
      top: list.scrollHeight,
      behavior: "auto"
    });
  }
});

} // End of renderMessages()

async function refreshMessages() {
    try {
      if (!navigator.onLine) {
        throw new Error("Offline");
      }

      const result = await apiRequest(
        `/api/chats/${encodeURIComponent(conversation.id)}/messages`
      );

      if (!Array.isArray(result.messages)) {
        throw new Error("Invalid messages response.");
      }

      serverMessages = result.messages;

      try {
        await cacheGalaxyMessages(conversation.id, serverMessages);
      } catch (cacheError) {
        console.warn(
          "Could not cache messages:",
          cacheError.message
        );
      }

      await renderMessages(serverMessages);
      status.textContent = "Online";

    } catch (error) {
      console.log("Loading saved messages:", error.message);

      try {
        const cached = await getCachedGalaxyMessages(conversation.id);

        if (cached !== null) {
          serverMessages = cached;
          await renderMessages(cached);
          status.textContent =
            "Offline mode — showing saved messages.";
        } else {
          serverMessages = [];
          await renderMessages([]);
          status.textContent =
            "Offline — no saved messages yet.";
        }

      } catch (cacheError) {
        list.textContent = "Could not load saved messages.";
        status.textContent = "Offline";
      }
    }
  }

  composer.addEventListener("submit", async event => {
    event.preventDefault();

    const content = input.value.trim();

    if (!content) return;

    if (content.length > 4000) {
      status.textContent = "Message is too long.";
      return;
    }

    sendButton.disabled = true;

    try {
      const queuedMessage = await saveGalaxyOutboxMessage(
        conversation.id,
        content
      );

      input.value = "";
      status.textContent = "Message saved as pending.";

      await renderMessages(serverMessages);

      if (navigator.onLine) {
        await syncGalaxyOutbox();
        await refreshMessages();

        const updated = await offlineGet(
          "outbox",
          queuedMessage.id
        );

        status.textContent =
          updated?.status === "sent"
            ? "Message sent."
            : "Message saved, but sending has not completed.";
      }

    } catch (error) {
      console.error("GALAXY MESSAGE FAILURE:", error);
      status.textContent = "Error: " + error.message;

    } finally {
      sendButton.disabled = false;
      input.focus();
    }
  });

  // Allow Enter to send; use Shift + Enter for a new line.
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });

  // Remove the previous online handler before adding a new one.
  if (window.galaxyChatOnlineHandler) {
    window.removeEventListener(
      "online",
      window.galaxyChatOnlineHandler
    );
  }

  window.galaxyChatOnlineHandler = async () => {
    await syncGalaxyOutbox();
    await refreshMessages();
  };

  window.addEventListener(
    "online",
    window.galaxyChatOnlineHandler
  );

  await refreshMessages();

  if (navigator.onLine) {
    await syncGalaxyOutbox();
    await refreshMessages();
  }
}


// =====================================
// GALAXY HOMEPAGE BUTTON CONNECTIONS
// =====================================

const exploreBtn = document.getElementById("exploreBtn");
const chatBtn = document.getElementById("chatBtn");
const accountBtn = document.getElementById("accountBtn");
const profileBtn = document.getElementById("profileBtn");

// Explore videos
if (exploreBtn) {
  exploreBtn.addEventListener("click", () => {
    showVideoFeed();
  });
}

// Log in
if (accountBtn) {
  accountBtn.addEventListener("click", () => {
    if (currentUser) {
      showSignedInScreen();
    } else {
      showAccountForm("login");
    }
  });
}

// Open chats
if (chatBtn) {
  chatBtn.addEventListener("click", () => {
    if (currentUser) {
      loadChats();
    } else {
      showAccountForm("login", "chats");
    }
  });
}

// My profile
if (profileBtn) {
  profileBtn.addEventListener("click", () => {
    if (currentUser) {
      showSignedInScreen();
    } else {
      showAccountForm("login");
    }
  });
}

console.log("Galaxy homepage buttons connected.");

// =====================================
// RESTORE GALAXY LOGIN SESSION
// =====================================

// Shortcuts (pwa.js) wait for this so "Profile" doesn't open Log in while the session is still loading.
let resolveGalaxySession = () => {};
window.galaxySessionReady = new Promise((resolve) => { resolveGalaxySession = resolve; });

// Galaxy opens straight into the video feed (there is no separate landing page).
// Links that open another screen (?open=chats, ?boost=…) are handled by pwa.js / discover.js instead.
document.addEventListener("DOMContentLoaded", async () => {
  const params = new URLSearchParams(window.location.search);
  const opensElsewhere = (params.get("open") && params.get("open") !== "videos") || params.has("boost");

  // Do not leave the whole app behind a slow Render/Neon session check.
  // Render the normal feed immediately, then restore the cookie session in
  // the background. Deep links still wait for session restoration because
  // their destination may require the authenticated user.
  if (!opensElsewhere && typeof window.showVideoFeed === "function") {
    void window.showVideoFeed();
  }

  if (navigator.onLine) await restoreGalaxySession();
  updateHomeNav();
  resolveGalaxySession(Boolean(currentUser));

  if (opensElsewhere && typeof window.showVideoFeed === "function") {
    return;
  }
});

// Show "Profile" when signed in and "Log in" when signed out in the top bar.
function updateHomeNav() {
  const signedIn = Boolean(currentUser);
  const profile = document.getElementById("profileBtn");
  const account = document.getElementById("accountBtn");
  if (profile) profile.hidden = !signedIn;
  if (account) account.hidden = signedIn;
}
window.galaxyUpdateHomeNav = updateHomeNav;
