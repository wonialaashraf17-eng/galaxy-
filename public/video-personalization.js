/* Personalized Galaxy video feed: Following and Popular tabs. */
(function () {
  let mode = "popular";
  let feedInFlight = false;

  function escape(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function count(value) {
    const number = Number(value) || 0;
    if (number >= 1000000) return `${(number / 1000000).toFixed(number >= 10000000 ? 0 : 1)}m`;
    if (number >= 1000) return `${(number / 1000).toFixed(number >= 10000 ? 0 : 1)}k`;
    return String(number);
  }

  function cardMarkup(video) {
    return `
      <section class="video-card" data-personalized-video="${escape(video.id)}">
        <video src="${escape(video.video_url)}" playsinline muted loop preload="metadata" aria-label="Video by ${escape(video.display_name || video.username || "Galaxy creator")}"></video>
        <div class="video-top-label">GALAXY VIDEOS</div>
        <div class="video-meta">
          <div class="video-creator-row">
            <strong>@${escape(video.username || "creator")}</strong>
            ${video.is_following
              ? `<button type="button" class="video-follow-button following" data-unfollow="${escape(video.username)}">Following</button>`
              : `<button type="button" class="video-follow-button" data-follow="${escape(video.username)}">Follow</button>`}
          </div>
          ${video.caption ? `<p>${escape(video.caption)}</p>` : ""}
        </div>
        <div class="video-controls">
          <button class="video-action ${video.liked_by_me ? "liked" : ""}" type="button" data-feed-like="${escape(video.id)}" aria-label="${video.liked_by_me ? "Unlike" : "Like"} video">
            <span>${video.liked_by_me ? "♥" : "♡"}</span><span class="video-action-count">${count(video.like_count)}</span>
          </button>
          <button class="video-action" type="button" data-feed-comments="${escape(video.id)}" aria-label="View comments">
            <span>▤</span><span class="video-action-count">${count(video.comment_count)}</span>
          </button>
          <button class="video-action" type="button" data-feed-mute aria-label="Unmute video"><span>♫</span></button>
        </div>
      </section>`;
  }

  function bindCards(feed) {
    feed.querySelectorAll("[data-personalized-video]").forEach((card) => {
      const video = card.querySelector("video");
      video.addEventListener("click", () => video.paused ? video.play().catch(() => {}) : video.pause());

      card.querySelector("[data-feed-mute]")?.addEventListener("click", (event) => {
        video.muted = !video.muted;
        event.currentTarget.querySelector("span").textContent = video.muted ? "♫" : "♪";
        event.currentTarget.setAttribute("aria-label", video.muted ? "Unmute video" : "Mute video");
      });

      card.querySelector("[data-feed-like]")?.addEventListener("click", async (event) => {
        if (!currentUser) return showAccountForm("login");
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const result = await apiRequest(`/api/videos/${encodeURIComponent(card.dataset.personalizedVideo)}/like`, { method: "POST" });
          button.classList.toggle("liked", result.liked);
          button.querySelector("span").textContent = result.liked ? "♥" : "♡";
          button.querySelector(".video-action-count").textContent = count(result.like_count);
        } catch (error) {
          window.alert(error.message);
        } finally {
          button.disabled = false;
        }
      });

      card.querySelector("[data-feed-comments]")?.addEventListener("click", () => {
        const commentsButton = card.querySelector("[data-comments-video]");
        if (commentsButton) commentsButton.click();
        else if (typeof showVideoFeed === "function") {
          showVideoFeed().finally?.(() => document.querySelector(`[data-video-card="${CSS.escape(card.dataset.personalizedVideo)}"] [data-comments-video]`)?.click());
        }
      });

      card.querySelector("[data-follow]")?.addEventListener("click", (event) => toggleFollow(event.currentTarget, true));
      card.querySelector("[data-unfollow]")?.addEventListener("click", (event) => toggleFollow(event.currentTarget, false));
    });

    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          const video = entry.target.querySelector("video");
          if (!video) return;
          if (entry.isIntersecting) video.play().catch(() => {});
          else video.pause();
        });
      }, { root: feed, threshold: 0.65 });
      feed.querySelectorAll("[data-personalized-video]").forEach((card) => observer.observe(card));
    }
  }

  async function toggleFollow(button, shouldFollow) {
    if (!currentUser) return showAccountForm("login");
    const username = shouldFollow ? button.dataset.follow : button.dataset.unfollow;
    button.disabled = true;
    try {
      await apiRequest(`/api/profiles/${encodeURIComponent(username)}/follow`, {
        method: shouldFollow ? "POST" : "DELETE"
      });
      document.querySelectorAll(`[data-follow="${CSS.escape(username)}"],[data-unfollow="${CSS.escape(username)}"]`).forEach((item) => {
        item.dataset.follow = shouldFollow ? "" : undefined;
        item.dataset.unfollow = shouldFollow ? username : undefined;
        item.classList.toggle("following", shouldFollow);
        item.textContent = shouldFollow ? "Following" : "Follow";
      });
    } catch (error) {
      window.alert(error.message);
    } finally {
      button.disabled = false;
    }
  }

  async function loadFeed() {
    if (feedInFlight) return;
    const feed = document.getElementById("videoFeed");
    if (!feed) return;
    feedInFlight = true;

    feed.querySelectorAll(".video-card:not(.video-empty)").forEach((card) => card.remove());
    const loading = document.createElement("section");
    loading.className = "video-card video-empty";
    loading.id = "personalizedVideoLoading";
    loading.innerHTML = '<div class="video-empty-content"><div class="video-empty-icon">✦</div><h2>Loading your Galaxy…</h2><p>Personalizing this feed.</p></div>';
    feed.append(loading);

    try {
      const result = await apiRequest(`/api/video-feed?mode=${encodeURIComponent(mode)}`);
      loading.remove();

      if (!result.videos?.length) {
        feed.insertAdjacentHTML("beforeend", `
          <section class="video-card video-empty">
            <div class="video-empty-content">
              <div class="video-empty-icon">${mode === "following" ? "◎" : "✦"}</div>
              <h2>${mode === "following" ? "Follow creators to build this feed" : "No popular videos yet"}</h2>
              <p>${mode === "following" && !result.signed_in ? "Log in and follow Galaxy creators." : "Try switching tabs or share a video to get started."}</p>
              ${mode === "following" && !result.signed_in ? '<button type="button" class="primary-button" id="personalizedLogin">Log in</button>' : ""}
            </div>
          </section>`);
        document.getElementById("personalizedLogin")?.addEventListener("click", () => showAccountForm("login"));
        return;
      }

      feed.insertAdjacentHTML("beforeend", result.videos.map(cardMarkup).join(""));
      bindCards(feed);
    } catch (error) {
      loading.innerHTML = `<div class="video-empty-content"><h2>Could not load this feed</h2><p>${escape(error.message)}</p><button type="button" class="secondary" id="retryPersonalizedFeed">Try again</button></div>`;
      document.getElementById("retryPersonalizedFeed")?.addEventListener("click", loadFeed);
    } finally {
      feedInFlight = false;
    }
  }

  async function showPersonalizedVideoFeed() {
    await videoSessionReady;
    showScreen("Videos", `
      <div class="video-feed" id="videoFeed" aria-label="Personalized vertical video feed">
        <div class="video-feed-tabs" role="tablist" aria-label="Video feed">
          <button type="button" role="tab" data-personalized-mode="following" aria-selected="${mode === "following" ? "true" : "false"}">Following</button>
          <button type="button" role="tab" data-personalized-mode="popular" aria-selected="${mode === "popular" ? "true" : "false"}">Popular</button>
        </div>
        ${currentUser ? '<div class="video-feed-toolbar"><button type="button" class="primary-button" id="openPersonalizedUpload">＋ Post</button></div>' : '<div class="video-feed-toolbar"><button type="button" class="secondary" id="personalizedSignIn">Log in</button></div>'}
      </div>`);
    document.body.classList.add("video-mode");

    document.querySelectorAll("[data-personalized-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        mode = button.dataset.personalizedMode;
        document.querySelectorAll("[data-personalized-mode]").forEach((tab) => tab.setAttribute("aria-selected", String(tab === button)));
        loadFeed();
      });
    });

    document.getElementById("personalizedSignIn")?.addEventListener("click", () => showAccountForm("login"));
    document.getElementById("openPersonalizedUpload")?.addEventListener("click", () => {
      showVideoFeed().finally?.(() => document.getElementById("openVideoUpload")?.click());
    });

    await loadFeed();
  }

  window.showVideoFeed = showPersonalizedVideoFeed;
})();
