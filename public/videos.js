const videoSessionReady = apiRequest("/api/auth/me")
  .then((result) => { currentUser = result.user; })
  .catch(() => { currentUser = null; });

function videoCount(value) {
  const count = Number(value) || 0;
  return count >= 1000 ? `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k` : String(count);
}

function videoCardMarkup(video) {
  const creator = video.display_name || video.username || "Galaxy creator";
  const caption = video.caption || "";
  return `
    <section class="video-card" data-video-card="${escapeHtml(video.id)}">
      <video src="${escapeHtml(video.video_url)}" playsinline muted loop preload="metadata" aria-label="Video by ${escapeHtml(creator)}"></video>
      <div class="video-top-label">GALAXY VIDEOS</div>
      <div class="video-meta"><strong>@${escapeHtml(video.username || "creator")}</strong><p>${escapeHtml(caption)}</p></div>
      <div class="video-controls">
        <button class="video-action ${video.liked_by_me ? "liked" : ""}" type="button" data-like-video="${escapeHtml(video.id)}" aria-label="${video.liked_by_me ? "Unlike" : "Like"} video">
          <span>${video.liked_by_me ? "♥" : "♡"}</span><span class="video-action-count" data-like-count>${videoCount(video.like_count)}</span>
        </button>
        <button class="video-action" type="button" data-comments-video="${escapeHtml(video.id)}" aria-label="View comments">
          <span>▤</span><span class="video-action-count" data-comment-count>${videoCount(video.comment_count)}</span>
        </button>
        <button class="video-action" type="button" data-mute-video aria-label="Unmute video"><span>♫</span></button>
      </div>
    </section>`;
}

function videoDialogMarkup() {
  return `
    <dialog class="video-upload-dialog" id="videoUploadDialog" aria-labelledby="uploadTitle">
      <form id="videoUploadForm">
        <h2 id="uploadTitle">Share a video</h2>
        <p class="video-dialog-hint">Upload a clip up to 100 MB and add a caption for your Galaxy.</p>
        <label class="video-picker"><span aria-hidden="true">＋</span> Choose a video
          <input id="videoUploadFile" name="video" type="file" accept="video/*" required>
        </label>
        <label for="videoCaption">Caption</label>
        <textarea id="videoCaption" name="caption" maxlength="500" placeholder="What is happening in this moment?"></textarea>
        <p class="video-dialog-status" id="uploadStatus" role="status"></p>
        <div class="video-dialog-actions">
          <button type="button" class="secondary" data-close-dialog>Cancel</button>
          <button type="submit" class="primary-button">Publish video</button>
        </div>
      </form>
    </dialog>
    <dialog class="video-comments-dialog" id="videoCommentsDialog" aria-labelledby="commentsTitle">
      <h2 id="commentsTitle">Comments</h2>
      <p class="video-dialog-hint" id="commentsHint">Join the conversation.</p>
      <div class="video-comments-list" id="videoCommentsList" aria-live="polite">Loading comments…</div>
      <form id="videoCommentForm">
        <label for="videoCommentInput">Add a comment</label>
        <textarea id="videoCommentInput" maxlength="1000" required placeholder="Write something kind…"></textarea>
        <p class="video-dialog-status" id="commentStatus" role="status"></p>
        <div class="video-dialog-actions">
          <button type="button" class="secondary" data-close-dialog>Close</button>
          <button type="submit" class="primary-button">Post comment</button>
        </div>
      </form>
    </dialog>`;
}

