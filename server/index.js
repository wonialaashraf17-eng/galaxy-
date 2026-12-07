require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const path = require("path");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "1mb" }));
app.use("/api/auth", require("./auth"));
app.use("/api/chats", require("./chat"));
app.use("/api/videos", require("./videos"));

app.use(express.static(path.join(__dirname, "../public")));
console.log("Serving public folder:", path.join(process.cwd(), "public"));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    message: "Galaxy server is running"
  });
});

app.get("/api/health/database", async (_req, res) => {
  try {
    const pool = require("./database/db");
    await pool.query("SELECT 1");

    res.json({
      ok: true,
      database: "connected"
    });
  } catch (error) {
    console.error("Database health check failed:", error.message);

    res.status(503).json({
      ok: false,
      database: "unavailable"
    });
  }
});

io.on("connection", (socket) => {
  console.log("Galaxy client connected:", socket.id);

  socket.on("disconnect", () => {
    console.log("Galaxy client disconnected:", socket.id);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Galaxy is running on port ${PORT}`);
});
