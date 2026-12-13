
/* GALAXY HORIZONTAL VIDEO CONTROLLER */

(() => {
  const originalShowVideoFeed = window.showVideoFeed;

  if (typeof originalShowVideoFeed !== "function") {
    console.error("Galaxy: Existing video feed was not found.");
    return;
  }

  window.showVideoFeed = async function (...args) {
    await originalShowVideoFeed.apply(this, args);

    const feed = document.getElementById("videoFeed");
    if (!feed) return;

    feed.classList.add("galaxy-horizontal-feed");
    feed.setAttribute(
      "aria-label",
      "Galaxy horizontal video feed"
    );

    let soundEnabled = false;

    // Create the sound activation button.
    const toolbar = feed.querySelector(".video-feed-toolbar");

    if (toolbar && !toolbar.querySelector(".galaxy-sound-enable")) {
      const soundButton = document.createElement("button");

      soundButton.type = "button";
      soundButton.className = "galaxy-sound-enable";
      soundButton.textContent = "♫ Enable sound";

      soundButton.addEventListener("click", async () => {
        soundEnabled = true;

        feed.querySelectorAll("video").forEach((video) => {
          video.muted = false;
          video.volume = 1;
        });

        soundButton.textContent = "♫ Sound enabled";

        const active = getActiveVideo();

        if (active) {
          try {
            await active.play();
          } catch (error) {
            console.warn("Playback needs another interaction:", error);
          }
        }
      });

      toolbar.appendChild(soundButton);
    }

    function getActiveVideo() {
      const cards = [...feed.querySelectorAll("[data-video-card]")];

      if (!cards.length) return null;

      const center = feed.scrollLeft + feed.clientWidth / 2;

      const activeCard = cards.reduce((closest, card) => {
        const distance = Math.abs(
          card.offsetLeft + card.offsetWidth / 2 - center
        );

        return !closest || distance < closest.distance
          ? { card, distance }
          : closest;
      }, null);

      return activeCard?.card.querySelector("video") || null;
    }

    // Observe active videos.
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(async (entry) => {
        const video = entry.target;

        if (entry.isIntersecting) {
          video.muted = !soundEnabled;

          try {
            await video.play();
          } catch (error) {
            console.log("Video playback requires interaction.");
          }
        } else {
          video.pause();
        }
      });
    }, {
      root: feed,
      threshold: 0.65
    });

    function observeVideos() {
      feed.querySelectorAll(".video-card video").forEach((video) => {
        if (video.dataset.galaxyObserved) return;

        video.dataset.galaxyObserved = "true";
        video.muted = !soundEnabled;
        observer.observe(video);
      });
    }

    observeVideos();

    // Observe newly uploaded videos too.
    const mutationObserver = new MutationObserver(observeVideos);

    mutationObserver.observe(feed, {
      childList: true,
      subtree: true
    });

    // Pause videos when leaving the feed.
    window.addEventListener("pagehide", () => {
      feed.querySelectorAll("video").forEach((video) => {
        video.pause();
      });

      observer.disconnect();
      mutationObserver.disconnect();
    }, { once: true });
  };
})();
