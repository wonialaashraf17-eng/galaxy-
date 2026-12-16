
/* GALAXY HORIZONTAL VIDEO CONTROLLER */

(() => {
  const originalShowVideoFeed = window.showVideoFeed;

  if (typeof originalShowVideoFeed !== "function") {
    console.error("Galaxy: Existing video feed was not found.");
    return;
  }

  let currentFeed = null;
  let scrollHandler = null;

  window.showVideoFeed = async function (...args) {
    // Clean up the previous feed controller.
    if (currentFeed && scrollHandler) {
      currentFeed.removeEventListener("scroll", scrollHandler);
    }

    await originalShowVideoFeed.apply(this, args);

    const feed = document.getElementById("videoFeed");
    if (!feed) return;

    currentFeed = feed;

    feed.classList.add("galaxy-horizontal-feed");
const counter = document.createElement("div");
counter.textContent = "Cards: " +
  feed.querySelectorAll("[data-personalized-video]").length;
counter.style.cssText =
  "position:fixed;top:70px;left:12px;z-index:99999;background:#111;color:#fff;padding:8px 12px;border-radius:8px;font-size:14px;";
feed.appendChild(counter);
console.log(
  "Galaxy video cards:",
  feed.querySelectorAll("[data-personalized-video]").length
);
    feed.setAttribute("aria-label", "Galaxy horizontal video feed");

    // Keep the feed horizontal and allow touch swiping.
    feed.style.display = "flex";
    feed.style.flexDirection = "row";
    feed.style.overflowX = "auto";
    feed.style.overflowY = "hidden";
    feed.style.scrollSnapType = "x mandatory";
    feed.style.touchAction = "pan-x";

    function updateCards() {
      feed.querySelectorAll(
        ".video-card, [data-personalized-video]"
      ).forEach((card) => {
        card.style.flex = "0 0 100%";
        card.style.width = "100%";
        card.style.minWidth = "100%";
        card.style.height = "100%";
        card.style.scrollSnapAlign = "start";
      });
    }

    updateCards();

    // Add sound activation button.
    const toolbar = feed.querySelector(".video-feed-toolbar");

    if (toolbar && !toolbar.querySelector(".galaxy-sound-enable")) {
      const soundButton = document.createElement("button");

      soundButton.type = "button";
      soundButton.className = "galaxy-sound-enable";
      soundButton.textContent = "♫ Enable sound";

      soundButton.addEventListener("click", () => {
        feed.querySelectorAll("video").forEach((video) => {
          video.muted = false;
          video.volume = 1;
        });

        soundButton.textContent = "♫ Sound enabled";
      });

      toolbar.appendChild(soundButton);
    }

    // Reapply card sizing when new videos are inserted.
    const mutationObserver = new MutationObserver(updateCards);

    mutationObserver.observe(feed, {
      childList: true,
      subtree: true
    });

    // Keep scrolling responsive.
    scrollHandler = () => {
      // The existing feed observer controls video playback.
    };

    feed.addEventListener("scroll", scrollHandler, {
      passive: true
    });

    window.addEventListener("pagehide", () => {
      mutationObserver.disconnect();
      feed.querySelectorAll("video").forEach((video) => video.pause());
    }, { once: true });
  };
})();

