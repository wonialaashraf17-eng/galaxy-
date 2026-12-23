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
    play: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13l11-6.5z"/></svg>'
  };

  const state = {
    categories: [], category: "", q: "", near: false, coords: null, radius: 25,
    offset: 0, loading: false, seq: 0, savedCount: null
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
      <section class="gd" aria-labelledby="gdTitle">
        <header class="gd-head">
          <div>
            <h2 id="gdTitle">Discover</h2>
            <p>Find local businesses on Galaxy, or promote your own.</p>
          </div>
          <div class="gd-head-actions">
            ${me() ? `<button type="button" class="secondary" id="gdSavedBtn">${I.bookmark}<span>Saved</span></button>` : ""}
            <button type="button" class="secondary gd-mine" id="gdMine">${I.store}<span>${me() ? "Your business" : "List your business"}</span></button>
          </div>
        </header>
        <div class="gd-toolbar">
          <label class="gd-search">${I.search}<input id="gdSearch" type="search" placeholder="Search businesses or cities" aria-label="Search businesses" value="${esc(state.q)}" autocomplete="off"></label>
          <button type="button" class="gd-near" id="gdNear" aria-pressed="${state.near}">${I.locate}<span>Near me</span></button>
        </div>
        <div class="gd-chips gd-radius" id="gdRadius" ${state.near ? "" : "hidden"} aria-label="Distance">
          ${RADII.map((r) => `<button type="button" data-radius="${r}" aria-pressed="${state.radius === r}">${r ? `${r} km` : "Any distance"}</button>`).join("")}
        </div>
        <div class="gd-chips gd-cats" id="gdCats" aria-label="Categories"></div>
        <p class="gd-note" id="gdNote" role="status" hidden></p>
        <section class="gd-promoted-wrap" id="gdPromotedWrap" hidden aria-label="Promoted businesses">
          <h3 class="gd-section-title">Promoted</h3>
          <div class="gd-promoted" id="gdPromoted"></div>
        </section>
        <h3 class="gd-section-title" id="gdListTitle">${state.near ? "Near you" : "Top rated"}</h3>
        <div class="gd-list" id="gdList" aria-busy="true">${skeletons()}</div>
        <button type="button" class="secondary gd-more" id="gdMore" hidden>Show more</button>
      </section>`);

    document.getElementById("gdMine").addEventListener("click", () => (me() ? openManage() : needLogin()));
    document.getElementById("gdSavedBtn")?.addEventListener("click", openSaved);
    let t;
    document.getElementById("gdSearch").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); load(); }, 300); });
    document.getElementById("gdNear").addEventListener("click", () => (state.near ? setNear(false) : locate()));
    document.getElementById("gdRadius").addEventListener("click", (e) => {
      const b = e.target.closest("[data-radius]"); if (!b) return;
      state.radius = Number(b.dataset.radius); syncChips(); load();
    });
    document.getElementById("gdMore").addEventListener("click", () => load(true));

    await loadCategories();
    renderCats();
    // Start with Near me if the person already allowed location before.
    if (!state.near && navigator.permissions?.query) {
      try { if ((await navigator.permissions.query({ name: "geolocation" })).state === "granted") return locate(true); } catch (_e) { /* ignore */ }
    }
    load();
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

  async function load(more = false) {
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
      list.querySelector("[data-retry]").addEventListener("click", () => load());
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
          <h4>${esc(b.name)} ${b.is_promoted ? '<span class="gd-tag">Promoted</span>' : ""}</h4>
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
            <h2>${esc(b.name)}</h2>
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
        <section class="gd-panel" id="gdReviews" aria-label="Reviews"><p class="gd-muted">Loading reviews…</p></section>`;
      bindContacts(root);
      document.getElementById("gdManage")?.addEventListener("click", () => openManage());
      document.getElementById("gdProfile").addEventListener("click", () => {
        if (!b.is_own) track(b.username, "profile");
        window.GalaxyProfile?.open(b.username);
      });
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
    const tabs = business ? [["stats", "Stats", I.chart], ["boost", "Boost", I.rocket], ["edit", "Edit", I.edit]] : [];
    const current = business ? (tab || "stats") : "edit";
    root.innerHTML = `
      <header class="gd-head">
        <div>
          <h2>${business ? esc(business.name) : "List your business"}</h2>
          <p>${business ? (business.is_listed ? "Your business is on Discover." : "Your listing is hidden from Discover.") : "It's free. People nearby can find you, call, message and leave reviews."}</p>
        </div>
        ${business ? `<button type="button" class="secondary" id="gdView">${I.store}<span>View listing</span></button>` : ""}
      </header>
      ${tabs.length ? `<div class="gd-tabs" role="tablist">${tabs.map(([id, label, ic]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === current}">${ic}<span>${label}</span></button>`).join("")}</div>` : ""}
      <div id="gdTab"></div>`;
    document.getElementById("gdView")?.addEventListener("click", () => openBusiness(business.username));
    const show = (id) => {
      root.querySelectorAll("[data-tab]").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === id)));
      const pane = document.getElementById("gdTab");
      if (id === "edit") editForm(pane, business);
      else if (id === "boost") boostPane(pane, business);
      else statsPane(pane, 30);
    };
    root.querySelectorAll("[data-tab]").forEach((t) => t.addEventListener("click", () => show(t.dataset.tab)));
    show(current);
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
        toast(b ? "Saved." : "Your business is on Discover.");
        openManage(b ? "edit" : "stats");
      } catch (error) { showErr(err, error.message); btn.disabled = false; }
    });
    pane.querySelector("#gdRemove")?.addEventListener("click", async () => {
      if (!window.confirm("Remove your business from Galaxy? Its reviews and stats will be deleted.")) return;
      try {
        await api("/api/business/me", { method: "DELETE" });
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

  try { const saved = JSON.parse(sessionStorage.getItem(LOC_KEY) || "null"); if (saved && Number.isFinite(saved.lat)) state.coords = saved; } catch (_e) { /* ignore */ }

  window.GalaxyDiscover = { open: openDiscover, openBusiness, openManage, openSaved, decorateProfile };
})();
