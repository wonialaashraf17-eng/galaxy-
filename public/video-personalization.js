/* Personalized Galaxy video feed: Following, Popular and Recent. */
(function () {
  let mode = "popular";
let feedRequest = 0;
let savedVideoIds = new Set();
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

      const response = await fetch(window.GalaxyMedia?.videoUrl?.(video.video_url) || video.video_url, {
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


  // Consistent line icons for the video screen (replaces mixed text glyphs/emoji).
  const ICON_PATHS = {
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    comment: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
    more: '<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>',
    download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4"/><path d="m15.4 6.5-6.8 4"/>'
  };
  const icon = (name) => `<svg class="galaxy-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name]}</svg>`;

  function cardMarkup(video) {
    return `<section class="video-card" data-personalized-video="${escape(video.id)}">
      <video src="${escape(video.video_url)}" playsinline muted loop preload="none" aria-label="Video by ${escape(video.display_name || video.username || "Galaxy creator")}"></video>
      <div class="video-top-label">GALAXY VIDEOS</div>
      <div class="video-creator-avatar" aria-label="${escape(video.display_name || video.username || "Creator")} profile picture">
        ${(() => {
          const avatar = video.avatar_url || video.profile_picture_url || video.profile_image_url || video.avatar || "";
          const initial = escape((video.display_name || video.username || "G").trim().charAt(0).toUpperCase());
          return avatar
            ? `<img src="${escape(avatar)}" alt="${escape(video.display_name || video.username || "Creator")} profile picture" loading="eager" decoding="async" referrerpolicy="no-referrer" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span aria-hidden="true" hidden>${initial}</span>`
            : `<span aria-hidden="true">${initial}</span>`;
        })()}
      </div>
      <div class="video-meta"><div class="video-creator-row"><strong>@${escape(video.username || "creator")}</strong>
        ${currentUser && String(video.user_id) !== String(currentUser.id) ? (video.is_following ? `<button type="button" class="video-follow-button following" data-unfollow="${escape(video.username)}">Following</button>` : `<button type="button" class="video-follow-button" data-follow="${escape(video.username)}">＋ Follow</button>`) : ""}
      </div><p>${escape(video.caption || "")}</p></div>
      <div class="video-controls">
        <button class="video-action ${video.liked_by_me ? "liked" : ""}" type="button" data-feed-like="${escape(video.id)}" aria-label="Like video" aria-pressed="${Boolean(video.liked_by_me)}"><span class="video-action-icon">${icon("heart")}</span><span class="video-action-count">${count(video.like_count)}</span></button>
        <button class="video-action" type="button" data-feed-comments="${escape(video.id)}" aria-label="View comments"><span class="video-action-icon">${icon("comment")}</span><span class="video-action-count">${count(video.comment_count)}</span></button>
        <button class="video-action galaxy-bookmark-btn" type="button" data-video-bookmark="${escape(video.id)}" aria-label="${savedVideoIds.has(String(video.id)) ? "Remove saved video" : "Save video"}" aria-pressed="${savedVideoIds.has(String(video.id))}"><span class="video-action-icon bookmark-icon">${icon("bookmark")}</span><span class="video-action-count">Save</span></button>
        <button class="video-action galaxy-share-action" type="button" data-feed-share aria-label="Share video"><span class="video-action-icon">${icon("share")}</span><span class="video-action-count">Share</span></button>
        <button class="video-action galaxy-more-action" type="button" data-feed-more aria-label="More options" aria-haspopup="menu" aria-expanded="false" aria-controls="galaxyVideoMenu"><span class="video-action-icon">${icon("more")}</span></button>
      </div></section>`;
  }

  function ensureDialogs() {
    if (document.getElementById("personalizedCommentsDialog")) return;
    document.body.insertAdjacentHTML("beforeend", `<dialog class="video-comments-dialog" id="personalizedCommentsDialog"><h2>Comments</h2><p class="video-dialog-hint">Join the conversation.</p><div class="video-comments-list" id="personalizedCommentsList" aria-live="polite"></div><form id="personalizedCommentForm"><label for="personalizedCommentInput">Add a comment</label><textarea id="personalizedCommentInput" maxlength="1000" required placeholder="Write something kind…"></textarea><p class="video-dialog-status" id="personalizedCommentStatus" role="status"></p><div class="video-dialog-actions"><button type="button" class="secondary" data-close-personalized>Close</button><button type="submit" class="primary-button">Post comment</button></div></form></dialog><dialog class="video-upload-dialog" id="personalizedUploadDialog"><form id="personalizedUploadForm"><h2>Share a video</h2><p class="video-dialog-hint">Upload up to 100 MB. Interrupted uploads can resume when you choose the same file again.</p><label>Choose a video<input id="personalizedUploadFile" type="file" accept="video/*" required></label><label for="personalizedCaption">Caption</label><textarea id="personalizedCaption" maxlength="500"></textarea><p class="video-dialog-status" id="personalizedUploadStatus" role="status"></p><div class="video-dialog-actions"><button type="button" class="secondary" data-close-personalized>Cancel</button><button type="submit" class="primary-button">Publish video</button></div></form></dialog>`);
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

  const VIDEO_UPLOAD_CHUNK_SIZE = 6 * 1024 * 1024;
  const VIDEO_UPLOAD_LIMIT = 100 * 1024 * 1024;
  const VIDEO_UPLOAD_RESUME_KEY = "galaxy-video-upload-resume-v1";

  function uploadFingerprint(file) {
    return [file.name, file.size, file.lastModified, file.type].join("|");
  }

  function readUploadResume(file) {
    try {
      const saved = JSON.parse(localStorage.getItem(VIDEO_UPLOAD_RESUME_KEY) || "null");
      return saved && saved.fingerprint === uploadFingerprint(file) ? saved : null;
    } catch { return null; }
  }

  function saveUploadResume(record) {
    try { localStorage.setItem(VIDEO_UPLOAD_RESUME_KEY, JSON.stringify(record)); } catch {}
  }

  function sendVideoChunk(url, uploadId, auth, file, start, end, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url);
      xhr.setRequestHeader("X-Unique-Upload-Id", uploadId);
      xhr.setRequestHeader("Content-Range", `bytes ${start}-${end}/${file.size}`);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(start + Math.min(event.loaded, end - start + 1));
      };
      xhr.onload = () => {
        let result = {};
        try { result = JSON.parse(xhr.responseText || "{}"); } catch {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(result);
        else reject(new Error(result.error?.message || result.error || `Upload failed (HTTP ${xhr.status}).`));
      };
      xhr.onerror = () => reject(new Error("Network interrupted. Your completed upload chunks are saved; try again to resume."));
      xhr.ontimeout = () => reject(new Error("Upload timed out. Try again to resume."));
      xhr.timeout = 120000;
      const data = new FormData();
      data.append("file", file.slice(start, end + 1), file.name);
      data.append("api_key", auth.apiKey);
      data.append("timestamp", String(auth.timestamp));
      data.append("folder", auth.folder);
      data.append("signature", auth.signature);
      xhr.send(data);
    });
  }

  async function uploadVideoResumably(file, status) {
    const signature = await apiRequest("/api/videos/upload-signature", { method: "POST" });
    const uploadUrl = signature.uploadUrl;
    let record = readUploadResume(file);
    if (!record) {
      record = { fingerprint: uploadFingerprint(file), uploadId: crypto.randomUUID(), nextOffset: 0, uploaded: null };
      saveUploadResume(record);
    }

    if (!record.uploaded) {
      while (record.nextOffset < file.size) {
        const start = record.nextOffset;
        const end = Math.min(start + VIDEO_UPLOAD_CHUNK_SIZE, file.size) - 1;
        let result;
        let lastError;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            result = await sendVideoChunk(uploadUrl, record.uploadId, signature, file, start, end, (sent) => {
              const percent = Math.min(99, Math.round((sent / file.size) * 100));
              status.textContent = `Uploading video… ${percent}% (chunk ${Math.floor(start / VIDEO_UPLOAD_CHUNK_SIZE) + 1})`;
            });
            break;
          } catch (error) {
            lastError = error;
            if (attempt < 3) {
              status.textContent = `Connection interrupted. Retrying chunk… (${attempt + 1}/3)`;
              await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
            }
          }
        }
        if (!result) throw lastError || new Error("Upload could not continue. Choose the same file to resume.");
        record.nextOffset = end + 1;
        if (result.done === true || record.nextOffset >= file.size) {
          if (!result.secure_url) throw new Error("Cloud storage did not confirm the completed video. Choose the same file to resume.");
          record.uploaded = { secure_url: result.secure_url, secureUrl: result.secure_url };
        }
        saveUploadResume(record);
      }
    }

    if (!record.uploaded?.secure_url) throw new Error("Upload is incomplete. Choose the same file to resume.");
    status.textContent = "Publishing video…";
    const published = await apiRequest("/api/videos/register", {
      method: "POST",
      body: JSON.stringify({
        video_url: record.uploaded.secure_url,
        caption: document.getElementById("personalizedCaption").value.trim()
      })
    });
    try { localStorage.removeItem(VIDEO_UPLOAD_RESUME_KEY); } catch {}
    return published;
  }

  async function submitUpload(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = document.getElementById("personalizedUploadFile").files[0];
    const status = document.getElementById("personalizedUploadStatus");
    if (!file || !file.type.startsWith("video/")) { status.textContent = "Choose a valid video file."; return; }
    if (file.size > VIDEO_UPLOAD_LIMIT) { status.textContent = "Video must be 100 MB or smaller."; return; }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      await uploadVideoResumably(file, status);
      status.textContent = "Video published successfully.";
      document.getElementById("personalizedUploadDialog").close();
      form.reset();
      await loadFeed(true);
    } catch (error) {
      status.textContent = `${error.message} Your progress is saved. Select the same video file and press Publish to continue.`;
    } finally { button.disabled = false; }
  }

  function updateFollowButtons(username, following) {
    const feed = document.getElementById("videoFeed");
    if (!feed) return;
    const target = String(username || "").toLowerCase();

    feed.querySelectorAll("[data-follow], [data-unfollow]").forEach((oldButton) => {
      const buttonUsername = String(oldButton.dataset.follow || oldButton.dataset.unfollow || "").toLowerCase();
      if (buttonUsername !== target) return;

      // Replace only the small action button. Keep every video element,
      // decoder, playback position and feed scroll position untouched.
      const button = document.createElement("button");
      button.type = "button";
      button.className = following ? "video-follow-button following" : "video-follow-button";
      button.textContent = following ? "Following" : "＋ Follow";
      if (following) button.dataset.unfollow = username;
      else button.dataset.follow = username;
      button.setAttribute("aria-pressed", String(following));
      button.addEventListener("click", () => toggleFollow(button, Boolean(button.dataset.follow)));
      oldButton.replaceWith(button);
    });
  }

  async function toggleFollow(button, follow) {
    if (!currentUser) return showAccountForm("login");
    const username = follow ? button.dataset.follow : button.dataset.unfollow;
    if (!username) return;
    button.disabled = true;
    try {
      await apiRequest(`/api/profiles/${encodeURIComponent(username)}/follow`, { method: follow ? "POST" : "DELETE" });
      updateFollowButtons(username, follow);
    } catch (error) { window.alert(error.message); }
    finally { button.disabled = false; }
  }
