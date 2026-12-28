// Business verification for owners: send a request with documents, add more
// when Galaxy asks, withdraw it, and follow its progress. Administrators
// review requests in the Control Center (server/admin/businesses.js).
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const pool = require("./database/db");
const business = require("./business");
const adminCore = require("./admin/core");

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DOC_TYPES = [
  { id: "registration", label: "Business registration certificate" },
  { id: "tax", label: "Tax registration (TIN)" },
  { id: "license", label: "Trading licence or permit" },
  { id: "owner_id", label: "Owner's national ID or passport" },
  { id: "address", label: "Proof of address (utility bill, lease)" },
  { id: "other", label: "Other supporting document" }
];
const DOC_TYPE_IDS = DOC_TYPES.map((d) => d.id);
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 6;
const MAX_FILES_PER_REQUEST = 12;
const OPEN = ["pending", "in_review", "needs_info"];

const ready = (async () => {
  try {
    await Promise.all([business.ready, adminCore.ready]);
    await pool.query(fs.readFileSync(path.join(__dirname, "database/business_verification.sql"), "utf8"));
  } catch (error) {
    console.error("Business verification table setup failed:", error.message);
  }
})();

// Identify the file from its first bytes, not the name or browser type.
function sniff(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer.slice(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.slice(0, 4).toString("latin1") === "RIFF" && buffer.slice(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES_PER_UPLOAD, fields: 20, fieldSize: 4000 }
});
function receiveFiles(req, res, next) {
  upload.array("documents", MAX_FILES_PER_UPLOAD)(req, res, (error) => {
    if (!error) return next();
    const message = error.code === "LIMIT_FILE_SIZE" ? "Each document must be 5 MB or smaller."
      : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" ? `Add up to ${MAX_FILES_PER_UPLOAD} documents at a time.`
      : "Those files couldn't be uploaded.";
    res.status(400).json({ error: message });
  });
}

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Turns uploaded files plus a JSON list of their types into document rows.
function readDocuments(req) {
  const files = req.files || [];
  let types = [];
  try { types = JSON.parse(req.body?.doc_types || "[]"); } catch (_e) { types = []; }
  if (!Array.isArray(types)) types = [];
  return files.map((file, i) => {
    const mime = sniff(file.buffer);
    if (!mime) throw bad(`“${text(file.originalname, 80)}” isn't a PDF, JPG, PNG or WebP file.`);
    const type = DOC_TYPE_IDS.includes(types[i]) ? types[i] : "other";
    const name = text(path.basename(file.originalname || "document"), 200).replace(/[\u0000-\u001f"\\]/g, "") || "document";
    return { type, name, mime, size: file.size, sha256: crypto.createHash("sha256").update(file.buffer).digest("hex"), buffer: file.buffer };
  });
}

async function insertDocuments(client, requestId, businessId, docs) {
  const ids = [];
  for (const d of docs) {
    const r = await client.query(
      `INSERT INTO business_verification_documents (request_id, business_id, doc_type, file_name, mime_type, byte_size, sha256, content)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [requestId, businessId, d.type, d.name, d.mime, d.size, d.sha256, d.buffer]
    );
    ids.push(r.rows[0].id);
  }
  return ids;
}

// One step in a business's trail.
async function logEvent(client, { businessId, requestId = null, documentId = null, actorType, adminId = null, userId = null, action, previous = null, next = null, reason = null, details = {} }) {
  await client.query(
    `INSERT INTO business_admin_events
       (business_id, request_id, document_id, actor_type, actor_admin_id, actor_user_id, action, previous_status, new_status, reason, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
    [businessId, requestId, documentId, actorType, adminId, userId, action, previous, next, reason ? String(reason).slice(0, 1000) : null, JSON.stringify(details || {})]
  );
}

const DOC_COLUMNS = `d.id, d.request_id, d.doc_type, d.file_name, d.mime_type, d.byte_size, d.review_status, d.review_note, d.reviewed_at, d.uploaded_at`;

async function ownerView(userId) {
  const biz = await pool.query(
    `SELECT user_id AS id, name, is_verified, verified_at, status, status_reason FROM business_profiles WHERE user_id = $1`, [userId]);
  if (!biz.rowCount) return { business: null, request: null, history: [] };
  const req = await pool.query(
    `SELECT id, status, legal_name, registration_number, registration_country, owner_note, info_request, decision_reason,
            reviewed_at, submitted_at, updated_at
     FROM business_verification_requests WHERE business_id = $1 ORDER BY submitted_at DESC LIMIT 1`, [userId]);
  const request = req.rows[0] || null;
  let history = [];
  if (request) {
    request.documents = (await pool.query(
      `SELECT ${DOC_COLUMNS} FROM business_verification_documents d WHERE d.request_id = $1 ORDER BY d.uploaded_at`, [request.id])).rows;
    // Owners see what happened, not which administrator did it.
    history = (await pool.query(
      `SELECT action, new_status, reason, created_at FROM business_admin_events
       WHERE business_id = $1 AND action IN ('verification.submitted','verification.documents_added','verification.withdrawn',
         'verification.approved','verification.rejected','verification.info_requested','verification.revoked',
         'business.status_changed','verification.review_started')
       ORDER BY created_at DESC LIMIT 30`, [userId])).rows
      .map((h) => (["verification.review_started"].includes(h.action) ? { ...h, reason: null } : h));
  }
  return { business: biz.rows[0], request, history };
}

router.use(async (_req, _res, next) => { await ready; next(); });

router.get("/", business.requireUser, async (req, res) => {
  try {
    res.json({ ...(await ownerView(req.user.id)), doc_types: DOC_TYPES, limits: { max_file_mb: MAX_FILE_BYTES / 1048576, max_files: MAX_FILES_PER_UPLOAD } });
  } catch (error) {
    console.error("Load verification failed:", error.message);
    res.status(500).json({ error: "Could not load your verification." });
  }
});

router.post("/", business.requireUser, receiveFiles, async (req, res) => {
  const client = await pool.connect();
  try {
    const body = req.body || {};
    const legalName = text(body.legal_name, 160);
    if (legalName.length < 2) throw bad("Enter the business's registered legal name.");
    const docs = readDocuments(req);
    if (!docs.length) throw bad("Add at least one document, such as your registration certificate.");
    await client.query("BEGIN");
    const biz = await client.query("SELECT user_id, status, is_verified FROM business_profiles WHERE user_id = $1 FOR UPDATE", [req.user.id]);
    const b = biz.rows[0];
    if (!b) throw bad("Set up your business on Discover first.", 404);
    if (b.status === "suspended") throw bad("Your business is suspended, so it can't be verified right now.", 403);
    if (b.is_verified) throw bad("Your business is already verified.", 409);
    const open = await client.query("SELECT 1 FROM business_verification_requests WHERE business_id = $1 AND status = ANY($2)", [b.user_id, OPEN]);
    if (open.rowCount) throw bad("You already have a verification request in progress.", 409);
    const created = await client.query(
      `INSERT INTO business_verification_requests (business_id, legal_name, registration_number, registration_country, owner_note)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [b.user_id, legalName, text(body.registration_number, 80), text(body.registration_country, 80), String(body.note ?? "").trim().slice(0, 1000)]
    );
    const requestId = created.rows[0].id;
    await insertDocuments(client, requestId, b.user_id, docs);
    await logEvent(client, {
      businessId: b.user_id, requestId, actorType: "owner", userId: req.user.id, action: "verification.submitted", next: "pending",
      details: { documents: docs.map((d) => ({ type: d.type, name: d.name, size: d.size })) }
    });
    await client.query("COMMIT");
    res.status(201).json(await ownerView(req.user.id));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "You already have a verification request in progress." });
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error("Submit verification failed:", error.message);
    res.status(500).json({ error: "Could not send your verification request." });
  } finally {
    client.release();
  }
});

// Add documents to an open request. Answering a "more information" request
// sends it back to the review queue.
router.post("/:id/documents", business.requireUser, receiveFiles, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Invalid request." });
  const client = await pool.connect();
  try {
    const docs = readDocuments(req);
    const note = String(req.body?.note ?? "").trim().slice(0, 1000);
    if (!docs.length && !note) throw bad("Add a document or a note.");
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id, business_id, status FROM business_verification_requests WHERE id = $1 AND business_id = $2 FOR UPDATE", [req.params.id, req.user.id]);
    const r = found.rows[0];
    if (!r) throw bad("Request not found.", 404);
    if (!OPEN.includes(r.status)) throw bad("This request is closed. Start a new one instead.", 409);
    const count = await client.query("SELECT COUNT(*)::int AS n FROM business_verification_documents WHERE request_id = $1", [r.id]);
    if (count.rows[0].n + docs.length > MAX_FILES_PER_REQUEST) throw bad(`A request can hold up to ${MAX_FILES_PER_REQUEST} documents.`);
    await insertDocuments(client, r.id, r.business_id, docs);
    const next = r.status === "needs_info" ? "pending" : r.status;
    await client.query(
      `UPDATE business_verification_requests SET status = $2, updated_at = NOW(),
         owner_note = CASE WHEN $3 = '' THEN owner_note ELSE LEFT(TRIM(BOTH E'\n' FROM owner_note || E'\n\n' || $3), 1000) END
       WHERE id = $1`, [r.id, next, note]);
    await logEvent(client, {
      businessId: r.business_id, requestId: r.id, actorType: "owner", userId: req.user.id, action: "verification.documents_added",
      previous: r.status, next, reason: note || null, details: { documents: docs.map((d) => ({ type: d.type, name: d.name, size: d.size })) }
    });
    await client.query("COMMIT");
    res.json(await ownerView(req.user.id));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error("Add verification documents failed:", error.message);
    res.status(500).json({ error: "Could not add your documents." });
  } finally {
    client.release();
  }
});

router.post("/:id/withdraw", business.requireUser, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Invalid request." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = (await client.query(
      "SELECT id, business_id, status FROM business_verification_requests WHERE id = $1 AND business_id = $2 FOR UPDATE", [req.params.id, req.user.id])).rows[0];
    if (!r) throw bad("Request not found.", 404);
    if (!OPEN.includes(r.status)) throw bad("This request is already closed.", 409);
    await client.query("UPDATE business_verification_requests SET status = 'withdrawn', updated_at = NOW() WHERE id = $1", [r.id]);
    await logEvent(client, { businessId: r.business_id, requestId: r.id, actorType: "owner", userId: req.user.id, action: "verification.withdrawn", previous: r.status, next: "withdrawn" });
    await client.query("COMMIT");
    res.json(await ownerView(req.user.id));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error("Withdraw verification failed:", error.message);
    res.status(500).json({ error: "Could not withdraw your request." });
  } finally {
    client.release();
  }
});

module.exports = { router, ready, logEvent, DOC_TYPES, DOC_COLUMNS, OPEN };
