const crypto = require("crypto");
const db = require("./database/db");

function requestContext(req, res, next) {
  const supplied = String(req.headers["x-request-id"] || "");
  req.requestId = /^[a-zA-Z0-9._-]{8,80}$/.test(supplied) ? supplied : crypto.randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
    const route = String(req.path || "/").slice(0, 300);
    const threshold = Number.parseInt(process.env.SLOW_REQUEST_LOG_MS || "1500", 10);

    // Capture slow successful API calls too, without logging query strings,
    // request bodies, cookies, or other user data.
    if (req.originalUrl.startsWith("/api/") &&
        Number.isFinite(threshold) &&
        durationMs >= Math.max(250, threshold)) {
      console.warn("Galaxy slow API request:", {
        requestId: req.requestId,
        method: req.method,
        route,
        status: res.statusCode,
        durationMs: Math.round(durationMs)
      });
    }

    if (res.statusCode >= 500) {
      recordError({ requestId: req.requestId, method: req.method, route,
        status: res.statusCode, message: req.errorMessage || "Request failed", stack: req.errorStack || null,
        durationMs, ip: req.ip || req.socket?.remoteAddress || null });
    }
  });
  next();
}

async function recordError(entry) {
  try {
    await db.query("INSERT INTO system_error_logs (request_id, method, route, status_code, message, stack, duration_ms, ip_address) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [entry.requestId, entry.method, entry.route, entry.status, String(entry.message || "Request failed").slice(0, 1000),
       entry.stack ? String(entry.stack).slice(0, 12000) : null, Math.max(0, Math.round(entry.durationMs || 0)), entry.ip]);
  } catch (error) { console.error("Galaxy error log persistence failed:", error.message); }
}

function errorHandler(error, req, res, _next) {
  const candidate = Number(error.status || error.statusCode);
  const status = candidate >= 400 && candidate < 600 ? candidate : 500;
  req.errorMessage = error.message || "Unhandled server error";
  req.errorStack = status >= 500 ? error.stack : null;
  if (status >= 500) console.error("Galaxy request failed:", { requestId: req.requestId, method: req.method, route: req.path, message: error.message });
  if (res.headersSent) return res.end();
  return res.status(status).json({ error: status >= 500 ? "Something went wrong. Please try again." : (error.expose ? error.message : "Request could not be completed."), requestId: req.requestId });
}

function rateLimit({ windowSeconds = 900, max = 12, scope = "api", message = "Too many requests. Please try again later." } = {}) {
  return async (req, res, next) => {
    const ip = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 100);
    const bucket = crypto.createHash("sha256").update(scope + ":" + ip).digest("hex");
    const windowId = Math.floor(Date.now() / (windowSeconds * 1000));
    try {
      const result = await db.query("INSERT INTO api_rate_limit_buckets (bucket_key, window_id, request_count, expires_at) VALUES ($1,$2,1,NOW() + ($3::int * INTERVAL '1 second')) ON CONFLICT (bucket_key) DO UPDATE SET window_id = EXCLUDED.window_id, request_count = CASE WHEN api_rate_limit_buckets.window_id = EXCLUDED.window_id THEN api_rate_limit_buckets.request_count + 1 ELSE 1 END, expires_at = EXCLUDED.expires_at RETURNING request_count", [bucket, windowId, windowSeconds * 2]);
      const count = Number(result.rows[0]?.request_count || 0);
      res.setHeader("RateLimit-Limit", String(max));
      res.setHeader("RateLimit-Remaining", String(Math.max(0, max - count)));
      res.setHeader("RateLimit-Reset", String(Math.max(1, (windowId + 1) * windowSeconds - Math.floor(Date.now() / 1000))));
      if (count > max) {
        res.setHeader("Retry-After", String(Math.max(1, (windowId + 1) * windowSeconds - Math.floor(Date.now() / 1000))));
        return res.status(429).json({ error: message, requestId: req.requestId });
      }
      if (count === 1 && Math.random() < 0.01) db.query("DELETE FROM api_rate_limit_buckets WHERE expires_at < NOW()").catch(() => {});
    } catch (error) { console.error("Galaxy rate limiter unavailable; request allowed:", error.message); }
    return next();
  };
}

module.exports = { requestContext, errorHandler, rateLimit, recordError };