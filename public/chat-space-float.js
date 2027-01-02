/* Galaxy Chats — floating-in-space motion.
   Arrival: messages that come in while a conversation is open rise into place.
   The backdrop and settled messages stay still so scrolling is steady. */
(() => {
  const reduceMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  const seenByConversation = new Map();
  let list = null;
  let listObserver = null;

  function panelFor(el) { return el && el.closest(".wa-thread-panel"); }

  // The space backdrop stays still while you scroll and messages sit still once they arrive:
  // moving either one in step with scrolling made the whole conversation shake on phones.
  function scheduleParallax() {
    const panel = panelFor(list);
    if (!panel) return;
    panel.style.removeProperty("--space-far");
    panel.style.removeProperty("--space-near");
  }

  function markDrifting() {
    if (!list) return;
    list.querySelectorAll(".wa-message.wa-drifting").forEach((el) => el.classList.remove("wa-drifting"));
  }

  function onListChange(mutations) {
    const conversation = list.dataset.renderedConversation || "";
    let seen = seenByConversation.get(conversation);
    const firstRender = !seen || seen.size === 0; // nothing shown yet: the first batch appears in place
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
    list = next;
    if (!list) return;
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
    reduceMotion.addEventListener?.("change", () => { markDrifting(); scheduleParallax(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