async function toggleVideoBookmark(button, videoId) {
  if (!currentUser) {
    showAccountForm("login");
    return;
  }

  const alreadySaved = savedVideoIds.has(String(videoId));

  button.disabled = true;

  try {
    await apiRequest(
      `/api/videos/${encodeURIComponent(videoId)}/bookmark`,
      {
        method: alreadySaved ? "DELETE" : "POST"
      }
    );

    if (alreadySaved) {
      savedVideoIds.delete(String(videoId));
    } else {
      savedVideoIds.add(String(videoId));
    }

    const saved = savedVideoIds.has(String(videoId));

    button.setAttribute("aria-pressed", String(saved));
    button.setAttribute(
      "aria-label",
      saved ? "Remove saved video" : "Save video"
    );

    const label = button.querySelector(".video-action-count");
    if (label) label.textContent = saved ? "Saved" : "Save";

  } catch (error) {
    console.error("Galaxy bookmark error:", error);
    alert(error.message);
  } finally {
    button.disabled = false;
  }
}
  

// ---------- Share, download and the ⋮ menu ----------
let menuCard = null;
let menuButton = null;

function closeVideoMenu() {
  const menu = document.getElementById("galaxyVideoMenu");
  if (menu) menu.hidden = true;
  menuButton?.setAttribute("aria-expanded", "false");
  menuButton = null;
}

