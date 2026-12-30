/* =========================================================
   GALAXY PROFILE PAGE
   Own and public profiles: photo upload, totals (followers,
   following, viewers, likes, comments, videos) and a
   Samsung Gallery–style video grid with a full-screen viewer.
   ========================================================= */
(function () {
  "use strict";

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const apiBase = typeof GALAXY_API_BASE === "string" ? GALAXY_API_BASE : "";
  // currentUser is a top-level "let" in app.js, so it is shared by name, not on window.
  const me = () => (typeof currentUser !== "undefined" ? currentUser : null);
  const setMe = (patch) => { if (typeof currentUser !== "undefined" && currentUser) currentUser = { ...currentUser, ...patch }; };
  const COLUMN_KEY = "galaxy.profile.columns";
  const MIN_COLS = 2;
  const MAX_COLS = 5;

  const icon = (paths, extra = "") => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${paths}</svg>`;
  const ICONS = {
    camera: icon('<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>'),
    image: icon('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>'),
    trash: icon('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
    heart: icon('<path d="M12 20s-7-4.4-9-9a4.8 4.8 0 0 1 9-3 4.8 4.8 0 0 1 9 3c-2 4.6-9 9-9 9z"/>'),
    comment: icon('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>'),
    eye: icon('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
    users: icon('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>'),
    userPlus: icon('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6"/>'),
    play: icon('<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>'),
    film: icon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>'),
    pin: icon('<path d="M9 4h6l-1 5 4 4H6l4-4zM12 13v7"/>'),
    close: icon('<path d="M6 6l12 12M18 6 6 18"/>'),
    left: icon('<path d="m15 5-7 7 7 7"/>'),
    right: icon('<path d="m9 5 7 7-7 7"/>'),
    edit: icon('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
    more: icon('<circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="12" r="1.4" fill="currentColor"/>'),
    plus: icon('<path d="M12 5v14M5 12h14"/>'),
    minus: icon('<path d="M5 12h14"/>'),
    message: icon('<path d="M4 5h16v11H8l-4 4z"/>'),
    bookmark: icon('<path d="M6 4h12v16l-6-4-6 4z"/>'),
    bell: icon('<path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4"/>'),
    search: icon('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/>'),
    logout: icon('<path d="M10 5H5v14h5M15 8l4 4-4 4M19 12H9"/>'),
    lock: icon('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
    shield: icon('<path d="M12 3 5 6v5c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>'),
    settings: icon('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
    globe: icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>')
  };

  // ---------- Privacy ----------
  const PRIVACY_LEVELS = [
    { value: "everyone", label: "Everyone", icon: "globe" },
    { value: "followers", label: "Followers", icon: "users" },
    { value: "only_me", label: "Only me", icon: "lock" }
  ];
  const PRIVACY_FIELDS = [
    { key: "videos", title: "Videos", hint: "Your profile grid, the video feed, likes, comments and Watch later." },
    { key: "connections", title: "Follower lists", hint: "Who you follow and who follows you. Totals stay visible." },
    { key: "viewers", title: "Profile viewers", hint: "Who visited your profile, and how many people did." }
  ];
  const DEFAULT_PRIVACY = { videos: "everyone", connections: "everyone", viewers: "only_me" };
  const levelLabel = (value) => (PRIVACY_LEVELS.find((l) => l.value === value) || PRIVACY_LEVELS[0]).label;
  const canSee = (p, key) => p.is_own || !p.can_see || p.can_see[key] !== false;

  const state = { profile: null, videos: [], filter: "all", columns: readColumns(), viewerIndex: -1 };

  function readColumns() {
    const saved = Number(localStorage.getItem(COLUMN_KEY));
    if (saved >= MIN_COLS && saved <= MAX_COLS) return saved;
    return window.matchMedia("(min-width: 900px)").matches ? 5 : 3;
  }

  function compact(value) {
    const n = Number(value) || 0;
    if (n < 1000) return String(n);
    if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, "")}K`;
    return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  }

  function avatarHtml(profile, size = "") {
    const name = profile.display_name || profile.username || "Galaxy";
    const photo = /^https:\/\//i.test(String(profile.avatar_url || "")) ? profile.avatar_url : "";
    const me = typeof currentUser !== "undefined" && currentUser ? String(currentUser.username || "").toLowerCase() : "";
    const tag = profile.username && String(profile.username).toLowerCase() !== me ? ` data-presence="${esc(profile.username)}"` : "";
    return `<span class="gp-avatar ${size}"${tag}>${photo ? `<img src="${esc(photo)}" alt="" loading="lazy" decoding="async">` : `<span>${esc(name.trim().charAt(0).toUpperCase() || "G")}</span>`}</span>`;
  }

  // Cloudinary can render a still frame of any uploaded video as a small JPG.
  function thumbnailUrl(url) {
    const m = String(url || "").match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/)(.+)\.[a-z0-9]+(\?.*)?$/i);
    return m ? `${m[1]}so_0.5,w_420,h_420,c_fill,q_auto/${m[2]}.jpg` : "";
  }

  function dayLabel(dateValue) {
    const date = new Date(dateValue);
    const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diff = Math.round((start(new Date()) - start(date)) / 864e5);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(undefined, sameYear ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  }

  function timeAgo(dateValue) {
    const seconds = Math.max(1, Math.round((Date.now() - new Date(dateValue).getTime()) / 1000));
    const units = [[31536000, "y"], [2592000, "mo"], [604800, "w"], [86400, "d"], [3600, "h"], [60, "m"]];
    for (const [size, label] of units) if (seconds >= size) return `${Math.floor(seconds / size)}${label} ago`;
    return "just now";
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return "";
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  function toast(message) {
    let el = document.getElementById("gpToast");
    if (!el) { el = document.createElement("div"); el.id = "gpToast"; el.className = "gp-toast"; el.setAttribute("role", "status"); document.body.append(el); }
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  // ---------- Screen ----------
  const originalShowScreen = window.showScreen;
  if (typeof originalShowScreen === "function") {
    window.showScreen = function (...args) {
      document.body.classList.remove("profile-mode");
      closeViewer(true);
      window.GalaxySettings?.close?.();
      return originalShowScreen.apply(this, args);
    };
  }

  async function openProfile(username) {
    const own = !username || Boolean(me() && String(username).toLowerCase() === String(me().username).toLowerCase());
    window.showScreen(own ? "My profile" : "Profile", `<section class="gp gp-loading" aria-busy="true"><div class="gp-skeleton gp-skeleton-head"></div><div class="gp-skeleton gp-skeleton-stats"></div><div class="gp-skeleton gp-skeleton-grid"></div></section>`);
    document.body.classList.add("profile-mode");
    try {
      const { profile } = await apiRequest(own ? "/api/profiles/me" : `/api/profiles/${encodeURIComponent(username)}`);
      profile.is_own = own || profile.is_own;
      if (profile.is_own) setMe(profile);
      state.profile = profile;
      state.filter = "all";
      render();
      loadVideos();
    } catch (error) {
      const root = document.querySelector(".gp");
      if (root) root.outerHTML = `<section class="gp"><div class="gp-empty"><p>${esc(error.message || "Could not load this profile.")}</p><button type="button" class="secondary" id="gpRetry">Try again</button></div></section>`;
      document.getElementById("gpRetry")?.addEventListener("click", () => openProfile(username));
    }
  }

  function statTile(key, label, value, iconName, clickable, locked) {
    const tag = clickable ? "button" : "div";
    const aria = locked ? `${value} ${label}, list is private` : `${value} ${label}, show list`;
    return `<${tag} class="gp-stat${locked ? " locked" : ""}" ${clickable ? `type="button" data-list="${key}" aria-label="${esc(aria)}"` : ""}><span class="gp-stat-icon">${ICONS[locked ? "lock" : iconName]}</span><strong data-stat="${key}">${compact(value)}</strong><span>${label}</span></${tag}>`;
  }

  function privacySummary(p) {
    const settings = { ...DEFAULT_PRIVACY, ...(p.privacy || {}) };
    return `<button type="button" class="gp-privacy-bar" id="gpPrivacyBar" aria-label="Privacy settings">
      <span class="gp-privacy-bar-icon">${ICONS.shield}</span>
      <span class="gp-privacy-bar-items">${PRIVACY_FIELDS.map((f) => `<span><small>${f.title}</small><b>${levelLabel(settings[f.key])}</b></span>`).join("")}</span>
      ${ICONS.right}
    </button>`;
  }

  function render() {
    const p = state.profile;
    const root = document.querySelector(".gp");
    if (!root) return;
    root.classList.remove("gp-loading");
    root.removeAttribute("aria-busy");
    const stats = [
      statTile("followers", "Followers", p.follower_count, "users", true, !canSee(p, "connections")),
      statTile("following", "Following", p.following_count, "userPlus", true, !canSee(p, "connections")),
      p.is_own || canSee(p, "viewers") && p.viewer_count !== undefined ? statTile("viewers", "Viewers", p.viewer_count, "eye", true) : "",
      statTile("likes", "Likes", p.like_count, "heart", false),
      statTile("comments", "Comments", p.comment_count, "comment", false),
      statTile("videos", "Videos", p.video_count, "film", false)
    ].join("");

    const actions = p.is_own
      ? `<button type="button" class="primary-button" id="profileVideosBtn">${ICONS.play}<span>Share a video</span></button>
         <button type="button" class="secondary" id="gpEdit">${ICONS.edit}<span>Edit profile</span></button>
         <button type="button" class="secondary gp-icon-btn" id="gpSettings" aria-label="Settings">${ICONS.settings}</button>
         <button type="button" class="secondary gp-icon-btn" id="gpMore" aria-label="More options" aria-haspopup="menu">${ICONS.more}</button>`
      : `<button type="button" class="${p.is_following ? "secondary" : "primary-button"}" id="gpFollow" aria-pressed="${p.is_following}">${p.is_following ? "Following" : "Follow"}</button>
         <button type="button" class="secondary" id="gpMessage">${ICONS.message}<span>Message</span></button>`;

    root.innerHTML = `
      <header class="gp-head">
        <div class="gp-photo">
          ${p.is_own ? `<button type="button" class="gp-photo-btn" id="gpPhoto" aria-label="Change profile photo">${avatarHtml(p, "gp-avatar-xl")}<span class="gp-photo-badge">${ICONS.camera}</span></button>` : avatarHtml(p, "gp-avatar-xl")}
        </div>
        <div class="gp-id">
          <h2>${esc(p.display_name || p.username)}</h2>
          <p class="gp-handle">@${esc(p.username)}</p>
          <p class="gp-bio">${esc(p.bio || (p.is_own ? "Add a bio so people know what you share." : ""))}</p>
        </div>
        <div class="gp-actions">${actions}</div>
      </header>
      <div class="gp-stats ${p.is_own || canSee(p, "viewers") && p.viewer_count !== undefined ? "six" : "five"}">${stats}</div>
      ${p.is_own ? privacySummary(p) : ""}
      <section class="gp-gallery" aria-label="Videos">
        <div class="gp-gallery-bar">
          <div class="gp-tabs" role="tablist">
            <button type="button" role="tab" data-filter="all" aria-selected="true">Videos <span data-count="all">${p.video_count}</span></button>
            <button type="button" role="tab" data-filter="pinned" aria-selected="false">Pinned <span data-count="pinned">0</span></button>
          </div>
          <div class="gp-zoom" aria-label="Grid size">
            <button type="button" class="gp-icon-btn" data-zoom="1" aria-label="Bigger thumbnails">${ICONS.minus}</button>
            <button type="button" class="gp-icon-btn" data-zoom="-1" aria-label="Smaller thumbnails">${ICONS.plus}</button>
          </div>
        </div>
        <div class="gp-grid-wrap" id="gpGrid" data-cols="${state.columns}" style="--gp-cols:${state.columns}"><p class="gp-muted">Loading videos…</p></div>
      </section>
      <input type="file" id="gpFile" accept="image/*" hidden>
      <input type="file" id="gpCamera" accept="image/*" capture="user" hidden>`;

    bindHead();
    window.GalaxyDiscover?.decorateProfile?.(p);
  }

  function bindHead() {
    const p = state.profile;
    document.querySelectorAll(".gp-stat[data-list]").forEach((b) => b.addEventListener("click", () => {
      if (b.classList.contains("locked")) return toast(lockedText(p, "connections"));
      showList(b.dataset.list);
    }));
    document.getElementById("gpPrivacyBar")?.addEventListener("click", privacySheet);
    document.querySelectorAll("[data-filter]").forEach((b) => b.addEventListener("click", () => { state.filter = b.dataset.filter; renderGrid(); }));
    document.querySelectorAll("[data-zoom]").forEach((b) => b.addEventListener("click", () => setColumns(state.columns + Number(b.dataset.zoom))));
    bindPinch(document.getElementById("gpGrid"));
    document.querySelector('[data-zoom="1"]')?.toggleAttribute("disabled", state.columns >= MAX_COLS);
    document.querySelector('[data-zoom="-1"]')?.toggleAttribute("disabled", state.columns <= MIN_COLS);

    if (p.is_own) {
      document.getElementById("gpPhoto").addEventListener("click", photoMenu);
      document.getElementById("gpEdit").addEventListener("click", editSheet);
      document.getElementById("gpMore").addEventListener("click", moreMenu);
      document.getElementById("gpSettings").addEventListener("click", openSettings);
      ["gpFile", "gpCamera"].forEach((id) => document.getElementById(id).addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) uploadPhoto(file);
      }));
    } else {
      document.getElementById("gpFollow").addEventListener("click", toggleFollow);
      document.getElementById("gpMessage").addEventListener("click", async () => {
        try {
          const { conversation } = await apiRequest("/api/chats", { method: "POST", body: JSON.stringify({ username: p.username }) });
          await openConversation(conversation);
        } catch (error) { toast(error.message); }
      });
    }
  }

  // ---------- Profile photo ----------
  function photoMenu() {
    const hasPhoto = Boolean(state.profile.avatar_url);
    sheet("Profile photo", `
      <div class="gp-menu">
        <button type="button" data-act="gallery">${ICONS.image}<span>Choose from gallery</span></button>
        <button type="button" data-act="camera">${ICONS.camera}<span>Take a photo</span></button>
        ${hasPhoto ? `<button type="button" data-act="remove" class="danger">${ICONS.trash}<span>Remove photo</span></button>` : ""}
      </div>`, (body, close) => {
      body.querySelector('[data-act="gallery"]').addEventListener("click", () => { close(); document.getElementById("gpFile").click(); });
      body.querySelector('[data-act="camera"]').addEventListener("click", () => { close(); document.getElementById("gpCamera").click(); });
      body.querySelector('[data-act="remove"]')?.addEventListener("click", async () => {
        close();
        try {
          const { profile } = await apiRequest("/api/profiles/me/avatar", { method: "DELETE" });
          applyProfilePhoto(profile.avatar_url);
          toast("Photo removed");
        } catch (error) { toast(error.message); }
      });
    });
  }

  // Shrink big phone photos to a 1024px square JPG before upload.
  async function shrinkImage(file) {
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type) || !window.createImageBitmap) return file;
    try {
      const bitmap = await createImageBitmap(file);
      const side = Math.min(bitmap.width, bitmap.height);
      const size = Math.min(1024, side);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      canvas.getContext("2d").drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
      bitmap.close?.();
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
      return blob ? new File([blob], "avatar.jpg", { type: "image/jpeg" }) : file;
    } catch (_) { return file; }
  }

  async function uploadPhoto(file) {
    if (!file.type.startsWith("image/")) return toast("Choose a photo file.");
    if (file.size > 25 * 1024 * 1024) return toast("That photo is too large.");
    const btn = document.getElementById("gpPhoto");
    btn?.classList.add("uploading");
    btn?.setAttribute("aria-busy", "true");
    const preview = URL.createObjectURL(file);
    const avatar = btn?.querySelector(".gp-avatar");
    const previous = avatar?.innerHTML;
    if (avatar) avatar.innerHTML = `<img src="${preview}" alt="">`;
    try {
      const body = new FormData();
      body.append("avatar", await shrinkImage(file));
      const response = await fetch(`${apiBase}/api/profiles/me/avatar`, { method: "POST", body, credentials: "include" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not upload your photo.");
      applyProfilePhoto(result.profile.avatar_url);
      toast("Profile photo updated");
    } catch (error) {
      if (avatar && previous !== undefined) avatar.innerHTML = previous;
      toast(error.message);
    } finally {
      URL.revokeObjectURL(preview);
      btn?.classList.remove("uploading");
      btn?.removeAttribute("aria-busy");
    }
  }

  function applyProfilePhoto(url) {
    state.profile.avatar_url = url || null;
    setMe({ avatar_url: url || null });
    const btn = document.getElementById("gpPhoto");
    const avatar = btn?.querySelector(".gp-avatar");
    if (avatar) avatar.outerHTML = avatarHtml(state.profile, "gp-avatar-xl");
  }

  // ---------- Edit, menu, follow ----------
  function editSheet() {
    const p = state.profile;
    sheet("Edit profile", `
      <form class="gp-form" id="gpEditForm">
        <label for="gpName">Display name</label>
        <input id="gpName" name="display_name" maxlength="80" required value="${esc(p.display_name || "")}">
        <label for="gpBio">Bio <small id="gpBioCount">${(p.bio || "").length}/300</small></label>
        <textarea id="gpBio" name="bio" maxlength="300" rows="4">${esc(p.bio || "")}</textarea>
        <p class="gp-error" role="alert"></p>
        <button type="submit" class="primary-button">Save</button>
      </form>`, (body, close) => {
      const form = body.querySelector("form");
      const bio = form.querySelector("#gpBio");
      bio.addEventListener("input", () => { body.querySelector("#gpBioCount").textContent = `${bio.value.length}/300`; });
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
          const data = Object.fromEntries(new FormData(form).entries());
          const { profile } = await apiRequest("/api/profiles/me", { method: "PATCH", body: JSON.stringify(data) });
          Object.assign(state.profile, profile);
          setMe(profile);
          close();
          document.querySelector(".gp-id h2").textContent = profile.display_name;
          document.querySelector(".gp-bio").textContent = profile.bio || "Add a bio so people know what you share.";
          toast("Profile saved");
        } catch (error) {
          form.querySelector(".gp-error").textContent = error.message;
          submit.disabled = false;
        }
      });
    });
  }

  function moreMenu() {
    sheet("More", `
      <div class="gp-menu">
        <button type="button" data-act="settings">${ICONS.settings}<span>Settings</span></button>
        <button type="button" data-act="privacy">${ICONS.shield}<span>Privacy</span></button>
        <button type="button" data-act="watch">${ICONS.bookmark}<span>Watch later</span></button>
        <button type="button" data-act="saved">${ICONS.bookmark}<span>Saved businesses</span></button>
        <button type="button" data-act="people">${ICONS.search}<span>Find people</span></button>
        <button type="button" data-act="chats">${ICONS.message}<span>Conversations</span></button>
        <button type="button" data-act="notify">${ICONS.bell}<span>Notifications</span></button>
        <button type="button" data-act="logout" class="danger">${ICONS.logout}<span>Log out</span></button>
      </div>`, (body, close) => {
      const on = (act, fn) => body.querySelector(`[data-act="${act}"]`).addEventListener("click", () => { close(); fn(); });
      on("settings", openSettings);
      on("privacy", privacySheet);
      on("watch", () => { window.location.href = "/watch-later.html"; });
      on("saved", () => window.GalaxyDiscover?.openSaved?.());
      on("people", () => (typeof window.showCommunity === "function" ? window.showCommunity() : document.getElementById("communityBtn")?.click()));
      on("chats", () => loadChats());
      on("notify", () => typeof enablePushNotifications === "function" && enablePushNotifications());
      on("logout", logOut);
    });
  }

  const logOut = async () => { try { await apiRequest("/api/auth/logout", { method: "POST" }); } finally { window.location.reload(); } };

  function openSettings() {
    if (!window.GalaxySettings) return toast("Settings could not load. Refresh and try again.");
    window.GalaxySettings.open({
      actions: {
        privacy: privacySheet,
        notify: () => {
          if (typeof window.enablePushNotifications !== "function") {
            toast("Notification setup is unavailable. Refresh Galaxy and try again.");
            return;
          }
          toast("Starting notification setup…");
          void window.enablePushNotifications((message) => toast(message));
        },
        testPush: async () => {
          toast("Sending a test notification…");
          try {
            const result = await apiRequest("/api/chats/push-test", { method: "POST" });
            toast(result?.delivery?.sent ? "Test notification sent. Check this device." : "Test notification was not delivered.");
          } catch (error) {
            toast(error.message || "Could not send the test notification.");
          }
        },
        watch: () => { window.location.href = "/watch-later.html"; },
        saved: () => window.GalaxyDiscover?.openSaved?.(),
        logout: logOut
      }
    });
  }

  function lockedText(p, key) {
    const level = (p.visibility || {})[key];
    const what = { videos: "videos", connections: "follower lists", viewers: "profile viewers" }[key];
    return level === "followers" ? `Only followers can see ${what}. Follow @${p.username} to see them.` : `@${p.username} keeps their ${what} private.`;
  }

  function privacySheet() {
    const settings = { ...DEFAULT_PRIVACY, ...(state.profile.privacy || {}) };
    sheet("Privacy", `
      <p class="gp-muted gp-note">Choose who can see each part of your profile. Changes save straight away.</p>
      <div class="gp-privacy">
        ${PRIVACY_FIELDS.map((f) => `
          <fieldset class="gp-privacy-group" data-field="${f.key}">
            <legend>${f.title}</legend>
            <p class="gp-muted">${f.hint}</p>
            <div class="gp-segment" role="radiogroup" aria-label="Who can see your ${f.title.toLowerCase()}">
              ${PRIVACY_LEVELS.map((l) => `<label class="gp-seg"><input type="radio" name="gp-${f.key}" value="${l.value}" ${settings[f.key] === l.value ? "checked" : ""}><span>${ICONS[l.icon]}${l.label}</span></label>`).join("")}
            </div>
          </fieldset>`).join("")}
      </div>`, (body) => {
      body.querySelectorAll(".gp-privacy-group").forEach((group) => {
        group.addEventListener("change", async (e) => {
          const field = group.dataset.field;
          const value = e.target.value;
          const previous = (state.profile.privacy || DEFAULT_PRIVACY)[field];
          group.classList.add("saving");
          group.querySelectorAll("input").forEach((i) => { i.disabled = true; });
          try {
            const { privacy } = await apiRequest("/api/profiles/me/privacy", { method: "PATCH", body: JSON.stringify({ [field]: value }) });
            state.profile.privacy = privacy;
            const bar = document.getElementById("gpPrivacyBar");
            if (bar) { bar.outerHTML = privacySummary(state.profile); document.getElementById("gpPrivacyBar").addEventListener("click", privacySheet); }
            toast(`${PRIVACY_FIELDS.find((f) => f.key === field).title}: ${levelLabel(value)}`);
          } catch (error) {
            const back = group.querySelector(`input[value="${previous}"]`);
            if (back) back.checked = true;
            toast(error.message);
          } finally {
            group.classList.remove("saving");
            group.querySelectorAll("input").forEach((i) => { i.disabled = false; });
          }
        });
      });
    });
  }

  async function toggleFollow(event) {
    const button = event.currentTarget;
    const p = state.profile;
    const follow = !p.is_following;
    button.disabled = true;
    try {
      await apiRequest(`/api/profiles/${encodeURIComponent(p.username)}/follow`, { method: follow ? "POST" : "DELETE" });
      p.is_following = follow;
      p.follower_count = Math.max(0, (p.follower_count || 0) + (follow ? 1 : -1));
      button.textContent = follow ? "Following" : "Follow";
      button.className = follow ? "secondary" : "primary-button";
      button.setAttribute("aria-pressed", String(follow));
      const stat = document.querySelector('[data-stat="followers"]');
      if (stat) stat.textContent = compact(p.follower_count);
      // Following can unlock (or unfollowing can hide) follower-only parts of the profile.
      if (Object.values(p.visibility || {}).includes("followers")) {
        const { profile } = await apiRequest(`/api/profiles/${encodeURIComponent(p.username)}`);
        state.profile = profile;
        render();
        loadVideos();
        document.getElementById("gpFollow")?.focus({ preventScroll: true });
      }
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  }

  // ---------- People lists (followers / following / viewers) ----------
  async function showList(type) {
    const titles = { followers: "Followers", following: "Following", viewers: "Profile viewers" };
    sheet(titles[type], `<div class="gp-people"><p class="gp-muted">Loading…</p></div>`, async (body, close) => {
      const list = body.querySelector(".gp-people");
      try {
        const own = state.profile.is_own;
        const url = type === "viewers" && own ? "/api/profiles/me/viewers" : `/api/profiles/${encodeURIComponent(state.profile.username)}/${type}`;
        const { users, visibility } = await apiRequest(url);
        if (!users.length) {
          const empty = own
            ? { followers: "No followers yet.", following: "Not following anyone yet.", viewers: "Nobody has viewed your profile yet. Share a video to get noticed." }
            : { followers: "No followers yet.", following: "Not following anyone yet.", viewers: "Nobody has viewed this profile yet." };
          list.innerHTML = `<p class="gp-muted">${empty[type]}</p>`;
          return;
        }
        if (type === "viewers" && own) {
          const note = { everyone: "Everyone can see who viewed your profile.", followers: "Your followers can see who viewed your profile.", only_me: "Only you can see who viewed your profile." }[visibility || "only_me"];
          list.insertAdjacentHTML("beforebegin", `<p class="gp-muted gp-note">${note} <button type="button" class="gp-link" data-privacy>Change</button></p>`);
          body.querySelector("[data-privacy]").addEventListener("click", () => { close(); setTimeout(privacySheet, 220); });
        }
        list.innerHTML = users.map((u) => `
          <button type="button" class="gp-person" data-user="${esc(u.username)}">
            ${avatarHtml(u)}
            <span class="gp-person-copy"><strong>${esc(u.display_name || u.username)}</strong><small>@${esc(u.username)}${type === "viewers" ? ` · ${timeAgo(u.last_viewed_at)}${u.view_count > 1 ? ` · ${u.view_count} visits` : ""}` : ""}</small></span>
            ${u.is_following ? '<span class="gp-chip">Following</span>' : ""}
          </button>`).join("");
        list.querySelectorAll("[data-user]").forEach((b) => b.addEventListener("click", () => { close(); openProfile(b.dataset.user); }));
      } catch (error) { list.innerHTML = `<p class="gp-muted">${esc(error.message)}</p>`; }
    });
  }

  // ---------- Gallery ----------
  async function loadVideos() {
    const username = state.profile.username;
    if (!canSee(state.profile, "videos")) {
      state.videos = [];
      const grid = document.getElementById("gpGrid");
      if (grid) grid.innerHTML = `<div class="gp-empty gp-locked">${ICONS.lock}<p>${esc(lockedText(state.profile, "videos"))}</p></div>`;
      const bar = document.querySelector(".gp-gallery-bar");
      if (bar) bar.style.display = "none";
      return;
    }
    try {
      const { videos } = await apiRequest(`/api/profiles/${encodeURIComponent(username)}/videos`);
      if (!state.profile || state.profile.username !== username) return;
      state.videos = videos || [];
      const pinned = state.videos.filter((v) => v.is_pinned).length;
      const pinnedCount = document.querySelector('[data-count="pinned"]');
      if (pinnedCount) pinnedCount.textContent = pinned;
      const allCount = document.querySelector('[data-count="all"]');
      if (allCount) allCount.textContent = state.videos.length;
      renderGrid();
    } catch (error) {
      const grid = document.getElementById("gpGrid");
      if (grid) grid.innerHTML = `<p class="gp-muted">${esc(error.message || "Could not load videos.")}</p>`;
    }
  }

  function visibleVideos() {
    const list = state.filter === "pinned" ? state.videos.filter((v) => v.is_pinned) : state.videos.slice();
    return list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }

  function renderGrid() {
    const grid = document.getElementById("gpGrid");
    if (!grid) return;
    document.querySelectorAll("[data-filter]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.filter === state.filter)));
    const list = visibleVideos();
    if (!list.length) {
      const own = state.profile.is_own;
      grid.innerHTML = state.filter === "pinned"
        ? `<div class="gp-empty">${ICONS.pin}<p>${own ? "Pin up to 3 videos to keep them at the top of your profile. Open a video and tap Pin." : "No pinned videos."}</p></div>`
        : `<div class="gp-empty">${ICONS.film}<p>${own ? "Your videos will show up here." : "No videos yet."}</p>${own ? `<button type="button" class="primary-button" id="gpShareEmpty">Share your first video</button>` : ""}</div>`;
      document.getElementById("gpShareEmpty")?.addEventListener("click", () => window.showVideoFeed?.());
      return;
    }
    const groups = [];
    list.forEach((video, index) => {
      const label = dayLabel(video.created_at);
      if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
      groups[groups.length - 1].items.push({ video, index });
    });
    grid.innerHTML = groups.map((g) => `
      <div class="gp-day">
        <h4>${esc(g.label)}</h4>
        <div class="gp-grid">${g.items.map(({ video, index }) => tile(video, index)).join("")}</div>
      </div>`).join("");
    grid.querySelectorAll(".gp-tile").forEach((t) => t.addEventListener("click", () => openViewer(Number(t.dataset.index))));
    loadDurations(grid);
  }

  function tile(video, index) {
    const thumb = thumbnailUrl(video.video_url);
    const media = thumb
      ? `<img src="${esc(thumb)}" alt="" loading="lazy" decoding="async" onerror="this.replaceWith(Object.assign(document.createElement('video'),{src:'${esc(video.video_url)}#t=0.5',muted:true,playsInline:true,preload:'metadata'}))">`
      : `<video src="${esc(video.video_url)}#t=0.5" muted playsinline preload="metadata"></video>`;
    return `
      <button type="button" class="gp-tile" data-index="${index}" data-src="${esc(video.video_url)}" aria-label="${esc(`Play video: ${video.caption || "Untitled"}, ${video.like_count} likes`)}">
        ${media}
        ${video.is_pinned ? `<span class="gp-tile-pin" title="Pinned">${ICONS.pin}</span>` : ""}
        <span class="gp-tile-foot"><span class="gp-tile-likes">${ICONS.heart}${compact(video.like_count)}</span><span class="gp-tile-dur">${ICONS.play}<span data-dur></span></span></span>
      </button>`;
  }

  // Read each visible video's length (metadata only) for the duration badge.
  const durationCache = new Map();
  function loadDurations(grid) {
    const tiles = grid.querySelectorAll(".gp-tile");
    const fill = (t) => {
      const src = t.dataset.src;
      const set = (d) => { const el = t.querySelector("[data-dur]"); if (el) el.textContent = formatDuration(d); };
      if (durationCache.has(src)) return set(durationCache.get(src));
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.muted = true;
      probe.onloadedmetadata = () => { durationCache.set(src, probe.duration); set(probe.duration); probe.removeAttribute("src"); probe.load(); };
      probe.onerror = () => durationCache.set(src, 0);
      probe.src = src;
    };
    if (!("IntersectionObserver" in window)) return tiles.forEach(fill);
    const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); fill(e.target); } }), { rootMargin: "200px" });
    tiles.forEach((t) => io.observe(t));
  }

  function setColumns(n) {
    const cols = Math.max(MIN_COLS, Math.min(MAX_COLS, n));
    if (cols === state.columns) return;
    state.columns = cols;
    localStorage.setItem(COLUMN_KEY, String(cols));
    const grid = document.getElementById("gpGrid");
    grid?.style.setProperty("--gp-cols", cols);
    if (grid) grid.dataset.cols = String(cols);
    document.querySelector('[data-zoom="1"]')?.toggleAttribute("disabled", cols >= MAX_COLS);
    document.querySelector('[data-zoom="-1"]')?.toggleAttribute("disabled", cols <= MIN_COLS);
  }

  // Pinch the grid in or out to change thumbnail size, like Samsung Gallery.
  function bindPinch(el) {
    if (!el) return;
    let startDist = 0;
    let startCols = state.columns;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    // The blocking touchmove listener only exists while two fingers are down,
    // so ordinary one-finger scrolling of the grid never waits for JavaScript.
    const onPinchMove = (e) => {
      if (e.touches.length !== 2 || !startDist) return;
      e.preventDefault();
      const ratio = dist(e.touches) / startDist;
      if (ratio > 1.25) setColumns(startCols - 1);
      else if (ratio < 0.8) setColumns(startCols + 1);
    };
    const endPinch = () => {
      if (!startDist) return;
      startDist = 0;
      el.removeEventListener("touchmove", onPinchMove);
    };
    el.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 2) return;
      startDist = dist(e.touches); startCols = state.columns;
      el.addEventListener("touchmove", onPinchMove, { passive: false });
    }, { passive: true });
    el.addEventListener("touchend", (e) => { if (e.touches.length < 2) endPinch(); }, { passive: true });
    el.addEventListener("touchcancel", endPinch, { passive: true });
  }

  // ---------- Full-screen viewer ----------
  function openViewer(index) {
    const list = visibleVideos();
    if (!list[index]) return;
    state.viewerIndex = index;
    let viewer = document.getElementById("gpViewer");
    if (!viewer) {
      viewer = document.createElement("div");
      viewer.id = "gpViewer";
      viewer.className = "gp-viewer";
      viewer.setAttribute("role", "dialog");
      viewer.setAttribute("aria-modal", "true");
      viewer.innerHTML = `
        <div class="gp-viewer-top">
          <button type="button" class="gp-round" data-v="close" aria-label="Close">${ICONS.close}</button>
          <div class="gp-viewer-when"><strong></strong><small></small></div>
          <span class="gp-viewer-count"></span>
        </div>
        <div class="gp-viewer-stage">
          <button type="button" class="gp-round gp-nav prev" data-v="prev" aria-label="Previous video">${ICONS.left}</button>
          <video playsinline controls autoplay></video>
          <button type="button" class="gp-round gp-nav next" data-v="next" aria-label="Next video">${ICONS.right}</button>
        </div>
        <div class="gp-viewer-bottom">
          <p class="gp-viewer-caption"></p>
          <div class="gp-viewer-bar">
            <span class="gp-viewer-stat" data-likes>${ICONS.heart}<b></b></span>
            <span class="gp-viewer-stat" data-comments>${ICONS.comment}<b></b></span>
            <button type="button" class="gp-viewer-pin" data-v="pin">${ICONS.pin}<span></span></button>
          </div>
        </div>`;
      document.body.append(viewer);
      viewer.querySelector('[data-v="close"]').addEventListener("click", () => closeViewer());
      viewer.querySelector('[data-v="prev"]').addEventListener("click", () => stepViewer(-1));
      viewer.querySelector('[data-v="next"]').addEventListener("click", () => stepViewer(1));
      viewer.querySelector('[data-v="pin"]').addEventListener("click", togglePin);
      let x0 = null;
      let y0 = null;
      const stage = viewer.querySelector(".gp-viewer-stage");
      stage.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
      stage.addEventListener("touchend", (e) => {
        if (x0 === null) return;
        const dx = e.changedTouches[0].clientX - x0;
        const dy = e.changedTouches[0].clientY - y0;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) stepViewer(dx < 0 ? 1 : -1);
        else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) closeViewer();
        x0 = null;
      }, { passive: true });
      document.addEventListener("keydown", viewerKeys);
    }
    document.body.classList.add("gp-viewer-open");
    viewer.hidden = false;
    fillViewer();
    viewer.querySelector('[data-v="close"]').focus({ preventScroll: true });
  }

  function fillViewer() {
    const viewer = document.getElementById("gpViewer");
    const list = visibleVideos();
    const video = list[state.viewerIndex];
    if (!viewer || !video) return;
    const player = viewer.querySelector("video");
    player.src = video.video_url;
    player.play().catch(() => {});
    const date = new Date(video.created_at);
    viewer.querySelector(".gp-viewer-when strong").textContent = dayLabel(video.created_at);
    viewer.querySelector(".gp-viewer-when small").textContent = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    viewer.querySelector(".gp-viewer-count").textContent = `${state.viewerIndex + 1} / ${list.length}`;
    viewer.querySelector(".gp-viewer-caption").textContent = video.caption || "";
    viewer.querySelector("[data-likes] b").textContent = `${compact(video.like_count)} ${video.like_count === 1 ? "like" : "likes"}`;
    viewer.querySelector("[data-comments] b").textContent = `${compact(video.comment_count)} ${video.comment_count === 1 ? "comment" : "comments"}`;
    const pin = viewer.querySelector('[data-v="pin"]');
    pin.hidden = !state.profile.is_own;
    pin.classList.toggle("on", Boolean(video.is_pinned));
    pin.setAttribute("aria-pressed", String(Boolean(video.is_pinned)));
    pin.querySelector("span").textContent = video.is_pinned ? "Pinned" : "Pin";
    viewer.querySelector('[data-v="prev"]').disabled = state.viewerIndex <= 0;
    viewer.querySelector('[data-v="next"]').disabled = state.viewerIndex >= list.length - 1;
  }

  function stepViewer(delta) {
    const next = state.viewerIndex + delta;
    if (next < 0 || next >= visibleVideos().length) return;
    state.viewerIndex = next;
    fillViewer();
  }

  function viewerKeys(e) {
    const viewer = document.getElementById("gpViewer");
    if (!viewer || viewer.hidden) return;
    if (e.key === "Escape") closeViewer();
    else if (e.key === "ArrowLeft") stepViewer(-1);
    else if (e.key === "ArrowRight") stepViewer(1);
  }

  function closeViewer(silent) {
    const viewer = document.getElementById("gpViewer");
    if (!viewer || viewer.hidden) return;
    const player = viewer.querySelector("video");
    player.pause();
    player.removeAttribute("src");
    player.load();
    viewer.hidden = true;
    document.body.classList.remove("gp-viewer-open");
    if (!silent) document.querySelector(`.gp-tile[data-index="${state.viewerIndex}"]`)?.focus({ preventScroll: true });
  }

  async function togglePin(event) {
    const button = event.currentTarget;
    const video = visibleVideos()[state.viewerIndex];
    if (!video) return;
    button.disabled = true;
    try {
      await apiRequest(`/api/profiles/me/videos/${encodeURIComponent(video.id)}/pin`, { method: video.is_pinned ? "DELETE" : "POST" });
      const id = video.id;
      video.is_pinned = !video.is_pinned;
      document.querySelector('[data-count="pinned"]').textContent = state.videos.filter((v) => v.is_pinned).length;
      toast(video.is_pinned ? "Pinned to your profile" : "Unpinned");
      renderGrid();
      const list = visibleVideos();
      const idx = list.findIndex((v) => v.id === id);
      if (idx === -1) closeViewer(true);
      else { state.viewerIndex = idx; fillViewer(); }
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  }

  // ---------- Bottom sheet ----------
  function sheet(title, html, setup) {
    document.getElementById("gpSheet")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "gpSheet";
    wrap.className = "gp-sheet-wrap";
    wrap.innerHTML = `<div class="gp-sheet" role="dialog" aria-modal="true" aria-labelledby="gpSheetTitle"><div class="gp-sheet-grip" aria-hidden="true"></div><div class="gp-sheet-head"><h3 id="gpSheetTitle">${esc(title)}</h3><button type="button" class="gp-icon-btn" data-close aria-label="Close">${ICONS.close}</button></div><div class="gp-sheet-body">${html}</div></div>`;
    document.body.append(wrap);
    const opener = document.activeElement;
    const close = () => { wrap.classList.remove("open"); setTimeout(() => wrap.remove(), 200); document.removeEventListener("keydown", onKey); opener?.focus?.({ preventScroll: true }); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => wrap.classList.add("open"));
    setup?.(wrap.querySelector(".gp-sheet-body"), close);
    (wrap.querySelector(".gp-sheet-body button, .gp-sheet-body input") || wrap.querySelector("[data-close]")).focus({ preventScroll: true });
  }

  // ---------- Wire into the app ----------
  window.GalaxyProfile = { open: openProfile, openOwn: () => openProfile() };
  window.showSignedInScreen = () => openProfile();
})();
