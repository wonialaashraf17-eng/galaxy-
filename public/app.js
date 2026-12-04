const welcome = document.querySelector(".welcome");

function showScreen(title, content) {
  welcome.innerHTML = `
    <button id="backBtn" class="secondary">← Back</button>
    <p class="eyebrow">GALAXY</p>
    <h1>${title}</h1>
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
              <input id="username" name="username" minlength="3" maxlength="30" required>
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
              <input id="email" name="email" type="email" maxlength="255" required>
            `
            : ""
        }

        <label for="password">Password</label>
        <input id="password" name="password" type="password" minlength="8" maxlength="128" required>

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
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(data)
      });

      const result = await response.json();

      if (!response.ok) {
        showMessage(result.error || "Could not complete the request.");
        return;
      }

      const user = result.user;
      showScreen(
        "Welcome to Galaxy",
        `<p>Signed in as <strong>${escapeHtml(user.display_name)}</strong> (@${escapeHtml(user.username)}).</p>
         <button id="logoutBtn" class="secondary" type="button">Log out</button>`
      );

      document.getElementById("logoutBtn").addEventListener("click", async () => {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin"
        });
        window.location.reload();
      });
    } catch (error) {
      showMessage("Could not reach Galaxy. Please try again.");
    }
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

document.getElementById("exploreBtn").addEventListener("click", () => {
  showScreen(
    "Explore Galaxy",
    "<p>Your Galaxy feed will appear here. Video sharing is the next feature to build.</p>"
  );
});

document.getElementById("chatBtn").addEventListener("click", () => {
  showScreen(
    "Galaxy Chats",
    "<p>Your conversations will appear here. Messaging is the next feature to build.</p>"
  );
});

document.getElementById("accountBtn").addEventListener("click", () => {
  showAccountForm("login");
});

if (typeof io === "function") {
  const socket = io();

  socket.on("connect", () => console.log("Connected to Galaxy server."));
  socket.on("disconnect", () => console.log("Disconnected from Galaxy server."));
}