function toggleVideoMenu(card, button) {
  const menu = document.getElementById("galaxyVideoMenu");
  if (!menu) return;
  if (!menu.hidden && menuButton === button) return closeVideoMenu();
  closeVideoMenu();
  menuCard = card;
  menuButton = button;
  // Open beside the ⋮ button, growing upwards from it.
  const rect = button.getBoundingClientRect();
  menu.style.right = `${Math.max(8, window.innerWidth - rect.left + 10)}px`;
  menu.style.bottom = `${Math.max(8, window.innerHeight - rect.bottom)}px`;
  menu.hidden = false;
  button.setAttribute("aria-expanded", "true");
  menu.querySelector("button")?.focus({ preventScroll: true });
}

document.addEventListener("click", (event) => {
  const menu = document.getElementById("galaxyVideoMenu");
  if (!menu || menu.hidden) return;
  if (menu.contains(event.target) || event.target.closest("[data-feed-more]")) return;
  closeVideoMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const menu = document.getElementById("galaxyVideoMenu");
  if (!menu || menu.hidden) return;
  const button = menuButton;
  closeVideoMenu();
  button?.focus();
});

function cardVideoUrl(card) {
  const src = card?.querySelector("video")?.currentSrc || card?.querySelector("video")?.src;
  return src ? new URL(src, location.href) : null;
}

