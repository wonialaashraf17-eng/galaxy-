require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const path = require("path");
const http = require("http");
const { Server } = require("socket.io");
const payments = require("./payments");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const notificationsRoutes =
  require('./routes/notifications');

/* GALAXY NATIVE AND WEB CORS */

const GALAXY_ALLOWED_ORIGINS = [
  "https://localhost",
  "capacitor://localhost",
  "https://galaxy-i262.onrender.com",
  "https://galaxy-admin-dashboard.netlify.app"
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
// Galaxy Control Center administrator API
app.use("/api/admin", require("./routes/admin"));
app.use(
  '/api/notifications',
  notificationsRoutes
);
app.use("/api/auth", require("./auth"));
app.use("/api/chats", require("./chat"));
app.use("/api/presence", require("./presence").router);
app.use("/api/chat-features", require("./chat_features"));
app.use("/api/profiles", require("./profiles"));
app.use("/api/videos", require("./videos"));
app.use(
  "/api/videos",
  require("./routes/video-bookmarks")
);
app.use("/api/payments", payments.router);
app.use("/api/business/posts", require("./business-posts").router);
app.use("/api/business", require("./business").router);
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

app.get("/api/health", (_req, res) => res.json({ ok: true, message: "Galaxy server is running" }));
app.get("/api/health/database", async (_req, res) => {
  try {
    await require("./database/db").query("SELECT 1");
    res.json({ ok: true, database: "connected" });
  } catch (error) {
    console.error("Database health check failed:", error.message);
    res.status(503).json({ ok: false, database: "unavailable" });
  }
});

io.on("connection", (socket) => {
  console.log("Galaxy client connected:", socket.id);
  socket.on("disconnect", () => console.log("Galaxy client disconnected:", socket.id));
});
server.listen(PORT, "0.0.0.0", () => console.log(`Galaxy is running on port ${PORT}`));
