/* GALAXY VIDEO FEED PLAYBACK — TikTok-style
   - The video in view plays by itself, the others pause.
   - Sound is on by default and remembered across visits. Browsers block sound
     until the first tap or key press, so the first video may start silent and
     its sound comes on with the user's first interaction anywhere on the page.
   - Tap a video to pause or resume. No playback controls or play icon.
   - Settings → Auto-scroll: when a video ends, the feed moves on to the next
     one. Settings → Scrolling direction switches between swipe left/right
     and swipe up/down; the video on screen stays in place when it changes. */

(() => {
  const originalShowVideoFeed = window.showVideoFeed;

  if (typeof originalShowVideoFeed !== "function") {
    console.error("Galaxy: Existing video feed was not found.");
    return;
  }

  const SOUND_KEY = "galaxy_feed_sound";
  let soundOn = localStorage.getItem(SOUND_KEY) !== "off";
  let hasInteracted = Boolean(navigator.userActivation?.hasBeenActive);
  let currentFeed = null;
  let activeVideo = null;
  let activeMutationObserver = null;
  let activeVisibilityObserver = null;

  const ICON_ON = '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.4 18.4a9 9 0 0 0 0-12.7"/>';
  const ICON_OFF = '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>';
  const svg = (paths) => `<svg class="galaxy-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;


  // ---------- Smooth, fast swiping ----------
  // Only the clips around the one on screen load. The current and next clip
  // buffer fully, neighbours fetch just their first frame, and clips far away
  // are released so the phone keeps memory and network for what's next.
  const AHEAD_FULL = 1;     // clips after the current one that fully buffer
  const KEEP_RANGE = 3;     // clips either side that keep their source
  function feedCards() {
    return currentFeed ? [...currentFeed.querySelectorAll(".video-card, [data-personalized-video]")] : [];
  }
  const settings = window.GalaxySettings;
  const autoAdvanceOn = () => Boolean(settings?.get("autoAdvance"));
  const isVertical = () => settings?.get("feedDirection") === "vertical";
  const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Bring a card to the start of the feed, along whichever axis it scrolls.
  function scrollToCard(card, smooth = true) {
    if (!currentFeed || !card) return;
    const behavior = smooth && !reduceMotion() ? "smooth" : "auto";
    if (isVertical()) currentFeed.scrollTo({ top: card.offsetTop, left: 0, behavior });
    else currentFeed.scrollTo({ left: card.offsetLeft, top: 0, behavior });
  }

  // Auto-scroll: when the playing video finishes, move to the next one.
  // The last video in the feed simply plays again.
  function onVideoEnded(event) {
    const video = event.currentTarget;
    if (video !== activeVideo || !autoAdvanceOn()) return;
    const cards = feedCards().filter((card) => card.querySelector("video"));
    const index = cards.indexOf(video.closest("[data-personalized-video], .video-card"));
    const next = index >= 0 ? cards[index + 1] : null;
    if (next) scrollToCard(next);
    else { video.currentTime = 0; playVideo(video); }
  }

  function applyLoop() {
    const loop = !autoAdvanceOn();
    currentFeed?.querySelectorAll("video").forEach((video) => { video.loop = loop; });
  }

  settings?.on((key) => {
    if (key === "autoAdvance") applyLoop();
    if (key === "dataSaver" && currentFeed) {
      updateLoadWindow(activeVideo?.closest("[data-personalized-video], .video-card") || feedCards()[0]);
    }
    if (key === "feedDirection" && currentFeed) {
      // Keep the same video on screen after the layout flips.
      const card = activeVideo?.closest("[data-personalized-video], .video-card");
      requestAnimationFrame(() => scrollToCard(card || feedCards()[0], false));
    }
  });

  function posterFor(url) {
    const m = String(url || "").match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/)(.+)\.[a-z0-9]+(\?.*)?$/i);
    return m ? `${m[1]}so_0,w_720,c_limit,q_auto/${m[2]}.jpg` : "";
  }
  function updateLoadWindow(activeCard) {
    const cards = feedCards();
    const active = Math.max(0, cards.indexOf(activeCard));
    const saveData = Boolean(window.GalaxyDataSaver?.isOn?.());
    cards.forEach((card, index) => {
      const video = card.querySelector("video");
      if (!video) return;
      const distance = index - active;
      const near = Math.abs(distance) <= KEEP_RANGE;
      const rawSource = video.getAttribute("src") || video.dataset.galaxySrc || "";
      if (!video.dataset.galaxySrc && rawSource) video.dataset.galaxySrc = rawSource;
      const desiredSrc = video.dataset.galaxySrc
        ? (window.GalaxyMedia?.videoUrl?.(video.dataset.galaxySrc) || window.GalaxyDataSaver?.transformVideoUrl?.(video.dataset.galaxySrc) || video.dataset.galaxySrc)
        : "";

      if (near) {
        if (desiredSrc && video.getAttribute("src") !== desiredSrc) video.setAttribute("src", desiredSrc);
        if (!video.poster && video.dataset.galaxyPoster) video.poster = video.dataset.galaxyPoster;
        video.preload = (!saveData && distance >= 0 && distance <= AHEAD_FULL)
          ? "auto"
          : (Math.abs(distance) <= 1 ? "metadata" : "none");
      } else if (video.getAttribute("src") && video !== activeVideo) {
        // Far away: free the decoder and stop any download.
        video.pause();
        video.removeAttribute("src");
        video.preload = "none";
        try { video.load(); } catch { /* ignore */ }
      }
    });
  }

  // Show what the user actually hears on every mute button.
  function refreshMuteButtons() {
    if (!currentFeed) return;
    const audible = soundOn && activeVideo && !activeVideo.muted;
    const heard = soundOn && (audible || !activeVideo);
    currentFeed.querySelectorAll("[data-feed-mute]").forEach((button) => {
      const iconHolder = button.querySelector(".video-action-icon");
      if (iconHolder) iconHolder.innerHTML = svg(heard ? ICON_ON : ICON_OFF);
      button.setAttribute("aria-pressed", String(!heard));
      button.setAttribute("aria-label", heard ? "Mute video" : "Unmute video");
      button.classList.toggle("is-muted", !heard);
    });
  }

  async function playVideo(video) {
    if (!video) return;
    video.muted = !soundOn;
    if (soundOn) video.volume = 1;
    try {
      await video.play();
    } catch (error) {
      if (video !== activeVideo) return;
      // Browser refused sound before any interaction: play silently for now.
      if (!video.muted && error?.name === "NotAllowedError") {
        video.muted = true;
        await video.play().catch(() => {});
      }
    }
    refreshMuteButtons();
  }

  // Keep the last 60 watched videos so the next refresh starts somewhere new.
  function rememberSeen(id) {
    if (!id) return;
    try {
      const ids = JSON.parse(localStorage.getItem("galaxy-seen-videos") || "[]");
      const next = [id, ...(Array.isArray(ids) ? ids : []).filter((item) => item !== id)].slice(0, 60);
      localStorage.setItem("galaxy-seen-videos", JSON.stringify(next));
    } catch {}
  }

  function setActive(video) {
    if (activeVideo === video) return;
    activeVideo = video;
    currentFeed?.querySelectorAll("video").forEach((other) => {
      if (other !== video) other.pause();
    });
    video.dataset.userPaused = "";
    video.loop = !autoAdvanceOn();

    // Restore/assign the media source before calling play(). Far-away cards
    // have their src removed to save memory; playing first can therefore fail.
    // Assigning a transformed Cloudinary URL after play() can also interrupt
    // the active clip and cause an unnecessary pause/reload.
    updateLoadWindow(video.closest("[data-personalized-video], .video-card"));
    playVideo(video);
    rememberSeen(video.closest("[data-personalized-video]")?.dataset.personalizedVideo);
  }

  function toggleSound(video) {
    const heard = soundOn && (!activeVideo || !activeVideo.muted);
    soundOn = !heard;
    localStorage.setItem(SOUND_KEY, soundOn ? "on" : "off");
    const target = video && video === activeVideo ? video : activeVideo;
    currentFeed?.querySelectorAll("video").forEach((item) => { item.muted = !soundOn; });
    if (target && soundOn && target.paused && target.dataset.userPaused !== "true") target.play().catch(() => {});
    refreshMuteButtons();
  }

  window.galaxyFeedSound = {
    isOn: () => soundOn,
    toggle: toggleSound
  };

  // The first tap/key press unlocks sound for the video that's playing.
  let unlockedAt = 0;
  function unlockSound() {
    if (hasInteracted) return;
    hasInteracted = true;
    if (soundOn && activeVideo && activeVideo.muted && document.body.contains(activeVideo)) {
      unlockedAt = Date.now();
      activeVideo.muted = false;
      activeVideo.volume = 1;
      if (activeVideo.paused && activeVideo.dataset.userPaused !== "true") activeVideo.play().catch(() => {});
      refreshMuteButtons();
    }
  }
  ["pointerup", "touchend", "keydown", "click"].forEach((type) =>
    window.addEventListener(type, (event) => {
      // A tap on the mute button itself is handled by the button.
      if (event.target?.closest?.("[data-feed-mute]")) { hasInteracted = true; return; }
      unlockSound();
    }, { capture: true, passive: true })
  );

  window.showVideoFeed = async function (...args) {
    if (activeMutationObserver) activeMutationObserver.disconnect();
    if (activeVisibilityObserver) activeVisibilityObserver.disconnect();
    activeMutationObserver = null;
    activeVisibilityObserver = null;
    activeVideo = null;

    await originalShowVideoFeed.apply(this, args);

    const feed = document.getElementById("videoFeed");
    if (!feed) return;

    currentFeed = feed;
    feed.classList.add("galaxy-horizontal-feed");
    feed.setAttribute("aria-label", "Galaxy video feed");

    activeVisibilityObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const video = entry.target.querySelector("video");
          if (!video) return;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.65) {
            setActive(video);
          } else {
            video.pause();
            if (activeVideo === video) activeVideo = null;
          }
        });
      },
      { root: feed, threshold: [0, 0.65] }
    );

    function enhanceCards() {
      feed.querySelectorAll(".video-card, [data-personalized-video]").forEach((card) => {
        if (card.dataset.galaxyEnhanced === "true") return;
        card.dataset.galaxyEnhanced = "true";

        const video = card.querySelector("video");
        if (video) {
          video.controls = false;
          video.removeAttribute("controls");
          video.muted = true; // stays silent until it becomes the active video
          video.playsInline = true;
          video.loop = !autoAdvanceOn();
          video.addEventListener("ended", onVideoEnded);
          video.disablePictureInPicture = true;
          video.setAttribute("controlslist", "nodownload nofullscreen noremoteplayback");
          const poster = posterFor(video.dataset.galaxySrc || video.getAttribute("src"));
          if (poster) video.dataset.galaxyPoster = poster;

          // Tap the video to pause or resume — no icon, like TikTok.
          video.addEventListener("click", () => {
            // The tap that just turned the sound on shouldn't also pause the video.
            if (Date.now() - unlockedAt < 700) return;
            if (video.paused) {
              video.dataset.userPaused = "";
              if (video !== activeVideo) activeVideo = video;
              playVideo(video);
            } else {
              video.dataset.userPaused = "true";
              video.pause();
            }
          });
        }

        activeVisibilityObserver.observe(card);
      });
      refreshMuteButtons();
      if (activeVideo) updateLoadWindow(activeVideo.closest("[data-personalized-video], .video-card"));
    }

    enhanceCards();
    updateLoadWindow(activeVideo?.closest("[data-personalized-video], .video-card") || feedCards()[0]);

    activeMutationObserver = new MutationObserver(enhanceCards);
    activeMutationObserver.observe(feed, { childList: true, subtree: false });
  };

  // Pause when the app goes to the background; resume when it comes back.
  document.addEventListener("visibilitychange", () => {
    if (!activeVideo || !document.body.contains(activeVideo)) return;
    if (document.hidden) activeVideo.pause();
    else if (activeVideo.dataset.userPaused !== "true") playVideo(activeVideo);
  });

  window.addEventListener("pagehide", () => {
    if (activeMutationObserver) activeMutationObserver.disconnect();
    if (activeVisibilityObserver) activeVisibilityObserver.disconnect();
    currentFeed?.querySelectorAll("video").forEach((video) => video.pause());
  });
})();
