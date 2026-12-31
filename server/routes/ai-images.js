const express = require("express");
const crypto = require("crypto");
const pool = require("../database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const MAX_PROMPT = 1200;
const WINDOW_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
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

// Reserve a slot while generation is in flight. Failed provider calls release it
// without consuming the user's successful-generation quota.
function reserveUsage(userId) {
  const now = Date.now();
  const key = String(userId);
  const current = usage.get(key) || { minute: [], day: [], pending: 0 };
  current.minute = current.minute.filter((time) => now - time < WINDOW_MS);
  current.day = current.day.filter((time) => now - time < DAY_MS);
  if (current.minute.length + current.pending >= 2) {
    return { ok: false, reason: "Please wait a minute before generating another image." };
  }
  if (current.day.length + current.pending >= 20) {
    return { ok: false, reason: "You've reached the daily image-generation limit (20 successful images). Please try again tomorrow." };
  }
  current.pending += 1;
  usage.set(key, current);
  let finished = false;
  return {
    ok: true,
    finish(success) {
      if (finished) return 20 - current.day.length;
      finished = true;
      current.pending = Math.max(0, current.pending - 1);
      if (success) {
        const completedAt = Date.now();
        current.minute.push(completedAt);
        current.day.push(completedAt);
      }
      current.minute = current.minute.filter((time) => Date.now() - time < WINDOW_MS);
      current.day = current.day.filter((time) => Date.now() - time < DAY_MS);
      usage.set(key, current);
      return Math.max(0, 20 - current.day.length - current.pending);
    }
  };
}

function getProviderErrorMessage(status, code) {
  if (status === 401 || status === 403) return "fal.ai rejected the API key. Check FAL_KEY in the Galaxy Render environment.";
  if (status === 402) return "fal.ai needs available account credits before Galaxy can generate images. Check your fal.ai billing balance.";
  if (status === 429) return "fal.ai is busy or its account limit has been reached. Please wait a moment and try again.";
  if (status === 422) return "The image provider could not accept that description. Please try changing your prompt.";
  if (code === "insufficient_balance") return "Your fal.ai account needs available credits to generate images.";
  return "fal.ai could not generate this image right now. Please try again.";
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

  const apiKey = String(process.env.FAL_KEY || "").trim();
  if (!apiKey) {
    return res.status(503).json({ error: "Galaxy Image Studio is not connected yet. Add FAL_KEY to the Galaxy service environment in Render." });
  }

  const quota = reserveUsage(req.user.id);
  if (!quota.ok) return res.status(429).json({ error: quota.reason });

  const model = String(process.env.GALAXY_AI_IMAGE_MODEL || "fal-ai/flux/schnell").trim();
  if (!/^[a-zA-Z0-9._/-]{1,160}$/.test(model)) {
    quota.finish(false);
    return res.status(500).json({ error: "The configured Galaxy image model name is invalid." });
  }

  const imageSize = purpose === "profile" ? "square_hd" : "portrait_16_9";
  const imagePrompt = purpose === "profile"
    ? "Create one polished, original square profile-picture image. Center the main subject, keep it clearly visible when cropped to a circle, use a clean background, and do not add text or watermarks unless naturally part of the scene. User description: " + prompt
    : "Create one polished, original vertical 9:16 social media Story image. Compose for a phone screen with a clear focal point and visually balanced space. User description: " + prompt;

  try {
    const response = await fetch("https://fal.run/" + model, {
      method: "POST",
      headers: { Authorization: "Key " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: imagePrompt,
        image_size: imageSize,
        num_inference_steps: 4,
        num_images: 1,
        enable_safety_checker: true,
        output_format: "jpeg"
      }),
      signal: AbortSignal.timeout(120000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = String(data.detail?.[0]?.type || data.error?.code || data.code || "");
      console.error("Galaxy image provider failed:", { status: response.status, code: code || null, model });
      const status = response.status === 422 ? 422 : response.status === 429 ? 503 : response.status === 401 || response.status === 403 || response.status === 402 ? 503 : 502;
      return res.status(status).json({ error: getProviderErrorMessage(response.status, code) });
    }

    const image = data.images?.[0];
    if (!image?.url) {
      console.warn("Galaxy image provider returned no image:", { model });
      return res.status(502).json({ error: "fal.ai returned no image. Please try again." });
    }

    // Only retrieve generated media from fal's own CDN, never arbitrary URLs.
    let imageUrl;
    try { imageUrl = new URL(image.url); } catch {
      return res.status(502).json({ error: "fal.ai returned an invalid image address." });
    }
    if (imageUrl.protocol !== "https:" || !(imageUrl.hostname === "fal.media" || imageUrl.hostname.endsWith(".fal.media"))) {
      return res.status(502).json({ error: "fal.ai returned an unsupported image address." });
    }

    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30000) });
    if (!imageResponse.ok) {
      console.error("Galaxy image CDN fetch failed:", { status: imageResponse.status, model });
      return res.status(502).json({ error: "The generated image could not be downloaded. Please try again." });
    }
    const mimeType = String(imageResponse.headers.get("content-type") || image.content_type || "image/jpeg").split(";")[0].toLowerCase();
    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
      return res.status(502).json({ error: "fal.ai returned an unsupported image format." });
    }
    const declaredLength = Number(imageResponse.headers.get("content-length") || 0);
    if (declaredLength > MAX_IMAGE_BYTES) {
      return res.status(502).json({ error: "The generated image is too large. Please try again." });
    }
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
      return res.status(502).json({ error: "The generated image is too large. Please try again." });
    }

    const remainingToday = quota.finish(true);
    res.set("Cache-Control", "no-store");
    return res.json({
      image: bytes.toString("base64"),
      mimeType,
      model,
      provider: "fal.ai",
      remainingToday,
      purpose
    });
  } catch (error) {
    console.error("Galaxy image generation request failed:", error.name, error.message);
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({ error: "Image generation took too long. Please try again." });
    }
    return res.status(502).json({ error: "Galaxy Image Studio is temporarily unavailable." });
  } finally {
    // A successful request has already completed its reservation above.
    // Failed requests release their reservation without using quota.
    if (quota && quota.ok) quota.finish(false);
  }
});

module.exports = router;
