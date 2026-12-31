require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const path = require("path");
const http = require("http");
const { Server } = require("socket.io");
const payments = require("./payments");

const app = express();
// Render sits behind a proxy: use the visitor's real IP (admin login lockout
// was otherwise shared by everyone using the proxy's address).
app.set("trust proxy", 1);
const server = http.createServer(app);
const io = new Server(server, {
  // The Android app (capacitor://localhost) connects cross-origin for calls.
  cors: {
    origin: [
      "https://localhost",
      "capacitor://localhost",
      "https://galaxy-i262.onrender.com"
    ],
    credentials: true
  }
});
const PORT = process.env.PORT || 3000;
const notificationsRoutes =
  require('./routes/notifications');

/* GALAXY NATIVE AND WEB CORS */

const GALAXY_ALLOWED_ORIGINS = [
  "https://localhost",
  "capacitor://localhost",
  "https://galaxy-i262.onrender.com",
  "https://galaxy-admin-dashboard.netlify.app",
  // Galaxy Control Center hosted on Render
  "https://galaxy-control-center.onrender.com",
  // Extra dashboard addresses, comma-separated, without redeploying code
  ...(process.env.ADMIN_DASHBOARD_ORIGINS || "")
    .split(",")
    .map((value) => value.trim().replace(/\/+$/, ""))
    .filter(Boolean)
];

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (origin && GALAXY_ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PUT, PATCH, DELETE, OPTIONS"
    );
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization"
    );
    res.setHeader("Vary", "Origin");
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(
      origin && GALAXY_ALLOWED_ORIGINS.includes(origin) ? 204 : 403
    );
  }

  next();
});

app.use(helmet({ contentSecurityPolicy: false }));
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), payments.webhookHandler);
app.use(express.json({ limit: "1mb" }));
const reliability = require("./reliability");
const csrfOriginProtection = require("./csrf-origin");
// Protect cookie-authenticated state changes against cross-site request forgery.
// Provider webhooks are mounted above this middleware and remain exempt.
app.use([
  "/api/auth", "/api/admin", "/api/v1/admin", "/api/notifications", "/api/ai-images",
  "/api/chats", "/api/presence", "/api/chat-features", "/api/ai",
  "/api/profiles", "/api/social-feed", "/api/videos", "/api/business",
  "/api/safety", "/api/search", "/api/calls"
], csrfOriginProtection);
app.use(reliability.requestContext);
app.use("/api/auth/login", reliability.rateLimit({ scope: "user-login", windowSeconds: 900, max: 12 }));
app.use("/api/internal/backup-status", reliability.rateLimit({ scope: "backup-status", windowSeconds: 60, max: 20 }), require("./routes/backup-status"));
app.use("/api/auth/register", reliability.rateLimit({ scope: "user-register", windowSeconds: 3600, max: 5 }));
// Galaxy Control Center administrator API
// Also served under the versioned prefix from the Control Center spec.
app.use(["/api/admin", "/api/v1/admin"], require("./routes/admin"));
app.use(
  '/api/notifications',
  notificationsRoutes
);
app.use("/api/auth", require("./auth"));
app.use("/api/chats", require("./chat"));
app.use("/api/presence", require("./presence").router);
app.use("/api/chat-features", require("./chat_features"));
app.use("/api/ai", reliability.rateLimit({ scope: "galaxy-ai", windowSeconds: 60, max: 10 }), require("./routes/ai-assistant"));
app.use("/api/ai-images", reliability.rateLimit({ scope: "galaxy-ai-images", windowSeconds: 60, max: 3 }), require("./routes/ai-images"));
app.use("/api/profiles", require("./profiles"));
app.use("/api/communities", require("./routes/communities"));
app.use("/api/social-feed", require("./social_feed"));
app.use("/api/videos", require("./videos"));
app.use(
  "/api/videos",
  require("./routes/video-bookmarks")
);
app.use("/api/payments/mobile-money", require("./routes/mobile-money"));
app.use("/api/payments", payments.router);
app.use("/api/business/posts", require("./business-posts").router);
app.use("/api/business/:businessId/products", require("./routes/business-catalog"));
app.use("/api/business/verification", require("./business-verification").router);
app.use("/api/business", require("./business").router);
app.use("/api/safety", require("./routes/safety"));
app.use("/api/search", require("./routes/search"));
app.use("/api/calls", require("./routes/calls"));

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

