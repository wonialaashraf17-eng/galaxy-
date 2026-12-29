const express = require("express");
const crypto = require("crypto");
const pool = require("../database/db");

const router = express.Router();
const COOKIE_NAME = "galaxy_session";
const MAX_PROMPT_LENGTH = 4000;
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_ITEM_LENGTH = 2000;
const SYSTEM_PROMPT = "You are Galaxy AI, a helpful assistant inside the Galaxy messaging app. Be friendly, clear, concise, and useful. Format answers cleanly with Markdown when helpful. Do not claim to have sent messages or taken actions in Galaxy. The user prompt is private to the requesting user. Do not request passwords, verification codes, or sensitive account credentials.";

function normalizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  const cleaned = [];
  for (const item of rawHistory.slice(-MAX_HISTORY_MESSAGES)) {
    if (!item || typeof item !== "object") continue;
    const role = item.role === "assistant" ? "assistant" : item.role === "user" ? "user" : null;
    const content = typeof item.content === "string" ? item.content.trim().slice(0, MAX_HISTORY_ITEM_LENGTH) : "";
    if (!role || !content) continue;
    cleaned.push({ role, content });
  }
  // Ensure Gemini always starts with a user turn.
  while (cleaned.length && cleaned[0].role !== "user") cleaned.shift();
  return cleaned;
}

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
  const history = normalizeHistory(req.body.history);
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

    const provider = String(process.env.GALAXY_AI_PROVIDER || (process.env.GEMINI_API_KEY ? "gemini" : "openai")).toLowerCase();
    const controllerSignal = AbortSignal.timeout(45000);
    let reply = "";
    let model = "";

    if (provider === "gemini") {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(503).json({ error: "Galaxy AI is set to Gemini, but GEMINI_API_KEY is missing. Add it to the Galaxy web service environment in Render." });
      }
      model = process.env.GALAXY_AI_MODEL || "gemini-3.8-flash";
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const geminiContents = [
        ...history.map((item) => ({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: item.content }]
        })),
        { role: "user", parts: [{ text: prompt }] }
      ];
      const geminiBody = JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: geminiContents,
        generationConfig: { maxOutputTokens: 3072 }
      });
      let response;
      // Gemini can briefly return 503 during service overload. Retry only transient
      // server errors, with short backoff, while sharing the route's overall timeout.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        response = await fetch(geminiUrl, {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
          body: geminiBody,
          signal: controllerSignal
        });
        if (response.status < 500 || attempt === 2) break;
        const retryDelayMs = 600 * (2 ** attempt);
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const providerCode = String(data.error?.status || data.error?.code || "");
        console.error("Galaxy AI Gemini request failed:", {
          status: response.status,
          code: providerCode || null,
          requestId: response.headers.get("x-request-id") || null
        });
        if (response.status === 401 || response.status === 403) {
          return res.status(503).json({ error: "Google Gemini rejected the API key. Check that GEMINI_API_KEY is correct and that the Gemini API is enabled for its Google AI Studio project." });
        }
        if (response.status === 429) {
          return res.status(503).json({ error: "Galaxy AI has reached the Gemini API usage limit. Wait for the quota to reset or check Google AI Studio usage and limits." });
        }
        if (response.status === 404) {
          return res.status(503).json({ error: "The configured Gemini model is unavailable. Check GALAXY_AI_MODEL in Render; the default is gemini-3.8-flash." });
        }
        if (response.status >= 500) {
          return res.status(503).json({ error: "Google Gemini is temporarily unavailable. Please try again shortly." });
        }
        return res.status(502).json({ error: "Galaxy AI could not get a response from Gemini. Check the sanitized provider status in the Render logs." });
      }
      reply = (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("").trim();
      model = data.modelVersion || model;
    } else if (provider === "openai") {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) {
        return res.status(503).json({ error: "Galaxy AI is not configured. Add GEMINI_API_KEY and set GALAXY_AI_PROVIDER=gemini in Render, or configure OPENAI_API_KEY." });
      }
      model = process.env.GALAXY_AI_OPENAI_MODEL || "gpt-4o-mini";
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history, { role: "user", content: prompt }],
          max_completion_tokens: 3072
        }),
        signal: controllerSignal
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        console.error("Galaxy AI OpenAI request failed:", {
          status: response.status,
          code: String(data.error?.code || "") || null,
          requestId: response.headers.get("x-request-id") || null
        });
        if (response.status === 401) return res.status(503).json({ error: "OpenAI rejected the API key. Check OPENAI_API_KEY in Render." });
        if (response.status === 429) return res.status(503).json({ error: "OpenAI API usage or billing quota is exhausted, or its request limit was reached." });
        return res.status(502).json({ error: "Galaxy AI could not get a response from OpenAI. Check the sanitized provider status in the Render logs." });
      }
      reply = String(data.choices?.[0]?.message?.content || "").trim();
      model = data.model || model;
    } else {
      return res.status(503).json({ error: "Unsupported Galaxy AI provider. Set GALAXY_AI_PROVIDER to gemini or openai in Render." });
    }

    if (!reply) return res.status(502).json({ error: "Galaxy AI returned an empty reply. Please try again." });
    return res.json({ reply, model, provider });
  } catch (error) {
    console.error("Galaxy AI request failed:", error.name, error.message);
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({ error: "Galaxy AI took too long to respond. Please try again." });
    }
    return res.status(502).json({ error: "Galaxy AI is temporarily unavailable. Please try again." });
  }
});


