const express = require("express");
const crypto = require("crypto");
const pool = require("../database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PROMPT = 1200;
const WINDOW_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const usage = new Map();

function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function getCookie(req) {
  const item = (req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(COOKIE_NAME + "="));
  return item ? item.slice(COOKIE_NAME.length + 1) : null;
}
async function requireUser(req, res, next) {
  try {
    const token = getCookie(req);
    if (!token) return res.status(401).json({ error: "Please log in first." });
    const result = await pool.query(
      `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
      [hashToken(token)]
    );
    if (!result.rows[0]) return res.status(401).json({ error: "Your session has expired." });
    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("Galaxy AI image authentication failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}
function consumeUsage(userId) {
  const now = Date.now();
  const key = String(userId);
  const current = usage.get(key) || { minute: [], day: [] };
  current.minute = current.minute.filter((time) => now - time < WINDOW_MS);
  current.day = current.day.filter((time) => now - time < DAY_MS);
  if (current.minute.length >= 2) return { ok: false, reason: "Please wait a minute before generating another image." };
  if (current.day.length >= 20) return { ok: false, reason: "You've reached the daily image-generation limit (20). Please try again tomorrow." };
  current.minute.push(now);
  current.day.push(now);
  usage.set(key, current);
  return { ok: true, remainingToday: 20 - current.day.length };
}

router.post("/generate", requireUser, async (req, res) => {
  const prompt = String(req.body.prompt || "").trim();
  const purpose = String(req.body.purpose || "story").toLowerCase();
  if (!prompt || prompt.length > MAX_PROMPT) {
    return res.status(400).json({ error: "Describe the image in 1–1,200 characters." });
  }
  if (!["story", "profile"].includes(purpose)) {
    return res.status(400).json({ error: "Choose Story or Profile picture." });
  }
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(503).json({ error: "Galaxy AI image generation is not configured. Add GEMINI_API_KEY to the Galaxy service environment in Render." });
  }
  const quota = consumeUsage(req.user.id);
  if (!quota.ok) return res.status(429).json({ error: quota.reason });

  const model = String(process.env.GALAXY_AI_IMAGE_MODEL || "gemini-3.1-flash-image").trim();
  const aspectRatio = purpose === "profile" ? "1:1" : "9:16";
  const imagePrompt = purpose === "profile"
    ? "Create one polished, original square profile-picture image. Center the main subject, keep it clearly visible when cropped to a circle, use a clean background, and do not add text or watermarks unless naturally part of the scene. User description: " + prompt
    : "Create one polished, original vertical 9:16 social media Story image. Compose for a phone screen with a clear focal point and visually balanced space. User description: " + prompt;

  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
      {
        method: "POST",
        headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: imagePrompt }] }],
          generationConfig: {
            responseModalities: ["IMAGE"],
            imageConfig: { aspectRatio }
          }
        }),
        signal: AbortSignal.timeout(90000)
      }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = String(data.error?.status || data.error?.code || "");
      console.error("Galaxy AI image provider failed:", { status: response.status, code: code || null, model });
      if (response.status === 401 || response.status === 403) {
        return res.status(503).json({ error: "Gemini rejected the API key. Check GEMINI_API_KEY and Gemini API access in Google AI Studio." });
      }
      if (response.status === 429) return res.status(503).json({ error: "Gemini image-generation quota is currently exhausted. Please try later or check Google AI Studio usage and billing." });
      if (response.status === 404) return res.status(503).json({ error: "The configured image model is unavailable for this Gemini API key. Check GALAXY_AI_IMAGE_MODEL in Render." });
      return res.status(502).json({ error: "Gemini could not generate this image. Try a different description." });
    }
    const parts = data.candidates?.[0]?.content?.parts || [];
    const image = parts.find((part) => part.inlineData?.data);
    if (!image) {
      const blocked = data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason;
      console.warn("Galaxy AI image returned no image:", { blocked: String(blocked || "NO_IMAGE"), model });
      return res.status(422).json({ error: "Gemini could not create an image from that description. Please try a different prompt." });
    }
    const mimeType = String(image.inlineData.mimeType || "image/png").toLowerCase();
    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
      return res.status(502).json({ error: "Gemini returned an unsupported image format." });
    }
    const bytes = Buffer.from(image.inlineData.data, "base64");
    if (!bytes.length || bytes.length > 8 * 1024 * 1024) {
      return res.status(502).json({ error: "The generated image is too large. Please try again." });
    }
    res.set("Cache-Control", "no-store");
    return res.json({
      image: bytes.toString("base64"),
      mimeType,
      model: data.modelVersion || model,
      remainingToday: quota.remainingToday,
      purpose
    });
  } catch (error) {
    console.error("Galaxy AI image request failed:", error.name, error.message);
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({ error: "Image generation took too long. Please try again." });
    }
    return res.status(502).json({ error: "Galaxy AI image generation is temporarily unavailable." });
  }
});

module.exports = router;
