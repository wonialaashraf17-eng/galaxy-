/* Galaxy AI Image Studio — generated images are published through the existing upload APIs. */
(() => {
  "use strict";
  if (window.GalaxyAIImageStudio) return;

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  let generated = null;
  let busy = false;

  function mount() {
    if (document.getElementById("galaxyAIImageStudio")) return;
    const nav = document.querySelector(".galaxy-home-nav");
    if (!nav) return;
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.id = "galaxyAIImageStudioOpen";
    trigger.className = "galaxy-home-pill galaxy-ai-image-trigger";
    trigger.textContent = "✦ AI Image Studio";
    trigger.addEventListener("click", open);
    const account = document.getElementById("accountBtn");
    nav.insertBefore(trigger, account || null);

    const dialog = document.createElement("dialog");
    dialog.id = "galaxyAIImageStudio";
    dialog.className = "galaxy-ai-image-dialog";
    dialog.innerHTML = `
      <form method="dialog" class="galaxy-ai-image-head"><div><small>CREATE WITH GALAXY STUDIO</small><h2>AI Image Studio</h2></div><button class="galaxy-ai-image-close" aria-label="Close">×</button></form>
      <div class="galaxy-ai-image-body">
        <label class="galaxy-ai-image-label" for="galaxyAIImagePurpose">Create for</label>
        <select id="galaxyAIImagePurpose"><option value="story">Story image · 9:16</option><option value="profile">Profile picture · 1:1</option></select>
        <label class="galaxy-ai-image-label" for="galaxyAIImagePrompt">Describe your image</label>
        <textarea id="galaxyAIImagePrompt" maxlength="1200" rows="4" placeholder="Example: A cinematic portrait of a young creator in a futuristic city at sunset, vibrant purple and blue lighting…"></textarea>
        <button type="button" id="galaxyAIImageGenerate" class="galaxy-ai-image-generate">✦ Generate image</button>
        <p id="galaxyAIImageStatus" role="status" aria-live="polite"></p>
        <div id="galaxyAIImagePreview" class="galaxy-ai-image-preview" hidden><img alt="Your generated image preview"><div class="galaxy-ai-image-actions"><button type="button" id="galaxyAIImageRegenerate">Regenerate</button><button type="button" id="galaxyAIImageUse" class="galaxy-ai-image-use">Use this image</button></div></div>
        <small class="galaxy-ai-image-footnote">Image creation runs separately from Galaxy AI chat, using fal.ai. Limit: 20 successful images per day per account.</small>
      </div>`;
    document.body.appendChild(dialog);
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
    dialog.querySelector("#galaxyAIImageGenerate").addEventListener("click", generate);
    dialog.querySelector("#galaxyAIImageRegenerate").addEventListener("click", generate);
    dialog.querySelector("#galaxyAIImageUse").addEventListener("click", useImage);
  }

  function getCurrentUser() {
    // app.js declares currentUser as a shared top-level lexical binding,
    // not as window.galaxyCurrentUser.
    return typeof currentUser !== "undefined" ? currentUser : null;
  }

  async function open() {
    // Galaxy restores its cookie-backed session asynchronously on DOMContentLoaded.
    // Wait for that check so an early tap cannot mistake a signed-in user for a guest.
    const sessionReady = window.galaxySessionReady;
    if (sessionReady && typeof sessionReady.then === "function") {
      await sessionReady;
    }
    if (!getCurrentUser()) {
      if (typeof window.showAccountForm === "function") window.showAccountForm("login");
      else document.getElementById("accountBtn")?.click();
      return;
    }
    mount();
    const dialog = document.getElementById("galaxyAIImageStudio");
    if (dialog && !dialog.open) dialog.showModal();
  }

  function setStatus(message, error = false) {
    const status = document.getElementById("galaxyAIImageStatus");
    if (status) {
      status.textContent = message;
      status.classList.toggle("is-error", error);
    }
  }

  async function generate() {
    if (busy) return;
    const prompt = document.getElementById("galaxyAIImagePrompt").value.trim();
    const purpose = document.getElementById("galaxyAIImagePurpose").value;
    if (!prompt) return setStatus("Describe the image you want first.", true);
    busy = true;
    generated = null;
    const button = document.getElementById("galaxyAIImageGenerate");
    const preview = document.getElementById("galaxyAIImagePreview");
    button.disabled = true;
    document.getElementById("galaxyAIImageRegenerate").disabled = true;
    document.getElementById("galaxyAIImageUse").disabled = true;
    preview.hidden = true;
    setStatus("Galaxy Image Studio is creating your image. This can take a little while…");
    try {
      const response = await fetch("/api/ai-images/generate", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, purpose })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not generate the image.");
      generated = data;
      const imageUrl = "data:" + data.mimeType + ";base64," + data.image;
      preview.querySelector("img").src = imageUrl;
      preview.hidden = false;
      document.getElementById("galaxyAIImageUse").disabled = false;
      setStatus("Image ready. " + data.remainingToday + " successful generations left today.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
      button.disabled = false;
      document.getElementById("galaxyAIImageRegenerate").disabled = false;
    }
  }

  function toFile() {
    const binary = atob(generated.image);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const ext = generated.mimeType === "image/jpeg" ? "jpg" : generated.mimeType === "image/webp" ? "webp" : "png";
    return new File([bytes], "galaxy-ai-" + Date.now() + "." + ext, { type: generated.mimeType });
  }

  async function useImage() {
    if (!generated || busy) return;
    if (!getCurrentUser()) return setStatus("Please log in again before publishing.", true);
    busy = true;
    const button = document.getElementById("galaxyAIImageUse");
    button.disabled = true;
    const purpose = generated.purpose;
    setStatus(purpose === "profile" ? "Saving your profile picture…" : "Publishing your Story…");
    try {
      const body = new FormData();
      const file = toFile();
      if (purpose === "profile") {
        body.append("avatar", file);
        const response = await fetch("/api/profiles/me/avatar", { method: "POST", credentials: "include", body });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not save your profile picture.");
        if (window.GalaxyProfile?.openOwn) await window.GalaxyProfile.openOwn();
        setStatus("Profile picture updated successfully.");
      } else {
        body.append("media", file);
        body.append("caption", "Created with Galaxy AI Image Studio");
        const response = await fetch("/api/social-feed/stories", { method: "POST", credentials: "include", body });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not publish your Story.");
        setStatus("Your AI image has been published to Stories.");
        if (typeof window.showGalaxyStoriesPage === "function") {
          setTimeout(() => { document.getElementById("galaxyAIImageStudio")?.close(); window.showGalaxyStoriesPage(); }, 650);
        }
      }
      generated = null;
      document.getElementById("galaxyAIImagePreview").hidden = true;
    } catch (error) {
      setStatus(error.message, true);
      button.disabled = false;
    } finally {
      busy = false;
    }
  }

  window.GalaxyAIImageStudio = { open };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
