/* Personalized Galaxy video feed: Following, Popular and Recent. */
(function () {
  let mode = "popular";
  let feedRequest = 0;
let playbackObserver = null;
  let activeCommentVideo = null;

  // =====================================
  // GALAXY OFFLINE VIDEO DOWNLOADER
  // =====================================

  async function cacheOfflineVideo(video) {
    try {
      if (!video || !video.id || !video.video_url) return;

      // Keep only a small number of downloaded videos.
      const cached = await getOfflineVideoFile(String(video.id));
      if (cached) return;

      const response = await fetch(video.video_url, {
        mode: "cors",
        credentials: "omit"
      });

      // Only save complete video files.
      if (!response.ok || response.status !== 200) return;

      const contentLength = Number(
        response.headers.get("content-length") || 0
      );

      // Skip files larger than 20 MB.
      if (contentLength > 20 * 1024 * 1024) return;

      const blob = await response.blob();

      if (!blob.size || blob.size > 20 * 1024 * 1024) return;

      await saveOfflineVideoFile(
        String(video.id),
        video.video_url,
        blob
      );

      console.log("Galaxy saved an offline video:", video.id);
    } catch (error) {
      console.log("Galaxy video caching skipped:", error.message);
    }
  }

  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const count = (value) => {
    const number = Number(value) || 0;
    return number >= 1000000 ? `${(number / 1000000).toFixed(number >= 10000000 ? 0 : 1)}m` : number >= 1000 ? `${(number / 1000).toFixed(number >= 10000 ? 0 : 1)}k` : String(number);
  };
  const formatDate = (value) => new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

  function cardMarkup(video) {
    return `<section class="video-card" data-personalized-video="${escape(video.id)}">
      <video src="${escape(video.video_url)}" playsinline muted loop preload="metadata" aria-label="Video by ${escape(video.display_name || video.username || "Galaxy creator")}"></video>
      <div class="video-top-label">GALAXY VIDEOS</div>
      <div class="video-meta"><div class="video-creator-row"><strong>@${escape(video.username || "creator")}</strong>
        ${currentUser && String(video.user_id) !== String(currentUser.id) ? (video.is_following ? `<button type="button" class="video-follow-button following" data-unfollow="${escape(video.username)}">Following</button>` : `<button type="button" class="video-follow-button" data-follow="${escape(video.username)}">＋ Follow</button>`) : ""}
      </div><p>${escape(video.caption || "")}</p></div>
      <div class="video-controls">
        <button class="video-action ${video.liked_by_me ? "liked" : ""}" type="button" data-feed-like="${escape(video.id)}" aria-label="Like video"><span>${video.liked_by_me ? "♥" : "♡"}</span><span class="video-action-count">${count(video.like_count)}</span></button>
        <button class="video-action" type="button" data-feed-comments="${escape(video.id)}" aria-label="View comments"><span>▤</span><span class="video-action-count">${count(video.comment_count)}</span></button>
        <button class="video-action" type="button" data-feed-mute aria-label="Unmute video"><span>♫</span></button>
      </div></section>`;
  }

  function ensureDialogs() {
    if (document.getElementById("personalizedCommentsDialog")) return;
    document.body.insertAdjacentHTML("beforeend", `<dialog class="video-comments-dialog" id="personalizedCommentsDialog"><h2>Comments</h2><p class="video-dialog-hint">Join the conversation.</p><div class="video-comments-list" id="personalizedCommentsList" aria-live="polite"></div><form id="personalizedCommentForm"><label for="personalizedCommentInput">Add a comment</label><textarea id="personalizedCommentInput" maxlength="1000" required placeholder="Write something kind…"></textarea><p class="video-dialog-status" id="personalizedCommentStatus" role="status"></p><div class="video-dialog-actions"><button type="button" class="secondary" data-close-personalized>Close</button><button type="submit" class="primary-button">Post comment</button></div></form></dialog><dialog class="video-upload-dialog" id="personalizedUploadDialog"><form id="personalizedUploadForm"><h2>Share a video</h2><p class="video-dialog-hint">Upload a clip up to 100 MB and add a caption.</p><label>Choose a video<input id="personalizedUploadFile" type="file" accept="video/*" required></label><label for="personalizedCaption">Caption</label><textarea id="personalizedCaption" maxlength="500"></textarea><p class="video-dialog-status" id="personalizedUploadStatus" role="status"></p><div class="video-dialog-actions"><button type="button" class="secondary" data-close-personalized>Cancel</button><button type="submit" class="primary-button">Publish video</button></div></form></dialog>`);
    document.querySelectorAll("[data-close-personalized]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
    document.getElementById("personalizedCommentForm").addEventListener("submit", submitComment);
    document.getElementById("personalizedUploadForm").addEventListener("submit", submitUpload);
  }

  async function openComments(videoId) {
    if (!currentUser) return showAccountForm("login");
    ensureDialogs();
    activeCommentVideo = videoId;
    const dialog = document.getElementById("personalizedCommentsDialog");
    const list = document.getElementById("personalizedCommentsList");
    list.textContent = "Loading comments…";
    document.getElementById("personalizedCommentStatus").textContent = "";
    dialog.showModal();
    try {
      const result = await apiRequest(`/api/videos/${encodeURIComponent(videoId)}/comments`);
      if (!dialog.open) return;
      list.innerHTML = result.comments.length ? result.comments.map((comment) => `<article class="video-comment"><strong>${escape(comment.display_name || comment.username)}</strong><time>${escape(formatDate(comment.created_at))}</time><p>${escape(comment.content)}</p></article>`).join("") : "No comments yet. Be the first to say something.";
    } catch (error) { list.textContent = error.message; }
  }

  async function submitComment(event) {
    event.preventDefault();
    const input = document.getElementById("personalizedCommentInput");
    const content = input.value.trim();
    if (!content || !activeCommentVideo) return;
    const button = event.currentTarget.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const result = await apiRequest(`/api/videos/${encodeURIComponent(activeCommentVideo)}/comments`, { method: "POST", body: JSON.stringify({ content }) });
      const list = document.getElementById("personalizedCommentsList");
      if (list.textContent.startsWith("No comments")) list.textContent = "";
      const item = document.createElement("article");
      item.className = "video-comment";
      item.innerHTML = `<strong>${escape(result.comment.display_name || result.comment.username)}</strong><time>${escape(formatDate(result.comment.created_at))}</time><p>${escape(result.comment.content)}</p>`;
      list.append(item); list.scrollTop = list.scrollHeight; input.value = "";
    } catch (error) { document.getElementById("personalizedCommentStatus").textContent = error.message; }
    finally { button.disabled = false; }
  }

  async function submitUpload(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = document.getElementById("personalizedUploadFile").files[0];
    const status = document.getElementById("personalizedUploadStatus");
    if (!file || !file.type.startsWith("video/")) { status.textContent = "Choose a valid video file."; return; }
    const button = form.querySelector('[type="submit"]');
    const data = new FormData(); data.append("video", file); data.append("caption", document.getElementById("personalizedCaption").value.trim());
    button.disabled = true; status.textContent = "Uploading…";
    try {
      const response = await fetch("/api/videos", { method: "POST", credentials: "same-origin", body: data });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not upload video.");
      document.getElementById("personalizedUploadDialog").close(); form.reset(); await loadFeed(true);
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  }

  async function toggleFollow(button, follow) {
    if (!currentUser) return showAccountForm("login");
    const username = follow ? button.dataset.follow : button.dataset.unfollow;
    button.disabled = true;
    try {
      await apiRequest(`/api/profiles/${encodeURIComponent(username)}/follow`, { method: follow ? "POST" : "DELETE" });
      mode === "following" ? await loadFeed(true) : await loadFeed(true);
    } catch (error) { window.alert(error.message); }
    finally { button.disabled = false; }
  }

  
function bindCards(feed) {
  // Remove the previous observer before creating another.
  if (playbackObserver) {
    playbackObserver.disconnect();
    playbackObserver = null;
  }

  feed.querySelectorAll("[data-personalized-video]").forEach((card) => {
    const video = card.querySelector("video");
    if (!video) return;

    video.preload = "none";

    video.addEventListener("click", () => {
      if (video.paused) {
        video.play().catch(() => {});
      } else {
        video.pause();
      }
    });

    card.querySelector("[data-feed-mute]")?.addEventListener("click", (event) => {
      video.muted = !video.muted;
      event.currentTarget.querySelector("span").textContent =
        video.muted ? "♫" : "♪";
    });

    card.querySelector("[data-feed-like]")?.addEventListener("click", async (event) => {
      if (!currentUser) return showAccountForm("login");

      const button = event.currentTarget;
      button.disabled = true;

      try {
        const result = await apiRequest(
          `/api/videos/${encodeURIComponent(card.dataset.personalizedVideo)}/like`,
          { method: "POST" }
        );

        button.classList.toggle("liked", result.liked);
        button.querySelector("span").textContent = result.liked ? "♥" : "♡";
        button.querySelector(".video-action-count").textContent =
          count(result.like_count);
      } catch (error) {
        window.alert(error.message);
      } finally {
        button.disabled = false;
      }
    });

    card.querySelector("[data-feed-comments]")?.addEventListener(
      "click",
      () => openComments(card.dataset.personalizedVideo)
    );

    card.querySelector("[data-follow]")?.addEventListener(
      "click",
      (event) => toggleFollow(event.currentTarget, true)
    );

    card.querySelector("[data-unfollow]")?.addEventListener(
      "click",
      (event) => toggleFollow(event.currentTarget, false)
    );
  });

  if (!("IntersectionObserver" in window)) return;

  playbackObserver = new IntersectionObserver((entries) => {
    const visible = entries
      .filter((entry) => entry.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio);

    const activeEntry = visible.find(
      (entry) => entry.intersectionRatio >= 0.75
    );

    const activeVideo = activeEntry
      ? activeEntry.target.querySelector("video")
      : null;

    feed.querySelectorAll("video").forEach((video) => {
      if (video !== activeVideo) {
        video.pause();
      }
    });

    if (activeVideo && activeVideo.paused) {
      activeVideo.play().catch(() => {});
    }
  }, {
    root: feed,
    threshold: [0, 0.5, 0.75, 1]
  });

  feed.querySelectorAll("[data-personalized-video]").forEach((card) => {
    playbackObserver.observe(card);
  });
}

  
async function loadFeed(resetScroll = false) {
  const requestId = ++feedRequest;
  const feed = document.getElementById("videoFeed");
  if (!feed) return;

  const scrollPosition = resetScroll ? 0 : feed.scrollLeft;

  feed.querySelectorAll(".video-card").forEach((card) => card.remove());

  const loading = document.createElement("section");
  loading.className = "video-card video-empty";
  loading.innerHTML = `
    <div class="video-empty-content">
      <div class="video-empty-icon">✦</div>
      <h2>Loading your Galaxy…</h2>
      <p>Finding videos for this feed.</p>
    </div>`;
  feed.append(loading);

  try {
    let videos = [];
    let signedIn = Boolean(currentUser);

    if (navigator.onLine) {
      const result = await apiRequest(
        `/api/videos?mode=${encodeURIComponent(mode)}`
      );

      videos = result.videos || [];
      signedIn = result.signed_in;

      await saveOfflineVideos(mode, videos);

      // Cache up to 3 videos in the background.
      (async () => {
        for (const video of videos.slice(0, 3)) {
          await cacheOfflineVideo(video);
        }
      })();
    } else {
      videos = await getOfflineVideos(mode);

      // Following and Recent may not have been cached.
      if (!videos.length && mode !== "popular") {
        videos = await getOfflineVideos("popular");
      }
    }

    if (requestId !== feedRequest || !feed.isConnected) return;

    loading.remove();

    if (!videos.length) {
      feed.insertAdjacentHTML("beforeend", `
        <section class="video-card video-empty">
          <div class="video-empty-content">
            <div class="video-empty-icon">✦</div>
            <h2>No saved videos yet</h2>
            <p>Connect to the internet and browse videos first. Galaxy can then save some for offline viewing.</p>
          </div>
        </section>`);
      return;
    }

    feed.insertAdjacentHTML(
      "beforeend",
      videos.map(cardMarkup).join("")
    );

    bindCards(feed);

    // Restore saved video files when offline.
    if (!navigator.onLine) {
      const cards = feed.querySelectorAll(
        "[data-personalized-video]"
      );

      for (const card of cards) {
        const video = card.querySelector("video");
        const videoId = card.dataset.personalizedVideo;

        if (!video || !videoId) continue;

        const saved = await getOfflineVideoFile(String(videoId));

        if (saved?.blob) {
          video.src = URL.createObjectURL(saved.blob);
          video.load();
        } else {
          video.poster = "";
        }
      }
    }

    if (!resetScroll) feed.scrollLeft = scrollPosition;

  } catch (error) {
    if (requestId !== feedRequest) return;

    loading.innerHTML = `
      <div class="video-empty-content">
        <h2>Could not load videos</h2>
        <p>${escape(error.message)}</p>
        <button class="secondary" type="button"
          id="retryPersonalizedFeed">Try again</button>
      </div>`;

    document.getElementById("retryPersonalizedFeed")
      ?.addEventListener("click", () => loadFeed(true));
  }
}


  
async function showPersonalizedVideoFeed() {
  if (navigator.onLine) {
    await restoreGalaxySession();
  }

  showScreen("Videos", `
    <header class="galaxy-video-header">
      <div class="galaxy-video-brand">GALAXY</div>

      <nav class="galaxy-video-navigation"
           role="tablist"
           aria-label="Video feeds">

        <button type="button" role="tab"
          data-feed-mode="popular"
          aria-selected="${mode === "popular"}">
          Popular
        </button>

        <button type="button" role="tab"
          data-feed-mode="following"
          aria-selected="${mode === "following"}">
          Following
        </button>

        <button type="button" role="tab"
          data-feed-mode="recent"
          aria-selected="${mode === "recent"}">
          Recent
        </button>
      </nav>

      <div class="galaxy-video-post">
        ${currentUser
          ? '<button type="button" id="personalizedPost">＋ Post</button>'

document.getElementById("galaxyEnableSound")
  ?.addEventListener("click", async (event) => {
    const button = event.currentTarget;

    const feed = document.getElementById("videoFeed");
    if (!feed) return;

    const videos = [...feed.querySelectorAll("video")];

    const activeVideo = videos.find((video) => {
      const rect = video.getBoundingClientRect();

      return rect.width > 0 &&
        rect.height > 0 &&
        rect.left < window.innerWidth &&
        rect.right > 0;
    });

    if (!activeVideo) return;

    activeVideo.muted = false;
    activeVideo.volume = 1;

    try {
      await activeVideo.play();
      button.textContent = "♫ Sound enabled";
    } catch (error) {
      button.textContent = "Tap video for sound";
    }
  });

          : '<button type="button" id="personalizedLoginTop">Log in</button>'}
      </div>
<button type="button"
  id="galaxyEnableSound"
  class="galaxy-enable-sound">
  ♫ Sound
</button>
    </header>

    <div class="video-feed"
         id="videoFeed"
         aria-label="Galaxy horizontal video feed">
    </div>
  `);

  document.body.classList.add("video-mode");

  ensureDialogs();

  document.querySelectorAll("[data-feed-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      mode = button.dataset.feedMode;

      document.querySelectorAll("[data-feed-mode]").forEach((tab) => {
        tab.setAttribute(
          "aria-selected",
          String(tab === button)
        );
      });

      loadFeed(true);
    });
  });

  document.getElementById("personalizedPost")
    ?.addEventListener("click", () => {
      document.getElementById("personalizedUploadDialog").showModal();
    });

  document.getElementById("personalizedLoginTop")
    ?.addEventListener("click", () => {
      showAccountForm("login");
    });

  await loadFeed(true);
}

  // The home-page button has a legacy handler registered before this script loads.
  // Capture the click so the old demo feed cannot race with the personalized feed.
  document.addEventListener("click", (event) => {
    const button = event.target.closest("#exploreBtn, #profileVideosBtn");
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.showVideoFeed();
  }, true);
  window.showVideoFeed = showPersonalizedVideoFeed;
window.galaxyPersonalizedFeedReady = true;
console.log("Galaxy personalized video feed registered.");
})();
