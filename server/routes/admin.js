// Galaxy Control Center administrator API (mounted at /api/admin and
// /api/v1/admin). Permissions are enforced here on the server for every
// route; the dashboard only hides what an administrator can't use.
const express = require("express");
const core = require("../admin/core");

const router = express.Router();

router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.use("/auth", require("../reliability").rateLimit({ scope: "admin-auth", windowSeconds: 900, max: 15 }), require("../admin/auth"));

// Everything below needs a signed-in administrator.
router.use(core.requireAdmin);
router.use(require("../admin/overview"));
router.use(require("../admin/platform-health"));
router.use(require("../admin/infrastructure"));
router.use(require("../admin/error-intelligence"));
router.use(require("../admin/performance-trends"));
router.use(require("../admin/performance-alerts"));
router.use(require("../admin/push-notifications"));
router.use(require("../admin/users"));
router.use(require("../admin/videos"));
router.use(require("../admin/moderation"));
router.use(require("../admin/businesses"));
router.use(require("../admin/administrators"));
router.use(require("../admin/security"));
router.use(require("../admin/settings"));
router.use(require("../admin/legacy"));
router.use(require("../admin/monetization"));
router.use(require("../admin/global-platform"));
router.use(require("../admin/social"));

router.use((req, res) => res.status(404).json({ error: "Unknown Control Center endpoint." }));

router.ready = core.ready;
router.verifyTotpCode = require("../admin/auth").verifyTotp;
module.exports = router;
