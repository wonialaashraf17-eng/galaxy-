/* Galaxy Chats — floating-in-space motion.
   Parallax: the nebula and stars drift slower than the messages when scrolling.
   Arrival: messages that come in while a conversation is open rise into place.
   Drift: the newest three messages hover gently. All motion is off with reduced motion. */
(() => {
  const reduceMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  const seenByConversation = new Map();
  let list = null;
  let listObserver = null;
  let frame = 0;

  function panelFor(el) { return el && el.closest(".wa-thread-panel"); }

  function updateParallax() {
    frame = 0;
    if (!list || !list.isConnected) return;
    const panel = panelFor(list);
    if (!panel) return;
    if (reduceMotion.matches) {
      panel.style.removeProperty("--space-far");
      panel.style.removeProperty("--space-near");
      return;
    }
    const max = Math.max(1, list.scrollHeight - list.clientHeight);
    const progress = Math.min(1, Math.max(0, list.scrollTop / max));
    const far = (0.5 - progress) * panel.clientHeight * 0.1;       // nebula: within ±5% of the panel
    const near = -((list.scrollTop * 0.12) % 300);                  // stars: slow, seamless tile
    panel.style.setProperty("--space-far", far.toFixed(1) + "px");
    panel.style.setProperty("--space-near", near.toFixed(1) + "px");
  }

  function scheduleParallax() { if (!frame) frame = requestAnimationFrame(updateParallax); }

  function markDrifting() {
    if (!list) return;
    const messages = list.querySelectorAll(".wa-message[data-message-id]");
    const newest = reduceMotion.matches ? [] : [...messages].slice(-3);
    list.querySelectorAll(".wa-message.wa-drifting").forEach((el) => { if (!newest.includes(el)) el.classList.remove("wa-drifting"); });
    newest.forEach((el, i) => {
      el.style.setProperty("--drift-delay", (-i * 1.7).toFixed(1) + "s");
      el.classList.add("wa-drifting");
    });
  }

  function onListChange(mutations) {
    const conversation = list.dataset.renderedConversation || "";
    let seen = seenByConversation.get(conversation);
    const firstRender = !seen;
    if (!seen) { seen = new Set(); seenByConversation.set(conversation, seen); }

    let replacedPending = false;
    for (const m of mutations) {
      m.removedNodes.forEach((node) => {
        if (node.nodeType === 1 && (node.matches?.(".wa-message.pending") || node.querySelector?.(".wa-message.pending"))) replacedPending = true;
      });
    }

    list.querySelectorAll(".wa-message[data-message-id]").forEach((el) => {
      const id = el.dataset.messageId;
      if (seen.has(id)) return;
      seen.add(id);
      // A sent message swapping its "sending" copy for the saved one is already on screen: no second entrance.
      const isConfirmedSend = el.classList.contains("own") && replacedPending && !el.classList.contains("pending");
      if (!firstRender && !reduceMotion.matches && !isConfirmedSend) {
        el.classList.add("wa-float-in");
        el.addEventListener("animationend", (e) => { if (e.animationName === "wa-float-in") el.classList.remove("wa-float-in"); }, { once: false });
      }
    });
    markDrifting();
    scheduleParallax();
  }

  function attach(next) {
    if (listObserver) listObserver.disconnect();
    if (list) list.removeEventListener("scroll", scheduleParallax);
    list = next;
    if (!list) return;
    list.addEventListener("scroll", scheduleParallax, { passive: true });
    listObserver = new MutationObserver(onListChange);
    listObserver.observe(list, { childList: true });
    onListChange([]);
  }

  let checkQueued = false;
  const bodyObserver = new MutationObserver(() => {
    if (checkQueued) return;
    checkQueued = true;
    requestAnimationFrame(() => {
      checkQueued = false;
      const current = document.getElementById("waMessageList");
      if (current !== list) attach(current);
    });
  });

  function start() {
    bodyObserver.observe(document.body, { childList: true, subtree: true });
    attach(document.getElementById("waMessageList"));
    window.addEventListener("resize", scheduleParallax, { passive: true });
    reduceMotion.addEventListener?.("change", () => { markDrifting(); scheduleParallax(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
