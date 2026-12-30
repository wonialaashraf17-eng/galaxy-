/* =========================================================
   GALAXY SETTINGS
   - A small store for feed preferences, kept on this device:
       feedDirection  "horizontal" (swipe left/right) | "vertical" (swipe up/down)
       autoAdvance    true = move to the next video when one ends
   - The Settings page, opened from your profile.
   Other scripts read GalaxySettings.get(...) and listen with
   GalaxySettings.on(fn), so a change applies straight away.
   ========================================================= */
(function () {
  "use strict";

  const KEYS = {
    feedDirection: "galaxy.feed.direction",
    autoAdvance: "galaxy.feed.autoAdvance",
    dataSaver: "galaxy.feed.dataSaver"
  };
  const DEFAULTS = { feedDirection: "horizontal", autoAdvance: false, dataSaver: false };
  const listeners = new Set();

  function read(key) {
    let raw = null;
    try { raw = localStorage.getItem(KEYS[key]); } catch { /* private mode */ }
    if (key === "feedDirection") return raw === "vertical" ? "vertical" : DEFAULTS.feedDirection;
    if (key === "autoAdvance") return raw === null ? DEFAULTS.autoAdvance : raw === "on";
    if (key === "dataSaver") return raw === null ? DEFAULTS.dataSaver : raw === "on";
    return undefined;
  }

  function applyDirection(direction) {
    document.documentElement.classList.toggle("feed-vertical", direction === "vertical");
  }

  function applyDataSaver(enabled) {
    document.documentElement.classList.toggle("data-saver", Boolean(enabled));
  }

  function transformVideoUrl(url) {
    if (!url || !read("dataSaver")) return url;
    return String(url).replace(
      /^(https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/)(?!.*q_auto)/,
      "$1f_auto,q_auto:eco,w_720/"
    );
  }

  function get(key) { return read(key); }

  function set(key, value) {
    if (!(key in KEYS)) return;
    const stored = (key === "autoAdvance" || key === "dataSaver")
      ? (value ? "on" : "off")
      : (value === "vertical" ? "vertical" : "horizontal");
    try { localStorage.setItem(KEYS[key], stored); } catch { /* private mode */ }
    if (key === "feedDirection") applyDirection(stored);
    if (key === "dataSaver") applyDataSaver(stored === "on");
    const current = read(key);
    listeners.forEach((fn) => { try { fn(key, current); } catch (error) { console.error(error); } });
  }

  function on(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  applyDirection(read("feedDirection"));
  applyDataSaver(read("dataSaver"));
  window.GalaxyDataSaver = {
    isOn: () => read("dataSaver"),
    transformVideoUrl
  };
  // Another tab changed a setting.
  window.addEventListener("storage", (event) => {
    const key = Object.keys(KEYS).find((k) => KEYS[k] === event.key);
    if (!key) return;
    if (key === "feedDirection") applyDirection(read(key));
    if (key === "dataSaver") applyDataSaver(read(key));
    listeners.forEach((fn) => fn(key, read(key)));
  });

  // ---------- Settings page ----------
  const icon = (paths) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
  const ICONS = {
    back: icon('<path d="m15 5-7 7 7 7"/>'),
    right: icon('<path d="m9 5 7 7-7 7"/>'),
    next: icon('<path d="M5 5v14l9-7z"/><path d="M19 5v14"/>'),
    sound: icon('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>'),
    shield: icon('<path d="M12 3 5 6v5c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>'),
    bell: icon('<path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4"/>'),
    bookmark: icon('<path d="M6 4h12v16l-6-4-6 4z"/>'),
    store: icon('<path d="M4 9h16l-1-4H5zM5 9v10h14V9M9 19v-5h6v5"/>'),
    download: icon('<path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>'),
    logout: icon('<path d="M10 5H5v14h5M15 8l4 4-4 4M19 12H9"/>')
  };

  // Mini phone drawings for the two scroll directions.
  const phone = (vertical) => `
    <svg class="gs-phone" viewBox="0 0 64 88" aria-hidden="true" focusable="false">
      <rect x="14" y="6" width="36" height="76" rx="7" class="gs-phone-body"/>
      ${vertical
        ? '<rect x="18" y="12" width="28" height="30" rx="3" class="gs-phone-card"/><rect x="18" y="46" width="28" height="30" rx="3" class="gs-phone-card dim"/><path d="M58 30v28M54 34l4-4 4 4M54 54l4 4 4-4" class="gs-phone-arrow"/>'
        : '<rect x="18" y="12" width="28" height="64" rx="3" class="gs-phone-card"/><rect x="52" y="12" width="10" height="64" rx="3" class="gs-phone-card dim"/><rect x="2" y="12" width="10" height="64" rx="3" class="gs-phone-card dim"/><path d="M20 84h24M24 80l-4 4 4 4M40 80l4 4-4 4" class="gs-phone-arrow"/>'}
    </svg>`;

  let page = null;
  let opener = null;
  let actions = {};

  function switchRow(id, iconHtml, title, hint, checked) {
    return `
      <label class="gs-row gs-switch-row" for="${id}">
        <span class="gs-row-icon">${iconHtml}</span>
        <span class="gs-row-copy"><strong>${title}</strong><small>${hint}</small></span>
        <span class="gs-switch"><input type="checkbox" role="switch" id="${id}" ${checked ? "checked" : ""}><span aria-hidden="true"></span></span>
      </label>`;
  }

  function linkRow(act, iconHtml, title, hint, extraClass = "") {
    return `
      <button type="button" class="gs-row gs-link-row ${extraClass}" data-act="${act}">
        <span class="gs-row-icon">${iconHtml}</span>
        <span class="gs-row-copy"><strong>${title}</strong>${hint ? `<small>${hint}</small>` : ""}</span>
        ${extraClass.includes("danger") ? "" : `<span class="gs-chev">${ICONS.right}</span>`}
      </button>`;
  }

  function soundIsOn() { return window.galaxyFeedSound?.isOn ? window.galaxyFeedSound.isOn() : true; }

  function render() {
    const direction = read("feedDirection");
    page.innerHTML = `
      <header class="gs-top">
        <button type="button" class="gs-back" data-close aria-label="Back to profile">${ICONS.back}</button>
        <h2 id="gsTitle">Settings</h2>
      </header>
      <div class="gs-scroll">
        <h1 class="gs-hero">Settings</h1>

        <section class="gs-section" aria-labelledby="gsFeedTitle">
          <h3 id="gsFeedTitle">Video feed</h3>
          <div class="gs-card">
            <fieldset class="gs-direction">
              <legend><strong>Scrolling direction</strong><small>How you move between videos in the feed.</small></legend>
              <div class="gs-direction-options">
                <label class="gs-dir">
                  <input type="radio" name="gsDirection" value="horizontal" ${direction === "horizontal" ? "checked" : ""}>
                  <span class="gs-dir-face">${phone(false)}<b>Horizontal</b><small>Swipe left and right</small></span>
                </label>
                <label class="gs-dir">
                  <input type="radio" name="gsDirection" value="vertical" ${direction === "vertical" ? "checked" : ""}>
                  <span class="gs-dir-face">${phone(true)}<b>Vertical</b><small>Swipe up and down</small></span>
                </label>
              </div>
            </fieldset>
            <div class="gs-divider"></div>
            ${switchRow("gsAuto", ICONS.next, "Auto-scroll", "When a video ends, go to the next one.", read("autoAdvance"))}
            <div class="gs-divider"></div>
            ${switchRow("gsSound", ICONS.sound, "Play with sound", "Videos start with sound on.", soundIsOn())}
            <div class="gs-divider"></div>
            ${switchRow("gsDataSaver", ICONS.right, "Data saver", "Use smaller video quality on mobile data.", read("dataSaver"))}
          </div>
        </section>

        <section class="gs-section" aria-labelledby="gsAccountTitle">
          <h3 id="gsAccountTitle">Account</h3>
          <div class="gs-card">
            ${linkRow("privacy", ICONS.shield, "Privacy", "Who can see your videos, lists and viewers")}
            <div class="gs-divider"></div>
            ${linkRow("notify", ICONS.bell, "Notifications", "Get alerts for messages and activity")}
            <button type="button" class="gs-test-push" data-act="testPush">♢ <span>Trigger a test notification</span></button>
            <div class="gs-divider"></div>
            ${linkRow("watch", ICONS.bookmark, "Watch later", "")}
            <div class="gs-divider"></div>
            ${linkRow("saved", ICONS.store, "Saved businesses", "")}
          </div>
        </section>

        ${window.GalaxyPWA?.canInstall?.() ? `
        <section class="gs-section" aria-labelledby="gsAppTitle">
          <h3 id="gsAppTitle">App</h3>
          <div class="gs-card">
            ${linkRow("install", ICONS.download, "Install Galaxy", "Add Galaxy to your home screen for quick access")}
          </div>
        </section>` : ""}

        <section class="gs-section">
          <div class="gs-card">${linkRow("logout", ICONS.logout, "Log out", "", "danger")}</div>
        </section>
        <p class="gs-foot">Video feed settings are saved on this device.</p>
      </div>`;

    page.querySelectorAll('input[name="gsDirection"]').forEach((input) => input.addEventListener("change", () => {
      if (input.checked) { set("feedDirection", input.value); say(input.value === "vertical" ? "Feed scrolls up and down" : "Feed scrolls left and right"); }
    }));
    page.querySelector("#gsAuto").addEventListener("change", (e) => {
      set("autoAdvance", e.target.checked);
      say(e.target.checked ? "Auto-scroll on" : "Auto-scroll off");
    });
    page.querySelector("#gsSound").addEventListener("change", (e) => {
      if (soundIsOn() !== e.target.checked) window.galaxyFeedSound?.toggle?.();
      e.target.checked = soundIsOn();
      say(e.target.checked ? "Sound on" : "Sound off");
    });
    page.querySelector("#gsDataSaver").addEventListener("change", (e) => {
      set("dataSaver", e.target.checked);
      say(e.target.checked ? "Data saver on" : "Data saver off");
    });
    page.querySelectorAll("[data-act]").forEach((button) => button.addEventListener("click", () => {
      const act = button.dataset.act;
      if (act === "install") {
        close();
        window.GalaxyPWA?.promptInstall?.();
        return;
      }
      const fn = actions[act];
      // Notification settings may request browser permission; keep the Settings page
      // visible so the user can return to the other settings without reopening it.
      if (act !== "privacy" && act !== "notify" && act !== "testPush") close();
      fn?.();
    }));
    page.querySelector("[data-close]").addEventListener("click", close);
    const scroller = page.querySelector(".gs-scroll");
    scroller.addEventListener("scroll", () => page.classList.toggle("scrolled", scroller.scrollTop > 40), { passive: true });
  }

  function say(message) {
    let el = document.getElementById("gsToast");
    if (!el) { el = document.createElement("div"); el.id = "gsToast"; el.className = "gp-toast"; el.setAttribute("role", "status"); document.body.append(el); }
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2000);
  }

  function onKey(e) {
    if (e.key === "Escape" && page && !document.getElementById("gpSheet")) close();
  }

  function open(options = {}) {
    actions = options.actions || {};
    opener = document.activeElement;
    if (!page) {
      page = document.createElement("div");
      page.id = "gsPage";
      page.className = "gs-page";
      page.setAttribute("role", "dialog");
      page.setAttribute("aria-modal", "true");
      page.setAttribute("aria-labelledby", "gsTitle");
      document.body.append(page);
    }
    render();
    page.hidden = false;
    document.body.classList.add("gs-open");
    requestAnimationFrame(() => page.classList.add("open"));
    document.addEventListener("keydown", onKey);
    page.querySelector("[data-close]").focus({ preventScroll: true });
  }

  function close() {
    if (!page || page.hidden) return;
    page.classList.remove("open");
    document.body.classList.remove("gs-open");
    document.removeEventListener("keydown", onKey);
    const done = () => { if (!page.classList.contains("open")) page.hidden = true; };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) done();
    else setTimeout(done, 220);
    opener?.focus?.({ preventScroll: true });
  }

  window.GalaxySettings = { get, set, on, open, close };
})();
