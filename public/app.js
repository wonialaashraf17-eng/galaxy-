const welcome = document.querySelector(".welcome");
let currentUser = null;
const VAPID_PUBLIC_KEY = "BGusyu7zzlnOySixY4ZqFQLWE3vf2G9tTO0lDiP5tnaVKucwjgv-PsYrH08_yeO5nYkWsfs9rKlX3wncOWyzYpo";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function showScreen(title, content) {
  document.body.classList.remove("video-mode");
  welcome.innerHTML = `
    <button id="backBtn" class="secondary" type="button">← Back</button>
    <p class="eyebrow">GALAXY</p>
    <h1>${escapeHtml(title)}</h1>
    ${content}
  `;

  document.getElementById("backBtn").addEventListener("click", () => {
    window.location.reload();
  });
}

function showMessage(message) {
  const status = document.getElementById("formMessage");
  if (status) status.textContent = message;
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Request failed. Please try again.");
  return result;
}

function showAccountForm(mode = "login") {
  const registering = mode === "register";

  showScreen(
    registering ? "Create account" : "Log in",
    `
      <form id="accountForm">
        ${registering ? `
          <label for="displayName">Display name</label>
          <input id="displayName" name="display_name" maxlength="80">
          <label for="username">Username</label>
          <input id="username" name="username" minlength="3" maxlength="30" required>
        ` : `
          <label for="login">Username or email</label>
          <input id="login" name="login" required>
        `}
        ${registering ? `
          <label for="email">Email</label>
          <input id="email" name="email" type="email" maxlength="255" required>
        ` : ""}
        <label for="password">Password</label>
        <input id="password" name="password" type="password" minlength="8" maxlength="128" required>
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
    showAccountForm(registering ? "login" : "register");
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

  document.getElementById("profileVideosBtn").addEventListener("click", showVideoFeed);
  document.getElementById("profileChatsBtn").addEventListener("click", loadChats);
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
    video.controls = true;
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
    const muteButton = document.createElement("button");
    muteButton.className = "video-action";
    muteButton.type = "button";
    muteButton.textContent = "♫";
    muteButton.setAttribute("aria-label", "Toggle video sound");
    muteButton.addEventListener("click", () => {
      video.muted = !video.muted;
      muteButton.textContent = video.muted ? "♫" : "♪";
    });
    const likeButton = document.createElement("button");
    likeButton.className = "video-action";
    likeButton.type = "button";
    likeButton.textContent = "♡";
    likeButton.setAttribute("aria-label", "Like video preview");
    likeButton.addEventListener("click", () => {
      const liked = likeButton.classList.toggle("liked");
      likeButton.textContent = liked ? "♥" : "♡";
    });
    controls.append(muteButton, likeButton);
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

async function enablePushNotifications() {
  showMessage("Starting notification setup…");
  try {
    if (!("serviceWorker" in navigator)) throw new Error("This browser does not support service workers.");
    if (!("PushManager" in window)) throw new Error("This browser does not support push notifications.");
    if (!("Notification" in window)) throw new Error("The Notification API is unavailable.");

    showMessage("Registering service worker…");
    const registration = await navigator.serviceWorker.register("/service_worker.js");
    await navigator.serviceWorker.ready;
    if (!VAPID_PUBLIC_KEY || /[^A-Za-z0-9_-]/.test(VAPID_PUBLIC_KEY)) {
      throw new Error("The VAPID public key is invalid. Check its configured value.");
    }

    showMessage("Requesting notification permission…");
    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw new Error("Notification permission: " + permission);
    showMessage("Creating push subscription…");
    const applicationServerKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });

    showMessage("Saving subscription to Galaxy…");
    await apiRequest("/api/chats/push-subscription", { method: "POST", body: JSON.stringify(subscription) });
    showMessage("Notifications enabled on this device.");
  } catch (error) {
    console.error("Enable notifications failed:", error);
    showMessage("Notification setup failed: " + (error.message || String(error)));
  }
}

async function loadChats() {
  showScreen("Galaxy Chats", `
    <form id="newChatForm">
      <label for="chatUsername">Start a chat by username</label>
      <input id="chatUsername" name="username" minlength="3" maxlength="30" required>
      <button class="primary-button" type="submit">Start chat</button>
    </form>
    <p id="formMessage" class="status-message" role="status"></p>
    <h2>Your conversations</h2>
    <div id="conversationList">Loading conversations…</div>
  `);

  document.getElementById("newChatForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = document.getElementById("chatUsername").value.trim();
    try {
      const result = await apiRequest("/api/chats", { method: "POST", body: JSON.stringify({ username }) });
      await openConversation(result.conversation);
    } catch (error) { showMessage(error.message); }
  });

  try {
    const result = await apiRequest("/api/chats");
    const list = document.getElementById("conversationList");
    if (!Array.isArray(result.conversations) || result.conversations.length === 0) {
      list.textContent = "No conversations yet. Start one using a username above.";
      return;
    }
    list.innerHTML = result.conversations.map((conversation) => {
      const person = conversation.other_user;
      const name = person?.display_name || person?.username || conversation.title || "Conversation";
      const preview = conversation.last_message?.content || "No messages yet";
      return `<button class="secondary conversation-button" type="button" data-conversation-id="${escapeHtml(conversation.id)}"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(preview)}</span></button>`;
    }).join("");
    list.querySelectorAll("[data-conversation-id]").forEach((button) => {
      button.addEventListener("click", () => {
        const conversation = result.conversations.find((item) => String(item.id) === button.dataset.conversationId);
        if (conversation) openConversation(conversation);
      });
    });
  } catch (error) {
    const list = document.getElementById("conversationList");
    if (list) list.textContent = error.message;
  }
}

async function openConversation(conversation) {
  const person = conversation.other_user;
  const name = person?.username || person?.display_name || conversation.title || "Conversation";
  showScreen(name, `
    <div id="messageList">Loading messages…</div>
    <form id="sendMessageForm">
      <label for="messageContent">Message</label>
      <textarea id="messageContent" name="content" maxlength="4000" rows="3" required></textarea>
      <button class="primary-button" type="submit">Send message</button>
    </form>
    <p id="formMessage" class="status-message" role="status"></p>
  `);

  async function refreshMessages() {
    const list = document.getElementById("messageList");
    if (!list) return;
    try {
      const result = await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/messages`);
      if (!list.isConnected) return;
      if (!Array.isArray(result.messages)) throw new Error("Invalid messages response from server.");
      if (result.messages.length === 0) {
        list.textContent = "No messages yet. Send the first one.";
        return;
      }
      list.innerHTML = result.messages.map((message) => {
        const sender = message.sender_display_name || message.sender_username || "User";
        const ownMessage = message.is_own === true || (currentUser && String(message.sender_id) === String(currentUser.id));
        return `<div class="chat-message ${ownMessage ? "own" : ""}"><strong>${ownMessage ? "You" : escapeHtml(sender)}</strong><p>${escapeHtml(message.content || "")}</p></div>`;
      }).join("");
      list.scrollTop = list.scrollHeight;
    } catch (error) {
      console.error("Failed to load messages:", error);
      if (list.isConnected) list.textContent = error.message || "Could not load messages. Please try again.";
      throw error;
    }
  }

  try { await refreshMessages(); } catch (error) { showMessage(error.message); }
  document.getElementById("sendMessageForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = document.getElementById("messageContent");
    const content = input.value.trim();
    if (!content) return;
    try {
      await apiRequest(`/api/chats/${encodeURIComponent(conversation.id)}/messages`, { method: "POST", body: JSON.stringify({ content }) });
      input.value = "";
      showMessage("");
      await refreshMessages();
    } catch (error) { showMessage(error.message); }
  });
}

const exploreBtn = document.getElementById("exploreBtn");
if (exploreBtn) exploreBtn.addEventListener("click", showVideoFeed);
const chatBtn = document.getElementById("chatBtn");
if (chatBtn) chatBtn.addEventListener("click", loadChats);
const accountBtn = document.getElementById("accountBtn");
if (accountBtn) accountBtn.addEventListener("click", () => showAccountForm("login"));
const profileBtn = document.getElementById("profileBtn");
if (profileBtn) profileBtn.addEventListener("click", () => currentUser ? showSignedInScreen() : showAccountForm("login"));

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/service_worker.js")
    .then((registration) => console.log("Service worker registered:", registration.scope))
    .catch((error) => console.error("Service worker registration failed:", error));
}
