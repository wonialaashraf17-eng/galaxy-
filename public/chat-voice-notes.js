/* Galaxy Chats: Voice note recorder using MediaRecorder + existing audio upload pipeline. */
(() => {
  "use strict";

  const MAX_SECONDS = 180;
  let recorder = null;
  let stream = null;
  let chunks = [];
  let timerId = null;
  let startedAt = 0;
  let cancelled = false;

  function pickMimeType() {
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/mp4"
    ];
    if (typeof MediaRecorder === "undefined") return "";
    return candidates.find((type) => {
      try { return MediaRecorder.isTypeSupported(type); } catch { return false; }
    }) || "";
  }

  function extensionForMime(mime) {
    if (mime.includes("ogg")) return "ogg";
    if (mime.includes("mp4")) return "m4a";
    return "webm";
  }

  function formatSeconds(total) {
    const m = Math.floor(total / 60);
    const s = String(total % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function setStatus(message) {
    const el = document.getElementById("waChatStatus");
    if (el) el.textContent = message;
  }

  function cleanupStream() {
    clearInterval(timerId);
    timerId = null;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    recorder = null;
    chunks = [];
    const bar = document.getElementById("waVoiceBar");
    if (bar) bar.hidden = true;
  }

  function dispatchAudioFile(blob, mime) {
    const input = document.getElementById("waFileInput");
    if (!input || !blob.size) return;
    const ext = extensionForMime(mime || blob.type || "audio/webm");
    const file = new File([blob], `voice-note-${Date.now()}.${ext}`, {
      type: mime || blob.type || "audio/webm"
    });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function startRecording() {
    if (recorder) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setStatus("Voice notes are not supported on this browser.");
      return;
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setStatus("Allow microphone access to record a voice note.");
      return;
    }

    const mimeType = pickMimeType();
    cancelled = false;
    chunks = [];
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      cleanupStream();
      setStatus("Could not start voice recording.");
      return;
    }

    recorder.addEventListener("dataavailable", (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    });

    recorder.addEventListener("stop", () => {
      const actualMime = recorder?.mimeType || mimeType || "audio/webm";
      const blob = new Blob(chunks, { type: actualMime });
      const wasCancelled = cancelled;
      cleanupStream();
      if (!wasCancelled && blob.size > 0) {
        dispatchAudioFile(blob, actualMime);
      }
    });

    recorder.start(250);
    startedAt = Date.now();
    const bar = document.getElementById("waVoiceBar");
    const timer = document.getElementById("waVoiceTimer");
    if (bar) bar.hidden = false;
    if (timer) timer.textContent = "0:00";

    timerId = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      if (timer) timer.textContent = formatSeconds(elapsed);
      if (elapsed >= MAX_SECONDS) stopRecording(false);
    }, 250);
  }

  function stopRecording(shouldCancel) {
    if (!recorder) return;
    cancelled = Boolean(shouldCancel);
    if (recorder.state !== "inactive") {
      recorder.stop();
    } else {
      cleanupStream();
    }
  }

  function enhanceComposer() {
    const form = document.getElementById("waSendForm");
    if (!form || form.dataset.voiceEnhanced === "true") return;
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    form.dataset.voiceEnhanced = "true";

    const bar = document.createElement("div");
    bar.id = "waVoiceBar";
    bar.className = "wa-voice-bar";
    bar.hidden = true;
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "polite");
    bar.innerHTML = [
      '<span class="wa-voice-dot" aria-hidden="true"></span>',
      '<span>Recording</span>',
      '<span id="waVoiceTimer" class="wa-voice-timer">0:00</span>',
      '<button type="button" class="wa-voice-action wa-voice-cancel" id="waVoiceCancel">Cancel</button>',
      '<button type="button" class="wa-voice-action wa-voice-send" id="waVoiceSend">Send</button>'
    ].join("");
    form.before(bar);

    const mic = document.createElement("button");
    mic.type = "button";
    mic.id = "waVoiceBtn";
    mic.className = "wa-voice-btn";
    mic.setAttribute("aria-label", "Record voice note");
    mic.title = "Record voice note";
    mic.textContent = "🎤";

    const sendBtn = form.querySelector(".wa-send");
    if (sendBtn) form.insertBefore(mic, sendBtn);
    else form.appendChild(mic);

    mic.addEventListener("click", () => {
      if (recorder) stopRecording(false);
      else startRecording();
    });
    bar.querySelector("#waVoiceCancel")?.addEventListener("click", () => stopRecording(true));
    bar.querySelector("#waVoiceSend")?.addEventListener("click", () => stopRecording(false));
  }

  const root = document.querySelector(".welcome") || document.body;
  const observer = new MutationObserver(() => {
    if (document.getElementById("waSendForm")) enhanceComposer();
    else if (recorder) stopRecording(true);
  });
  observer.observe(root, { childList: true, subtree: true });
  enhanceComposer();
})();
