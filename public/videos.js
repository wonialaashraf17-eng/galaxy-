/* GALAXY HORIZONTAL VIDEO CONTROLLER & UI ENHANCER */

(() => {
  const originalShowVideoFeed = window.showVideoFeed;

  if (typeof originalShowVideoFeed !== "function") {
    console.error("Galaxy: Existing video feed was not found.");
    return;
  }

  let currentFeed = null;
  let activeMutationObserver = null;
  let activeVisibilityObserver = null;
  let isSoundEnabled = false;

  window.showVideoFeed = async function (...args) {
    // 1. Clean up previous observers before re-initializing
    if (activeMutationObserver) {
      activeMutationObserver.disconnect();
      activeMutationObserver = null;
    }
    if (activeVisibilityObserver) {
      activeVisibilityObserver.disconnect();
      activeVisibilityObserver = null;
    }

    await originalShowVideoFeed.apply(this, args);

    const feed = document.getElementById("videoFeed");
    if (!feed) return;

    currentFeed = feed;
    feed.classList.add("galaxy-horizontal-feed");
    feed.setAttribute("aria-label", "Galaxy horizontal video feed");

    // 2. IntersectionObserver: Auto-play active slide, pause off-screen slides
    activeVisibilityObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const video = entry.target.querySelector("video");
          if (!video) return;

          if (entry.isIntersecting && entry.intersectionRatio >= 0.65) {
            video.muted = !isSoundEnabled;
            video.play().catch(() => {
              // Fallback if browser blocks unmuted autoplay
              video.muted = true;
              video.play().catch(() => {});
            });
          } else {
            video.pause();
          }
        });
      },
      { root: feed, threshold: 0.65 }
    );

    // 3. Enhance each card's layout, controls, and audio
    function enhanceCards() {
      const cards = feed.querySelectorAll(".video-card, [data-personalized-video]");

      cards.forEach((card) => {
        if (card.dataset.galaxyEnhanced === "true") return;
        card.dataset.galaxyEnhanced = "true";

        const video = card.querySelector("video");
        if (video) {
          video.muted = !isSoundEnabled;
          video.playsInline = true;
          video.loop = true;

          // Tap video to toggle play/pause
          video.addEventListener("click", () => {
            if (video.paused) {
              video.play().catch(() => {});
            } else {
              video.pause();
            }
          });
        }

        // Relocate any floating top "Share" button into the right-hand .video-controls stack
        const controls = card.querySelector(".video-controls");
        const allButtons = Array.from(card.querySelectorAll("button"));
        const floatingShareBtn = allButtons.find(
          (btn) =>
            !controls?.contains(btn) &&
            /share/i.test(btn.textContent || btn.getAttribute("aria-label") || "")
        );

        if (controls && floatingShareBtn) {
          floatingShareBtn.className = "video-action galaxy-share-action";
          floatingShareBtn.innerHTML = `<span aria-hidden="true">↗</span><span class="video-action-count">Share</span>`;
          controls.appendChild(floatingShareBtn);
        }

        // Style creator handle row inside .video-meta
        const meta = card.querySelector(".video-meta");
        if (meta && !meta.querySelector(".video-creator-row")) {
          const handleEl = meta.querySelector("strong, h3, .video-author, [data-creator]");
          if (handleEl) {
            const row = document.createElement("div");
            row.className = "video-creator-row";
            handleEl.classList.add("video-creator-handle");
            handleEl.parentNode.insertBefore(row, handleEl);
            row.appendChild(handleEl);
          }
        }

        activeVisibilityObserver.observe(card);
      });
    }

    enhanceCards();

    // 4. Wire up Sound Toggle Button (supports both header & toolbar placements)
    const soundBtn =
      document.getElementById("galaxyEnableSound") ||
      feed.querySelector(".galaxy-sound-enable");

    const updateSoundUI = (btn) => {
      if (!btn) return;
      btn.setAttribute("aria-pressed", String(isSoundEnabled));
      btn.textContent = isSoundEnabled ? "♫ Sound on" : "🔇 Enable sound";
    };

    if (soundBtn && !soundBtn.dataset.bound) {
      soundBtn.dataset.bound = "true";
      updateSoundUI(soundBtn);
      soundBtn.addEventListener("click", () => {
        isSoundEnabled = !isSoundEnabled;
        updateSoundUI(soundBtn);
        feed.querySelectorAll("video").forEach((video) => {
          video.muted = !isSoundEnabled;
          if (isSoundEnabled) video.volume = 1;
        });
      });
    } else if (!soundBtn) {
      const toolbar = feed.querySelector(".video-feed-toolbar");
      if (toolbar) {
        const createdBtn = document.createElement("button");
        createdBtn.type = "button";
        createdBtn.className = "galaxy-sound-enable";
        updateSoundUI(createdBtn);
        createdBtn.addEventListener("click", () => {
          isSoundEnabled = !isSoundEnabled;
          updateSoundUI(createdBtn);
          feed.querySelectorAll("video").forEach((video) => {
            video.muted = !isSoundEnabled;
            if (isSoundEnabled) video.volume = 1;
          });
        });
        toolbar.appendChild(createdBtn);
      }
    }

    // 5. Watch for newly appended video cards
    activeMutationObserver = new MutationObserver(() => {
      enhanceCards();
    });

    activeMutationObserver.observe(feed, {
      childList: true,
      subtree: false,
    });
  };

  // Pause videos and disconnect observers when leaving the page
  window.addEventListener("pagehide", () => {
    if (activeMutationObserver) activeMutationObserver.disconnect();
    if (activeVisibilityObserver) activeVisibilityObserver.disconnect();
    if (currentFeed) {
      currentFeed.querySelectorAll("video").forEach((video) => video.pause());
    }
  });
})();