async function shareCardVideo(card) {
  const url = cardVideoUrl(card);
  if (!url) return;
  const shareData = { title: "Watch this video on Galaxy", url: url.href };
  try {
    if (navigator.share) {
      await navigator.share(shareData);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(shareData.url);
      alert("Video link copied!");
    } else {
      window.prompt("Copy video link:", shareData.url);
    }
  } catch (error) {
    if (error.name !== "AbortError") console.error("Video sharing failed:", error);
  }
}

function saveLink(href, filename) {
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function downloadCardVideo(card) {
  const url = cardVideoUrl(card);
  if (!url) return;
  const filename = `galaxy-video-${card.dataset.personalizedVideo || "clip"}.mp4`;

  if (url.origin === location.origin || url.protocol === "blob:") return saveLink(url.href, filename);

  // Cloudinary can send the file as a download when asked with fl_attachment.
  if (/res\.cloudinary\.com$/i.test(url.hostname) && url.pathname.includes("/upload/")) {
    const name = filename.replace(/\.mp4$/, "").replace(/[^a-z0-9_-]/gi, "_");
    url.pathname = url.pathname.replace("/upload/", `/upload/fl_attachment:${name}/`);
    return saveLink(url.href, filename);
  }

  try {
    const response = await fetch(url.href, { mode: "cors", credentials: "omit" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blobUrl = URL.createObjectURL(await response.blob());
    saveLink(blobUrl, filename);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
  } catch (error) {
    console.warn("Video download failed:", error);
    alert("This video can't be downloaded right now. Please try again.");
  }
}

function bindCards(feed) {
  feed.querySelectorAll("[data-personalized-video]").forEach((card) => {
    card.querySelector("[data-video-bookmark]")
      ?.addEventListener("click", (event) => {
        toggleVideoBookmark(
          event.currentTarget,
          card.dataset.personalizedVideo
        );
      });

    const video = card.querySelector("video");
    if (!video) return;

    // The horizontal controller (videos.js) manages playback and sound.
    video.playsInline = true;
    video.loop = true;
    // videos.js decides which clips load (current, next and close neighbours).
    if (!video.preload) video.preload = "none";

    // Do not add another video click handler here.
    // The horizontal controller already handles play/pause.

    card.querySelector("[data-feed-share]")
      ?.addEventListener("click", () => shareCardVideo(card));

    card.querySelector("[data-feed-more]")
      ?.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleVideoMenu(card, event.currentTarget);
      });

    card.querySelector("[data-feed-like]")
      ?.addEventListener("click", async (event) => {
        if (!currentUser) return showAccountForm("login");

        const button = event.currentTarget;
        button.disabled = true;

        try {
          const result = await apiRequest(
            `/api/videos/${encodeURIComponent(card.dataset.personalizedVideo)}/like`,
            { method: "POST" }
          );

          button.classList.toggle("liked", result.liked);
          button.setAttribute("aria-pressed", String(Boolean(result.liked)));

          button.querySelector(".video-action-count").textContent =
            count(result.like_count);
        } catch (error) {
          window.alert(error.message);
        } finally {
          button.disabled = false;
        }
      });

    card.querySelector("[data-feed-comments]")
      ?.addEventListener("click", () => {
        openComments(card.dataset.personalizedVideo);
      });

    card.querySelector("[data-follow]")
      ?.addEventListener("click", (event) => {
        toggleFollow(event.currentTarget, true);
      });

    card.querySelector("[data-unfollow]")
      ?.addEventListener("click", (event) => {
        toggleFollow(event.currentTarget, false);
      });
  });
}
  
// Recently watched video IDs, so the server can shuffle fresh clips to the top.
function seenVideosQuery() {
  try {
    const ids = JSON.parse(localStorage.getItem("galaxy-seen-videos") || "[]");
    return Array.isArray(ids) && ids.length
      ? `&seen=${encodeURIComponent(ids.slice(0, 60).join(","))}`
      : "";
  } catch {
    return "";
  }
}

async function loadFeed(resetScroll = false) {
  const requestId = ++feedRequest;
  const feed = document.getElementById("videoFeed");
  if (!feed) return;

  const scrollPosition = resetScroll ? 0 : feed.scrollLeft;
  const scrollTopPosition = resetScroll ? 0 : feed.scrollTop;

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
        `/api/videos?mode=${encodeURIComponent(mode)}${seenVideosQuery()}`
      );

      videos = result.videos || [];
      signedIn = result.signed_in;

      // Save the list for offline use without holding up the feed.
      saveOfflineVideos(mode, videos).catch(() => {});

      // Cache up to 3 videos for offline use once the clip on screen
      // and the next one have buffered.
      // Skipped on data saver and slow connections.
      const connection = navigator.connection || {};
      if (!connection.saveData && !/(^|-)2g$|^3g$/.test(connection.effectiveType || "")) {
        setTimeout(async () => {
          for (const video of videos.slice(0, 3)) {
            // Never compete with the clips being watched.
            while (window.galaxyFeedCanDownload && !window.galaxyFeedCanDownload()) {
              await new Promise((resolve) => setTimeout(resolve, 3000));
            }
            if (requestId !== feedRequest) return;
            await cacheOfflineVideo(video);
          }
        }, 8000);
      }
    } else {
      videos = await getOfflineVideos(mode);

      // Following and Recent may not have been cached.
      if (!videos.length && mode !== "popular") {
        videos = await getOfflineVideos("popular");
      }
    }

    if (requestId !== feedRequest || !feed.isConnected) return;
