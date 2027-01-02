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

  // New key: the mute button is gone, so an old "muted" choice must not leave the feed silent.
  const SOUND_KEY = "galaxy_feed_sound_v2";
  let soundOn = localStorage.getItem(SOUND_KEY) !== "off";
  let currentFeed = null;
  let activeVideo = null;
  let activeMutationObserver = null;
  let activeVisibilityObserver = null;

  // ---------- Smooth, fast swiping ----------
  // Only the clips around the one on screen load. The current clip
  // buffers first, then the next one, neighbours fetch just their first frame, and clips far away
  // are released so the phone keeps memory and network for what's next.
  const KEEP_RANGE = 2;     // Keep nearby decoders warm without loading distant clips.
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
      // The clip on screen keeps playing; the others load again at the new quality.
      feedCards().forEach((card) => {
        const video = card.querySelector("video");
        if (video && video !== activeVideo) delete video.dataset.galaxyPlayUrl;
      });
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
  // Seconds of video ready to play after the current position (Infinity = to the end).
  function secondsReady(video) {
    const { buffered, currentTime, duration } = video;
    for (let i = 0; i < buffered.length; i += 1) {
      if (buffered.start(i) <= currentTime + 0.3 && buffered.end(i) >= currentTime) {
        return buffered.end(i) >= duration - 0.5 ? Infinity : buffered.end(i) - currentTime;
      }
    }
    return 0;
  }
  const hasEnough = (video) => Boolean(video) && secondsReady(video) >= 8;

  function nextVideo() {
    const cards = feedCards();
    const index = cards.indexOf(activeVideo?.closest("[data-personalized-video], .video-card"));
    return index >= 0 ? cards[index + 1]?.querySelector("video") : null;
  }

  // Once the clip on screen is safely ahead, get the next one ready so swiping is instant.
  function loadAhead() {
    if (!activeVideo || window.GalaxyDataSaver?.isOn?.() || !hasEnough(activeVideo)) return;
    const next = nextVideo();
    if (next?.getAttribute("src") && next.preload !== "auto") next.preload = "auto";
  }

  // Background downloads (offline copies) wait until this is true.
  window.galaxyFeedCanDownload = () => {
    if (!activeVideo?.isConnected) return true;
    const next = nextVideo();
    return hasEnough(activeVideo) && (!next || hasEnough(next));
  };

  function updateLoadWindow(activeCard) {
    const cards = feedCards();
    const active = Math.max(0, cards.indexOf(activeCard));
    const saveData = Boolean(window.GalaxyDataSaver?.isOn?.());
    cards.forEach((card, index) => {
      const video = card.querySelector("video");
      if (!video) return;
      const distance = index - active;
      const rawSource = video.getAttribute("src") || "";
      if (!video.dataset.galaxySrc && rawSource) video.dataset.galaxySrc = rawSource;
      const source = video.dataset.galaxySrc;

      if (Math.abs(distance) <= KEEP_RANGE) {
        // Quality is chosen once per clip. Changing the file of a loaded clip
        // (for example when the signal changes) would stop it mid-play.
        // Paint the Cloudinary thumbnail before starting the media request.
        // Android WebView otherwise shows its oversized native play placeholder
        // on a blank surface until the first video frame has decoded.
        if (!video.poster && video.dataset.galaxyPoster) {
          video.poster = video.dataset.galaxyPoster;
        }
        if (source && (!video.dataset.galaxyPlayUrl || !rawSource)) {
          const url = window.GalaxyMedia?.videoUrl?.(source) || source;
          video.dataset.galaxyPlayUrl = url;
          if (rawSource !== url) {
            video.src = url;
            video.load();
          }
        }
        // The clip on screen gets the connection first; loadAhead() then upgrades the next one.
        video.preload = distance === 0 && !saveData ? "auto"
          : Math.abs(distance) <= 1 ? "metadata" : "none";
      } else if (rawSource && video !== activeVideo) {
        // Far away: free the decoder and stop any download.
        video.pause();
        video.removeAttribute("src");
        delete video.dataset.galaxyPlayUrl;
        video.preload = "none";
        try { video.load(); } catch { /* ignore */ }
      }
    });
    loadAhead();
  }

  async function playVideo(video) {
    if (!video || video !== activeVideo || document.hidden || video.dataset.userPaused === "true") return;
    video.muted = !soundOn;
    if (soundOn) video.volume = 1;
    try {
      await video.play();
    } catch (error) {
      if (video !== activeVideo || video.dataset.userPaused === "true") return;
      // Browser refused sound before any interaction: play silently for now.
      if (!video.muted && error?.name === "NotAllowedError") {
        video.muted = true;
        await video.play().catch(() => {});
      } else if (error?.name === "AbortError") {
        // Loading interrupted the start: play as soon as the clip is ready.
        video.addEventListener("canplay", () => playVideo(video), { once: true });
      }
    }
  }

  // A clip whose file was deleted can never play, so take it out of the feed
  // instead of leaving a black screen. Anything else gets another try.
  async function isGone(source) {
    if (!/^https:/i.test(source)) return false;
    try {
      const { status } = await fetch(source, { method: "HEAD", credentials: "omit" });
      return status === 404 || status === 410;
    } catch { return false; }
  }
  async function onVideoError(video) {
    const source = video.dataset.galaxySrc;
    if (!source || !video.getAttribute("src") || !navigator.onLine) return;
    if (!(await isGone(source))) return recoverVideo(video);
    const card = video.closest("[data-personalized-video], .video-card");
    const cards = feedCards();
    const activeCard = activeVideo?.closest("[data-personalized-video], .video-card");
    // Removing a clip before the current one would shift the feed under the viewer.
    if (!card?.isConnected || cards.length < 2 || (activeCard && cards.indexOf(card) < cards.indexOf(activeCard))) return;
    if (video === activeVideo) activeVideo = null;
    card.remove();
    updateLoadWindow(activeVideo ? activeCard : feedCards()[0]);
  }

  // Recover from a genuine media error without creating an endless reload loop.
  function recoverVideo(video) {
    if (video !== activeVideo || !navigator.onLine || video.dataset.userPaused === "true") return;
    const attempts = Number(video.dataset.galaxyRetryCount || 0);
    if (attempts >= 2) return;
    video.dataset.galaxyRetryCount = String(attempts + 1);
    window.setTimeout(() => {
      if (video !== activeVideo || !video.isConnected || !navigator.onLine || video.dataset.userPaused === "true") return;
      const source = video.dataset.galaxySrc || video.getAttribute("src");
      if (!source) return;
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      // First retry the same file, then the original upload.
      const nextSource = attempts === 0 ? (video.dataset.galaxyPlayUrl || source) : source;
      video.dataset.galaxyPlayUrl = nextSource;
      video.src = nextSource;
      video.load();
      const resume = () => {
        video.removeEventListener("loadedmetadata", resume);
        if (currentTime > 0 && Number.isFinite(video.duration)) {
          try { video.currentTime = Math.min(currentTime, Math.max(0, video.duration - 0.25)); } catch {}
        }
        if (video === activeVideo && video.dataset.userPaused !== "true") playVideo(video);
      };
      video.addEventListener("loadedmetadata", resume, { once: true });
    }, 900 * (attempts + 1));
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
    if (video.error) video.removeAttribute("src"); // failed while waiting its turn: load it afresh
    updateLoadWindow(video.closest("[data-personalized-video], .video-card"));
    playVideo(video);
    rememberSeen(video.closest("[data-personalized-video]")?.dataset.personalizedVideo);
  }

  // Settings → Play with sound.
  function toggleSound() {
    soundOn = !soundOn;
    localStorage.setItem(SOUND_KEY, soundOn ? "on" : "off");
    if (activeVideo) activeVideo.muted = !soundOn;
  }

  window.galaxyFeedSound = {
    isOn: () => soundOn,
    toggle: toggleSound
  };

  // Browsers start a video silently until the page is tapped. A tap or key press
  // turns its sound on. Swipes don't count: unmuting on a swipe makes phones pause it.
  let unlockedAt = 0;
  function unlockSound() {
    const video = activeVideo;
    if (!soundOn || !video?.muted || !video.isConnected) return;
    unlockedAt = Date.now();
    video.muted = false;
    video.volume = 1;
    if (video.paused) playVideo(video);
  }
  ["click", "keydown"].forEach((type) =>
    window.addEventListener(type, unlockSound, { capture: true, passive: true })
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

    const visibilityRatios = new Map();
    let visibilityFrame = 0;
    activeVisibilityObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => visibilityRatios.set(entry.target, entry.isIntersecting ? entry.intersectionRatio : 0));
        if (visibilityFrame) cancelAnimationFrame(visibilityFrame);
        visibilityFrame = requestAnimationFrame(() => {
          visibilityFrame = 0;
          const cards = feedCards();
          const bestCard = cards.reduce((best, card) =>
            !best || (visibilityRatios.get(card) || 0) > (visibilityRatios.get(best) || 0) ? card : best, null);
          const bestRatio = bestCard ? visibilityRatios.get(bestCard) || 0 : 0;
          if (bestRatio >= 0.65) {
            const nextVideo = bestCard.querySelector("video");
            if (nextVideo) setActive(nextVideo);
          } else if (activeVideo) {
            const activeCard = activeVideo.closest("[data-personalized-video], .video-card");
            if ((visibilityRatios.get(activeCard) || 0) < 0.15) {
              activeVideo.pause();
              activeVideo = null;
            }
          }
        });
      },
      { root: feed, threshold: [0, 0.15, 0.65, 0.85] }
    );

    function enhanceCards() {
      feed.querySelectorAll(".video-card, [data-personalized-video]").forEach((card) => {
        if (card.dataset.galaxyEnhanced === "true") return;
        card.dataset.galaxyEnhanced = "true";

        const video = card.querySelector("video");
        if (video) {
          card.classList.add("video-loading");
          video.controls = false;
          video.removeAttribute("controls");
          video.muted = true; // stays silent until it becomes the active video
          video.playsInline = true;
          video.loop = !autoAdvanceOn();
          video.addEventListener("ended", onVideoEnded);
          video.addEventListener("loadstart", () => card.classList.add("video-loading"));
          video.addEventListener("error", () => onVideoError(video));
          ["progress", "canplaythrough"].forEach((type) =>
            video.addEventListener(type, () => { if (video === activeVideo) loadAhead(); }));
          video.addEventListener("playing", () => {
            card.classList.remove("video-loading");
            video.dataset.galaxyRetryCount = "0";
          });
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
              if (video !== activeVideo) setActive(video);
              else playVideo(video);
            } else {
              video.dataset.userPaused = "true";
              video.pause();
            }
          });
        }

        activeVisibilityObserver.observe(card);
      });
      if (activeVideo) updateLoadWindow(activeVideo.closest("[data-personalized-video], .video-card"));
    }

    enhanceCards();
    updateLoadWindow(activeVideo?.closest("[data-personalized-video], .video-card") || feedCards()[0]);

    activeMutationObserver = new MutationObserver(enhanceCards);
    activeMutationObserver.observe(feed, { childList: true, subtree: false });
  };

  // Retry a paused active clip after connectivity returns.
  window.addEventListener("online", () => {
    if (activeVideo && activeVideo.dataset.userPaused !== "true") {
      updateLoadWindow(activeVideo.closest("[data-personalized-video], .video-card"));
      playVideo(activeVideo);
    }
  });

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