async function showVideoFeed() {
  await videoSessionReady;
  showScreen("Videos", `
    <div class="video-feed" id="videoFeed" aria-label="Full-screen vertical video feed">
      <div class="video-feed-toolbar">
        ${currentUser ? '<button type="button" class="primary-button" id="openVideoUpload">＋ Post</button>' : '<button type="button" class="secondary" id="videoSignIn">Log in</button>'}
      </div>
      <section class="video-card video-empty" id="videoLoadingState">
        <div class="video-top-label">GALAXY VIDEOS</div>
        <div class="video-empty-content"><div class="video-empty-icon" aria-hidden="true">✦</div><h2>Loading your Galaxy…</h2><p>Finding videos from your community.</p></div>
      </section>
    </div>
    ${videoDialogMarkup()}
  `);
  document.body.classList.add("video-mode");

  const feed = document.getElementById("videoFeed");
  const uploadDialog = document.getElementById("videoUploadDialog");
  const commentsDialog = document.getElementById("videoCommentsDialog");
  let activeCommentVideo = null;

  document.getElementById("videoSignIn")?.addEventListener("click", () => showAccountForm("login"));
  document.getElementById("openVideoUpload")?.addEventListener("click", () => uploadDialog.showModal());
  document.querySelectorAll("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog").close());
  });
  [uploadDialog, commentsDialog].forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  });

  function bindVideoCards() {
    feed.querySelectorAll("[data-video-card]").forEach((card) => {
      const video = card.querySelector("video");
      video.addEventListener("click", () => video.paused ? video.play().catch(() => {}) : video.pause());
      card.querySelector("[data-mute-video]").addEventListener("click", (event) => {
        video.muted = !video.muted;
        event.currentTarget.innerHTML = `<span>${video.muted ? "♫" : "♪"}</span>`;
        event.currentTarget.setAttribute("aria-label", video.muted ? "Unmute video" : "Mute video");
      });
      card.querySelector("[data-like-video]").addEventListener("click", async (event) => {
        if (!currentUser) return showAccountForm("login");
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const result = await apiRequest(`/api/videos/${encodeURIComponent(card.dataset.videoCard)}/like`, { method: "POST" });
          button.classList.toggle("liked", result.liked);
          button.setAttribute("aria-label", result.liked ? "Unlike video" : "Like video");
          button.querySelector("span").textContent = result.liked ? "♥" : "♡";
          button.querySelector("[data-like-count]").textContent = videoCount(result.like_count);
        } catch (error) {
          window.alert(error.message);
        } finally { button.disabled = false; }
      });
      card.querySelector("[data-comments-video]").addEventListener("click", () => openVideoComments(card));
    });
  }

  async function openVideoComments(card) {
    activeCommentVideo = card.dataset.videoCard;
    document.getElementById("videoCommentsList").textContent = "Loading comments…";
    document.getElementById("commentStatus").textContent = "";
    document.getElementById("videoCommentInput").value = "";
    const commentForm = document.getElementById("videoCommentForm");
    commentForm.hidden = !currentUser;
    document.getElementById("commentsHint").textContent = currentUser ? "Join the conversation." : "Log in to add a comment.";
    commentsDialog.showModal();
    try {
      const result = await apiRequest(`/api/videos/${encodeURIComponent(activeCommentVideo)}/comments`);
      if (!commentsDialog.open) return;
      const list = document.getElementById("videoCommentsList");
      if (!result.comments.length) {
        list.textContent = "No comments yet. Be the first to say something.";
      } else {
        list.innerHTML = result.comments.map((comment) => `<article class="video-comment"><strong>${escapeHtml(comment.display_name || comment.username)}</strong><time>${escapeHtml(new Date(comment.created_at).toLocaleDateString())}</time><p>${escapeHtml(comment.content)}</p></article>`).join("");
      }
    } catch (error) {
      document.getElementById("videoCommentsList").textContent = error.message;
    }
  }

  document.getElementById("videoCommentForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = document.getElementById("videoCommentInput");
    const content = input.value.trim();
    if (!content || !activeCommentVideo) return;
    const button = event.currentTarget.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const result = await apiRequest(`/api/videos/${encodeURIComponent(activeCommentVideo)}/comments`, {
        method: "POST", body: JSON.stringify({ content })
      });
      const list = document.getElementById("videoCommentsList");
      if (list.textContent.startsWith("No comments yet")) list.textContent = "";
      const item = document.createElement("article");
      item.className = "video-comment";
      item.innerHTML = `<strong>${escapeHtml(result.comment.display_name || result.comment.username)}</strong><time>Just now</time><p>${escapeHtml(result.comment.content)}</p>`;
      list.append(item);
      list.scrollTop = list.scrollHeight;
      input.value = "";
      const count = feed.querySelector(`[data-video-card="${CSS.escape(activeCommentVideo)}"] [data-comment-count]`);
      if (count) count.textContent = videoCount(Number(count.textContent) + 1);
    } catch (error) {
      document.getElementById("commentStatus").textContent = error.message;
    } finally { button.disabled = false; }
  });

  document.getElementById("videoUploadForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const file = document.getElementById("videoUploadFile").files[0];
    const status = document.getElementById("uploadStatus");
    if (!file || !file.type.startsWith("video/")) {
      status.textContent = "Choose a valid video file.";
      return;
    }
    const button = form.querySelector('[type="submit"]');
    const data = new FormData();
    data.append("video", file);
    data.append("caption", document.getElementById("videoCaption").value.trim());
    button.disabled = true;
    status.textContent = "Uploading… keep this screen open.";
    try {
      const response = await fetch("/api/videos", { method: "POST", credentials: "same-origin", body: data });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not upload video.");
      uploadDialog.close();
      form.reset();
      const empty = feed.querySelector(".video-empty");
      if (empty) empty.remove();
      feed.insertAdjacentHTML("beforeend", videoCardMarkup(result.video));
      bindVideoCards();
      const newCard = feed.querySelector(`[data-video-card="${CSS.escape(result.video.id)}"]`);
      newCard.scrollIntoView({ behavior: "smooth", block: "start" });
      newCard.querySelector("video").play().catch(() => {});
    } catch (error) {
      status.textContent = error.message;
    } finally { button.disabled = false; }
  });

  try {
    const result = await apiRequest("/api/videos");
    const loading = document.getElementById("videoLoadingState");
    if (loading) loading.remove();
    if (!Array.isArray(result.videos) || result.videos.length === 0) {
      feed.insertAdjacentHTML("beforeend", `
        <section class="video-card video-empty">
          <div class="video-top-label">GALAXY VIDEOS</div>
          <div class="video-empty-content"><div class="video-empty-icon" aria-hidden="true">▶</div><h2>Your feed, your universe.</h2>
            <p>${currentUser ? "Share the first clip and start the conversation." : "Log in to share a video, like a clip, and join the conversation."}</p>
            ${currentUser ? '<button class="primary-button" type="button" id="emptyUploadButton">＋ Share a video</button>' : '<button class="primary-button" type="button" id="emptyLoginButton">Log in to Galaxy</button>'}
          </div>
        </section>`);
      document.getElementById("emptyUploadButton")?.addEventListener("click", () => uploadDialog.showModal());
      document.getElementById("emptyLoginButton")?.addEventListener("click", () => showAccountForm("login"));
      return;
    }
    feed.insertAdjacentHTML("beforeend", result.videos.map(videoCardMarkup).join(""));
    bindVideoCards();
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const video = entry.target;
        if (entry.isIntersecting) video.play().catch(() => {});
        else video.pause();
      });
    }, { root: feed, threshold: 0.65 });
    feed.querySelectorAll(".video-card video").forEach((video) => observer.observe(video));
  } catch (error) {
    const loading = document.getElementById("videoLoadingState");
    if (loading) loading.querySelector(".video-empty-content").innerHTML = `<h2>Could not load videos</h2><p>${escapeHtml(error.message)}</p><button class="secondary" type="button" id="retryVideos">Try again</button>`;
    document.getElementById("retryVideos")?.addEventListener("click", showVideoFeed);
  }
}

window.showVideoFeed = showVideoFeed;