// Stream replies as Server-Sent Events so the chat can display text as it arrives.
router.post("/chat/:id/stream", async (req, res) => {
  const conversationId = String(req.params.id || "");
  const prompt = String(req.body.prompt || "").trim();
  const history = normalizeHistory(req.body.history);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
    return res.status(400).json({ error: "Invalid conversation." });
  }
  if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
    return res.status(400).json({ error: "Enter a question of up to 4,000 characters." });
  }

  let cleanup = () => {};
  try {
    const member = await pool.query(
      "SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1",
      [conversationId, req.user.id]
    );
    if (!member.rowCount) return res.status(404).json({ error: "Conversation not found." });

    const provider = String(process.env.GALAXY_AI_PROVIDER || (process.env.GEMINI_API_KEY ? "gemini" : "openai")).toLowerCase();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      const timeoutError = new Error("Galaxy AI timed out.");
      timeoutError.name = "TimeoutError";
      controller.abort(timeoutError);
    }, 45000);
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", onClose);
    cleanup = () => {
      clearTimeout(timeoutId);
      res.off("close", onClose);
    };
    const signal = controller.signal;
    let upstream;

    if (provider === "gemini") {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) return res.status(503).json({ error: "GEMINI_API_KEY is missing from the Galaxy web service environment in Render." });
      const model = process.env.GALAXY_AI_MODEL || "gemini-3.8-flash";
      const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":streamGenerateContent?alt=sse";
      const geminiContents = [
        ...history.map((item) => ({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: item.content }]
        })),
        { role: "user", parts: [{ text: prompt }] }
      ];
      upstream = await fetch(url, {
        method: "POST",
        headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: geminiContents,
          generationConfig: { maxOutputTokens: 3072 }
        }),
        signal
      });
    } else if (provider === "openai") {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) return res.status(503).json({ error: "Galaxy AI is not configured. Add GEMINI_API_KEY and set GALAXY_AI_PROVIDER=gemini in Render, or configure OPENAI_API_KEY." });
      const model = process.env.GALAXY_AI_OPENAI_MODEL || "gpt-4o-mini";
      upstream = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history, { role: "user", content: prompt }],
          max_completion_tokens: 3072,
          stream: true
        }),
        signal
      });
    } else {
      return res.status(503).json({ error: "Unsupported Galaxy AI provider. Set GALAXY_AI_PROVIDER to gemini or openai in Render." });
    }

    if (!upstream.ok) {
      const data = await upstream.json().catch(() => ({}));
      const status = upstream.status;
      const code = String(data.error?.status || data.error?.code || "");
      console.error("Galaxy AI " + provider + " stream request failed:", { status, code: code || null, requestId: upstream.headers.get("x-request-id") || null });
      if (status === 401 || status === 403) return res.status(503).json({ error: (provider === "gemini" ? "Google Gemini" : "OpenAI") + " rejected the API key. Check the provider key in Render." });
      if (status === 429) return res.status(503).json({ error: (provider === "gemini" ? "Gemini" : "OpenAI") + " API usage limit reached. Please wait and try again." });
      if (status === 404) return res.status(503).json({ error: "The configured AI model is unavailable. Check GALAXY_AI_MODEL in Render." });
      if (status >= 500) return res.status(503).json({ error: (provider === "gemini" ? "Google Gemini" : "AI provider") + " is temporarily unavailable. Please try again shortly." });
      return res.status(502).json({ error: "Galaxy AI could not start a streamed response." });
    }
    if (!upstream.body) return res.status(502).json({ error: "Galaxy AI did not provide a response stream." });

    res.status(200);
    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.flushHeaders?.();

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let sentText = false;
    const sendChunk = (value) => {
      if (value) {
        sentText = true;
        res.write("data: " + JSON.stringify({ text: value }) + "\n\n");
      }
    };
    const processEvent = (eventText) => {
      const dataLines = eventText.split(/\r?\n/).filter((line) => line.startsWith("data:"));
      if (!dataLines.length) return;
      const raw = dataLines.map((line) => line.slice(5).trim()).join("\n");
      if (!raw || raw === "[DONE]") return;
      let item;
      try { item = JSON.parse(raw); } catch { return; }
      if (provider === "gemini") {
        const parts = item.candidates?.[0]?.content?.parts || [];
        for (const part of parts) if (typeof part.text === "string") sendChunk(part.text);
      } else {
        const value = item.choices?.[0]?.delta?.content;
        if (typeof value === "string") sendChunk(value);
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() || "";
        for (const eventText of events) processEvent(eventText);
      }
      buffer += decoder.decode();
      if (buffer.trim()) processEvent(buffer);
      if (!res.writableEnded) {
        if (!sentText) res.write("data: " + JSON.stringify({ error: "Galaxy AI returned an empty reply. Please try again." }) + "\n\n");
        res.write("data: [DONE]\n\n");
        res.end();
      }
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    if (error.name === "AbortError" && (res.writableEnded || res.destroyed)) return;
    console.error("Galaxy AI streaming request failed:", error.name, error.message);
    if (res.headersSent) {
      if (!res.writableEnded) {
        const message = error.name === "TimeoutError" ? "Galaxy AI took too long to respond. Please try again." : "Galaxy AI stream was interrupted. Please try again.";
        res.write("data: " + JSON.stringify({ error: message }) + "\n\n");
        res.end();
      }
    } else if (error.name === "TimeoutError" || error.name === "AbortError") {
      res.status(504).json({ error: "Galaxy AI took too long to respond. Please try again." });
    } else {
      res.status(502).json({ error: "Galaxy AI is temporarily unavailable. Please try again." });
    }
  } finally {
    cleanup();
  }
});

module.exports = router;
