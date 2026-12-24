(function () {
  function enablePlayback(video) {
    if (!(video instanceof HTMLVideoElement) || video.dataset.playbackReady === "true") return;
    video.dataset.playbackReady = "true";
    // Feed videos are tap-to-pause with no controls (TikTok-style); other videos keep controls.
    if (!video.closest("#videoFeed, [data-personalized-video], .gp-tile")) video.controls = true;
    video.playsInline = true;
    // The feed loads clips on demand; everywhere else fetch just the first frame.
    if (!video.closest("#videoFeed, [data-personalized-video]") && video.preload !== "none") video.preload = "metadata";
  }

  document.querySelectorAll("video").forEach(enablePlayback);
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches("video")) enablePlayback(node);
        node.querySelectorAll("video").forEach(enablePlayback);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
})();
