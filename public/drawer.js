/* GALAXY EDGE SWIPE-RIGHT DRAWER CONTROLLER */
(() => {
  const drawer = document.getElementById("galaxyDrawer");
  const backdrop = document.getElementById("galaxyDrawerBackdrop");
  const closeBtn = document.getElementById("galaxyDrawerClose");

  if (!drawer || !backdrop) return;

  let touchStartX = 0;
  let touchStartY = 0;

  function openDrawer() {
    drawer.classList.add("open");
    backdrop.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    backdrop.setAttribute("aria-hidden", "false");
  }

  function closeDrawer() {
    drawer.classList.remove("open");
    backdrop.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    backdrop.setAttribute("aria-hidden", "true");
  }

  // Detect left-edge swipe right (opens drawer) or swipe left on open drawer (closes it)
  document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }, { passive: true });

  document.addEventListener("touchend", (e) => {
    if (e.changedTouches.length !== 1) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX;
    const deltaY = Math.abs(e.changedTouches[0].clientY - touchStartY);

    // Ignore vertical scrolls
    if (deltaY > 50) return;

    // Swipe right starting within 36px of the left screen edge -> Open
    if (!drawer.classList.contains("open") && touchStartX <= 36 && deltaX > 65) {
      openDrawer();
    }
    // Swipe left while drawer is open -> Close
    else if (drawer.classList.contains("open") && deltaX < -55) {
      closeDrawer();
    }
  }, { passive: true });

  backdrop.addEventListener("click", closeDrawer);
  closeBtn?.addEventListener("click", closeDrawer);

  // Connect drawer buttons to existing Galaxy navigation buttons
  drawer.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.nav;
      closeDrawer();

      if (target === "home") {
        const backBtn = document.getElementById("backBtn");
        if (backBtn) backBtn.click();
        else window.location.href = "/";
      } else if (target === "videos") {
        document.getElementById("exploreBtn")?.click();
      } else if (target === "chats") {
        document.getElementById("chatBtn")?.click();
      } else if (target === "profile") {
        document.getElementById("profileBtn")?.click();
      }
    });
  });

  document.getElementById("drawerNewChatBtn")?.addEventListener("click", () => {
    closeDrawer();
    document.getElementById("chatBtn")?.click();
  });
})();