// Shareable short link with Open Graph preview tags for videos.
app.get("/v/:id", async (req, res) => {
  const id = String(req.params.id || "").trim();
  const baseUrl = (process.env.PUBLIC_APP_URL || "https://galaxy-i262.onrender.com").replace(/\/$/, "");
  let title = "Watch on Galaxy";
  let description = "Short videos and real-time chats on Galaxy.";
  let image = `${baseUrl}/icon-512.png`;
  try {
    if (/^[0-9a-f-]{36}$/i.test(id)) {
      const db = require("./database/db");
      const result = await db.query(
        `SELECT v.caption, u.display_name, u.username
         FROM videos v JOIN users u ON u.id = v.user_id
         WHERE v.id = $1 AND v.moderation_status <> 'removed' AND u.is_active = TRUE LIMIT 1`,
        [id]
      );
      if (result.rows[0]) {
        const row = result.rows[0];
        title = `${row.display_name || row.username} on Galaxy`;
        if (row.caption) description = row.caption.slice(0, 180);
      }
    }
  } catch {}
  const target = `/?video=${encodeURIComponent(id)}`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><meta property="og:type" content="video.other"><meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}"><meta property="og:image" content="${escapeHtml(image)}"><meta property="og:url" content="${escapeHtml(`${baseUrl}/v/${id}`)}"><meta name="twitter:card" content="summary"><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}"></head><body><script>location.replace(${JSON.stringify(target)});</script></body></html>`);
});

// Shareable short link with Open Graph preview tags for Discover businesses.
app.get("/b/:id", async (req, res) => {
  const id = String(req.params.id || "").trim();
  const baseUrl = (process.env.PUBLIC_APP_URL || "https://galaxy-i262.onrender.com").replace(/\/$/, "");
  let title = "Discover on Galaxy";
  let description = "Explore local businesses on Galaxy Discover.";
  const image = `${baseUrl}/icon-512.png`;
  try {
    if (/^[0-9a-f-]{36}$/i.test(id)) {
      const db = require("./database/db");
      const result = await db.query(
        `SELECT name, description, city FROM business_profiles WHERE user_id = $1 AND is_listed = TRUE AND status = 'active' LIMIT 1`,
        [id]
      );
      if (result.rows[0]) {
        title = `${result.rows[0].name} — Galaxy Discover`;
        if (result.rows[0].description) description = result.rows[0].description.slice(0, 180);
      }
    }
  } catch {}
  const target = `/?open=discover&business=${encodeURIComponent(id)}`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><meta property="og:type" content="website"><meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}"><meta property="og:image" content="${escapeHtml(image)}"><meta property="og:url" content="${escapeHtml(`${baseUrl}/b/${id}`)}"><meta name="twitter:card" content="summary"><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}"></head><body><script>location.replace(${JSON.stringify(target)});</script></body></html>`);
});

app.use(express.static(path.join(__dirname, "../public"), {
  setHeaders(res, filePath) {
    const base = path.basename(filePath);
    if (base === "service_worker.js") {
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
      res.setHeader("Service-Worker-Allowed", "/");
    } else if (base === "manifest.json" || base.endsWith(".html")) {
      res.setHeader("Cache-Control", "no-cache");
    } else if (/\.(png|jpg|jpeg|webp|svg|ico|woff2?)$/i.test(base)) {
      res.setHeader("Cache-Control", "public, max-age=604800");
    } else if (/\.(js|css)$/i.test(base)) {
      res.setHeader("Cache-Control", "public, max-age=3600");
    }
  }
}));

app.get("/api/health", (_req, res) => res.json({ ok: true, status: "alive", message: "Galaxy server is running" }));
app.get(["/api/health/ready", "/api/health/database"], async (_req, res) => {
  try {
    const databaseHealth = await require("./database/health").checkDatabase();
    res.json({
      ok: true,
      status: "ready",
      database: "connected",
      uptimeSeconds: Math.round(process.uptime()),
      latencyMs: databaseHealth.latencyMs,
      pool: databaseHealth.pool
    });
  } catch (error) {
    // Avoid returning driver details or connection information to public callers.
    console.error("Database health check failed:", { code: error.code || "UNKNOWN" });
    reliability.recordError({ requestId: _req.requestId, method: "GET", route: "/api/health/ready", status: 503, message: "Database health check failed", stack: null, durationMs: 0, ip: _req.ip || null });
    res.status(503).json({ ok: false, status: "not_ready", database: "unavailable" });
  }
});

app.use(reliability.errorHandler);

require("./realtime").attachSocketServer(io);
server.listen(PORT, "0.0.0.0", () => {
  console.log(`Galaxy is running on port ${PORT}`);
  require("./admin/push-alert-worker").start();
});
