/* =========================================================
   GALAXY DISCOVER
   Businesses near you: categories, GPS "Near me", promoted
   (paid boost) row, contact buttons, reviews, and the owner's
   listing editor, stats and boost checkout.
   ========================================================= */
(function () {
  "use strict";

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const me = () => (typeof currentUser !== "undefined" ? currentUser : null);
  const api = (url, options) => apiRequest(url, options);
  const LOC_KEY = "galaxy.discover.location";
  const RADII = [5, 25, 100, 0];

  const icon = (paths) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const I = {
    pin: icon('<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>'),
    locate: icon('<circle cx="12" cy="12" r="3.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="7.5"/>'),
    search: icon('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/>'),
    phone: icon('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>'),
    whatsapp: icon('<path d="M4 20l1.3-4A8 8 0 1 1 8.4 19z"/><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1.2-1.4-2-1-1 .8a4 4 0 0 1-2.1-2.1l.8-1-1-2z"/>'),
    globe: icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
    message: icon('<path d="M4 5h16v11H8l-4 4z"/>'),
    directions: icon('<path d="m12 2 10 10-10 10L2 12z"/><path d="M9 14v-3h5M12 8.5l2.5 2.5-2.5 2.5"/>'),
    star: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6L12 16.8 6.6 19.6l1.1-6L3.2 9.4l6.1-.8z"/></svg>',
    store: icon('<path d="M4 9h16l-1.5-5h-13zM5 9v11h14V9M9 20v-6h6v6"/><path d="M4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0"/>'),
    chart: icon('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
    rocket: icon('<path d="M14 4c3-1 6-1 6-1s0 3-1 6l-6 6-5-5z"/><path d="M8 10H4l3-3h4M14 16v4l3-3v-4M6 15c-2 1-2 4-2 4s3 0 4-2"/>'),
    edit: icon('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
    clock: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    user: icon('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
    right: icon('<path d="m9 5 7 7-7 7"/>'),
    close: icon('<path d="M6 6l12 12M18 6 6 18"/>'),
    bookmark: icon('<path d="M6.5 4h11a.5.5 0 0 1 .5.5V20l-6-4.2L6 20V4.5a.5.5 0 0 1 .5-.5z"/>'),
    bookmarkOn: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M6.5 4h11a.5.5 0 0 1 .5.5V20l-6-4.2L6 20V4.5a.5.5 0 0 1 .5-.5z"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13l11-6.5z"/></svg>',
    like: icon('<path d="M7 10v10H4V10zM7 10l4-7c1.7 0 2.6 1.2 2.2 2.8L12.5 9H19a2 2 0 0 1 2 2.3l-1.2 6.9A2 2 0 0 1 17.8 20H7"/>'),
    likeOn: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M3 10h4v10H3zM8.5 20V10l4-7c1.9 0 3 1.4 2.5 3.2L14.3 9H19a2 2 0 0 1 2 2.3l-1.2 6.9A2 2 0 0 1 17.8 20z"/></svg>',
    comment: icon('<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4A8 8 0 1 1 20 12z"/>'),
    share: icon('<path d="M14 5l7 6.5-7 6.5v-4c-5 0-8 1.5-10 5 .5-5.5 3.5-9.5 10-10.5z"/>'),
    more: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="5" cy="12" r="1.9" fill="currentColor"/><circle cx="12" cy="12" r="1.9" fill="currentColor"/><circle cx="19" cy="12" r="1.9" fill="currentColor"/></svg>',
    media: icon('<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="m21 16-5-5-8 9"/>'),
    send: icon('<path d="M4 12 20 4l-4 16-4-7z"/><path d="m12 13 8-9"/>'),
    trash: icon('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
    back: icon('<path d="m15 5-7 7 7 7"/>'),
    soundOn: icon('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>'),
    shield: icon('<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>'),
    file: icon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
    soundOff: icon('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>')
  };

  const state = {
    categories: [], category: "", q: "", near: false, coords: null, radius: 25,
    offset: 0, loading: false, seq: 0, savedCount: null,
    view: "posts", myBiz: undefined, muted: true
  };

  // ---------- Small helpers ----------
  function toast(message) {
    let el = document.getElementById("gdToast");
    if (!el) { el = document.createElement("div"); el.id = "gdToast"; el.className = "gd-toast"; el.setAttribute("role", "status"); document.body.append(el); }
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 3000);
  }
  const needLogin = () => { toast("Log in to do that."); if (typeof showAccountForm === "function") showAccountForm("login"); };
  const catLabel = (id) => (state.categories.find((c) => c.id === id) || { label: "Business" }).label;
  const digits = (v) => String(v || "").replace(/\D/g, "");
  function distanceLabel(km) {
    if (km === null || km === undefined) return "";
    const n = Number(km);
    if (n < 1) return `${Math.max(50, Math.round(n * 1000 / 50) * 50)} m`;
    return `${n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString()} km`;
  }
  function stars(rating, count) {
    if (!count) return `<span class="gd-rating gd-rating-new">New</span>`;
    return `<span class="gd-rating" aria-label="${rating} out of 5 stars, ${count} reviews">${I.star}<b>${Number(rating).toFixed(1)}</b><small>(${count})</small></span>`;
  }
  function money(cents, currency) {
    try { return new Intl.NumberFormat(undefined, { style: "currency", currency: currency.toUpperCase() }).format(cents / 100); }
    catch (_e) { return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`; }
  }
  function logo(b, size = "") {
    const photo = /^https:\/\//i.test(String(b.avatar_url || "")) ? b.avatar_url : "";
    return `<span class="gd-logo ${size}">${photo ? `<img src="${esc(photo)}" alt="" loading="lazy" decoding="async">` : `<span>${esc((b.name || "G").trim().charAt(0).toUpperCase())}</span>`}</span>`;
  }
  const verifiedBadge = (b) => (b && b.is_verified
    ? '<span class="gd-verified" title="Verified business" aria-label="Verified business"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M12 2 9.5 4.2 6.2 4l-.9 3.2L2.6 9 4 12l-1.4 3 2.7 1.8.9 3.2 3.3-.2L12 22l2.5-2.2 3.3.2.9-3.2L21.4 15 20 12l1.4-3-2.7-1.8-.9-3.2-3.3.2z"/><path fill="#0b0a1a" d="m10.6 15.6-3.2-3.2 1.4-1.4 1.8 1.8 4.6-4.6 1.4 1.4z"/></svg></span>'
    : "");
  function thumb(url) {
    const m = String(url || "").match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/)(.+)\.[a-z0-9]+(\?.*)?$/i);
    return m ? `${m[1]}so_0.5,w_480,h_640,c_fill,q_auto/${m[2]}.jpg` : "";
  }
  const place = (b) => [b.city, b.country].filter(Boolean).join(", ");
  const timeAgo = (d) => {
    const s = Math.max(1, Math.round((Date.now() - new Date(d).getTime()) / 1000));
    for (const [n, l] of [[31536000, "y"], [2592000, "mo"], [604800, "w"], [86400, "d"], [3600, "h"], [60, "m"]]) if (s >= n) return `${Math.floor(s / n)}${l} ago`;
    return "just now";
  };

  async function loadCategories() {
    if (state.categories.length) return;
    try { state.categories = (await api("/api/business/categories")).categories; } catch (_e) { state.categories = []; }
  }

  function screen(title, html) {
    window.showScreen(title, html);
    document.body.classList.add("discover-mode");
    window.scrollTo({ top: 0 });
  }
  const originalShowScreen = window.showScreen;
  window.showScreen = function (...args) {
    document.body.classList.remove("discover-mode");
    document.querySelectorAll("video[data-feed-video]").forEach((v) => v.pause());
    return originalShowScreen.apply(this, args);
  };

  // ---------- Saved businesses ----------
  // username -> true/false, so every bookmark for the same business stays in sync.
  const saved = new Map();
  const isSaved = (b) => (saved.has(b.username) ? saved.get(b.username) : Boolean(b.is_saved));
  function saveButton(b, big = false) {
    if (b.is_own) return "";
    const on = isSaved(b);
    return `<button type="button" class="gd-save ${big ? "big" : ""}" data-save="${esc(b.username)}" data-name="${esc(b.name)}" aria-pressed="${on}" aria-label="${on ? "Remove from saved" : "Save"} ${esc(b.name)}">${on ? I.bookmarkOn : I.bookmark}${big ? `<span>${on ? "Saved" : "Save"}</span>` : ""}</button>`;
  }
  function paintSave(username) {
    const on = saved.get(username);
    document.querySelectorAll(".gd-save[data-save]").forEach((btn) => {
      if (btn.dataset.save !== username) return;
      btn.setAttribute("aria-pressed", String(on));
      btn.setAttribute("aria-label", `${on ? "Remove from saved" : "Save"} ${btn.dataset.name}`);
      btn.innerHTML = `${on ? I.bookmarkOn : I.bookmark}${btn.classList.contains("big") ? `<span>${on ? "Saved" : "Save"}</span>` : ""}`;
    });
    const count = document.getElementById("gdSavedCount");
    if (count && state.savedCount !== null) count.textContent = savedCountLabel(state.savedCount);
  }
  async function toggleSave(btn) {
    if (!me()) return needLogin();
    if (btn.dataset.busy) return;
    const username = btn.dataset.save;
    const next = btn.getAttribute("aria-pressed") !== "true";
    btn.dataset.busy = "1";
    saved.set(username, next);
    if (state.savedCount !== null) state.savedCount = Math.max(0, state.savedCount + (next ? 1 : -1));
    paintSave(username);
    try {
      await api(`/api/business/u/${encodeURIComponent(username)}/save`, { method: next ? "PUT" : "DELETE" });
      toast(next ? "Saved to your profile." : "Removed from saved.");
      if (!next) document.querySelectorAll(`.gd-saved-list .gd-card[data-username="${CSS.escape(username)}"]`).forEach((c) => c.remove());
      const list = document.querySelector(".gd-saved-list");
      if (list && !list.querySelector(".gd-card")) list.innerHTML = savedEmpty();
      bindSavedEmpty();
    } catch (error) {
      saved.set(username, !next);
      if (state.savedCount !== null) state.savedCount = Math.max(0, state.savedCount + (next ? -1 : 1));
      paintSave(username);
      toast(error.message);
    } finally { delete btn.dataset.busy; }
  }
  // Capture phase, so tapping the bookmark never also opens the card underneath.
  document.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".gd-save[data-save]");
    if (!btn) return;
    e.stopPropagation();
    e.preventDefault();
    toggleSave(btn);
  }, true);
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.closest?.(".gd-save[data-save]")) e.stopPropagation();
  }, true);

  const savedCountLabel = (n) => (n ? `${n} saved` : "Nothing saved yet");
  const savedEmpty = () => `<div class="gd-empty">
      ${I.bookmark}
      <p><b>No saved businesses yet</b></p>
      <p>Tap the bookmark on any business in Discover and it will show up here.</p>
      <div class="gd-empty-actions"><button type="button" class="primary-button" data-browse>Browse Discover</button></div>
    </div>`;
  function bindSavedEmpty() {
    document.querySelector(".gd-saved-list [data-browse]")?.addEventListener("click", openDiscover);
  }

  async function openSaved() {
    if (!me()) return needLogin();
    screen("Saved businesses", `
      <section class="gd gd-saved" aria-labelledby="gdSavedTitle">
        <header class="gd-head">
          <div>
            <h2 id="gdSavedTitle">Saved businesses</h2>
            <p>Businesses you bookmark on Discover, newest first.</p>
          </div>
          <button type="button" class="secondary" id="gdSavedBrowse">${I.search}<span>Browse Discover</span></button>
        </header>
        <div class="gd-list gd-saved-list" id="gdSavedList" aria-busy="true">${skeletons()}</div>
        <button type="button" class="secondary gd-more" id="gdSavedMore" hidden>Show more</button>
      </section>`);
    document.getElementById("gdSavedBrowse").addEventListener("click", openDiscover);
    await loadCategories();
    let offset = 0;
    const list = document.getElementById("gdSavedList");
    const more = document.getElementById("gdSavedMore");
    const page = async (append) => {
      more.disabled = true;
      const params = new URLSearchParams({ limit: "30", offset: String(offset) });
      if (state.coords) { params.set("lat", state.coords.lat.toFixed(4)); params.set("lng", state.coords.lng.toFixed(4)); }
      try {
        const data = await api(`/api/business/saved?${params}`);
        if (!document.getElementById("gdSavedList")) return;
        data.businesses.forEach((b) => saved.set(b.username, true));
        const html = data.businesses.map((b) => card(b, { showPlace: true })).join("");
        if (append) list.insertAdjacentHTML("beforeend", html); else list.innerHTML = html;
        offset += data.businesses.length;
        if (!list.querySelector(".gd-card")) { list.innerHTML = savedEmpty(); bindSavedEmpty(); }
        list.removeAttribute("aria-busy");
        more.hidden = !data.has_more;
        more.disabled = false;
        bindList(list);
      } catch (error) {
        list.removeAttribute("aria-busy");
        list.innerHTML = `<div class="gd-empty"><p>${esc(navigator.onLine ? error.message : "You're offline. Your saved businesses need a connection.")}</p><button type="button" class="secondary" data-retry>Try again</button></div>`;
        list.querySelector("[data-retry]").addEventListener("click", () => { offset = 0; list.innerHTML = skeletons(); page(false); });
      }
    };
    more.addEventListener("click", () => page(true));
    page(false);
  }

  // ---------- Contact actions ----------
  function contactButtons(b, big = false) {
    const items = [];
    if (b.phone) items.push(`<a class="gd-contact" data-ev="call" href="tel:${esc(b.phone.replace(/[^\d+]/g, ""))}">${I.phone}<span>Call</span></a>`);
    if (b.whatsapp) items.push(`<a class="gd-contact gd-wa" data-ev="whatsapp" href="https://wa.me/${digits(b.whatsapp)}" target="_blank" rel="noopener">${I.whatsapp}<span>WhatsApp</span></a>`);
    if (!b.is_own) items.push(`<button type="button" class="gd-contact" data-ev="message">${I.message}<span>Message</span></button>`);
    if (b.website) items.push(`<a class="gd-contact" data-ev="website" href="${esc(b.website)}" target="_blank" rel="noopener">${I.globe}<span>Website</span></a>`);
    if (b.latitude !== null && b.latitude !== undefined || b.address) items.push(`<a class="gd-contact" data-ev="directions" href="${esc(directionsUrl(b))}" target="_blank" rel="noopener">${I.directions}<span>Directions</span></a>`);
    return `<div class="gd-contacts ${big ? "big" : ""}" data-username="${esc(b.username)}">${items.join("")}</div>`;
  }
  function directionsUrl(b) {
    const dest = b.latitude !== null && b.latitude !== undefined ? `${b.latitude},${b.longitude}` : [b.address, b.city, b.country].filter(Boolean).join(", ");
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
  }
  function track(username, type) {
    fetch(`${typeof GALAXY_API_BASE === "string" ? GALAXY_API_BASE : ""}/api/business/u/${encodeURIComponent(username)}/events`, {
      method: "POST", credentials: "include", keepalive: true,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type })
    }).catch(() => {});
  }
  function bindContacts(root) {
    root.querySelectorAll(".gd-contacts").forEach((row) => row.addEventListener("click", async (e) => {
      const el = e.target.closest("[data-ev]");
      if (!el) return;
      e.stopPropagation();
      const username = row.dataset.username;
      if (el.dataset.ev === "message") {
        if (!me()) return needLogin();
        track(username, "message");
        try {
          const { conversation } = await api("/api/chats", { method: "POST", body: JSON.stringify({ username }) });
          await openConversation(conversation);
        } catch (error) { toast(error.message); }
        return;
      }
      track(username, el.dataset.ev);
    }));
  }

  // ---------- Discover screen ----------
  async function openDiscover() {
    screen("Discover", `
      <section class="gd gd-fb" aria-labelledby="gdTitle">
        <aside class="gd-side">
          <header class="gd-head">
            <div>
              <h2 id="gdTitle">Discover</h2>
              <p>See what businesses near you are selling.</p>
            </div>
            <div class="gd-head-actions">
              <button type="button" class="secondary" id="gdCommunitiesBtn"><span aria-hidden="true">✦</span><span>Communities</span></button>
              ${me() ? `<button type="button" class="secondary" id="gdSavedBtn">${I.bookmark}<span>Saved</span></button>` : ""}
              <button type="button" class="secondary gd-mine" id="gdMine">${I.store}<span>${me() ? "Your business" : "List your business"}</span></button>
            </div>
          </header>
          <div class="gd-toolbar">
            <label class="gd-search">${I.search}<input id="gdSearch" type="search" placeholder="Search Discover" aria-label="Search posts and businesses" value="${esc(state.q)}" autocomplete="off"></label>
            <button type="button" class="gd-near" id="gdNear" aria-pressed="${state.near}">${I.locate}<span>Near me</span></button>
          </div>
          <div class="gd-chips gd-radius" id="gdRadius" ${state.near ? "" : "hidden"} aria-label="Distance">
            ${RADII.map((r) => `<button type="button" data-radius="${r}" aria-pressed="${state.radius === r}">${r ? `${r} km` : "Any distance"}</button>`).join("")}
          </div>
          <div class="gd-views" role="tablist" aria-label="Show">
            <button type="button" role="tab" data-view="posts" aria-selected="${state.view === "posts"}">${I.media}<span>Posts</span></button>
            <button type="button" role="tab" data-view="businesses" aria-selected="${state.view === "businesses"}">${I.store}<span>Businesses</span></button>
          </div>
          <h3 class="gd-side-title">Categories</h3>
          <div class="gd-chips gd-cats" id="gdCats" aria-label="Categories"></div>
        </aside>
        <div class="gd-main">
          <p class="gd-note" id="gdNote" role="status" hidden></p>
          <div id="gdComposer" ${state.view === "posts" ? "" : "hidden"}>${composerCard()}</div>
          <section class="gd-promoted-wrap" id="gdPromotedWrap" hidden aria-label="Promoted businesses">
            <h3 class="gd-section-title">Promoted</h3>
            <div class="gd-promoted" id="gdPromoted"></div>
          </section>
          <div id="gdPostsView" ${state.view === "posts" ? "" : "hidden"}>
            <div class="gd-feed" id="gdFeed" aria-live="polite" aria-busy="true"></div>
          </div>
          <div id="gdBizView" ${state.view === "businesses" ? "" : "hidden"}>
            <h3 class="gd-section-title" id="gdListTitle">${state.near ? "Near you" : "Top rated"}</h3>
            <div class="gd-list" id="gdList" aria-busy="true">${skeletons()}</div>
            <button type="button" class="secondary gd-more" id="gdMore" hidden>Show more</button>
          </div>
        </div>
      </section>`);

    document.getElementById("gdCommunitiesBtn").addEventListener("click", () => {
      if (typeof window.showCommunity === "function") window.showCommunity();
      else toast("Communities are loading. Please try again.");
    });
    document.getElementById("gdMine").addEventListener("click", () => (me() ? openManage() : needLogin()));
    document.getElementById("gdSavedBtn")?.addEventListener("click", openSaved);
    let t;
    document.getElementById("gdSearch").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); load(); }, 300); });
    document.getElementById("gdNear").addEventListener("click", () => (state.near ? setNear(false) : locate()));
    document.getElementById("gdRadius").addEventListener("click", (e) => {
      const b = e.target.closest("[data-radius]"); if (!b) return;
      state.radius = Number(b.dataset.radius); syncChips(); load();
    });
    document.querySelector(".gd-views").addEventListener("click", (e) => {
      const b = e.target.closest("[data-view]"); if (!b || b.dataset.view === state.view) return;
      state.view = b.dataset.view;
      syncView();
      load();
    });
    document.getElementById("gdMore").addEventListener("click", () => loadBusinesses(true));
    bindComposerCard(document.getElementById("gdComposer"));
    document.getElementById("gdFeed").innerHTML = postSkeletons();

    await loadCategories();
    renderCats();
    // Start with Near me if the person already allowed location before.
    if (!state.near && navigator.permissions?.query) {
      try { if ((await navigator.permissions.query({ name: "geolocation" })).state === "granted") return locate(true); } catch (_e) { /* ignore */ }
    }
    load();
  }

  function syncView() {
    document.querySelectorAll(".gd-views [data-view]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === state.view)));
    const posts = state.view === "posts";
    const set = (id, show) => { const el = document.getElementById(id); if (el) el.hidden = !show; };
    set("gdPostsView", posts); set("gdComposer", posts); set("gdBizView", !posts);
    if (!posts) pauseFeedVideos();
  }

  // Posts and Businesses share search, Near me and categories.
  function load(more = false) {
    if (state.view === "posts") {
      const feed = document.getElementById("gdFeed");
      if (!feed) return;
      if (!more) loadPromoted();
      return loadPosts(feed, more);
    }
    return loadBusinesses(more);
  }

  async function loadPromoted() {
    const params = new URLSearchParams({ limit: "1" });
    if (state.category) params.set("category", state.category);
    if (state.q) params.set("q", state.q);
    if (state.near && state.coords) {
      params.set("lat", state.coords.lat.toFixed(4));
      params.set("lng", state.coords.lng.toFixed(4));
      if (state.radius) params.set("radius_km", String(state.radius));
    }
    const seq = ++state.seq;
    try {
      const data = await api(`/api/business/discover?${params}`);
      if (seq === state.seq) renderPromoted(data.promoted || []);
    } catch (_e) { if (seq === state.seq) renderPromoted([]); }
  }

  const skeletons = () => Array.from({ length: 4 }, () => '<div class="gd-card gd-skel"></div>').join("");

  function renderCats() {
    const el = document.getElementById("gdCats");
    if (!el) return;
    el.innerHTML = [{ id: "", label: "All" }, ...state.categories]
      .map((c) => `<button type="button" data-cat="${esc(c.id)}" aria-pressed="${state.category === c.id}">${esc(c.label)}</button>`).join("");
    el.onclick = (e) => {
      const b = e.target.closest("[data-cat]"); if (!b) return;
      state.category = b.dataset.cat; syncChips(); load();
    };
  }
  function syncChips() {
    document.querySelectorAll("#gdCats [data-cat]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.cat === state.category)));
    document.querySelectorAll("#gdRadius [data-radius]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.radius) === state.radius)));
    const near = document.getElementById("gdNear");
    if (near) near.setAttribute("aria-pressed", String(state.near));
    const radius = document.getElementById("gdRadius");
    if (radius) radius.hidden = !state.near;
    const title = document.getElementById("gdListTitle");
    if (title) title.textContent = state.near ? "Near you" : state.q || state.category ? "Results" : "Top rated";
  }
  function note(text) {
    const el = document.getElementById("gdNote");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function setNear(on) {
    state.near = on && Boolean(state.coords);
    syncChips();
    note("");
    load();
  }

  function getPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error("unsupported"));
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        reject,
        { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60 * 1000 }
      );
    });
  }

  async function locate(silent = false) {
    const btn = document.getElementById("gdNear");
    btn?.classList.add("busy");
    if (!silent) note("Finding your location…");
    try {
      state.coords = await getPosition();
      sessionStorage.setItem(LOC_KEY, JSON.stringify(state.coords));
      state.near = true;
      note("");
    } catch (error) {
      state.near = false;
      if (!silent) {
        note(error?.code === 1
          ? "Location is turned off for Galaxy. Allow location in your browser settings to see businesses near you."
          : "We couldn't find your location. Showing top-rated businesses instead.");
      }
    } finally {
      btn?.classList.remove("busy");
      syncChips();
      load();
    }
  }

  async function loadBusinesses(more = false) {
    const list = document.getElementById("gdList");
    if (!list) return;
    const seq = ++state.seq;
    if (!more) { state.offset = 0; list.innerHTML = skeletons(); list.setAttribute("aria-busy", "true"); }
    const params = new URLSearchParams({ limit: "24", offset: String(state.offset) });
    if (state.category) params.set("category", state.category);
    if (state.q) params.set("q", state.q);
    if (state.near && state.coords) {
      params.set("lat", state.coords.lat.toFixed(4));
      params.set("lng", state.coords.lng.toFixed(4));
      if (state.radius) params.set("radius_km", String(state.radius));
    }
    const moreBtn = document.getElementById("gdMore");
    if (moreBtn) moreBtn.disabled = true;
    try {
      const data = await api(`/api/business/discover?${params}`);
      if (seq !== state.seq) return;
      if (!more) renderPromoted(data.promoted || []);
      const html = data.businesses.map(card).join("");
      if (more) list.insertAdjacentHTML("beforeend", html); else list.innerHTML = html;
      state.offset += data.businesses.length;
      if (!list.children.length) list.innerHTML = emptyState();
      list.removeAttribute("aria-busy");
      if (moreBtn) { moreBtn.hidden = !data.has_more; moreBtn.disabled = false; }
      bindList(list);
    } catch (error) {
      if (seq !== state.seq) return;
      list.removeAttribute("aria-busy");
      list.innerHTML = `<div class="gd-empty"><p>${esc(navigator.onLine ? error.message : "You're offline. Discover needs a connection.")}</p><button type="button" class="secondary" data-retry>Try again</button></div>`;
      list.querySelector("[data-retry]").addEventListener("click", () => loadBusinesses());
    }
  }

  function emptyState() {
    const wider = state.near && state.radius && state.radius < 100;
    const filtered = state.q || state.category;
    return `<div class="gd-empty">
      ${I.store}
      <p><b>${state.near ? "No businesses here yet" : filtered ? "No matches" : "No businesses yet"}</b></p>
      <p>${wider ? "Try a bigger distance, or be the first to list a business in your area." : filtered ? "Try another category or search." : "Be the first to put your business on Discover."}</p>
      <div class="gd-empty-actions">
        ${wider ? `<button type="button" class="secondary" data-wider>Search ${state.radius < 25 ? "25" : "100"} km</button>` : ""}
        <button type="button" class="primary-button" data-list-own>List your business</button>
      </div>
    </div>`;
  }

  function card(b, opts = {}) {
    const meta = [catLabel(b.category), distanceLabel(b.distance_km), state.near && !opts.showPlace ? "" : place(b)].filter(Boolean).join(" · ");
    return `<article class="gd-card" data-username="${esc(b.username)}" tabindex="0" aria-label="${esc(b.name)}">
      <div class="gd-card-top">
        ${logo(b)}
        <div class="gd-card-id">
          <h4>${esc(b.name)}${verifiedBadge(b)} ${b.is_promoted ? '<span class="gd-tag">Promoted</span>' : ""}</h4>
          <p>${esc(meta)}</p>
        </div>
        ${stars(b.rating, b.review_count)}
        ${saveButton(b)}
      </div>
      ${b.description ? `<p class="gd-card-desc">${esc(b.description)}</p>` : ""}
      ${contactButtons(b)}
    </article>`;
  }

  function renderPromoted(items) {
    const wrap = document.getElementById("gdPromotedWrap");
    const row = document.getElementById("gdPromoted");
    if (!wrap || !row) return;
    wrap.hidden = !items.length;
    row.innerHTML = items.map((b) => {
      const poster = thumb(b.video_url);
      return `<article class="gd-promo" data-username="${esc(b.username)}" tabindex="0" aria-label="${esc(b.name)}, promoted">
        <div class="gd-promo-media">
          ${b.video_url
            ? `<video src="${esc(b.video_url)}" ${poster ? `poster="${esc(poster)}"` : ""} muted playsinline loop preload="none" data-playback-ready="true" aria-hidden="true"></video><span class="gd-promo-play">${I.play}</span>`
            : `<div class="gd-promo-fallback">${logo(b, "xl")}</div>`}
          <span class="gd-tag">Promoted</span>
          ${saveButton(b)}
        </div>
        <div class="gd-promo-body">
          <h4>${esc(b.name)}</h4>
          <p>${esc([catLabel(b.category), distanceLabel(b.distance_km) || place(b)].filter(Boolean).join(" · "))}</p>
          ${stars(b.rating, b.review_count)}
        </div>
      </article>`;
    }).join("");
    // Play promoted videos while they are on screen.
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => entries.forEach((en) => {
        const v = en.target;
        if (en.isIntersecting && en.intersectionRatio > 0.6) v.play().catch(() => {}); else v.pause();
      }), { threshold: [0, 0.6, 1] });
      row.querySelectorAll("video").forEach((v) => io.observe(v));
    }
    row.querySelectorAll(".gd-promo").forEach((el) => {
      el.addEventListener("click", () => openBusiness(el.dataset.username));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter") openBusiness(el.dataset.username); });
    });
  }

  function bindList(list) {
    list.querySelectorAll(".gd-card:not([data-bound])").forEach((el) => {
      el.dataset.bound = "1";
      el.addEventListener("click", () => openBusiness(el.dataset.username));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) openBusiness(el.dataset.username); });
    });
    bindContacts(list);
    list.querySelector("[data-wider]")?.addEventListener("click", () => { state.radius = state.radius < 25 ? 25 : 100; syncChips(); load(); });
    list.querySelector("[data-list-own]")?.addEventListener("click", () => (me() ? openManage("edit") : needLogin()));
  }

  // =========================================================
  // POSTS: a Facebook-style feed of what businesses sell
  // =========================================================
  const posts = new Map();
  const MAX_MEDIA = 10;
  const MAX_VIDEO = 100 * 1024 * 1024;

  const cldRe = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/(image|video)\/upload\/)(.+?)(\.[a-z0-9]+)?(\?.*)?$/i;
  function imageUrl(url, width) {
    const m = String(url || "").match(cldRe);
    return m && m[2] === "image" ? `${m[1]}f_auto,q_auto,c_limit,w_${width}/${m[3]}${m[4] || ""}` : url;
  }
  function posterUrl(url, width) {
    const m = String(url || "").match(cldRe);
    return m && m[2] === "video" ? `${m[1]}so_0,f_jpg,q_auto,c_limit,w_${width}/${m[3]}.jpg` : "";
  }
  const duration = (sec) => {
    const n = Math.round(Number(sec) || 0);
    return n ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}` : "";
  };
  const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;
  const postSkeletons = (n = 2) => Array.from({ length: n }, () => '<div class="gd-post gd-post-skel" aria-hidden="true"><i></i><b></b><span></span></div>').join("");

  // ---------- Composer card ("What are you selling?") ----------
  function composerCard() {
    const u = me();
    if (!u) {
      return `<div class="gd-composer gd-composer-guest">
        <span class="gd-composer-icon">${I.store}</span>
        <p><b>Selling something?</b><span>Log in to post photos and videos of what your business sells.</span></p>
        <button type="button" class="primary-button" data-compose-login>Log in</button>
      </div>`;
    }
    return `<div class="gd-composer">
      <div class="gd-composer-row">
        ${logo({ name: u.display_name || u.username, avatar_url: u.avatar_url }, "sm")}
        <button type="button" class="gd-composer-input" data-compose>What are you selling?</button>
      </div>
      <div class="gd-composer-actions">
        <button type="button" data-compose="pick">${I.media}<span>Photo/video</span></button>
        <button type="button" data-compose-biz>${I.store}<span>Your business</span></button>
      </div>
    </div>`;
  }
  function bindComposerCard(root) {
    if (!root) return;
    root.addEventListener("click", (e) => {
      if (e.target.closest("[data-compose-login]")) return needLogin();
      if (e.target.closest("[data-compose-biz]")) return openManage();
      const c = e.target.closest("[data-compose]");
      if (c) openComposer({ pick: c.dataset.compose === "pick" });
    });
  }

  async function myBusiness() {
    if (!me()) return null;
    if (state.myBiz !== undefined) return state.myBiz;
    try { state.myBiz = (await api("/api/business/me")).business || null; } catch (_e) { return null; }
    return state.myBiz;
  }

  // ---------- Post card ----------
  function textBlock(caption) {
    if (!caption) return "";
    const long = caption.length > 240 || caption.split("\n").length > 4;
    return `<div class="gd-post-text ${long ? "clamped" : ""}"><p>${esc(caption)}</p>${long ? '<button type="button" class="gd-see-more" data-see-more>See more</button>' : ""}</div>`;
  }
  function mediaTile(p, m, i, opts) {
    const label = `${m.type === "video" ? "Video" : "Photo"} ${i + 1} of ${p.media.length}`;
    const more = opts.more ? `<span class="gd-m-more">+${opts.more}</span>` : "";
    if (m.type === "video") {
      const poster = posterUrl(m.url, opts.single ? 1080 : 540);
      if (opts.single) {
        return `<div class="gd-m gd-m-video" data-media="${i}" role="button" tabindex="0" aria-label="Play ${label}">
          <video src="${esc(m.url)}" ${poster ? `poster="${esc(poster)}"` : ""} muted playsinline loop preload="metadata" data-playback-ready="true" data-feed-video></video>
          <button type="button" class="gd-m-sound" data-sound aria-label="${state.muted ? "Turn sound on" : "Turn sound off"}">${state.muted ? I.soundOff : I.soundOn}</button>
          ${duration(m.duration) ? `<span class="gd-m-dur">${duration(m.duration)}</span>` : ""}
        </div>`;
      }
      return `<button type="button" class="gd-m gd-m-video" data-media="${i}" aria-label="${label}">
        ${poster ? `<img src="${esc(poster)}" alt="" loading="lazy" decoding="async">` : `<video src="${esc(m.url)}#t=0.5" muted playsinline preload="metadata" data-playback-ready="true"></video>`}
        <span class="gd-m-play">${I.play}</span>${more}
      </button>`;
    }
    return `<button type="button" class="gd-m" data-media="${i}" aria-label="${label}">
      <img src="${esc(imageUrl(m.url, opts.single ? 1080 : 640))}" alt="" loading="lazy" decoding="async">${more}
    </button>`;
  }
  function mediaGrid(p) {
    const media = p.media || [];
    if (!media.length) return "";
    if (media.length === 1) {
      const m = media[0];
      const ratio = m.width && m.height ? Math.min(1.91, Math.max(0.8, m.width / m.height)) : (m.type === "video" ? 0.8 : 1);
      return `<div class="gd-media one" style="aspect-ratio:${ratio.toFixed(3)}">${mediaTile(p, m, 0, { single: true })}</div>`;
    }
    const shown = media.slice(0, 4);
    const cls = ["", "", "two", "three", "four"][shown.length];
    return `<div class="gd-media ${cls}">${shown.map((m, i) => mediaTile(p, m, i, { more: i === 3 && media.length > 4 ? media.length - 4 : 0 })).join("")}</div>`;
  }
  function statsRow(p) {
    const likes = p.like_count ? `<span class="gd-post-likes"><i>${I.likeOn}</i>${Number(p.like_count).toLocaleString()}</span>` : "<span></span>";
    const comments = p.comment_count ? `<button type="button" class="gd-link-btn" data-comment-toggle>${plural(p.comment_count, "comment")}</button>` : "";
    return `${likes}${comments}`;
  }
  function postCard(p) {
    const meta = [catLabel(p.category), distanceLabel(p.distance_km) || place(p), timeAgo(p.created_at)].filter(Boolean);
    return `<article class="gd-post" data-post="${esc(p.id)}" data-username="${esc(p.username)}" aria-label="Post by ${esc(p.name)}">
      <header class="gd-post-head">
        <button type="button" class="gd-post-logo" data-open-biz aria-label="Open ${esc(p.name)}">${logo(p, "sm")}</button>
        <div class="gd-post-id">
          <p class="gd-post-name"><button type="button" data-open-biz>${esc(p.name)}</button>${p.is_promoted ? '<span class="gd-tag">Promoted</span>' : ""}</p>
          <p class="gd-post-meta">${meta.map(esc).join(" · ")}</p>
        </div>
        ${saveButton(p)}
        ${p.is_own ? `<button type="button" class="gd-post-menu" data-post-menu aria-label="Post options" aria-haspopup="menu">${I.more}</button>` : ""}
      </header>
      ${p.price ? `<p class="gd-price">${esc(p.price)}</p>` : ""}
      ${textBlock(p.caption)}
      ${mediaGrid(p)}
      <div class="gd-post-stats">${statsRow(p)}</div>
      <div class="gd-post-actions">
        <button type="button" data-like aria-pressed="${Boolean(p.liked)}">${p.liked ? I.likeOn : I.like}<span>Like</span></button>
        <button type="button" data-comment>${I.comment}<span>Comment</span></button>
        ${p.is_own ? "" : `<button type="button" data-message>${I.message}<span>Message</span></button>`}
        <button type="button" data-share>${I.share}<span>Share</span></button>
      </div>
      <section class="gd-comments" hidden aria-label="Comments"></section>
    </article>`;
  }
  function paintPost(card, p) {
    card.querySelector(".gd-post-stats").innerHTML = statsRow(p);
    const like = card.querySelector("[data-like]");
    like.setAttribute("aria-pressed", String(Boolean(p.liked)));
    like.innerHTML = `${p.liked ? I.likeOn : I.like}<span>Like</span>`;
  }
  const cardsFor = (id) => document.querySelectorAll(`.gd-post[data-post="${CSS.escape(id)}"]`);

  // ---------- Feed loading (Discover, a business page, one shared post) ----------
  function feedEmpty() {
    const filtered = state.q || state.category || state.near;
    return `<div class="gd-empty">
      ${I.media}
      <p><b>${filtered ? "No posts match" : "No posts yet"}</b></p>
      <p>${filtered ? "Try another category, a bigger distance, or clear your search." : "Businesses post photos and videos of what they sell here. Be the first."}</p>
      <div class="gd-empty-actions">
        ${state.view === "posts" ? '<button type="button" class="secondary" data-see-biz>Browse businesses</button>' : ""}
        <button type="button" class="primary-button" data-compose>Create a post</button>
      </div>
    </div>`;
  }
  async function loadPosts(el, more = false) {
    const f = el._feed || (el._feed = { next: null, seq: 0, loading: false, username: el.dataset.username || "" });
    if (more && (!f.next || f.loading)) return;
    const seq = ++f.seq;
    f.loading = true;
    if (!more) { f.next = null; el.setAttribute("aria-busy", "true"); el.innerHTML = postSkeletons(); }
    const params = new URLSearchParams({ limit: "8" });
    if (f.username) params.set("username", f.username);
    else {
      if (state.category) params.set("category", state.category);
      if (state.q) params.set("q", state.q);
      if (state.near && state.coords) {
        params.set("lat", state.coords.lat.toFixed(4));
        params.set("lng", state.coords.lng.toFixed(4));
        if (state.radius) params.set("radius_km", String(state.radius));
      }
    }
    if (more && f.next) { params.set("before", f.next.before); params.set("before_id", f.next.before_id); }
    if (state.coords && f.username) { params.set("lat", state.coords.lat.toFixed(4)); params.set("lng", state.coords.lng.toFixed(4)); }
    let tail = el.querySelector(":scope > .gd-feed-tail");
    if (tail) tail.innerHTML = '<span class="gd-spinner" aria-label="Loading more posts"></span>';
    try {
      const data = await api(`/api/business/posts?${params}`);
      if (seq !== f.seq) return;
      data.posts.forEach((p) => posts.set(p.id, p));
      const html = data.posts.map(postCard).join("");
      tail?.remove();
      if (more) el.insertAdjacentHTML("beforeend", html); else el.innerHTML = html;
      f.next = data.next;
      if (!el.querySelector(".gd-post")) {
        el.innerHTML = f.username ? `<p class="gd-muted gd-feed-none">No posts yet.</p>` : feedEmpty();
      } else if (f.next) {
        el.insertAdjacentHTML("beforeend", '<div class="gd-feed-tail"><button type="button" class="secondary gd-more" data-more-posts>Show more posts</button></div>');
        watchTail(el);
      } else if (!f.username) {
        el.insertAdjacentHTML("beforeend", `<p class="gd-feed-end">You're all caught up.</p>`);
      }
      el.removeAttribute("aria-busy");
      bindPosts(el);
      observeVideos(el);
    } catch (error) {
      if (seq !== f.seq) return;
      el.removeAttribute("aria-busy");
      const msg = esc(navigator.onLine ? error.message : "You're offline. Posts need a connection.");
      if (more && tail) tail.innerHTML = `<p class="gd-muted">${msg}</p><button type="button" class="secondary" data-more-posts>Try again</button>`;
      else el.innerHTML = `<div class="gd-empty"><p>${msg}</p><button type="button" class="secondary" data-retry-posts>Try again</button></div>`;
      bindPosts(el);
    } finally {
      if (seq === f.seq) f.loading = false;
    }
  }

  // Load the next page as the end of the feed comes into view.
  const tailIO = "IntersectionObserver" in window ? new IntersectionObserver((entries) => entries.forEach((en) => {
    if (!en.isIntersecting) return;
    tailIO.unobserve(en.target);
    const feed = en.target.closest(".gd-feed");
    if (feed) loadPosts(feed, true);
  }), { rootMargin: "600px 0px" }) : null;
  function watchTail(el) {
    const tail = el.querySelector(":scope > .gd-feed-tail");
    if (tail && tailIO) tailIO.observe(tail);
  }

  // Videos in single-video posts play muted while mostly on screen, one at a time.
  const videoIO = "IntersectionObserver" in window ? new IntersectionObserver((entries) => entries.forEach((en) => {
    const v = en.target;
    if (en.isIntersecting && en.intersectionRatio >= 0.6 && !document.querySelector(".gd-viewer")) {
      document.querySelectorAll("video[data-feed-video]").forEach((o) => { if (o !== v) o.pause(); });
      v.muted = state.muted;
      v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
    } else v.pause();
  }), { threshold: [0, 0.6, 1] }) : null;
  function observeVideos(el) {
    if (!videoIO) return;
    el.querySelectorAll("video[data-feed-video]:not([data-observed])").forEach((v) => { v.dataset.observed = "1"; videoIO.observe(v); });
  }
  function pauseFeedVideos() { document.querySelectorAll("video[data-feed-video]").forEach((v) => v.pause()); }
  function paintSound() {
    document.querySelectorAll("[data-sound]").forEach((b) => {
      b.innerHTML = state.muted ? I.soundOff : I.soundOn;
      b.setAttribute("aria-label", state.muted ? "Turn sound on" : "Turn sound off");
    });
    document.querySelectorAll("video[data-feed-video]").forEach((v) => { v.muted = state.muted; });
  }

  // ---------- Post interactions ----------
  function bindPosts(el) {
    if (el.dataset.postsBound) return;
    el.dataset.postsBound = "1";
    el.addEventListener("click", (e) => {
      const t = e.target;
      if (t.closest("[data-retry-posts]")) return loadPosts(el);
      if (t.closest("[data-more-posts]")) return loadPosts(el, true);
      if (t.closest("[data-see-biz]")) { state.view = "businesses"; syncView(); return load(); }
      if (t.closest("[data-compose]")) return openComposer({});
      const card = t.closest(".gd-post");
      const p = card && posts.get(card.dataset.post);
      if (!p) return;
      if (t.closest("[data-open-biz]")) return openBusiness(p.username);
      if (t.closest("[data-see-more]")) { card.querySelector(".gd-post-text").classList.remove("clamped"); t.closest("[data-see-more]").remove(); return; }
      if (t.closest("[data-sound]")) { e.stopPropagation(); state.muted = !state.muted; paintSound(); const v = card.querySelector("video[data-feed-video]"); if (v && v.paused) v.play().catch(() => {}); return; }
      const tile = t.closest("[data-media]");
      if (tile) return openViewer(p, Number(tile.dataset.media));
      if (t.closest("[data-like]")) return toggleLike(p);
      if (t.closest("[data-comment]")) return toggleComments(card, p, true);
      if (t.closest("[data-comment-toggle]")) return toggleComments(card, p);
      if (t.closest("[data-message]")) return messageBusiness(p.username);
      if (t.closest("[data-share]")) return sharePost(p);
      if (t.closest("[data-post-menu]")) return postMenu(t.closest("[data-post-menu]"), p);
      if (t.closest("[data-delete-comment]")) return deleteComment(card, p, t.closest("[data-delete-comment]").dataset.deleteComment);
      if (t.closest("[data-comment-login]")) return needLogin();
    });
    el.addEventListener("keydown", (e) => {
      const tile = e.target.closest?.("[data-media][role=button]");
      if (tile && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        const card = tile.closest(".gd-post");
        const p = card && posts.get(card.dataset.post);
        if (p) openViewer(p, Number(tile.dataset.media));
      }
    });
    el.addEventListener("submit", (e) => {
      const form = e.target.closest(".gd-comment-form");
      if (!form) return;
      e.preventDefault();
      const card = form.closest(".gd-post");
      const p = card && posts.get(card.dataset.post);
      if (p) addComment(card, p, form);
    });
  }

  async function messageBusiness(username) {
    if (!me()) return needLogin();
    track(username, "message");
    try {
      const { conversation } = await api("/api/chats", { method: "POST", body: JSON.stringify({ username }) });
      pauseFeedVideos();
      await openConversation(conversation);
    } catch (error) { toast(error.message); }
  }

  async function toggleLike(p) {
    if (!me()) return needLogin();
    if (p._liking) return;
    p._liking = true;
    const next = !p.liked;
    p.liked = next;
    p.like_count = Math.max(0, p.like_count + (next ? 1 : -1));
    cardsFor(p.id).forEach((c) => paintPost(c, p));
    try {
      const r = await api(`/api/business/posts/${encodeURIComponent(p.id)}/like`, { method: next ? "PUT" : "DELETE" });
      p.liked = r.liked; p.like_count = r.like_count;
    } catch (error) {
      p.liked = !next;
      p.like_count = Math.max(0, p.like_count + (next ? -1 : 1));
      toast(error.message);
    } finally {
      p._liking = false;
      cardsFor(p.id).forEach((c) => paintPost(c, p));
    }
  }

  async function sharePost(p) {
    const url = `${window.location.origin}/?post=${encodeURIComponent(p.id)}`;
    const text = [p.name, p.price, p.caption && p.caption.slice(0, 120)].filter(Boolean).join(" · ");
    if (navigator.share) {
      try { await navigator.share({ title: p.name, text, url }); return; } catch (error) { if (error?.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(url); toast("Link copied."); } catch (_e) { window.prompt("Copy this link", url); }
  }

  function postMenu(btn, p) {
    document.querySelector(".gd-pop")?.remove();
    const pop = document.createElement("div");
    pop.className = "gd-pop";
    pop.setAttribute("role", "menu");
    pop.innerHTML = `<button type="button" role="menuitem" data-act="edit">${I.edit}<span>Edit post</span></button>
      <button type="button" role="menuitem" data-act="delete" class="danger">${I.trash}<span>Delete post</span></button>`;
    btn.closest(".gd-post-head").append(pop);
    pop.querySelector("button").focus();
    const close = (e) => {
      if (e && pop.contains(e.target)) return;
      pop.remove();
      document.removeEventListener("click", close, true);
      document.removeEventListener("keydown", onKey, true);
    };
    const onKey = (e) => { if (e.key === "Escape") { close(); btn.focus(); } };
    setTimeout(() => { document.addEventListener("click", close, true); document.addEventListener("keydown", onKey, true); });
    pop.addEventListener("click", async (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (!act) return;
      close();
      if (act === "edit") return openComposer({ edit: p });
      if (!window.confirm("Delete this post? Its photos, videos, likes and comments will be removed.")) return;
      try {
        await api(`/api/business/posts/${encodeURIComponent(p.id)}`, { method: "DELETE" });
        cardsFor(p.id).forEach((c) => c.remove());
        posts.delete(p.id);
        toast("Post deleted.");
        if (document.querySelector(".gd-single")) openDiscover();
      } catch (error) { toast(error.message); }
    });
  }

  // ---------- Comments ----------
  function commentHtml(c) {
    return `<article class="gd-comment" data-comment-id="${esc(c.id)}">
      ${logo({ name: c.display_name || c.username, avatar_url: c.avatar_url }, "xs")}
      <div class="gd-comment-body">
        <div class="gd-bubble"><b>${esc(c.display_name || c.username)}</b><p>${esc(c.content)}</p></div>
        <small>${esc(timeAgo(c.created_at))}${c.can_delete ? ` · <button type="button" class="gd-link-btn" data-delete-comment="${esc(c.id)}">Delete</button>` : ""}</small>
      </div>
    </article>`;
  }
  function commentForm() {
    const u = me();
    if (!u) return '<button type="button" class="secondary gd-comment-login" data-comment-login>Log in to comment</button>';
    return `<form class="gd-comment-form">
      ${logo({ name: u.display_name || u.username, avatar_url: u.avatar_url }, "xs")}
      <input name="content" maxlength="1000" placeholder="Write a comment…" aria-label="Write a comment" autocomplete="off" required>
      <button type="submit" aria-label="Post comment">${I.send}</button>
    </form>`;
  }
  async function toggleComments(card, p, focus = false) {
    const box = card.querySelector(".gd-comments");
    if (!box.hidden && !focus) { box.hidden = true; return; }
    box.hidden = false;
    if (!box.dataset.loaded) {
      box.dataset.loaded = "1";
      box.innerHTML = `<div class="gd-comment-list"><p class="gd-muted">Loading comments…</p></div>${commentForm()}`;
      try {
        const data = await api(`/api/business/posts/${encodeURIComponent(p.id)}/comments`);
        box.querySelector(".gd-comment-list").innerHTML = data.comments.length ? data.comments.map(commentHtml).join("") : '<p class="gd-muted gd-no-comments">No comments yet. Ask about price, sizes or delivery.</p>';
      } catch (error) {
        delete box.dataset.loaded;
        box.querySelector(".gd-comment-list").innerHTML = `<p class="gd-muted">${esc(error.message)}</p>`;
      }
    }
    if (focus) box.querySelector(".gd-comment-form input")?.focus();
  }
  async function addComment(card, p, form) {
    const input = form.content;
    const content = input.value.trim();
    if (!content) return;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; input.disabled = true;
    try {
      const { comment, comment_count } = await api(`/api/business/posts/${encodeURIComponent(p.id)}/comments`, { method: "POST", body: JSON.stringify({ content }) });
      const list = card.querySelector(".gd-comment-list");
      list.querySelector(".gd-no-comments")?.remove();
      list.insertAdjacentHTML("beforeend", commentHtml(comment));
      input.value = "";
      p.comment_count = comment_count;
      cardsFor(p.id).forEach((c) => paintPost(c, p));
    } catch (error) { toast(error.message); }
    finally { btn.disabled = false; input.disabled = false; input.focus(); }
  }
  async function deleteComment(card, p, id) {
    if (!window.confirm("Delete this comment?")) return;
    try {
      const r = await api(`/api/business/posts/${encodeURIComponent(p.id)}/comments/${encodeURIComponent(id)}`, { method: "DELETE" });
      card.querySelector(`[data-comment-id="${CSS.escape(id)}"]`)?.remove();
      p.comment_count = r.comment_count;
      cardsFor(p.id).forEach((c) => paintPost(c, p));
      const list = card.querySelector(".gd-comment-list");
      if (list && !list.querySelector(".gd-comment")) list.innerHTML = '<p class="gd-muted gd-no-comments">No comments yet.</p>';
    } catch (error) { toast(error.message); }
  }

  // ---------- Full-screen photo and video viewer ----------
  function openViewer(p, start = 0) {
    if (!p.media?.length) return;
    pauseFeedVideos();
    const opener = document.activeElement;
    let i = Math.min(Math.max(start, 0), p.media.length - 1);
    const v = document.createElement("div");
    v.className = "gd-viewer";
    v.setAttribute("role", "dialog");
    v.setAttribute("aria-modal", "true");
    v.setAttribute("aria-label", `${p.name}: photos and videos`);
    v.innerHTML = `
      <header class="gd-viewer-top">
        <button type="button" data-v="close" aria-label="Close">${I.close}</button>
        <div class="gd-viewer-id">${logo(p, "xs")}<b>${esc(p.name)}</b></div>
        <span class="gd-viewer-count" aria-live="polite"></span>
      </header>
      <div class="gd-viewer-stage"></div>
      <button type="button" class="gd-viewer-nav prev" data-v="prev" aria-label="Previous">${I.back}</button>
      <button type="button" class="gd-viewer-nav next" data-v="next" aria-label="Next">${I.right}</button>
      <footer class="gd-viewer-foot">
        ${p.price ? `<b class="gd-price">${esc(p.price)}</b>` : ""}
        ${p.caption ? `<p>${esc(p.caption)}</p>` : ""}
        ${p.is_own ? "" : `<button type="button" class="primary-button" data-v="message">${I.message}<span>Message ${esc(p.name)}</span></button>`}
      </footer>`;
    document.body.append(v);
    document.documentElement.classList.add("gd-lock");
    const stage = v.querySelector(".gd-viewer-stage");
    const paint = () => {
      const m = p.media[i];
      stage.innerHTML = m.type === "video"
        ? `<video src="${esc(m.url)}" ${posterUrl(m.url, 1080) ? `poster="${esc(posterUrl(m.url, 1080))}"` : ""} controls autoplay playsinline data-playback-ready="true"></video>`
        : `<img src="${esc(imageUrl(m.url, 2048))}" alt="${esc(`Photo ${i + 1} from ${p.name}`)}">`;
      v.querySelector(".gd-viewer-count").textContent = p.media.length > 1 ? `${i + 1} / ${p.media.length}` : "";
      v.querySelector(".prev").hidden = i === 0;
      v.querySelector(".next").hidden = i === p.media.length - 1;
    };
    const go = (d) => { const n = i + d; if (n >= 0 && n < p.media.length) { i = n; paint(); } };
    const close = () => {
      v.remove();
      document.documentElement.classList.remove("gd-lock");
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
    const onKey = (e) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
    };
    document.addEventListener("keydown", onKey);
    v.addEventListener("click", (e) => {
      const a = e.target.closest("[data-v]")?.dataset.v;
      if (a === "close") close();
      else if (a === "prev") go(-1);
      else if (a === "next") go(1);
      else if (a === "message") { close(); messageBusiness(p.username); }
    });
    let sx = 0, sy = 0;
    stage.addEventListener("touchstart", (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) close();
    }, { passive: true });
    paint();
    v.querySelector("[data-v=close]").focus();
  }

  // ---------- Create / edit a post ----------
  async function shrinkImage(file) {
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type) || !window.createImageBitmap) return file;
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
      if (scale === 1 && file.size < 1.5 * 1024 * 1024) { bmp.close?.(); return file; }
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close?.();
      const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.86));
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], file.name.replace(/\.[a-z0-9]+$/i, "") + ".jpg", { type: "image/jpeg" });
    } catch (_e) { return file; }
  }

  async function openComposer({ pick = false, edit = null } = {}) {
    if (!me()) return needLogin();
    if (document.querySelector(".gd-sheet-wrap")) return;
    const biz = await myBusiness();
    const wrap = document.createElement("div");
    wrap.className = "gd-sheet-wrap";
    document.body.append(wrap);
    document.documentElement.classList.add("gd-lock");
    pauseFeedVideos();
    const opener = document.activeElement;
    const closeSheet = () => {
      wrap.remove();
      document.documentElement.classList.remove("gd-lock");
      document.removeEventListener("keydown", onKey);
      items.forEach((it) => URL.revokeObjectURL(it.url));
      opener?.focus?.();
    };
    const items = [];
    let xhr = null;

    if (!biz) {
      wrap.innerHTML = `<div class="gd-sheet gd-sheet-small" role="dialog" aria-modal="true" aria-labelledby="gdSheetTitle">
        <header class="gd-sheet-head"><h3 id="gdSheetTitle">Set up your business first</h3><button type="button" class="gd-icon-btn" data-close aria-label="Close">${I.close}</button></header>
        <div class="gd-sheet-body">
          <p class="gd-muted">Posts on Discover come from businesses, so people can call, message and find you. It's free and takes a minute.</p>
          <button type="button" class="primary-button" data-setup>${I.store}<span>Set up my business</span></button>
        </div>
      </div>`;
      wrap.querySelector("[data-setup]").addEventListener("click", () => { closeSheet(); openManage("edit"); });
    } else {
      wrap.innerHTML = `<div class="gd-sheet gd-compose" role="dialog" aria-modal="true" aria-labelledby="gdSheetTitle">
        <header class="gd-sheet-head">
          <button type="button" class="gd-icon-btn" data-close aria-label="Close">${I.close}</button>
          <h3 id="gdSheetTitle">${edit ? "Edit post" : "Create post"}</h3>
          <button type="button" class="primary-button gd-post-btn" data-submit ${edit ? "" : "disabled"}>${edit ? "Save" : "Post"}</button>
        </header>
        <div class="gd-sheet-body">
          <div class="gd-compose-who">${logo(biz, "sm")}<div><b>${esc(biz.name)}</b><small>${biz.is_listed ? "Posting to Discover" : "Your listing is hidden, so only you will see this"} · ${esc(catLabel(biz.category))}</small></div></div>
          <textarea name="caption" maxlength="2000" rows="4" placeholder="What are you selling? Add details like size, colour, condition or delivery." aria-label="Description">${esc(edit?.caption || "")}</textarea>
          <label class="gd-compose-price"><span>Price</span><input name="price" maxlength="40" placeholder="e.g. $25, 300 EGP or Free" value="${esc(edit?.price || "")}" autocomplete="off"></label>
          ${edit ? `<p class="gd-fine">Photos and videos can't be changed after posting. Delete the post and post again to change them.</p>` : `
          <div class="gd-compose-media" id="gdComposeMedia"></div>
          <button type="button" class="gd-compose-add" data-add>${I.media}<span><b>Add photos and videos</b><small>Up to ${MAX_MEDIA}. Videos up to 100 MB.</small></span></button>
          <input type="file" accept="image/*,video/*" multiple hidden data-file>`}
          <p class="gd-error" data-error role="alert" hidden></p>
          <div class="gd-progress" data-progress hidden><i></i><span>Uploading…</span></div>
        </div>
      </div>`;
    }
    const sheet = wrap.querySelector(".gd-sheet");
    const caption = wrap.querySelector("[name=caption]");
    const price = wrap.querySelector("[name=price]");
    const submit = wrap.querySelector("[data-submit]");
    const errEl = wrap.querySelector("[data-error]");
    const dirty = () => items.length || (caption && caption.value.trim() !== (edit?.caption || "")) || (price && price.value.trim() !== (edit?.price || ""));
    const tryClose = () => {
      if (xhr) { if (!window.confirm("Stop uploading this post?")) return; xhr.abort(); }
      else if (biz && dirty() && !window.confirm(edit ? "Discard your changes?" : "Discard this post?")) return;
      closeSheet();
    };
    const onKey = (e) => { if (e.key === "Escape") tryClose(); };
    document.addEventListener("keydown", onKey);
    wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) tryClose(); });
    (caption || wrap.querySelector("[data-setup]"))?.focus();
    if (!biz) return;

    const showErr2 = (m) => { errEl.textContent = m; errEl.hidden = !m; };
    const sync = () => { if (!edit) submit.disabled = !items.length || Boolean(xhr); };
    const fileInput = wrap.querySelector("[data-file]");
    const mediaBox = wrap.querySelector("#gdComposeMedia");
    const paintMedia = () => {
      if (!mediaBox) return;
      mediaBox.innerHTML = items.map((it, i) => `<div class="gd-compose-tile">
          ${it.file.type.startsWith("video/") ? `<video src="${esc(it.url)}#t=0.5" muted playsinline preload="metadata" data-playback-ready="true"></video><span class="gd-m-play">${I.play}</span>` : `<img src="${esc(it.url)}" alt="">`}
          <button type="button" data-remove="${i}" aria-label="Remove ${it.file.type.startsWith("video/") ? "video" : "photo"} ${i + 1}">${I.close}</button>
        </div>`).join("");
      mediaBox.hidden = !items.length;
      const add = wrap.querySelector("[data-add]");
      if (add) add.hidden = items.length >= MAX_MEDIA;
      sync();
    };
    paintMedia();
    wrap.querySelector("[data-add]")?.addEventListener("click", () => fileInput.click());
    mediaBox?.addEventListener("click", (e) => {
      const r = e.target.closest("[data-remove]");
      if (!r) return;
      const [it] = items.splice(Number(r.dataset.remove), 1);
      URL.revokeObjectURL(it.url);
      paintMedia();
    });
    fileInput?.addEventListener("change", async () => {
      const picked = [...fileInput.files];
      fileInput.value = "";
      showErr2("");
      const notes = [];
      for (const file of picked) {
        if (items.length >= MAX_MEDIA) { notes.push(`You can add up to ${MAX_MEDIA} photos and videos.`); break; }
        if (!/^(image|video)\//.test(file.type)) { notes.push(`${file.name} isn't a photo or video.`); continue; }
        if (file.type.startsWith("video/") && file.size > MAX_VIDEO) { notes.push(`${file.name} is over 100 MB.`); continue; }
        const ready = file.type.startsWith("image/") ? await shrinkImage(file) : file;
        if (ready.type.startsWith("image/") && ready.size > 15 * 1024 * 1024) { notes.push(`${file.name} is over 15 MB.`); continue; }
        items.push({ file: ready, url: URL.createObjectURL(ready) });
      }
      showErr2(notes.join(" "));
      paintMedia();
    });
    if (pick && fileInput) fileInput.click();

    submit.addEventListener("click", async () => {
      showErr2("");
      if (edit) {
        submit.disabled = true;
        try {
          const { post } = await api(`/api/business/posts/${encodeURIComponent(edit.id)}`, { method: "PATCH", body: JSON.stringify({ caption: caption.value, price: price.value }) });
          Object.assign(edit, post);
          posts.set(post.id, edit);
          cardsFor(post.id).forEach((c) => { c.outerHTML = postCard(edit); });
          document.querySelectorAll(".gd-feed").forEach(observeVideos);
          closeSheet();
          toast("Post updated.");
        } catch (error) { showErr2(error.message); submit.disabled = false; }
        return;
      }
      if (!items.length) return showErr2("Add at least one photo or video of what you sell.");
      const form = new FormData();
      form.append("caption", caption.value);
      form.append("price", price.value);
      items.forEach((it) => form.append("media", it.file, it.file.name));
      const bar = wrap.querySelector("[data-progress]");
      bar.hidden = false;
      sheet.classList.add("busy");
      xhr = new XMLHttpRequest();
      sync();
      xhr.open("POST", `${typeof GALAXY_API_BASE === "string" ? GALAXY_API_BASE : ""}/api/business/posts`);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (e) => {
        if (!e.lengthComputable) return;
        const pct = Math.round((e.loaded / e.total) * 100);
        bar.querySelector("i").style.width = `${pct}%`;
        bar.querySelector("span").textContent = pct < 100 ? `Uploading… ${pct}%` : "Processing your media…";
      };
      const fail = (message) => {
        xhr = null;
        bar.hidden = true;
        bar.querySelector("i").style.width = "0";
        sheet.classList.remove("busy");
        showErr2(message);
        sync();
      };
      xhr.onerror = () => fail(navigator.onLine ? "The upload was interrupted. Please try again." : "You're offline. Connect and try again.");
      xhr.onabort = () => { xhr = null; };
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText || "{}"); } catch (_e) { /* ignore */ }
        if (xhr.status !== 201 || !body.post) return fail(body.error || "We couldn't post that. Please try again.");
        xhr = null;
        const post = body.post;
        posts.set(post.id, post);
        closeSheet();
        toast(biz.is_listed ? "Posted to Discover." : "Posted. Turn on “Show on Discover” so people can see it.");
        document.querySelectorAll(".gd-feed").forEach((feed) => {
          if (feed.id === "gdSingle") return;
          if (feed._feed?.username && feed._feed.username.toLowerCase() !== post.username.toLowerCase()) return;
          feed.querySelector(":scope > .gd-empty, :scope > .gd-feed-none")?.remove();
          feed.insertAdjacentHTML("afterbegin", postCard(post));
          bindPosts(feed);
          observeVideos(feed);
        });
      };
      xhr.send(form);
    });
  }

  // ---------- One shared post (/?post=<id>) ----------
  async function openPost(id) {
    screen("Post", `<section class="gd gd-single" aria-label="Post">
        <button type="button" class="secondary gd-back-discover" id="gdBackDiscover">${I.back}<span>Discover</span></button>
        <div class="gd-feed" id="gdSingle" aria-busy="true">${postSkeletons(1)}</div>
      </section>`);
    document.getElementById("gdBackDiscover").addEventListener("click", openDiscover);
    await loadCategories();
    const el = document.getElementById("gdSingle");
    try {
      const { post } = await api(`/api/business/posts/${encodeURIComponent(id)}`);
      posts.set(post.id, post);
      el.innerHTML = postCard(post);
      el.removeAttribute("aria-busy");
      bindPosts(el);
      observeVideos(el);
      toggleComments(el.querySelector(".gd-post"), post);
    } catch (error) {
      el.removeAttribute("aria-busy");
      el.innerHTML = `<div class="gd-empty">${I.media}<p><b>${esc(error.message)}</b></p><p>It may have been deleted.</p><div class="gd-empty-actions"><button type="button" class="primary-button" data-go-discover>Browse Discover</button></div></div>`;
      el.querySelector("[data-go-discover]").addEventListener("click", openDiscover);
    }
  }

  // ---------- Business page ----------
  async function openBusiness(username) {
    screen("Business", `<section class="gd gd-biz" aria-busy="true"><div class="gd-card gd-skel tall"></div><div class="gd-card gd-skel"></div></section>`);
    await loadCategories();
    const root = document.querySelector(".gd-biz");
    try {
      const { business: b } = await api(`/api/business/u/${encodeURIComponent(username)}`);
      if (state.coords && b.latitude !== null) b.distance_km = haversine(state.coords, { lat: b.latitude, lng: b.longitude });
      root.removeAttribute("aria-busy");
      root.innerHTML = `
        <header class="gd-biz-head">
          ${logo(b, "xl")}
          <div class="gd-biz-id">
            <p class="gd-biz-cat">${esc(catLabel(b.category))} ${b.is_promoted ? '<span class="gd-tag">Promoted</span>' : ""} ${b.is_listed ? "" : '<span class="gd-tag muted">Hidden from Discover</span>'}</p>
            <h2>${esc(b.name)}${verifiedBadge(b)}</h2>
            <p class="gd-biz-meta">${stars(b.rating, b.review_count)} ${[distanceLabel(b.distance_km), place(b)].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join("")}</p>
          </div>
          ${b.is_own ? `<button type="button" class="primary-button" id="gdManage">${I.edit}<span>Manage</span></button>` : saveButton(b, true)}
        </header>
        ${contactButtons(b, true)}
        <section class="gd-panel">
          ${b.description ? `<p class="gd-about">${esc(b.description)}</p>` : ""}
          <ul class="gd-facts">
            ${b.hours ? `<li>${I.clock}<span>${esc(b.hours)}</span></li>` : ""}
            ${b.address || place(b) ? `<li>${I.pin}<span>${esc([b.address, place(b)].filter(Boolean).join(", "))}</span></li>` : ""}
            ${b.phone ? `<li>${I.phone}<span>${esc(b.phone)}</span></li>` : ""}
            ${b.website ? `<li>${I.globe}<span>${esc(b.website.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</span></li>` : ""}
          </ul>
          <button type="button" class="gd-row-link" id="gdProfile">${I.user}<span><b>See videos from @${esc(b.username)}</b><small>Open their Galaxy profile</small></span>${I.right}</button>
        </section>
        <section class="gd-biz-posts" aria-labelledby="gdBizPostsTitle">
          <div class="gd-biz-posts-head">
            <h3 class="gd-section-title" id="gdBizPostsTitle">Posts</h3>
            ${b.is_own ? `<button type="button" class="primary-button" id="gdBizCompose">${I.media}<span>Create post</span></button>` : ""}
          </div>
          <div class="gd-feed" id="gdBizFeed" data-username="${esc(b.username)}"></div>
        </section>
        <section class="gd-panel" id="gdReviews" aria-label="Reviews"><p class="gd-muted">Loading reviews…</p></section>`;
      bindContacts(root);
      document.getElementById("gdManage")?.addEventListener("click", () => openManage());
      document.getElementById("gdProfile").addEventListener("click", () => {
        if (!b.is_own) track(b.username, "profile");
        window.GalaxyProfile?.open(b.username);
      });
      document.getElementById("gdBizCompose")?.addEventListener("click", () => openComposer({}));
      loadPosts(document.getElementById("gdBizFeed"));
      loadReviews(b);
    } catch (error) {
      root.removeAttribute("aria-busy");
      root.innerHTML = `<div class="gd-empty"><p>${esc(error.message)}</p><button type="button" class="secondary" id="gdBack">Back to Discover</button></div>`;
      document.getElementById("gdBack").addEventListener("click", openDiscover);
    }
  }

  function haversine(a, b) {
    const r = (d) => (d * Math.PI) / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  async function loadReviews(b) {
    const el = document.getElementById("gdReviews");
    if (!el) return;
    try {
      const data = await api(`/api/business/u/${encodeURIComponent(b.username)}/reviews`);
      const max = Math.max(1, ...Object.values(data.breakdown));
      const canReview = !b.is_own;
      const mine = b.my_review;
      el.innerHTML = `
        <div class="gd-reviews-head">
          <h3>Reviews</h3>
          ${data.review_count ? `<div class="gd-score"><b>${data.rating.toFixed(1)}</b><span class="gd-stars-row" aria-hidden="true">${starRow(data.rating)}</span><small>${data.review_count} review${data.review_count === 1 ? "" : "s"}</small></div>` : ""}
        </div>
        ${data.review_count ? `<div class="gd-bars">${[5, 4, 3, 2, 1].map((n) => `<div class="gd-bar"><span>${n}</span><i><em style="width:${(data.breakdown[n] / max) * 100}%"></em></i><small>${data.breakdown[n]}</small></div>`).join("")}</div>` : ""}
        ${canReview ? reviewForm(mine) : ""}
        <div class="gd-review-list">
          ${data.reviews.length ? data.reviews.map((r) => `
            <article class="gd-review">
              <header>${logo({ name: r.display_name || r.username, avatar_url: r.avatar_url }, "sm")}<div><b>${esc(r.display_name || r.username)}</b><small><span class="gd-stars-row">${starRow(r.rating)}</span> · ${esc(timeAgo(r.updated_at))}</small></div></header>
              ${r.content ? `<p>${esc(r.content)}</p>` : ""}
            </article>`).join("") : `<p class="gd-muted">No reviews yet.${canReview ? " Be the first to share how it went." : ""}</p>`}
        </div>`;
      bindReviewForm(el, b);
    } catch (error) {
      el.innerHTML = `<p class="gd-muted">${esc(error.message)}</p>`;
    }
  }
  const starRow = (rating) => [1, 2, 3, 4, 5].map((n) => `<i class="${rating >= n - 0.25 ? "on" : ""}">${I.star}</i>`).join("");

  function reviewForm(mine) {
    if (!me()) return `<button type="button" class="secondary gd-review-login" data-login>Log in to write a review</button>`;
    return `<form class="gd-review-form" id="gdReviewForm">
      <fieldset class="gd-star-pick" aria-label="Your rating">
        ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" aria-label="${n} star${n > 1 ? "s" : ""}" aria-pressed="${(mine?.rating || 0) >= n}">${I.star}</button>`).join("")}
      </fieldset>
      <textarea name="content" maxlength="600" rows="3" placeholder="Share what you liked, or what could be better (optional)">${esc(mine?.content || "")}</textarea>
      <div class="gd-form-actions">
        ${mine ? '<button type="button" class="secondary" data-delete-review>Delete</button>' : ""}
        <button type="submit" class="primary-button">${mine ? "Update review" : "Post review"}</button>
      </div>
    </form>`;
  }

  function bindReviewForm(el, b) {
    el.querySelector("[data-login]")?.addEventListener("click", needLogin);
    const form = el.querySelector("#gdReviewForm");
    if (!form) return;
    let rating = b.my_review?.rating || 0;
    const paint = () => form.querySelectorAll("[data-star]").forEach((s) => s.setAttribute("aria-pressed", String(Number(s.dataset.star) <= rating)));
    form.querySelector(".gd-star-pick").addEventListener("click", (e) => { const s = e.target.closest("[data-star]"); if (s) { rating = Number(s.dataset.star); paint(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!rating) return toast("Tap the stars to rate first.");
      const btn = form.querySelector("[type=submit]");
      btn.disabled = true;
      try {
        const { review } = await api(`/api/business/u/${encodeURIComponent(b.username)}/reviews`, { method: "POST", body: JSON.stringify({ rating, content: form.content.value }) });
        b.my_review = review;
        toast("Thanks for your review.");
        loadReviews(b);
      } catch (error) { toast(error.message); btn.disabled = false; }
    });
    form.querySelector("[data-delete-review]")?.addEventListener("click", async () => {
      try {
        await api(`/api/business/u/${encodeURIComponent(b.username)}/reviews`, { method: "DELETE" });
        b.my_review = null;
        toast("Review deleted.");
        loadReviews(b);
      } catch (error) { toast(error.message); }
    });
  }

  // ---------- Manage your business ----------
  async function openManage(tab) {
    if (!me()) return needLogin();
    screen("Your business", `<section class="gd gd-manage" aria-busy="true"><div class="gd-card gd-skel tall"></div></section>`);
    await loadCategories();
    const root = document.querySelector(".gd-manage");
    let business;
    try { ({ business } = await api("/api/business/me")); } catch (error) {
      root.innerHTML = `<div class="gd-empty"><p>${esc(error.message)}</p></div>`;
      return;
    }
    root.removeAttribute("aria-busy");
    const tabs = business ? [["stats", "Stats", I.chart], ["boost", "Boost", I.rocket], ["verify", "Verification", I.shield], ["edit", "Edit", I.edit]] : [];
    const current = business ? (tab || "stats") : "edit";
    root.innerHTML = `
      <header class="gd-head">
        <div>
          <h2>${business ? `${esc(business.name)}${verifiedBadge(business)}` : "List your business"}</h2>
          <p>${business ? (business.status === "suspended" ? "Your business is suspended." : business.status === "restricted" ? "Galaxy has hidden your business from Discover." : business.is_listed ? "Your business is on Discover." : "Your listing is hidden from Discover.") : "It's free. People nearby can find you, call, message and leave reviews."}</p>
        </div>
        ${business ? `<button type="button" class="secondary" id="gdView">${I.store}<span>View listing</span></button>` : ""}
      </header>
      ${business && business.status && business.status !== "active" ? `<div class="gd-status-banner ${esc(business.status)}" id="gdStatusBanner" role="status"><b>${business.status === "suspended" ? "Your business is suspended" : "Your business is hidden from Discover"}</b><span>${business.status === "suspended" ? "People can't find it, and you can't edit, post or boost until Galaxy reinstates it." : "People can't find it on Discover or in search right now. You can still edit it."}</span></div>` : ""}
      ${tabs.length ? `<div class="gd-tabs" role="tablist">${tabs.map(([id, label, ic]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === current}">${ic}<span>${label}</span></button>`).join("")}</div>` : ""}
      <div id="gdTab"></div>`;
    document.getElementById("gdView")?.addEventListener("click", () => openBusiness(business.username));
    const show = (id) => {
      root.querySelectorAll("[data-tab]").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === id)));
      const pane = document.getElementById("gdTab");
      pane.className = id === "verify" ? "gd-vstack" : "";
      if (id === "edit") editForm(pane, business);
      else if (id === "boost") boostPane(pane, business);
      else if (id === "verify") verifyPane(pane);
      else statsPane(pane, 30);
    };
    root.querySelectorAll("[data-tab]").forEach((t) => t.addEventListener("click", () => show(t.dataset.tab)));
    show(current);
    if (business && business.status && business.status !== "active") {
      api("/api/business/verification").then((v) => {
        const reason = v.business?.status_reason;
        const banner = document.getElementById("gdStatusBanner");
        if (reason && banner) banner.insertAdjacentHTML("beforeend", `<small>Reason: ${esc(reason)}</small>`);
      }).catch(() => {});
    }
  }

  // ---------- Verification ----------
  const VERIFY_STATUS = {
    pending: ["Waiting for review", "Galaxy will review your documents, usually within a few days."],
    in_review: ["In review", "Someone at Galaxy is checking your documents now."],
    needs_info: ["Galaxy needs more from you", "Add what's asked below and your request goes back for review."],
    approved: ["Verified", ""], rejected: ["Not approved", ""], withdrawn: ["Withdrawn", ""]
  };
  const DOC_STATUS = { pending: "Not reviewed yet", accepted: "Accepted", rejected: "Rejected" };
  const VERIFY_EVENTS = {
    "verification.submitted": "You sent your request", "verification.documents_added": "You added documents",
    "verification.withdrawn": "You withdrew your request", "verification.review_started": "Galaxy started reviewing",
    "verification.info_requested": "Galaxy asked for more information", "verification.approved": "Your business was verified",
    "verification.rejected": "Your request wasn't approved", "verification.revoked": "Verification was removed",
    "business.status_changed": "Business status changed"
  };
  const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

  function uploadVerification(url, formData) {
    return fetch(`${typeof GALAXY_API_BASE === "string" ? GALAXY_API_BASE : ""}${url}`, { method: "POST", body: formData, credentials: "include" })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Upload failed. Please try again.");
        return data;
      });
  }

  function docRows(types, limits) {
    const row = () => `<div class="gd-doc-row">
        <select name="doc_type" aria-label="Document type">${types.map((t) => `<option value="${t.id}">${esc(t.label)}</option>`).join("")}</select>
        <input type="file" name="document" accept="application/pdf,image/jpeg,image/png,image/webp" aria-label="Document file">
        <button type="button" class="gd-icon-btn" data-remove-doc aria-label="Remove this document">${I.close}</button>
      </div>`;
    return {
      html: `<fieldset class="gd-docs-fieldset"><legend>Documents</legend><div class="gd-doc-rows">${row()}</div>
        <button type="button" class="secondary gd-add-doc">${I.file}<span>Add another document</span></button>
        <small>PDF, JPG, PNG or WebP, up to ${limits.max_file_mb} MB each, ${limits.max_files} at a time. Only Galaxy's verification team can open them.</small></fieldset>`,
      bind(root) {
        const rows = root.querySelector(".gd-doc-rows");
        const add = root.querySelector(".gd-add-doc");
        const sync = () => {
          const n = rows.children.length;
          add.hidden = n >= limits.max_files;
          rows.querySelectorAll("[data-remove-doc]").forEach((b) => { b.hidden = n === 1; });
        };
        add.addEventListener("click", () => { rows.insertAdjacentHTML("beforeend", row()); sync(); });
        rows.addEventListener("click", (e) => { const b = e.target.closest("[data-remove-doc]"); if (b) { b.closest(".gd-doc-row").remove(); sync(); } });
        sync();
      },
      collect(root, fd) {
        const types = [];
        for (const r of root.querySelectorAll(".gd-doc-row")) {
          const file = r.querySelector("input[type=file]").files[0];
          if (!file) continue;
          if (file.size > limits.max_file_mb * 1048576) throw new Error(`“${file.name}” is bigger than ${limits.max_file_mb} MB.`);
          fd.append("documents", file, file.name);
          types.push(r.querySelector("select").value);
        }
        fd.append("doc_types", JSON.stringify(types));
        return types.length;
      }
    };
  }

  async function verifyPane(pane) {
    pane.innerHTML = `<div class="gd-panel"><p class="gd-muted">Loading verification…</p></div>`;
    let v;
    try { v = await api("/api/business/verification"); } catch (error) {
      pane.innerHTML = `<div class="gd-panel"><p class="gd-muted">${esc(error.message)}</p></div>`;
      return;
    }
    const b = v.business || {};
    const r = v.request;
    const open = r && ["pending", "in_review", "needs_info"].includes(r.status);
    const history = v.history.length ? `<section class="gd-panel"><h3 class="gd-section-title">History</h3><ul class="gd-vhistory">${v.history.map((h) => `<li>
        <b>${esc(h.action === "business.status_changed" ? `Business ${h.new_status === "active" ? "reinstated" : h.new_status}` : VERIFY_EVENTS[h.action] || h.action)}</b>
        ${h.reason ? `<span>${esc(h.reason)}</span>` : ""}<small>${esc(new Date(h.created_at).toLocaleString())}</small></li>`).join("")}</ul></section>` : "";
    const docList = (docs) => `<ul class="gd-doc-list">${docs.map((d) => `<li class="${esc(d.review_status)}">
        ${I.file}<span><b>${esc(d.file_name)}</b><small>${esc((v.doc_types.find((t) => t.id === d.doc_type) || {}).label || d.doc_type)} · ${kb(d.byte_size)}</small>
        ${d.review_status === "rejected" && d.review_note ? `<small class="gd-doc-note">${esc(d.review_note)}</small>` : ""}</span>
        <em>${esc(DOC_STATUS[d.review_status])}</em></li>`).join("")}</ul>`;

    if (b.is_verified) {
      pane.innerHTML = `<section class="gd-panel gd-verify-done">${I.shield}<div><h3>Your business is verified</h3>
        <p class="gd-muted">People see the verified badge next to your name on Discover${b.verified_at ? `, since ${esc(new Date(b.verified_at).toLocaleDateString())}` : ""}.</p></div></section>${history}`;
      return;
    }
    if (open) {
      const [label, hint] = VERIFY_STATUS[r.status];
      const rows = docRows(v.doc_types, v.limits);
      pane.innerHTML = `<section class="gd-panel">
          <div class="gd-verify-head"><span class="gd-vstatus ${esc(r.status)}">${esc(label)}</span><small>Sent ${esc(new Date(r.submitted_at).toLocaleDateString())}</small></div>
          <p class="gd-muted">${esc(hint)}</p>
          ${r.status === "needs_info" && r.info_request ? `<p class="gd-callout"><b>Galaxy asked:</b> ${esc(r.info_request)}</p>` : ""}
          <p class="gd-muted">Legal name: <b>${esc(r.legal_name)}</b>${r.registration_number ? ` · Registration no. ${esc(r.registration_number)}` : ""}</p>
          ${docList(r.documents)}
        </section>
        <form class="gd-panel gd-form" id="gdMoreDocs" novalidate>
          <h3 class="gd-section-title">${r.status === "needs_info" ? "Send what Galaxy asked for" : "Add more documents"}</h3>
          ${rows.html}
          ${field("Note for Galaxy (optional)", `<textarea name="note" rows="2" maxlength="1000"></textarea>`)}
          <p class="gd-error" id="gdVerifyError" role="alert" hidden></p>
          <div class="gd-form-actions">
            <button type="button" class="secondary" id="gdWithdraw">Withdraw request</button>
            <button type="submit" class="primary-button">${r.status === "needs_info" ? "Send for review" : "Add documents"}</button>
          </div>
        </form>${history}`;
      const form = document.getElementById("gdMoreDocs");
      rows.bind(form);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const err = document.getElementById("gdVerifyError");
        err.hidden = true;
        const fd = new FormData();
        try {
          const n = rows.collect(form, fd);
          const note = form.note.value.trim();
          if (!n && !note) throw new Error("Choose a document or write a note.");
          fd.append("note", note);
          const btn = form.querySelector("[type=submit]");
          btn.disabled = true;
          await uploadVerification(`/api/business/verification/${encodeURIComponent(r.id)}/documents`, fd).finally(() => { btn.disabled = false; });
          toast(r.status === "needs_info" ? "Sent. Galaxy will review it again." : "Documents added.");
          verifyPane(pane);
        } catch (error) { showErr(err, error.message); }
      });
      document.getElementById("gdWithdraw").addEventListener("click", async () => {
        if (!confirm("Withdraw your verification request? You can send a new one later.")) return;
        try {
          await api(`/api/business/verification/${encodeURIComponent(r.id)}/withdraw`, { method: "POST", body: "{}" });
          toast("Request withdrawn.");
          verifyPane(pane);
        } catch (error) { toast(error.message); }
      });
      return;
    }
    if (b.status === "suspended") {
      pane.innerHTML = `<section class="gd-panel"><p class="gd-muted">Your business is suspended, so it can't be verified right now.</p></section>${history}`;
      return;
    }
    const rows = docRows(v.doc_types, v.limits);
    pane.innerHTML = `
      ${r && r.status === "rejected" ? `<section class="gd-panel"><div class="gd-verify-head"><span class="gd-vstatus rejected">Last request not approved</span></div>
        ${r.decision_reason ? `<p class="gd-callout">${esc(r.decision_reason)}</p>` : ""}<p class="gd-muted">Fix what's mentioned and send a new request.</p></section>` : ""}
      <form class="gd-panel gd-form" id="gdVerifyForm" novalidate>
        <div class="gd-verify-intro">${I.shield}<div><h3>Get a verified badge</h3>
          <p class="gd-muted">Show customers your business is real. Send your registration papers and Galaxy will check them.</p></div></div>
        ${field("Registered legal name", `<input name="legal_name" required maxlength="160" value="${esc(r?.legal_name || "")}" autocomplete="organization">`, "Exactly as it appears on your registration certificate.")}
        <div class="gd-form-grid">
          ${field("Registration number", `<input name="registration_number" maxlength="80" value="${esc(r?.registration_number || "")}">`)}
          ${field("Country of registration", `<input name="registration_country" maxlength="80" value="${esc(r?.registration_country || "")}" autocomplete="country-name">`)}
        </div>
        ${rows.html}
        ${field("Anything else Galaxy should know? (optional)", `<textarea name="note" rows="2" maxlength="1000"></textarea>`)}
        <p class="gd-error" id="gdVerifyError" role="alert" hidden></p>
        <div class="gd-form-actions"><button type="submit" class="primary-button">${I.shield}<span>Send for verification</span></button></div>
      </form>${history}`;
    const form = document.getElementById("gdVerifyForm");
    rows.bind(form);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = document.getElementById("gdVerifyError");
      err.hidden = true;
      const fd = new FormData();
      try {
        if (form.legal_name.value.trim().length < 2) throw new Error("Enter the registered legal name.");
        if (!rows.collect(form, fd)) throw new Error("Add at least one document, such as your registration certificate.");
        for (const k of ["legal_name", "registration_number", "registration_country", "note"]) fd.append(k, form[k].value.trim());
        const btn = form.querySelector("[type=submit]");
        btn.disabled = true;
        await uploadVerification("/api/business/verification", fd).finally(() => { btn.disabled = false; });
        toast("Sent. Galaxy will review your documents.");
        verifyPane(pane);
      } catch (error) { showErr(err, error.message); }
    });
  }

  function field(label, input, hint = "") {
    return `<label class="gd-field"><span>${label}</span>${input}${hint ? `<small>${hint}</small>` : ""}</label>`;
  }

  function editForm(pane, b) {
    const v = b || { is_listed: true, country: "" };
    let coords = v.latitude !== null && v.latitude !== undefined ? { lat: v.latitude, lng: v.longitude } : null;
    pane.innerHTML = `<form class="gd-panel gd-form" id="gdForm" novalidate>
      ${field("Business name", `<input name="name" required maxlength="80" value="${esc(v.name || me()?.display_name || "")}" autocomplete="organization">`)}
      ${field("Category", `<select name="category" required><option value="">Choose a category</option>${state.categories.map((c) => `<option value="${c.id}" ${v.category === c.id ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select>`)}
      ${field("About", `<textarea name="description" rows="4" maxlength="600" placeholder="What you sell or offer, and what makes you special">${esc(v.description || "")}</textarea>`)}
      <div class="gd-form-grid">
        ${field("Phone", `<input name="phone" type="tel" inputmode="tel" maxlength="30" placeholder="+1 555 123 4567" value="${esc(v.phone || "")}">`)}
        ${field("WhatsApp", `<input name="whatsapp" type="tel" inputmode="tel" maxlength="30" placeholder="+20 100 123 4567" value="${esc(v.whatsapp || "")}">`)}
      </div>
      ${field("Website", `<input name="website" type="url" inputmode="url" maxlength="300" placeholder="yourshop.com" value="${esc(v.website || "")}">`, "Add at least one: phone, WhatsApp or website.")}
      ${field("Opening hours", `<input name="hours" maxlength="200" placeholder="Mon–Sat 9:00–21:00" value="${esc(v.hours || "")}">`)}
      <fieldset class="gd-location">
        <legend>Location</legend>
        <div class="gd-loc-row">
          <button type="button" class="secondary" id="gdUseLoc">${I.locate}<span>Use my current location</span></button>
          <span class="gd-loc-status" id="gdLocStatus"></span>
        </div>
        <small>Your location lets people nearby find you with Near me. Set it while you're at the business.</small>
        ${field("Street address", `<input name="address" maxlength="200" value="${esc(v.address || "")}" autocomplete="street-address">`)}
        <div class="gd-form-grid">
          ${field("City", `<input name="city" maxlength="80" value="${esc(v.city || "")}" autocomplete="address-level2">`)}
          ${field("Country", `<input name="country" maxlength="80" value="${esc(v.country || "")}" autocomplete="country-name">`)}
        </div>
      </fieldset>
      <label class="gd-switch"><input type="checkbox" name="is_listed" ${v.is_listed !== false ? "checked" : ""}><span><b>Show on Discover</b><small>Turn off to hide your listing without deleting it.</small></span></label>
      <p class="gd-error" id="gdFormError" role="alert" hidden></p>
      <div class="gd-form-actions">
        ${b ? '<button type="button" class="secondary gd-danger" id="gdRemove">Remove business</button>' : ""}
        <button type="submit" class="primary-button">${b ? "Save changes" : "List my business"}</button>
      </div>
    </form>`;
    const form = pane.querySelector("#gdForm");
    const status = pane.querySelector("#gdLocStatus");
    const paintLoc = () => {
      status.innerHTML = coords ? `${I.pin}<span>Location set</span><button type="button" class="gd-link" id="gdClearLoc">Clear</button>` : "<span>No location set</span>";
      status.querySelector("#gdClearLoc")?.addEventListener("click", () => { coords = null; paintLoc(); });
    };
    paintLoc();
    pane.querySelector("#gdUseLoc").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      status.textContent = "Finding your location…";
      try {
        coords = await getPosition();
        state.coords = coords;
      } catch (error) {
        toast(error?.code === 1 ? "Allow location for Galaxy in your browser settings, then try again." : "Couldn't get your location. Try again outside or near a window.");
      } finally { btn.disabled = false; paintLoc(); }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = pane.querySelector("#gdFormError");
      err.hidden = true;
      const data = Object.fromEntries(new FormData(form));
      data.is_listed = form.is_listed.checked;
      data.latitude = coords ? coords.lat : null;
      data.longitude = coords ? coords.lng : null;
      if (!data.name.trim()) return showErr(err, "Add your business name.");
      if (!data.category) return showErr(err, "Choose a category.");
      if (!data.phone.trim() && !data.whatsapp.trim() && !data.website.trim()) return showErr(err, "Add at least one way to contact you: phone, WhatsApp or website.");
      const btn = form.querySelector("[type=submit]");
      btn.disabled = true;
      try {
        await api("/api/business/me", { method: "PUT", body: JSON.stringify(data) });
        state.myBiz = undefined;
        toast(b ? "Saved." : "Your business is on Discover.");
        openManage(b ? "edit" : "stats");
      } catch (error) { showErr(err, error.message); btn.disabled = false; }
    });
    pane.querySelector("#gdRemove")?.addEventListener("click", async () => {
      if (!window.confirm("Remove your business from Galaxy? Its reviews and stats will be deleted.")) return;
      try {
        await api("/api/business/me", { method: "DELETE" });
        state.myBiz = null;
        toast("Business removed.");
        openDiscover();
      } catch (error) { toast(error.message); }
    });
  }
  function showErr(el, message) { el.textContent = message; el.hidden = false; el.scrollIntoView({ block: "nearest", behavior: "smooth" }); }

  async function statsPane(pane, days) {
    pane.innerHTML = `<div class="gd-panel"><p class="gd-muted">Loading stats…</p></div>`;
    try {
      const s = await api(`/api/business/me/stats?days=${days}`);
      const t = s.totals;
      const max = Math.max(1, ...s.daily.map((d) => d.views + d.contacts));
      const tile = (label, value, sub = "") => `<div class="gd-stat"><b>${Number(value).toLocaleString()}</b><span>${label}</span>${sub ? `<small>${sub}</small>` : ""}</div>`;
      pane.innerHTML = `
        <div class="gd-chips gd-range">${[7, 30, 90].map((d) => `<button type="button" data-days="${d}" aria-pressed="${d === s.days}">${d} days</button>`).join("")}</div>
        <div class="gd-stats">
          ${tile("Listing views", t.views)}
          ${tile("Profile taps", t.profile_taps)}
          ${tile("Contact clicks", t.contacts, [["Calls", t.calls], ["WhatsApp", t.whatsapp], ["Messages", t.messages], ["Website", t.website], ["Directions", t.directions]].filter(([, n]) => n).map(([l, n]) => `${l} ${n}`).join(" · "))}
          ${tile("Promoted impressions", t.impressions)}
          ${tile("Saved by", s.saves || 0, s.new_saves ? `+${s.new_saves} in ${s.days} days` : "People who bookmarked you")}
          <div class="gd-stat">${s.review_count ? `<b>${s.rating.toFixed(1)}</b>` : "<b>–</b>"}<span>Rating</span><small>${s.review_count} review${s.review_count === 1 ? "" : "s"}</small></div>
        </div>
        <section class="gd-panel">
          <h3 class="gd-section-title">Views and contacts per day</h3>
          <div class="gd-chart" role="img" aria-label="Daily listing views and contact clicks over ${s.days} days">
            ${s.daily.map((d) => `<span title="${esc(d.day)}: ${d.views} views, ${d.contacts} contacts"><i class="v" style="height:${(d.views / max) * 100}%"></i><i class="c" style="height:${(d.contacts / max) * 100}%"></i></span>`).join("")}
          </div>
          <p class="gd-legend"><span class="v"></span>Views <span class="c"></span>Contact clicks</p>
        </section>
        <section class="gd-panel">
          <h3 class="gd-section-title">Boosts</h3>
          ${s.boosts.length ? `<div class="gd-boosts">${s.boosts.map(boostRow).join("")}</div>` : `<p class="gd-muted">No boosts yet. A boost puts you at the top of Discover, marked Promoted.</p>`}
        </section>`;
      pane.querySelectorAll("[data-days]").forEach((b) => b.addEventListener("click", () => statsPane(pane, Number(b.dataset.days))));
    } catch (error) {
      pane.innerHTML = `<div class="gd-panel"><p class="gd-muted">${esc(error.message)}</p></div>`;
    }
  }

  function boostRow(bb) {
    const fmt = (d) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    const label = bb.is_running ? `Running until ${fmt(bb.ends_at)}`
      : bb.status === "active" && new Date(bb.starts_at) > new Date() ? `Starts ${fmt(bb.starts_at)}`
      : bb.status === "active" ? `Ended ${fmt(bb.ends_at)}`
      : bb.status === "pending" ? "Waiting for payment"
      : bb.status === "payment_failed" ? "Payment failed" : "Cancelled";
    return `<article class="gd-boost ${bb.is_running ? "running" : ""}">
      <div class="gd-boost-id"><b>${bb.days}-day boost</b><small>${esc(label)} · ${esc(money(bb.amount_cents, bb.currency))}${bb.video_caption ? ` · “${esc(bb.video_caption.slice(0, 40))}”` : ""}</small></div>
      <div class="gd-boost-nums">
        <span><b>${bb.impressions}</b><small>Seen</small></span>
        <span><b>${bb.views}</b><small>Views</small></span>
        <span><b>${bb.profile_taps}</b><small>Profile taps</small></span>
        <span><b>${bb.contacts}</b><small>Contacts</small></span>
      </div>
    </article>`;
  }

  async function boostPane(pane, b) {
    pane.innerHTML = `<div class="gd-panel"><p class="gd-muted">Loading boost options…</p></div>`;
    try {
      const [plans, videos] = await Promise.all([
        api("/api/business/boost-plans"),
        api(`/api/profiles/${encodeURIComponent(b.username)}/videos`).catch(() => ({ videos: [] }))
      ]);
      const list = (videos.videos || []).slice(0, 24);
      let plan = plans.plans[1]?.id || plans.plans[0]?.id;
      let video = "";
      pane.innerHTML = `
        <section class="gd-panel">
          <h3 class="gd-section-title">Boost ${esc(b.name)}</h3>
          <p class="gd-muted">Your business appears in the Promoted row at the top of Discover for people nearby, marked “Promoted”. Your listing stays free either way.</p>
          ${b.is_listed ? "" : `<p class="gd-error">Turn on “Show on Discover” in Edit before boosting.</p>`}
          <div class="gd-plans" role="radiogroup" aria-label="Boost length">
            ${plans.plans.map((p) => `<button type="button" role="radio" data-plan="${esc(p.id)}" aria-checked="${p.id === plan}"><b>${p.days} days</b><span>${esc(money(p.amount, plans.currency))}</span><small>${esc(money(Math.round(p.amount / p.days), plans.currency))} a day</small></button>`).join("")}
          </div>
          <h4 class="gd-sub">Feature a video <small>(optional)</small></h4>
          ${list.length ? `<div class="gd-video-pick" role="radiogroup" aria-label="Video to feature">
              <button type="button" role="radio" data-video="" aria-checked="true" class="none">${I.store}<span>No video</span></button>
              ${list.map((v) => `<button type="button" role="radio" data-video="${esc(v.id)}" aria-checked="false" aria-label="${esc(v.caption || "Video")}">${thumb(v.video_url) ? `<img src="${esc(thumb(v.video_url))}" alt="" loading="lazy">` : `<video src="${esc(v.video_url)}#t=0.5" muted preload="metadata" data-playback-ready="true"></video>`}</button>`).join("")}
            </div>` : `<p class="gd-muted">Share a video on your profile to feature it in your boost.</p>`}
          <p class="gd-error" id="gdBoostError" role="alert" hidden></p>
          <button type="button" class="primary-button gd-pay" id="gdPay" ${plans.configured && b.is_listed ? "" : "disabled"}>${I.rocket}<span>Continue to payment</span></button>
          ${plans.configured ? `<p class="gd-fine">Secure payment by Stripe. Your boost starts as soon as the payment is confirmed, or right after a boost that's already running.</p>` : `<p class="gd-fine">Payments aren't set up on Galaxy yet, so boosts can't be bought right now.</p>`}
        </section>`;
      pane.querySelectorAll("[data-plan]").forEach((el) => el.addEventListener("click", () => {
        plan = el.dataset.plan;
        pane.querySelectorAll("[data-plan]").forEach((x) => x.setAttribute("aria-checked", String(x === el)));
      }));
      pane.querySelectorAll("[data-video]").forEach((el) => el.addEventListener("click", () => {
        video = el.dataset.video;
        pane.querySelectorAll("[data-video]").forEach((x) => x.setAttribute("aria-checked", String(x === el)));
      }));
      pane.querySelector("#gdPay").addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        const err = pane.querySelector("#gdBoostError");
        err.hidden = true;
        btn.disabled = true;
        btn.querySelector("span").textContent = "Opening payment…";
        try {
          const { checkout_url: url } = await api("/api/business/me/boosts", { method: "POST", body: JSON.stringify({ plan, video_id: video || null }) });
          window.location.href = url;
        } catch (error) {
          showErr(err, error.message);
          btn.disabled = false;
          btn.querySelector("span").textContent = "Continue to payment";
        }
      });
    } catch (error) {
      pane.innerHTML = `<div class="gd-panel"><p class="gd-muted">${esc(error.message)}</p></div>`;
    }
  }

  // ---------- Profile integration ----------
  async function decorateProfile(p) {
    const head = document.querySelector(".gp .gp-head");
    if (!head || document.getElementById("gdProfileRows")) return;
    let business = null;
    try { business = (await api(`/api/business/u/${encodeURIComponent(p.username)}?track=0`)).business; } catch (_e) { business = null; }
    if (!document.querySelector(".gp .gp-head") || document.getElementById("gdProfileRows")) return;
    await loadCategories();
    if (p.is_own) {
      try { state.savedCount = (await api("/api/business/saved/count")).count; } catch (_e) { state.savedCount = null; }
    }
    if (!document.querySelector(".gp .gp-head") || document.getElementById("gdProfileRows")) return;
    let html = "";
    if (business) {
      html = `<button type="button" class="gd-row-link gd-profile-biz" id="gdProfileBiz">${logo(business, "sm")}<span><b>${esc(business.name)}</b><small>${esc(catLabel(business.category))}${place(business) ? ` · ${esc(place(business))}` : ""} · ${business.review_count ? `★ ${business.rating.toFixed(1)}` : "New on Discover"}</small></span>${I.right}</button>`;
    } else if (p.is_own) {
      html = `<button type="button" class="gd-row-link gd-profile-biz invite" id="gdProfileBiz">${I.store}<span><b>Have a business?</b><small>List it free on Discover so people nearby can find you.</small></span>${I.right}</button>`;
    }
    if (p.is_own) {
      html += `<button type="button" class="gd-row-link gd-profile-biz gd-profile-saved" id="gdProfileSaved">${I.bookmark}<span><b>Saved businesses</b><small id="gdSavedCount">${state.savedCount === null ? "Places you bookmarked on Discover" : savedCountLabel(state.savedCount)}</small></span>${I.right}</button>`;
    }
    if (!html) return;
    const target = document.querySelector(".gp .gp-head");
    target.insertAdjacentHTML("afterend", `<div class="gd-profile-rows" id="gdProfileRows">${html}</div>`);
    document.getElementById("gdProfileBiz")?.addEventListener("click", () => (business ? openBusiness(business.username) : openManage("edit")));
    document.getElementById("gdProfileSaved")?.addEventListener("click", openSaved);
  }

  // ---------- Entry points ----------
  document.getElementById("discoverBtn")?.addEventListener("click", openDiscover);

  // Back from Stripe Checkout: ?boost=success|cancelled
  window.addEventListener("load", () => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("boost");
    if (!result) return;
    params.delete("boost");
    history.replaceState(history.state, "", window.location.pathname + (params.toString() ? `?${params}` : "") + window.location.hash);
    let tries = 0;
    const wait = setInterval(() => {
      if (!me() && ++tries < 25) return;
      clearInterval(wait);
      if (!me()) return;
      if (result === "success") { openManage("stats"); toast("Payment received. Your boost starts as soon as Stripe confirms it."); }
      else { openManage("boost"); toast("Payment cancelled. You weren't charged."); }
    }, 200);
  });

  // A shared post link: /?post=<id>
  window.addEventListener("load", async () => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("post");
    if (!id) return;
    params.delete("post");
    history.replaceState(history.state, "", window.location.pathname + (params.toString() ? `?${params}` : "") + window.location.hash);
    if (window.galaxySessionReady) await Promise.race([window.galaxySessionReady, new Promise((r) => setTimeout(r, 8000))]);
    openPost(id);
  });

  try { const saved = JSON.parse(sessionStorage.getItem(LOC_KEY) || "null"); if (saved && Number.isFinite(saved.lat)) state.coords = saved; } catch (_e) { /* ignore */ }

  window.GalaxyDiscover = { open: openDiscover, openBusiness, openManage, openSaved, openPost, openComposer, decorateProfile };
})();
