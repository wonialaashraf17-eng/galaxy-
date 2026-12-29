const DEFAULT_ALLOWED_ORIGINS = [
  "https://localhost",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "capacitor://localhost",
  "https://galaxy-i262.onrender.com",
  "https://galaxy-admin-dashboard.netlify.app",
  "https://galaxy-control-center.onrender.com"
];

function configuredOrigins() {
  return new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(process.env.ADMIN_DASHBOARD_ORIGINS || "")
      .split(",")
      .map((value) => value.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  ]);
}

function requestOrigin(req) {
  const origin = req.get("origin");
  if (origin) return origin.replace(/\/+$/, "");

  const referer = req.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return null;
    }
  }

  return null;
}

// Cookie-authenticated browser requests must originate from a trusted Galaxy
// client. Requests without Origin/Referer are rejected for unsafe methods;
// read-only requests and separately mounted provider webhooks are unaffected.
function csrfOriginProtection(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();

  const origin = requestOrigin(req);
  const allowed = configuredOrigins();

  if (!origin || !allowed.has(origin)) {
    return res.status(403).json({
      error: "This request origin is not allowed. Refresh Galaxy and try again."
    });
  }

  return next();
}

module.exports = csrfOriginProtection;
