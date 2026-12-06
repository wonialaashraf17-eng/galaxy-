const welcome = document.querySelector(".welcome");
let currentUser = null;
const VAPID_PUBLIC_KEY =
  "BN3eJbYPzStJWk_65DymTMjMNSY52vkjdpjQv2j_" +
  "aZFoLG3poRybP­BDp­" +
  "p_rgyFhJtIP6yvWZLud­" +
  "owuOSYM";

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

  if (!response.ok) {
    throw new Error(result.error || "Request failed. Please try again.");
  }

  return result;
}

function showAccountForm(mode = "login") {
  const registering = mode === "register";

  showScreen(
    registering ? "Create account" : "Log in",
    `
      <form id="accountForm">
        ${
          registering
            ? `
              <label for="displayName">Display name</label>
              <input id="displayName" name="display_name" maxlength="80">

              <label for="username">Username</label>
              <input id="username" name="username"
                minlength="3" maxlength="30" required>
            `
            : `
              <label for="login">Username or email</label>
              <input id="login" name="login" required>
            `
        }

        ${
          registering
            ? `
              <label for="email">Email</label>
              <input id="email" name="email" type="email"
                maxlength="255" required>
            `
            : ""
        }

        <label for="password">Password</label>
        <input id="password" name="password" type="password"
          minlength="8" maxlength="128" required>

        <button type="submit">${registering ? "Create account" : "Log in"}</button>
        <p id="formMessage" class="status-message" role="status"></p>
      </form>

      <p>
        ${
          registering
            ? `Already registered? <button id="switchMode" class="secondary" type="button">Log in</button>`
            : `New to Galaxy? <button id="switchMode" class="secondary" type="button">Create account</button>`
        }
      </p>
    `
  );

  document.getElementById("switchMode").addEventListener("click", () => {
    showAccountForm(registering ? "login" : "register");
  });

  document.getElementById("accountForm").addEventListener("submit", async (event) => {
    event.preventDefault();

    const form = new FormData(event.currentTarget);
    const data = Object.fromEntries(form.entries());
    const endpoint = registering ? "/api/auth/register" : "/api/auth/login";

    try {
      const result = await apiRequest(endpoint, {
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
    "Welcome to Galaxy",
    `
      <p>
        Signed in as <strong>${escapeHtml(currentUser.display_name)}</strong>
        (@${escapeHtml(currentUser.username)}).
      </p>
      <button id="openChatsBtn" type="button">Open Chats</button>
      <button id="logoutBtn" class="secondary" type="button">Log out</button>
<button id="enableNotificationsBtn" class="secondary" type="button">
  Enable notifications
</button>
      <p id="formMessage" class="status-message" role="status"></p>
    `
  );

  document.getElementById("openChatsBtn").addEventListener("click", loadChats);
document.getElementById("enableNotificationsBtn")
  .addEventListener("click", enablePushNotifications);
  document.getElementById("logoutBtn").addEventListener("click", async () => {
    try {
      await apiRequest("/api/auth/logout", { method: "POST" });
    } finally {
      window.location.reload();
    }
  });
}
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const raw = atob(base64);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

async function enablePushNotifications() {
  showMessage("Starting notification setup…");

  try {
    if (!("serviceWorker" in navigator)) {
      throw new Error("This browser does not support service workers.");
    }

    if (!("PushManager" in window)) {
      throw new Error("This browser does not support push notifications.");
    }

    if (!("Notification" in window)) {
      throw new Error("The Notification API is unavailable.");
    }

    showMessage("Checking service worker registration…");

const registration = await navigator.serviceWorker.getRegistration();

showMessage("Registering service worker…");

const registration = await navigator.serviceWorker.register(
  "/service-worker.js"
);

await navigator.serviceWorker.ready;

showMessage("Service worker registered.");

const worker =
  registration.active ||
  registration.waiting ||
  registration.installing;

if (!worker) {
  throw new Error("Service worker is registered, but has no active, waiting, or installing worker.");
}

showMessage("Service worker state: " + worker.state);

    showMessage("Requesting notification permission…");
    const permission = await Notification.requestPermission();

    if (permission !== "granted") {
      throw new Error("Notification permission: " + permission);
    }

    showMessage("Creating push subscription…");
    const applicationServerKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);

    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey
      });
    }

    showMessage("Saving subscription to Galaxy…");
    await apiRequest("/api/chats/push-subscription", {
      method: "POST",
      body: JSON.stringify(subscription)
    });

    showMessage("Notifications enabled on this device.");
  } catch (error) {
    console.error("Enable notifications failed:", error);
    showMessage("Notification setup failed: " + (error.message || String(error)));
  }
}

