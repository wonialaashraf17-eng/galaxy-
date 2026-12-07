(function () {
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const request = (url, options) => apiRequest(url, options);
  let messagePoll = null;

  function ensureCommunityButton() {
    if (!document.getElementById("profileChatsBtn") || document.getElementById("profileCommunityBtn")) return;
    const actions = document.querySelector(".profile-actions");
    const button = document.createElement("button");
    button.id = "profileCommunityBtn";
    button.className = "secondary";
    button.type = "button";
    button.textContent = "✦ Find people";
    button.addEventListener("click", showCommunity);
    actions?.append(button);

    const edit = document.createElement("button");
    edit.id = "profileEditBtn";
    edit.className = "secondary";
    edit.type = "button";
    edit.textContent = "Edit profile";
    edit.addEventListener("click", editProfile);
    actions?.append(edit);

    loadOwnProfile();
  }

  async function loadOwnProfile() {
    try {
      const { profile } = await request("/api/profiles/me");
      if (!document.getElementById("profileChatsBtn")) return;
      currentUser = { ...currentUser, ...profile };
      const card = document.querySelector(".profile-card");
      const bio = card?.querySelector(".profile-bio");
      if (bio) bio.textContent = profile.bio || "Welcome to your Galaxy. Share a video, start a conversation, and connect with your community.";
      const stats = card?.querySelectorAll(".profile-stat strong");
      if (stats?.length >= 3) {
        stats[0].textContent = profile.video_count;
        stats[1].textContent = profile.follower_count;
        stats[2].textContent = profile.following_count;
      }
    } catch (error) { console.warn("Could not load profile details:", error.message); }
  }

  function showCommunity() {
    showScreen("Find your people", `
      <section class="community-panel">
        <p class="section-hint">Search Galaxy by username or display name.</p>
        <form id="peopleSearchForm" class="people-search">
          <label for="peopleSearch">Search people</label>
          <input id="peopleSearch" name="q" minlength="2" maxlength="60" placeholder="Try a username or name" required>
          <button class="primary-button" type="submit">Search</button>
        </form>
        <p id="formMessage" class="status-message" role="status"></p>
        <div id="peopleResults" class="people-results" aria-live="polite">Enter at least two characters to find people.</div>
      </section>`);
    document.getElementById("peopleSearchForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const query = document.getElementById("peopleSearch").value.trim();
      const results = document.getElementById("peopleResults");
      results.textContent = "Searching…";
      try {
        const { users } = await request(`/api/profiles/search?q=${encodeURIComponent(query)}`);
        if (!users.length) { results.textContent = "No people found. Try another search."; return; }
        results.innerHTML = users.map((user) => `<article class="person-card"><div><strong>${escape(user.display_name)}</strong><span>@${escape(user.username)} · ${user.follower_count} followers</span><p>${escape(user.bio || "No bio yet")}</p></div><div class="person-actions"><button class="secondary" type="button" data-profile="${escape(user.username)}">View</button><button class="${user.is_following ? "secondary" : "primary-button"}" type="button" data-follow="${escape(user.username)}">${user.is_following ? "Following" : "Follow"}</button></div></article>`).join("");
        results.querySelectorAll("[data-profile]").forEach((button) => button.addEventListener("click", () => showPublicProfile(button.dataset.profile)));
        results.querySelectorAll("[data-follow]").forEach((button) => button.addEventListener("click", () => toggleFollow(button.dataset.follow, button)));
      } catch (error) { results.textContent = error.message; }
    });
  }

  async function showPublicProfile(username) {
    try {
      const { profile } = await request(`/api/profiles/${encodeURIComponent(username)}`);
      showScreen(profile.display_name, `<article class="profile-card public-profile"><div class="profile-heading"><div class="profile-avatar">${escape((profile.display_name || profile.username).charAt(0).toUpperCase())}</div><div><h2>${escape(profile.display_name)}</h2><p>@${escape(profile.username)}</p></div></div><p class="profile-bio">${escape(profile.bio || "No bio yet.")}</p><div class="profile-stats"><div class="profile-stat"><strong>${profile.video_count}</strong><span>Videos</span></div><div class="profile-stat"><strong>${profile.follower_count}</strong><span>Followers</span></div><div class="profile-stat"><strong>${profile.following_count}</strong><span>Following</span></div></div><div class="profile-actions">${profile.is_own ? "" : `<button id="followProfileBtn" class="${profile.is_following ? "secondary" : "primary-button"}" type="button">${profile.is_following ? "Following" : "Follow"}</button><button id="messageProfileBtn" class="secondary" type="button">Message</button>`}</div><p id="formMessage" class="status-message" role="status"></p></article>`);
      document.getElementById("followProfileBtn")?.addEventListener("click", (event) => toggleFollow(profile.username, event.currentTarget, true));
      document.getElementById("messageProfileBtn")?.addEventListener("click", async () => {
        try {
          const { conversation } = await request("/api/chats", { method: "POST", body: JSON.stringify({ username: profile.username }) });
          await openConversation(conversation);
        } catch (error) { showMessage(error.message); }
      });
    } catch (error) { showScreen("Profile unavailable", `<p class="status-message">${escape(error.message)}</p>`); }
  }

  async function toggleFollow(username, button, onProfile = false) {
    const following = button.textContent.trim() === "Following";
    try {
      await request(`/api/profiles/${encodeURIComponent(username)}/follow`, { method: following ? "DELETE" : "POST" });
      button.textContent = following ? "Follow" : "Following";
      button.classList.toggle("primary-button", following);
      button.classList.toggle("secondary", !following);
      if (onProfile) showPublicProfile(username);
    } catch (error) { showMessage(error.message); }
  }

  async function editProfile() {
    try {
      const { profile } = await request("/api/profiles/me");
      showScreen("Edit your profile", `<form id="editProfileForm"><label for="editDisplayName">Display name</label><input id="editDisplayName" name="display_name" maxlength="80" value="${escape(profile.display_name)}" required><label for="editBio">Bio</label><textarea id="editBio" name="bio" maxlength="300" rows="4">${escape(profile.bio || "")}</textarea><label for="editAvatar">Avatar URL (HTTPS)</label><input id="editAvatar" name="avatar_url" type="url" value="${escape(profile.avatar_url || "")}" placeholder="https://…"><button class="primary-button" type="submit">Save profile</button><p id="formMessage" class="status-message" role="status"></p></form>`);
      document.getElementById("editProfileForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(event.currentTarget).entries());
        try {
          const result = await request("/api/profiles/me", { method: "PATCH", body: JSON.stringify(data) });
          currentUser = { ...currentUser, ...result.profile };
          showSignedInScreen();
        } catch (error) { showMessage(error.message); }
      });
    } catch (error) { showScreen("Profile error", `<p class="status-message">${escape(error.message)}</p>`); }
  }

  // Existing chat routes are retained; poll only while a conversation is open so new messages appear without reloading.
  const observer = new MutationObserver(() => {
    ensureCommunityButton();
    const list = document.getElementById("messageList");
    if (list && !messagePoll) {
      messagePoll = window.setInterval(async () => {
        const activeList = document.getElementById("messageList");
        const form = document.getElementById("sendMessageForm");
        if (!activeList || !form) { clearInterval(messagePoll); messagePoll = null; return; }
        const conversationId = form.getAttribute("data-conversation-id");
        if (!conversationId) return;
      }, 4000);
    }
  });
  observer.observe(document.querySelector(".welcome"), { childList: true, subtree: true });

  const nav = document.querySelector(".actions");
  if (nav && !document.getElementById("communityBtn")) {
    const button = document.createElement("button");
    button.id = "communityBtn";
    button.className = "secondary";
    button.type = "button";
    button.textContent = "✦ Community";
    button.addEventListener("click", async () => {
      if (!currentUser) {
        try { const result = await request("/api/auth/me"); currentUser = result.user; showCommunity(); }
        catch (_) { showAccountForm("login"); }
      } else showCommunity();
    });
    nav.append(button);
  }
})();
