/* GALAXY BOTTOM BAR (phones)
   Marks the screen you are on, closes Settings when you pick another screen,
   and steps aside while the keyboard is open. Its look is in galaxy-polish.css. */
(function () {
  "use strict";
  const nav = document.querySelector(".galaxy-home-nav");
  const welcome = document.querySelector(".welcome");
  if (!nav || !welcome) return;

  function currentButton() {
    const has = (selector) => Boolean(welcome.querySelector(selector));
    if (document.body.classList.contains("video-mode")) return "exploreBtn";
    if (has(".wa-chat-shell")) return "chatBtn";
    if (document.body.classList.contains("discover-mode")) return "discoverBtn";
    if (has(".community-panel, .gc-shell, .gc-detail, .creator-profile")) return "discoverBtn";
    if (has("#accountForm")) return "accountBtn";
    if (has(".gp")) return "profileBtn";
    return "";
  }
  function markCurrent() {
    const id = currentButton();
    nav.querySelectorAll("button").forEach((button) => {
      if (button.id === id) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
  }
  new MutationObserver(markCurrent).observe(welcome, { childList: true });
  new MutationObserver(markCurrent).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  markCurrent();

  nav.addEventListener("click", () => window.GalaxySettings?.close?.(), true);

  // ---------- Keyboard ----------
  const view = window.visualViewport;
  if (!view) return;
  let fullHeight = view.height;
  let width = view.width;
  function checkKeyboard() {
    if (view.scale > 1.05) return; // zoomed in, not a keyboard
    if (Math.abs(view.width - width) > 1) { width = view.width; fullHeight = view.height; }
    fullHeight = Math.max(fullHeight, view.height);
    const typing = Boolean(document.activeElement?.closest?.("input, textarea, [contenteditable='true']"));
    document.body.classList.toggle("galaxy-typing", typing && fullHeight - view.height > 120);
  }
  view.addEventListener("resize", checkKeyboard);
  document.addEventListener("focusout", () => setTimeout(checkKeyboard, 60));
})();