async function loadChats() {
  showScreen(
    "Galaxy Chats",
    `
      <form id="newChatForm">
        <label for="chatUsername">Start a chat by username</label>
        <input id="chatUsername" name="username"
          minlength="3" maxlength="30" required>
        <button type="submit">Start chat</button>
      </form>
      <p id="formMessage" class="status-message" role="status"></p>
      <h2>Your conversations</h2>
      <div id="conversationList">Loading conversations…</div>
    `
  );

  document.getElementById("newChatForm").addEventListener("submit", async (event) => {
    event.preventDefault();

    const username = document.getElementById("chatUsername").value.trim();

    try {
      const result = await apiRequest("/api/chats", {
        method: "POST",
        body: JSON.stringify({ username })
      });

      await openConversation(result.conversation);
    } catch (error) {
      showMessage(error.message);
    }
  });

  try {
    const result = await apiRequest("/api/chats");
    const list = document.getElementById("conversationList");

    if (!result.conversations.length) {
      list.textContent = "No conversations yet. Start one using a username above.";
      return;
    }

    list.innerHTML = result.conversations.map((conversation) => {
      const person = conversation.other_user;
      const name =
        person?.display_name ||
        person?.username ||
        conversation.title ||
        "Conversation";
      const preview = conversation.last_message?.content || "No messages yet";

      return `
        <button class="secondary conversation-button"
          type="button"
          data-conversation-id="${escapeHtml(conversation.id)}">
          <strong>${escapeHtml(name)}</strong>
          <span>${escapeHtml(preview)}</span>
        </button>
      `;
    }).join("");

    list.querySelectorAll("[data-conversation-id]").forEach((button) => {
      button.addEventListener("click", () => {
        const conversation = result.conversations.find(
          (item) => String(item.id) === button.dataset.conversationId
        );

        if (conversation) openConversation(conversation);
      });
    });
  } catch (error) {
    document.getElementById("conversationList").textContent = error.message;
  }
}


async function openConversation(conversation) {
  const person = conversation.other_user;

  const name =
    person?.username ||
    person?.display_name ||
    conversation.title ||
    "Conversation";

  showScreen(
    name,
    `
      <div id="messageList">Loading messages…</div>

      <form id="sendMessageForm">
        <label for="messageContent">Message</label>

        <textarea
          id="messageContent"
          name="content"
          maxlength="4000"
          rows="3"
          required
        ></textarea>

        <button type="submit">Send message</button>
      </form>

      <p id="formMessage" class="status-message" role="status"></p>
    `
  );

  async function refreshMessages() {
    const list = document.getElementById("messageList");

    if (!list) return;

    try {
      const result = await apiRequest(
        `/api/chats/${encodeURIComponent(conversation.id)}/messages`
      );

      // Ignore the response if the user has opened another conversation.
      if (!list.isConnected) return;

      if (!Array.isArray(result.messages)) {
        throw new Error("Invalid messages response from server.");
      }

      if (result.messages.length === 0) {
        list.textContent = "No messages yet. Send the first one.";
        return;
      }

      list.innerHTML = result.messages.map((message) => {
  const sender =
    message.sender_display_name ||
    message.sender_username ||
    "User";

  const ownMessage =
    message.is_own === true ||
    (
      currentUser &&
      String(message.sender_id) === String(currentUser.id)
    );

  return `
    <div class="chat-message ${ownMessage ? "own" : ""}">
      <strong>
        ${ownMessage ? "You" : escapeHtml(sender)}
      </strong>

      <p>${escapeHtml(message.content || "")}</p>
    </div>
  `;
}).join("");

      // Scroll after the messages have been rendered.
      list.scrollTop = list.scrollHeight;

    } catch (error) {
      console.error("Failed to load messages:", error);

      if (list.isConnected) {
        list.textContent =
          error.message || "Could not load messages. Please try again.";
      }

      throw error;
    }
  }

  try {
    await refreshMessages();
  } catch (error) {
    showMessage(error.message);
  }

  document.getElementById("sendMessageForm")
    .addEventListener("submit", async (event) => {
      event.preventDefault();

      const input = document.getElementById("messageContent");
      const content = input.value.trim();

      if (!content) return;

      try {
        await apiRequest(
          `/api/chats/${encodeURIComponent(conversation.id)}/messages`,
          {
            method: "POST",
            body: JSON.stringify({ content })
          }
        );

        input.value = "";
        showMessage("");

        await refreshMessages();

      } catch (error) {
        showMessage(error.message);
      }
    });
}

const exploreBtn = document.getElementById("exploreBtn");

if (exploreBtn) {
  exploreBtn.addEventListener("click", () => {
    showScreen(
      "Explore Galaxy",
      "<p>Your Galaxy feed will appear here. Video sharing is the next feature to build.</p>"
    );
  });
}

const chatBtn = document.getElementById("chatBtn");

if (chatBtn) {
  chatBtn.addEventListener("click", loadChats);
}

const accountBtn = document.getElementById("accountBtn");

if (accountBtn) {
  accountBtn.addEventListener("click", () => {
    showAccountForm("login");
  });
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/service-worker.js")
    .then((registration) => {
      console.log("Service worker registered:", registration.scope);
    })
    .catch((error) => {
      console.error("Service worker registration failed:", error);
    });
}