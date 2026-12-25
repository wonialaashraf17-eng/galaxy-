const express = require("express");
const { requireUser } = require("../chat");

const router = express.Router();

const DEFAULT_STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" }
];

// Authenticated ICE server config for WebRTC audio/video calls.
// Uses reliable public STUN servers by default and includes TURN when configured.
router.get("/ice-servers", requireUser, (_req, res) => {
  const iceServers = [...DEFAULT_STUN_SERVERS];
  const turnUrlsRaw = (process.env.TURN_URLS || "").trim();
  const turnUsername = (process.env.TURN_USERNAME || "").trim();
  const turnCredential = (process.env.TURN_CREDENTIAL || "").trim();

  if (turnUrlsRaw) {
    const urls = turnUrlsRaw.split(",").map((u) => u.trim()).filter(Boolean);
    if (urls.length) {
      const turnEntry = { urls };
      if (turnUsername) turnEntry.username = turnUsername;
      if (turnCredential) turnEntry.credential = turnCredential;
      iceServers.push(turnEntry);
    }
  }

  return res.json({ iceServers });
});

module.exports = router;
