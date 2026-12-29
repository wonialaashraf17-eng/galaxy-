const express = require("express");
const crypto = require("crypto");
const pool = require("../database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const MAX_PROMPT_LENGTH = 4000;

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCookie(req) {
  const item = (req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`));
  return item ? item.slice(COOKIE_NAME.length + 1) : null;
}

async function requireUser(req, res, next) {
  try {
    const token = getCookie(req);
    if (!token) return res.status(401).json({ error: "Please log in first." });
    const result = await pool.query(
      `SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE LIMIT 1`,
      [hashToken(token)]
    );
    if (!result.rows[0]) return res.status(401).json({ error: "Your session has expired." });
    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("Galaxy AI authentication failed:", error.message);
    res.status(500).json({ error: "Could not verify your session." });
  }
}

router.use(requireUser);

router.post("/chat/:id", async (req, res) => {
  const conversationId = String(req.params.id || "");
  const prompt = String(req.body.prompt || "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
    return res.status(400).json({ error: "Invalid conversation." });
  }
  if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
    return res.status(400).json({ error: "Enter a question of up to 4,000 characters." });
  }

  try {
    const member = await pool.query(
      "SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1",
      [conversationId, req.user.id]
    );
    if (!member.rowCount) return res.status(404).json({ error: "Conversation not found." });

    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({ error: "Galaxy AI is not configured yet. The administrator must add OPENAI_API_KEY to the server environment." });
    }

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.GALAXY_AI_MODEL || "gpt-6.2-sol",
        messages: [
          { role: "system", content: "You are Galaxy AI, a helpful assistant inside the Galaxy messaging app. Be friendly, clear, concise, and useful. Do not claim to have sent messages or taken actions in Galaxy. The user prompt is private to the requesting user. Do not request passwords, verification codes, or sensitive account credentials." },
          { role: "user", content: prompt }
        ],
        max_completion_tokens: 700
      }),
      signal: AbortSignal.timeout(30000)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const providerCode = String(data.error?.code || "");
      const providerType = String(data.error?.type || "");
      const retryAfter = response.headers.get("retry-after");
      // Log diagnostic metadata only; never log prompts, API keys, or provider messages.
      console.error("Galaxy AI provider request failed:", {
        status: response.status,
        code: providerCode || null,
        type: providerType || null,
        requestId: response.headers.get("x-request-id") || null,
        retryAfter: retryAfter || null
      });

      if (response.status === 401) {
        return res.status(503).json({ error: "Galaxy AI credentials were rejected. Check the OPENAI_API_KEY in Render and make sure it belongs to the intended API project." });
      }
      if (response.status === 429) {
        if (providerCode === "credit_balance_exhausted" || providerCode === "billing_not_active" || providerCode === "organization_spend_limit_exceeded" || providerCode === "project_spend_limit_exceeded" || providerCode === "api_key_spend_limit_exceeded" || providerCode === "organization_usage_limit_exceeded" || providerType === "insufficient_quota") {
          return res.status(503).json({ error: "Galaxy AI API billing or usage quota is exhausted. Check the billing balance and usage limits for the OpenAI organization and project used by OPENAI_API_KEY. Retrying alone will not fix this." });
        }
        if (providerCode === "rate_limit_exceeded" || providerCode === "slow_down") {
          if (retryAfter && /^\\d+(\\.\\d+)?$/.test(retryAfter)) {
            res.set("Retry-After", retryAfter);
          }
          return res.status(503).json({
            error: retryAfter
              ? `Galaxy AI has reached a temporary request limit. Please wait ${retryAfter} seconds before trying again.`
              : "Galaxy AI has reached a temporary request limit. Wait a little before trying again."
          });
        }
        return res.status(503).json({ error: "Galaxy AI received an API limit response. Check the OpenAI project Limits and Billing pages; the server logs now record the provider error code for diagnosis." });
      }
      if (response.status === 503) {
        if (retryAfter && /^\\d+(\\.\\d+)?$/.test(retryAfter)) res.set("Retry-After", retryAfter);
        return res.status(503).json({ error: "The AI model is temporarily overloaded. Please try again after a short wait." });
      }
      if (response.status === 404 && providerCode === "model_not_found") {
        return res.status(503).json({ error: "The configured Galaxy AI model is not available to this API project. Check GALAXY_AI_MODEL in Render and choose a model enabled for your account." });
      }
      return res.status(502).json({ error: "Galaxy AI could not answer right now. Please check the Render server logs for the provider status and error code." });
    }
    const reply = String(data.choices?.[0]?.message?.content || "").trim();
    if (!reply) return res.status(502).json({ error: "Galaxy AI returned an empty reply. Please try again." });
    return res.json({ reply, model: data.model || process.env.GALAXY_AI_MODEL || "gpt-6.2-sol" });
  } catch (error) {
    console.error("Galaxy AI request failed:", error.name, error.message);
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({ error: "Galaxy AI took too long to respond. Please try again." });
    }
    return res.status(502).json({ error: "Galaxy AI is temporarily unavailable. Please try again." });
  }
});

module.exports = router;
