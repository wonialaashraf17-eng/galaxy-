/* Galaxy Global Experience: phase navigation, language and low-data preferences. */
(function () {
  "use strict";

  const LANG_KEY = "galaxy.language";
  const REDUCE_KEY = "galaxy.reduceMotion";

  const LANGUAGES = [
    ["en", "English"], ["fr", "Français"], ["ar", "العربية"], ["es", "Español"],
    ["pt", "Português"], ["sw", "Kiswahili"], ["hi", "हिन्दी"]
  ];

  function getLanguage() {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (LANGUAGES.some(([code]) => code === saved)) return saved;
    } catch (_) {}
    return "en";
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function setLanguage(code) {
    if (!LANGUAGES.some(([value]) => value === code)) return;
    try { localStorage.setItem(LANG_KEY, code); } catch (_) {}
    document.documentElement.lang = code;
    document.documentElement.dir = code === "ar" ? "rtl" : "ltr";
  }

  function reduceMotionEnabled() {
    try { return localStorage.getItem(REDUCE_KEY) === "on"; } catch (_) { return false; }
  }

  function applyAccessibility() {
    document.documentElement.classList.toggle("reduce-motion", reduceMotionEnabled());
  }

  function showWorld() {
    if (typeof showScreen !== "function") return;
    const language = getLanguage();
    const reduceMotion = reduceMotionEnabled();
    showScreen("Galaxy World", `
      <section class="gx-shell">
        <header class="gx-header">
          <p class="section-hint">GLOBAL PLATFORM</p>
          <h1>Galaxy, for every community</h1>
          <p>Creator tools, live experiences, marketplace commerce, and accessible communication in one place.</p>
        </header>
        <div class="gx-grid">
          ${[
            ["communication", "◎", "Communication", "Chats, voice notes and calls"],
            ["live", "◉", "Galaxy Live", "Live broadcasts and creator interaction"],
            ["creator", "✦", "Creator Studio", "Insights, publishing and subscriptions"],
            ["monetization", "$", "Monetization", "Revenue, tips and withdrawals"],
            ["marketplace", "▦", "Marketplace", "Buy and sell with Galaxy accounts"],
            ["communities", "◎", "Communities", "Find groups and join discussions"]
          ].map(([key, icon, title, detail]) => `
            <button type="button" class="gx-card" data-gx="${key}">
              <span class="gx-card-icon" aria-hidden="true">${icon}</span>
              <strong>${escapeHtml(title)}</strong>
              <small>${escapeHtml(detail)}</small>
            </button>`).join("")}
        </div>
        <div class="gx-settings">
          <label for="gxLanguage"><strong>Language</strong><small>Choose the interface language stored on this device.</small></label>
          <select id="gxLanguage">
            ${LANGUAGES.map(([code, name]) => `<option value="${code}" ${code === language ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
          </select>
        </div>
        <label class="gx-setting-row" for="gxReduceMotion">
          <span><strong>Reduce motion</strong><small>Minimize interface animations and transitions.</small></span>
          <input id="gxReduceMotion" type="checkbox" role="switch" ${reduceMotion ? "checked" : ""}>
        </label>
      </section>`);

    document.querySelector("#gxLanguage")?.addEventListener("change", (event) => {
      setLanguage(event.target.value);
      if (typeof toast === "function") toast("Language preference saved.");
    });
    document.querySelector("#gxReduceMotion")?.addEventListener("change", (event) => {
      try { localStorage.setItem(REDUCE_KEY, event.target.checked ? "on" : "off"); } catch (_) {}
      applyAccessibility();
      if (typeof toast === "function") toast(event.target.checked ? "Reduce motion enabled." : "Reduce motion disabled.");
    });
    document.querySelectorAll("[data-gx]").forEach((button) => button.addEventListener("click", () => openFeature(button.dataset.gx)));
  }

  function openFeature(feature) {
    if (feature === "communication") {
      if (typeof loadChats === "function") return loadChats();
    }
    if (feature === "communities") {
      if (typeof window.showCommunity === "function") return window.showCommunity();
    }
    if (feature === "creator") {
      if (typeof window.showProfile === "function") return window.showProfile();
    }
    if (feature === "live") {
      showFeatureDialog("Galaxy Live", "Live rooms are managed from the Live Creator workspace. This release gate controls availability before a broadcast can start.");
    } else if (feature === "monetization") {
      showFeatureDialog("Monetization", "Creator earnings and payout tools are available through signed-in creator accounts after provider and payout verification.");
    } else if (feature === "marketplace") {
      showFeatureDialog("Marketplace", "Sellers can publish listings and manage orders after account verification and marketplace compliance checks.");
    }
  }

  function showFeatureDialog(title, message) {
    const existing = document.getElementById("gxFeatureDialog");
    existing?.remove();
    document.body.insertAdjacentHTML("beforeend", `
      <div class="gx-dialog-backdrop" id="gxFeatureDialog" role="presentation">
        <section class="gx-dialog" role="dialog" aria-modal="true" aria-labelledby="gxFeatureTitle">
          <button type="button" class="gx-dialog-close" aria-label="Close">×</button>
          <p class="section-hint">GALAXY WORLD</p>
          <h2 id="gxFeatureTitle">${escapeHtml(title)}</h2>
          <p>${escapeHtml(message)}</p>
          <button type="button" class="primary-button gx-dialog-confirm">Continue</button>
        </section>
      </div>`);
    const dialog = document.getElementById("gxFeatureDialog");
    const close = () => dialog.remove();
    dialog.querySelector(".gx-dialog-close").addEventListener("click", close);
    dialog.querySelector(".gx-dialog-confirm").addEventListener("click", close);
    dialog.addEventListener("click", (event) => { if (event.target === dialog) close(); });
  }

  setLanguage(getLanguage());
  applyAccessibility();
  window.showGalaxyWorld = showWorld;

  document.querySelectorAll("[data-nav]").forEach((button) => {
    if (button.dataset.nav === "global") {
      button.addEventListener("click", () => {
        if (typeof window.closeGalaxyDrawer === "function") window.closeGalaxyDrawer();
        showWorld();
      });
    }
  });
})();
