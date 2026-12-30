(function () {
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function avatar(profile, sizeClass = "") {
    const name = profile.display_name || profile.username || "Galaxy creator";
    const photo = String(profile.avatar_url || "");
    const safePhoto = /^https:\/\//i.test(photo) ? photo : "";
    const me = typeof currentUser !== "undefined" && currentUser ? String(currentUser.username || "").toLowerCase() : "";
    const tag = profile.username && String(profile.username).toLowerCase() !== me ? ` data-presence="${escape(profile.username)}"` : "";
    return `<div class="creator-avatar ${sizeClass}"${tag}>${safePhoto ? `<img src="${escape(safePhoto)}" alt="${escape(name)} profile photo" loading="lazy">` : `<span>${escape(name.trim().charAt(0).toUpperCase() || "G")}</span>`}</div>`;
  }

  async function checkSession() {
    try { const result = await apiRequest("/api/auth/me"); currentUser = result.user; }
    catch (_) { currentUser = null; }
  }

  function addCommunityNavigation() {
    const nav = document.querySelector(".actions");
    if (!nav || document.getElementById("communityBtn")) return;
    const button = document.createElement("button");
    button.id = "communityBtn"; button.className = "galaxy-home-pill"; button.type = "button"; button.innerHTML = '<span aria-hidden="true">✦</span> Community';
    button.addEventListener("click", async () => { await checkSession(); currentUser ? window.showCommunity?.() : showAccountForm("login", "community"); });
    nav.insertBefore(button, document.getElementById("profileBtn"));
  }

  function updateProfileActions() {
    const actions = document.querySelector(".profile-actions");
    if (!actions || !document.getElementById("profileChatsBtn")) return;
    if (!document.getElementById("profileCommunityBtn")) {
      const community = document.createElement("button");
      community.id = "profileCommunityBtn"; community.className = "secondary"; community.type = "button"; community.textContent = "✦ Find people";
      community.addEventListener("click", () => window.showCommunity?.()); actions.append(community);
      const edit = document.createElement("button");
      edit.id = "profileEditBtn"; edit.className = "secondary"; edit.type = "button"; edit.textContent = "Edit profile";
      edit.addEventListener("click", editProfile); actions.append(edit);
    }
    loadOwnProfile();
  }

  async function loadOwnProfile() {
    try {
      const { profile } = await apiRequest("/api/profiles/me");
      currentUser = { ...currentUser, ...profile };
      const card = document.querySelector(".profile-card");
      const bio = card?.querySelector(".profile-bio");
      if (bio) bio.textContent = profile.bio || "Welcome to your Galaxy. Share a video, start a conversation, and connect with your community.";
      const oldAvatar = card?.querySelector(".profile-avatar");
      if (oldAvatar) oldAvatar.outerHTML = avatar(profile, "creator-avatar-profile");
      const stats = card?.querySelectorAll(".profile-stat strong");
      if (stats?.length >= 3) { stats[0].textContent = profile.video_count; stats[1].textContent = profile.follower_count; stats[2].textContent = profile.following_count; }
      if (card && !document.getElementById("ownCreatorVideos")) {
        card.insertAdjacentHTML("afterend", '<article class="profile-card creator-section" id="ownCreatorVideos"><h3>Your videos</h3><div class="creator-video-grid" data-video-grid>Loading videos…</div></article>');
      }
      loadCreatorVideos(profile.username, true);
      addConnectionButtons(card, profile.username);
    } catch (error) { console.warn("Could not load profile details:", error.message); }
  }

  function addConnectionButtons(card, username) {
    const stats = card?.querySelector(".profile-stats");
    if (!stats || stats.dataset.connectionsBound) return;
    stats.dataset.connectionsBound = "true";
    stats.querySelectorAll(".profile-stat").forEach((stat, index) => {
      if (index === 0) return;
      stat.tabIndex = 0;
      stat.setAttribute("role", "button");
      stat.setAttribute("aria-label", `View ${index === 1 ? "followers" : "following"}`);
      const open = () => showConnections(username, index === 1 ? "followers" : "following");
      stat.addEventListener("click", open);
      stat.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } });
    });
  }

  function personCard(user) {
    return `<article class="person-card">${avatar(user)}<div class="person-copy"><strong>${escape(user.display_name || user.username)}</strong><span>@${escape(user.username)} · ${Number(user.follower_count || 0)} followers${Number(user.mutual_count || 0) ? ` · ${Number(user.mutual_count)} mutual` : ""}</span><p>${escape(user.bio || "No bio yet")}</p></div><div class="person-actions"><button class="secondary" type="button" data-profile="${escape(user.username)}">View</button><button class="${user.is_following ? "secondary" : "primary-button"}" type="button" data-follow="${escape(user.username)}">${user.is_following ? "Following" : "Follow"}</button></div></article>`;
  }

  function bindPeopleCards(results) {
    results.querySelectorAll("[data-profile]").forEach((button) => button.addEventListener("click", () => showPublicProfile(button.dataset.profile)));
    results.querySelectorAll("[data-follow]").forEach((button) => button.addEventListener("click", () => toggleFollow(button.dataset.follow, button)));
  }

  async function loadCreatorSuggestions() {
    const results = document.getElementById("peopleResults");
    if (!results) return;
    results.textContent = "Finding creators you may like…";
    try {
      const { users } = await apiRequest("/api/profiles/suggestions");
      if (!document.getElementById("peopleResults")) return;
      if (!users.length) { results.textContent = "You're all caught up. Search for people to discover more creators."; return; }
      results.innerHTML = `<div class="people-suggestions-heading"><strong>Creators to discover</strong><span>People with shared connections and active communities</span></div>${users.map(personCard).join("")}`;
      bindPeopleCards(results);
    } catch (error) { results.textContent = error.message || "Could not load suggestions."; }
  }

  function showCommunity() {
    showScreen("Find your people", `<section class="community-panel"><p class="section-hint">Discover creators, find shared connections, and grow your Galaxy community.</p><form id="peopleSearchForm" class="people-search"><label for="peopleSearch">Search people</label><input id="peopleSearch" name="q" minlength="2" maxlength="60" placeholder="Try a username or name" required><button class="primary-button" type="submit">Search</button></form><p id="formMessage" class="status-message" role="status"></p><div id="peopleResults" class="people-results" aria-live="polite">Loading creator suggestions…</div></section>`);
    loadCreatorSuggestions();
    document.getElementById("peopleSearchForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const query = document.getElementById("peopleSearch").value.trim();
      const results = document.getElementById("peopleResults"); results.textContent = "Searching…";
      try {
        const { users } = await apiRequest(`/api/profiles/search?q=${encodeURIComponent(query)}`);
        if (!users.length) { results.textContent = "No people found. Try another search."; return; }
        results.innerHTML = users.map(personCard).join("");
        bindPeopleCards(results);
      } catch (error) { results.textContent = error.message; }
    });
  }

  async function showPublicProfile(username) {
    if (window.GalaxyProfile) return window.GalaxyProfile.open(username);
    try {
      const { profile } = await apiRequest(`/api/profiles/${encodeURIComponent(username)}`);
      showScreen(profile.display_name, `<section class="creator-profile"><article class="profile-card public-profile"><div class="creator-profile-heading">${avatar(profile, "creator-avatar-large")}<div><p class="creator-handle">@${escape(profile.username)}</p><h2>${escape(profile.display_name)}</h2></div></div><p class="profile-bio">${escape(profile.bio || "No bio yet.")}</p><div class="profile-stats"><button class="profile-stat" type="button" data-connection="videos"><strong>${profile.video_count}</strong><span>Videos</span></button><button class="profile-stat" type="button" data-connection="followers"><strong>${profile.follower_count}</strong><span>Followers</span></button><button class="profile-stat" type="button" data-connection="following"><strong>${profile.following_count}</strong><span>Following</span></button></div><div class="profile-actions">${profile.is_own ? "" : `<button id="followProfileBtn" class="${profile.is_following ? "secondary" : "primary-button"}" type="button">${profile.is_following ? "Following" : "Follow"}</button><button id="messageProfileBtn" class="secondary" type="button">Message</button>`}</div><p id="formMessage" class="status-message" role="status"></p></article><article class="profile-card creator-section"><h3 id="creatorContentTitle">${profile.is_own ? "Pinned and recent videos" : "Videos"}</h3><div class="creator-video-grid" data-video-grid>Loading videos…</div></article></section>`);
      document.getElementById("followProfileBtn")?.addEventListener("click", (event) => toggleFollow(profile.username, event.currentTarget, true));
      document.getElementById("messageProfileBtn")?.addEventListener("click", async () => {
        try { const { conversation } = await apiRequest("/api/chats", { method: "POST", body: JSON.stringify({ username: profile.username }) }); await openConversation(conversation); }
        catch (error) { showMessage(error.message); }
      });
      document.querySelectorAll("[data-connection]").forEach((button) => button.addEventListener("click", () => button.dataset.connection === "videos" ? loadCreatorVideos(profile.username, profile.is_own) : showConnections(profile.username, button.dataset.connection)));
      await loadCreatorVideos(profile.username, profile.is_own);
    } catch (error) { showScreen("Profile unavailable", `<p class="status-message">${escape(error.message)}</p>`); }
  }

  async function loadCreatorVideos(username, isOwn) {
    const grid = document.querySelector("[data-video-grid]");
    if (!grid) return;
    try {
      const { videos } = await apiRequest(`/api/profiles/${encodeURIComponent(username)}/videos`);
      if (!videos.length) { grid.innerHTML = '<p class="creator-empty">No videos shared yet.</p>'; return; }
      grid.innerHTML = videos.map((video) => `<article class="creator-video ${video.is_pinned ? "pinned" : ""}"><div class="creator-video-media"><video src="${escape(video.video_url)}" muted playsinline preload="metadata" aria-label="Video: ${escape(video.caption || "Creator video")}"></video>${video.is_pinned ? '<span class="pinned-badge">Pinned</span>' : ""}</div><p>${escape(video.caption || "Untitled video")}</p><small>♥ ${video.like_count} · comments ${video.comment_count}</small>${isOwn ? `<button type="button" class="secondary creator-pin-button" data-pin-video="${escape(video.id)}" data-pinned="${video.is_pinned}">${video.is_pinned ? "Unpin" : "Pin to profile"}</button>` : ""}</article>`).join("");
      grid.querySelectorAll(".creator-video-media video").forEach((video) => video.addEventListener("click", () => video.paused ? video.play().catch(() => {}) : video.pause()));
      grid.querySelectorAll("[data-pin-video]").forEach((button) => button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await apiRequest(`/api/profiles/me/videos/${encodeURIComponent(button.dataset.pinVideo)}/pin`, { method: button.dataset.pinned === "true" ? "DELETE" : "POST" });
          await loadCreatorVideos(username, true);
        } catch (error) { window.alert(error.message); button.disabled = false; }
      }));
    } catch (error) { grid.textContent = error.message || "Could not load videos."; }
  }

  async function showConnections(username, type) {
    const container = document.querySelector(".creator-profile") || document.querySelector(".profile-layout");
    if (!container) return;
    const list = document.createElement("article"); list.className = "profile-card creator-section creator-connections"; list.innerHTML = `<h3>${type === "followers" ? "Followers" : "Following"}</h3><div>Loading…</div>`;
    container.querySelector(".creator-connections")?.remove(); container.append(list);
    try {
      const { users } = await apiRequest(`/api/profiles/${encodeURIComponent(username)}/${type}`);
      const content = list.querySelector("div");
      content.innerHTML = users.length ? users.map((user) => `<button type="button" class="creator-connection" data-open-user="${escape(user.username)}">${avatar(user)}<span><strong>${escape(user.display_name)}</strong><small>@${escape(user.username)}</small></span></button>`).join("") : `<p class="creator-empty">No ${type} yet.</p>`;
      content.querySelectorAll("[data-open-user]").forEach((button) => button.addEventListener("click", () => showPublicProfile(button.dataset.openUser)));
    } catch (error) { list.querySelector("div").textContent = error.message; }
  }

  async function toggleFollow(username, button, reloadProfile = false) {
    const following = button.textContent.trim() === "Following";
    button.disabled = true;
    try {
      await apiRequest(`/api/profiles/${encodeURIComponent(username)}/follow`, { method: following ? "DELETE" : "POST" });
      if (reloadProfile) await showPublicProfile(username);
      else { button.textContent = following ? "Follow" : "Following"; button.classList.toggle("primary-button", following); button.classList.toggle("secondary", !following); }
    } catch (error) { showMessage(error.message); }
    finally { if (button.isConnected) button.disabled = false; }
  }

  async function editProfile() {
    try {
      const { profile } = await apiRequest("/api/profiles/me");
      showScreen("Edit your profile", `<form id="editProfileForm" class="creator-edit-form"><div class="creator-edit-preview">${avatar(profile, "creator-avatar-large")}</div><label for="editDisplayName">Display name</label><input id="editDisplayName" name="display_name" maxlength="80" value="${escape(profile.display_name)}" required><label for="editBio">Bio</label><textarea id="editBio" name="bio" maxlength="300" rows="4">${escape(profile.bio || "")}</textarea><label for="editAvatar">Profile photo URL (HTTPS)</label><input id="editAvatar" name="avatar_url" type="url" value="${escape(profile.avatar_url || "")}" placeholder="https://…"><p class="section-hint">Use a direct HTTPS image link. Leave blank to remove your photo.</p><button class="primary-button" type="submit">Save profile</button><p id="formMessage" class="status-message" role="status"></p></form>`);
      document.getElementById("editProfileForm").addEventListener("submit", async (event) => {
        event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget).entries());
        try { const result = await apiRequest("/api/profiles/me", { method: "PATCH", body: JSON.stringify(data) }); currentUser = { ...currentUser, ...result.profile }; showSignedInScreen(); }
        catch (error) { showMessage(error.message); }
      });
    } catch (error) { showScreen("Profile error", `<p class="status-message">${escape(error.message)}</p>`); }
  }

  window.showCommunity = showCommunity;
  // Remove any stale Community navigation item left by an older cached script.
  document.getElementById("communityBtn")?.remove();
  // Community groups are accessed from Discover, not the primary navigation.
  const observer = new MutationObserver(() => updateProfileActions());
  observer.observe(document.querySelector(".welcome"), { childList: true, subtree: true });
  window.addEventListener("load", checkSession);
})();
