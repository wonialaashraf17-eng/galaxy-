/* Galaxy adaptive media delivery: choose video quality for the current connection. */
(function () {
  "use strict";

  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;

  function profile() {
    const saveData = Boolean(window.GalaxyDataSaver?.isOn?.() || connection?.saveData);
    const type = String(connection?.effectiveType || "").toLowerCase();
    const downlink = Number(connection?.downlink || 0);
    if (saveData || /(^|-)2g$/.test(type) || (downlink > 0 && downlink < 2)) {
      return { key: "low", transformation: "q_auto:eco,w_480,f_auto" };
    }
    // Clips are uploaded at 720px wide or less. Asking for more only enlarges them:
    // the file doubles in size and playback has to stop and wait for it.
    return { key: "standard", transformation: "q_auto:good,w_720,f_auto" };
  }

  function cloudinaryUrl(value, resource, transformation) {
    const raw = String(value || "");
    const marker = `/${resource}/upload/`;
    if (!raw || !/^https:\/\/res\.cloudinary\.com\//i.test(raw) || !raw.includes(marker)) return raw;
    const index = raw.indexOf(marker) + marker.length;
    const tail = raw.slice(index);
    const slash = tail.indexOf("/");
    const first = slash < 0 ? tail : tail.slice(0, slash);
    const rest = slash < 0 ? "" : tail.slice(slash);
    // Replace an existing delivery transformation rather than stacking quality
    // and width directives on every network change.
    const hasTransformation = first && /^(?:q_|w_|f_|c_|dpr_|vc_|br_|sp_|so_|eo_|du_|ac_|fl_|e_|g_|ar_|fps_|b_|l_|u_|t_)/.test(first);
    const next = hasTransformation ? transformation : transformation;
    const path = hasTransformation ? rest : `/${first}${rest}`;
    return raw.slice(0, index) + next + path;
  }

  function videoUrl(value) {
    return cloudinaryUrl(value, "video", profile().transformation);
  }

  function imageUrl(value, width = 1200) {
    const safeWidth = Math.max(64, Math.min(2000, Math.round(Number(width) || 1200)));
    return cloudinaryUrl(value, "image", `f_auto,q_auto,w_${safeWidth},c_limit`);
  }

  window.GalaxyMedia = Object.freeze({
    videoUrl,
    imageUrl,
    profile: () => profile().key,
    onConnectionChange: (callback) => {
      if (connection?.addEventListener) connection.addEventListener("change", callback);
    }
  });
})();