savedVideoIds = new Set();

if (currentUser && navigator.onLine) {
  try {
    const result = await apiRequest("/api/videos/bookmarks");

    if (requestId !== feedRequest || !feed.isConnected) return;

    savedVideoIds = new Set(
      (result.bookmarks || []).map(
        (bookmark) => String(bookmark.video_id)
      )
    );
  } catch (error) {
    console.warn("Could not load saved videos:", error.message);
  }
}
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

    if (!resetScroll) { feed.scrollLeft = scrollPosition; feed.scrollTop = scrollTopPosition; }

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
  const seq = window.galaxyScreenSeq;
  if (navigator.onLine) {
    await restoreGalaxySession();
  }
  window.galaxyUpdateHomeNav?.();
  // The user opened another screen while we were checking the session.
  if (seq !== undefined && seq !== window.galaxyScreenSeq) return;

  showScreen("Videos", `
    <header class="galaxy-video-header">

  <nav
    class="galaxy-video-navigation"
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

  <div
  id="galaxyVideoMenu"
  class="galaxy-video-menu"
  role="menu"
  aria-label="Video options"
  hidden>

  ${currentUser
    ? '<button id="personalizedPost" type="button" role="menuitem">＋ Post video</button>'
    : '<button id="personalizedLoginTop" type="button" role="menuitem">Log in</button>'}

  <button
    type="button"
    id="galaxyVideoDownload"
    role="menuitem">
    ${icon("download")}<span>Download video</span>
  </button>

  <button
    type="button"
    id="galaxyWatchLater"
    role="menuitem">
    ${icon("bookmark")}<span>Watch Later</span>
  </button>

</div>


</header>


    <div class="video-feed"
         id="videoFeed"
         aria-label="Galaxy horizontal video feed">
    </div>
  `);

    document.body.classList.add("video-mode");

  // Open Galaxy Watch Later
  document.getElementById("galaxyWatchLater")
    ?.addEventListener("click", () => {
      window.location.href = "/watch-later.html";
    });

  ensureDialogs();
// GALAXY VIDEO MENU (opened from the ⋮ button on each video)
const moreMenu = document.getElementById("galaxyVideoMenu");
document.getElementById("galaxyVideoDownload")?.addEventListener("click", () => {
  const card = menuCard;
  closeVideoMenu();
  downloadCardVideo(card);
});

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
      closeVideoMenu();
      document.getElementById("personalizedUploadDialog").showModal();
    });

  document.getElementById("personalizedLoginTop")
    ?.addEventListener("click", () => {
      closeVideoMenu();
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
