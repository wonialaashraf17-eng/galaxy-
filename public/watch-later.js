/* =========================================================
   GALAXY WATCH LATER — Samsung Gallery–style
   - Saved videos grouped by the day you saved them.
   - Square thumbnails with a duration badge; pinch (or the grid
     buttons) for 2–5 per row, remembered on this device.
   - Tap to open a full-screen viewer: swipe left/right for the
     next video, swipe down to close.
   - Long-press (or Select) to pick several and remove or share them.
   - Removing can be undone for a few seconds.
   ========================================================= */
(() => {
  "use strict";

  const COLUMN_KEY = "galaxy.watchLater.columns";
  const MIN_COLS = 2;
  const MAX_COLS = 5;
  const UNDO_MS = 5000;

  const groupsEl = document.getElementById("savedVideos");
  const statusEl = document.getElementById("status");
  const bar = document.getElementById("bar");
  const normalBar = bar.querySelector(".wl-bar-normal");
  const selectBar = bar.querySelector(".wl-bar-select");
  const selectBtn = document.getElementById("selectBtn");
  const cancelSelect = document.getElementById("cancelSelect");
  const selectAll = document.getElementById("selectAll");
  const selectedCount = document.getElementById("selectedCount");
  const actionBar = document.getElementById("actionBar");
  const zoomIn = document.getElementById("zoomIn");
  const zoomOut = document.getElementById("zoomOut");
  const toastEl = document.getElementById("toast");

  const svg = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
  const ICON = {
    play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    left: '<path d="m15 5-7 7 7 7"/>',
    right: '<path d="m9 5 7 7-7 7"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    bookmark: '<path d="M6 4h12v16l-6-4-6 4z"/>'
  };

  const state = {
    items: [],
    columns: readColumns(),
    selecting: false,
    selected: new Set(),
    viewerIndex: -1,
    pending: null // { items, timer } waiting to be removed (undo window)
  };

  // ---------- Helpers ----------
  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function readColumns() {
    let saved = 0;
    try { saved = Number(localStorage.getItem(COLUMN_KEY)); } catch { /* private mode */ }
    if (saved >= MIN_COLS && saved <= MAX_COLS) return saved;
    return window.matchMedia("(min-width: 900px)").matches ? 5 : 3;
  }

  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  // Only allow media URLs the browser can safely load.
  function safeMedia(url) {
    try {
      const media = new URL(url, location.origin);
      if (media.protocol === "https:" || (media.protocol === "http:" && location.protocol === "http:")) return media.href;
    } catch { /* malformed */ }
    return "";
  }

  // Cloudinary can render a still frame of any uploaded video as a small JPG.
  function thumbnailUrl(url) {
    const m = String(url || "").match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/)(.+)\.[a-z0-9]+(\?.*)?$/i);
    return m ? `${m[1]}so_0.5,w_420,h_420,c_fill,q_auto/${m[2]}.jpg` : "";
  }

  function dayLabel(value) {
    if (!value) return "Earlier";
    const date = new Date(value);
    const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diff = Math.round((start(new Date()) - start(date)) / 864e5);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(undefined, sameYear ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return "";
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  const plural = (n) => `${n} video${n === 1 ? "" : "s"}`;
  const visibleItems = () => state.items.filter((item) => !state.pending?.ids.has(String(item.video_id)));

  // ---------- Toast with Undo ----------
  function toast(message, undo) {
    toastEl.querySelector("span").textContent = message;
    const button = toastEl.querySelector("button");
    button.hidden = !undo;
    button.onclick = undo ? () => { undo(); hideToast(); } : null;
    toastEl.classList.add("show");
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(hideToast, undo ? UNDO_MS : 2600);
  }
  function hideToast() { toastEl.classList.remove("show"); }

  // ---------- Grid ----------
  function render() {
    const items = visibleItems();
    groupsEl.dataset.cols = String(state.columns);
    groupsEl.style.setProperty("--cols", state.columns);
    zoomIn.disabled = state.columns <= MIN_COLS;
    zoomOut.disabled = state.columns >= MAX_COLS;
    selectBtn.disabled = !items.length;

    if (!items.length) {
      statusEl.textContent = "No videos";
      groupsEl.innerHTML = `
        <div class="wl-empty">
          <span class="wl-empty-icon">${svg(ICON.bookmark)}</span>
          <h2>Nothing saved yet</h2>
          <p>Tap Save on any video in the feed to watch it later.</p>
          <a href="/" class="wl-pill">Explore Galaxy</a>
        </div>`;
      if (state.selecting) stopSelecting();
      return;
    }

    statusEl.textContent = plural(items.length);
    const groups = [];
    items.forEach((item) => {
      const label = dayLabel(item.created_at);
      if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
      groups[groups.length - 1].items.push(item);
    });

    groupsEl.innerHTML = groups.map((group, g) => `
      <section class="wl-day" aria-labelledby="wlDay${g}">
        <div class="wl-day-head">
          <label class="wl-day-check"><input type="checkbox" data-group="${g}" aria-label="Select all from ${esc(group.label)}"><span class="wl-check" aria-hidden="true"></span></label>
          <h3 id="wlDay${g}">${esc(group.label)}</h3>
        </div>
        <div class="wl-grid">${group.items.map((item) => tile(item, items.indexOf(item))).join("")}</div>
      </section>`).join("");

    groupsEl.querySelectorAll(".wl-tile").forEach(bindTile);
    groupsEl.querySelectorAll("[data-group]").forEach((box) => box.addEventListener("change", () => {
      const tiles = box.closest(".wl-day").querySelectorAll(".wl-tile");
      tiles.forEach((t) => { if (box.checked) state.selected.add(t.dataset.id); else state.selected.delete(t.dataset.id); });
      refreshSelection();
    }));
    loadDurations();
    refreshSelection();
  }

  function tile(item, index) {
    const src = safeMedia(item.video_url);
    const thumb = thumbnailUrl(src);
    const who = item.display_name || item.username || "creator";
    const media = thumb
      ? `<img src="${esc(thumb)}" alt="" loading="lazy" decoding="async">`
      : (src ? `<video src="${esc(src)}#t=0.5" muted playsinline preload="metadata"></video>` : `<span class="wl-tile-blank"></span>`);
    return `
      <button type="button" class="wl-tile" data-index="${index}" data-id="${esc(item.video_id)}" data-src="${esc(src)}"
        aria-label="${esc(`${item.caption || "Untitled video"} by ${who}`)}">
        ${media}
        <span class="wl-check wl-tile-check" aria-hidden="true"></span>
        <span class="wl-dur"><span data-dur></span></span>
      </button>`;
  }

  function bindTile(el) {
    // Thumbnail failed (not a Cloudinary still): fall back to the first frame.
    el.querySelector("img")?.addEventListener("error", (e) => {
      const v = document.createElement("video");
      Object.assign(v, { src: `${el.dataset.src}#t=0.5`, muted: true, playsInline: true, preload: "metadata" });
      e.currentTarget.replaceWith(v);
    }, { once: true });

    let pressTimer = null;
    let longPressed = false;
    let startX = 0;
    let startY = 0;
    const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      longPressed = false;
      startX = e.clientX; startY = e.clientY;
      pressTimer = setTimeout(() => {
        longPressed = true;
        if (!state.selecting) startSelecting();
        toggleSelected(el.dataset.id);
        navigator.vibrate?.(15);
      }, 450);
    });
    el.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancelPress(); });
    ["pointerup", "pointercancel", "pointerleave"].forEach((type) => el.addEventListener(type, cancelPress));
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    el.addEventListener("click", () => {
      if (longPressed) { longPressed = false; return; }
      if (state.selecting) toggleSelected(el.dataset.id);
      else openViewer(Number(el.dataset.index));
    });
  }

  // Read each visible video's length (metadata only) for the duration badge.
  const durationCache = new Map();
  function loadDurations() {
    const tiles = groupsEl.querySelectorAll(".wl-tile");
    const fill = (t) => {
      const src = t.dataset.src;
      if (!src) return;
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
    const io = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (e.isIntersecting) { io.unobserve(e.target); fill(e.target); }
    }), { rootMargin: "200px" });
    tiles.forEach((t) => io.observe(t));
  }

  // ---------- Grid size: buttons and pinch ----------
  function setColumns(n) {
    const cols = Math.max(MIN_COLS, Math.min(MAX_COLS, n));
    if (cols === state.columns) return;
    state.columns = cols;
    try { localStorage.setItem(COLUMN_KEY, String(cols)); } catch { /* private mode */ }
    groupsEl.dataset.cols = String(cols);
    groupsEl.style.setProperty("--cols", cols);
    zoomIn.disabled = cols <= MIN_COLS;
    zoomOut.disabled = cols >= MAX_COLS;
  }
  zoomIn.addEventListener("click", () => setColumns(state.columns - 1));
  zoomOut.addEventListener("click", () => setColumns(state.columns + 1));

  (function bindPinch(el) {
    let startDist = 0;
    let startCols = state.columns;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    // The blocking listener exists only while two fingers are down,
    // so normal scrolling never waits on JavaScript.
    const onMove = (e) => {
      if (e.touches.length !== 2 || !startDist) return;
      e.preventDefault();
      const ratio = dist(e.touches) / startDist;
      if (ratio > 1.25) setColumns(startCols - 1);
      else if (ratio < 0.8) setColumns(startCols + 1);
    };
    const end = () => { if (!startDist) return; startDist = 0; el.removeEventListener("touchmove", onMove); };
    el.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 2) return;
      startDist = dist(e.touches); startCols = state.columns;
      el.addEventListener("touchmove", onMove, { passive: false });
    }, { passive: true });
    el.addEventListener("touchend", (e) => { if (e.touches.length < 2) end(); }, { passive: true });
    el.addEventListener("touchcancel", end, { passive: true });
  })(groupsEl);

  // ---------- Selection ----------
  function startSelecting() {
    state.selecting = true;
    state.selected.clear();
    document.body.classList.add("wl-selecting");
    normalBar.hidden = true;
    selectBar.hidden = false;
    actionBar.hidden = false;
    refreshSelection();
    cancelSelect.focus({ preventScroll: true });
  }

  function stopSelecting() {
    state.selecting = false;
    state.selected.clear();
    document.body.classList.remove("wl-selecting");
    normalBar.hidden = false;
    selectBar.hidden = true;
    actionBar.hidden = true;
    refreshSelection();
  }

  function toggleSelected(id) {
    if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    refreshSelection();
  }

  function refreshSelection() {
    const tiles = [...groupsEl.querySelectorAll(".wl-tile")];
    tiles.forEach((t) => {
      const on = state.selected.has(t.dataset.id);
      t.classList.toggle("selected", on);
      if (state.selecting) t.setAttribute("aria-pressed", String(on)); else t.removeAttribute("aria-pressed");
    });
    groupsEl.querySelectorAll("[data-group]").forEach((box) => {
      const ids = [...box.closest(".wl-day").querySelectorAll(".wl-tile")].map((t) => t.dataset.id);
      const count = ids.filter((id) => state.selected.has(id)).length;
      box.checked = count > 0 && count === ids.length;
      box.indeterminate = count > 0 && count < ids.length;
    });
    const n = state.selected.size;
    selectedCount.textContent = n ? `${n} selected` : "Select videos";
    selectAll.checked = n > 0 && n === tiles.length;
    selectAll.indeterminate = n > 0 && n < tiles.length;
    actionBar.querySelectorAll("button").forEach((b) => { b.disabled = !n; });
  }

  selectBtn.addEventListener("click", startSelecting);
  cancelSelect.addEventListener("click", stopSelecting);
  selectAll.addEventListener("change", () => {
    state.selected.clear();
    if (selectAll.checked) groupsEl.querySelectorAll(".wl-tile").forEach((t) => state.selected.add(t.dataset.id));
    refreshSelection();
  });
  document.getElementById("removeSelected").addEventListener("click", () => {
    const ids = [...state.selected];
    stopSelecting();
    removeVideos(ids);
  });
  document.getElementById("shareSelected").addEventListener("click", () => {
    const links = state.items.filter((i) => state.selected.has(String(i.video_id))).map((i) => safeMedia(i.video_url)).filter(Boolean);
    shareLinks(links);
  });

  async function shareLinks(links) {
    if (!links.length) return;
    const text = links.join("\n");
    try {
      if (navigator.share) await navigator.share(links.length === 1 ? { title: "Watch this video on Galaxy", url: links[0] } : { title: "Videos on Galaxy", text });
      else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); toast(links.length === 1 ? "Video link copied" : "Video links copied"); }
      else window.prompt("Copy video link:", text);
    } catch (error) {
      if (error.name !== "AbortError") toast("Could not share right now");
    }
  }

  // ---------- Remove (with Undo) ----------
  function commitPending(keepalive = false) {
    const pending = state.pending;
    if (!pending) return Promise.resolve();
    state.pending = null;
    clearTimeout(pending.timer);
    const ids = [...pending.ids];
    return Promise.allSettled(ids.map((id) => fetch(`/api/videos/${encodeURIComponent(id)}/bookmark`, { method: "DELETE", credentials: "same-origin", keepalive })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return id; })))
      .then((results) => {
        const done = new Set(results.filter((r) => r.status === "fulfilled").map((r) => String(r.value)));
        state.items = state.items.filter((item) => !done.has(String(item.video_id)));
        const failed = ids.length - done.size;
        if (failed && !keepalive) { render(); toast(`Could not remove ${plural(failed)}. Try again.`); }
      });
  }

  function removeVideos(ids) {
    if (!ids.length) return;
    // Only one undo at a time: finish any earlier removal first.
    commitPending();
    state.pending = { ids: new Set(ids.map(String)), timer: setTimeout(() => commitPending(), UNDO_MS) };
    render();
    toast(`${ids.length === 1 ? "Video" : plural(ids.length)} removed from Watch later`, () => {
      clearTimeout(state.pending?.timer);
      state.pending = null;
      render();
    });
  }

  // Leaving the page finishes a removal that is still waiting for Undo.
  window.addEventListener("pagehide", () => commitPending(true));

  // ---------- Full-screen viewer ----------
  let viewer = null;
  function buildViewer() {
    viewer = document.createElement("div");
    viewer.className = "wl-viewer";
    viewer.setAttribute("role", "dialog");
    viewer.setAttribute("aria-modal", "true");
    viewer.setAttribute("aria-label", "Saved video");
    viewer.innerHTML = `
      <div class="wl-viewer-top">
        <button type="button" class="wl-round" data-v="close" aria-label="Close">${svg(ICON.close)}</button>
        <div class="wl-viewer-when"><strong></strong><small></small></div>
        <span class="wl-viewer-count"></span>
      </div>
      <div class="wl-viewer-stage">
        <button type="button" class="wl-round wl-nav prev" data-v="prev" aria-label="Previous video">${svg(ICON.left)}</button>
        <video playsinline controls autoplay></video>
        <button type="button" class="wl-round wl-nav next" data-v="next" aria-label="Next video">${svg(ICON.right)}</button>
      </div>
      <div class="wl-viewer-bottom">
        <p class="wl-viewer-who"></p>
        <p class="wl-viewer-caption"></p>
        <div class="wl-viewer-actions">
          <button type="button" data-v="share">${svg(ICON.share)}<span>Share</span></button>
          <button type="button" data-v="remove" class="danger">${svg(ICON.trash)}<span>Remove</span></button>
        </div>
      </div>`;
    document.body.append(viewer);
    viewer.querySelector('[data-v="close"]').addEventListener("click", () => closeViewer());
    viewer.querySelector('[data-v="prev"]').addEventListener("click", () => stepViewer(-1));
    viewer.querySelector('[data-v="next"]').addEventListener("click", () => stepViewer(1));
    viewer.querySelector('[data-v="share"]').addEventListener("click", () => {
      const item = visibleItems()[state.viewerIndex];
      if (item) shareLinks([safeMedia(item.video_url)].filter(Boolean));
    });
    viewer.querySelector('[data-v="remove"]').addEventListener("click", () => {
      const list = visibleItems();
      const item = list[state.viewerIndex];
      if (!item) return;
      removeVideos([String(item.video_id)]);
      const rest = visibleItems();
      if (!rest.length) return closeViewer(true);
      state.viewerIndex = Math.min(state.viewerIndex, rest.length - 1);
      fillViewer();
    });
    let x0 = null;
    let y0 = null;
    const stage = viewer.querySelector(".wl-viewer-stage");
    stage.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0;
      const dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) stepViewer(dx < 0 ? 1 : -1);
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) closeViewer();
      x0 = null;
    }, { passive: true });
    document.addEventListener("keydown", (e) => {
      if (!viewer || viewer.hidden) {
        if (e.key === "Escape" && state.selecting) stopSelecting();
        return;
      }
      if (e.key === "Escape") closeViewer();
      else if (e.key === "ArrowLeft") stepViewer(-1);
      else if (e.key === "ArrowRight") stepViewer(1);
    });
  }

  function openViewer(index) {
    if (!visibleItems()[index]) return;
    if (!viewer) buildViewer();
    state.viewerIndex = index;
    viewer.hidden = false;
    document.body.classList.add("wl-viewer-open");
    fillViewer();
    viewer.querySelector('[data-v="close"]').focus({ preventScroll: true });
  }

  function fillViewer() {
    const list = visibleItems();
    const item = list[state.viewerIndex];
    if (!item) return;
    const player = viewer.querySelector("video");
    player.src = safeMedia(item.video_url);
    player.play().catch(() => {});
    const when = item.created_at ? new Date(item.created_at) : null;
    viewer.querySelector(".wl-viewer-when strong").textContent = `Saved ${dayLabel(item.created_at).replace(/^(Today|Yesterday)$/, (m) => m.toLowerCase())}`;
    viewer.querySelector(".wl-viewer-when small").textContent = when ? when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
    viewer.querySelector(".wl-viewer-count").textContent = `${state.viewerIndex + 1} / ${list.length}`;
    viewer.querySelector(".wl-viewer-who").textContent = `@${item.username || "creator"}`;
    viewer.querySelector(".wl-viewer-caption").textContent = item.caption || "";
    viewer.querySelector('[data-v="prev"]').disabled = state.viewerIndex <= 0;
    viewer.querySelector('[data-v="next"]').disabled = state.viewerIndex >= list.length - 1;
  }

  function stepViewer(delta) {
    const next = state.viewerIndex + delta;
    if (next < 0 || next >= visibleItems().length) return;
    state.viewerIndex = next;
    fillViewer();
  }

  function closeViewer(silent) {
    if (!viewer || viewer.hidden) return;
    const player = viewer.querySelector("video");
    player.pause();
    player.removeAttribute("src");
    player.load();
    viewer.hidden = true;
    document.body.classList.remove("wl-viewer-open");
    if (!silent) groupsEl.querySelector(`.wl-tile[data-index="${state.viewerIndex}"]`)?.focus({ preventScroll: true });
  }

  // ---------- Header shadow on scroll ----------
  let headerScrollRaf = 0;
  let headerScrolled = null;
  window.addEventListener("scroll", () => {
    if (headerScrollRaf) return;
    headerScrollRaf = requestAnimationFrame(() => {
      headerScrollRaf = 0;
      const next = window.scrollY > 56;
      if (next !== headerScrolled) {
        headerScrolled = next;
        bar.classList.toggle("scrolled", next);
      }
    });
  }, { passive: true });

  // ---------- Load ----------
  async function load() {
    statusEl.textContent = "Loading your saved videos…";
    groupsEl.innerHTML = `<div class="wl-grid wl-skeleton" aria-hidden="true">${"<span></span>".repeat(12)}</div>`;
    try {
      const data = await request("/api/videos/bookmarks");
      state.items = Array.isArray(data.bookmarks) ? data.bookmarks : [];
      render();
    } catch (error) {
      selectBtn.disabled = true;
      if (error.status === 401) {
        statusEl.textContent = "Sign in to see your saved videos.";
        groupsEl.innerHTML = `<div class="wl-empty"><span class="wl-empty-icon">${svg(ICON.bookmark)}</span><h2>You're signed out</h2><p>Sign in to Galaxy to see the videos you saved.</p><a href="/" class="wl-pill">Go to Galaxy</a></div>`;
      } else {
        statusEl.textContent = navigator.onLine ? "Couldn't load Watch later." : "You're offline.";
        groupsEl.innerHTML = `<div class="wl-empty"><h2>${navigator.onLine ? "Something went wrong" : "No connection"}</h2><p>${esc(navigator.onLine ? error.message : "Connect to the internet to see your saved videos.")}</p><button type="button" class="wl-pill" id="retry">Try again</button></div>`;
        document.getElementById("retry").addEventListener("click", load);
      }
    }
  }

  window.addEventListener("online", () => { if (!state.items.length) load(); });
  load();
})();
