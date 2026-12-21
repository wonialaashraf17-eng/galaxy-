const multer = require("multer");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const uploadDirectory = path.join(__dirname, "../public/uploads");
fs.mkdirSync(uploadDirectory, { recursive: true });

const chatVideoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadDirectory),
    filename: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 10);
      callback(null, `chat-${crypto.randomUUID()}${extension}`);
    }
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!file.mimetype || !file.mimetype.startsWith("video/")) {
      return callback(new Error("Choose a valid video file."));
    }
    callback(null, true);
  }
});

module.exports = { chatVideoUpload };
