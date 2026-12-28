/* Galaxy media delivery: Cloudinary automatic format/quality and responsive sizing. */
(function () {
  "use strict";

  function addTransformation(value, resource, transformation) {
    const raw = String(value || "");
    if (!raw || !/^https:\/\/res\.cloudinary\.com\//i.test(raw)) return raw;
    const marker = `/${resource}/upload/`;
    if (!raw.includes(marker) || /(?:^|[,/])q_auto(?::[a-z]+)?(?:[,/]|$)/i.test(raw)) return raw;
    return raw.replace(marker, marker + transformation + "/");
  }

  function videoUrl(value) {
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection || {};
    const constrained = Boolean(window.GalaxyDataSaver?.isOn?.() || connection.saveData ||
      /(^|-)2g$|^3g$/i.test(connection.effectiveType || ""));
    const transformed = constrained
      ? "q_auto:eco,w_720,f_auto"
      : "q_auto,f_auto";
    return addTransformation(value, "video", transformed);
  }

  function imageUrl(value, width = 1200) {
    const safeWidth = Math.max(64, Math.min(2000, Math.round(Number(width) || 1200)));
    return addTransformation(value, "image", `f_auto,q_auto,w_${safeWidth},c_limit`);
  }

  window.GalaxyMedia = Object.freeze({ videoUrl, imageUrl });
})();
