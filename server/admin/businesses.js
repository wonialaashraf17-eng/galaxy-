// Business Management: business directory, status changes (restrict,
// suspend, reinstate), verification requests with document review, and a
// per-business trail. Every action is also written to the audit log.
const express = require("express");
const core = require("./core");
const verification = require("../business-verification");

const { db, can } = core;
const router = express.Router();
const { logEvent, DOC_COLUMNS, OPEN } = verification;

router.use(async (_req, _res, next) => { await verification.ready; next(); });

const STATUS_LABELS = { active: "Active", restricted: "Restricted", suspended: "Suspended" };
const REQUEST_LABELS = {
  pending: "Waiting for review", in_review: "In review", needs_info: "Waiting for the owner",
  approved: "Approved", rejected: "Rejected", withdrawn: "Withdrawn"
};
const DOC_LABELS = Object.fromEntries(verification.DOC_TYPES.map((d) => [d.id, d.label]));

const OPEN_REPORTS = `(SELECT COUNT(*)::int FROM user_reports r WHERE r.target_type = 'business' AND r.target_id = b.user_id::text
                       AND r.status IN ('open','reviewing','awaiting_info','escalated'))`;
const OPEN_REQUEST = `(SELECT vr.status FROM business_verification_requests vr WHERE vr.business_id = b.user_id
                       AND vr.status IN ('pending','in_review','needs_info') LIMIT 1)`;
const LIST_COLUMNS = `b.user_id AS id, b.name, b.category, b.city, b.country, b.is_listed, b.is_verified, b.verified_at,
  b.status, b.status_reason, b.status_changed_at, b.created_at, b.updated_at,
  u.username, u.display_name, u.avatar_url, u.is_active AS owner_active,
  COALESCE((SELECT ROUND(AVG(r.rating)::numeric, 1) FROM business_reviews r WHERE r.business_id = b.user_id), 0)::float AS rating,
  (SELECT COUNT(*) FROM business_reviews r WHERE r.business_id = b.user_id)::int AS review_count,
  ${OPEN_REPORTS} AS open_report_count, ${OPEN_REQUEST} AS open_request_status`;
const SORTS = {
  updated: "b.updated_at DESC", newest: "b.created_at DESC", oldest: "b.created_at ASC",
  name: "LOWER(b.name) ASC", reports: "open_report_count DESC, b.updated_at DESC", rating: "rating DESC, review_count DESC"
};

function buildFilter(query) {
  const params = [];
  const where = [];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  const q = String(query.q || "").trim().slice(0, 100);
  if (q) {
    const exact = add(q);
    const like = add(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
    where.push(`(b.user_id::text = ${exact} OR b.name ILIKE ${like} OR u.username ILIKE ${like} OR b.city ILIKE ${like})`);
  }
  const status = String(query.status || "all");
  if (STATUS_LABELS[status]) where.push(`b.status = ${add(status)}`);
  else if (status === "reported") where.push(`${OPEN_REPORTS} > 0`);
  else if (status !== "all") throw core.fail(400, "Unknown status filter.");
  const v = String(query.verification || "all");
  if (v === "verified") where.push("b.is_verified");
  else if (v === "unverified") where.push("NOT b.is_verified");
  else if (v === "pending") where.push(`${OPEN_REQUEST} IS NOT NULL`);
  else if (v !== "all") throw core.fail(400, "Unknown verification filter.");
  if (/^[a-z]{2,20}$/.test(String(query.category || ""))) where.push(`b.category = ${add(query.category)}`);
  return { params, add, where: where.length ? `WHERE ${where.join(" AND ")}` : "" };
}

router.get("/businesses", core.requirePermission("businesses.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query);
  const { params, add, where } = buildFilter(req.query);
  const order = SORTS[req.query.sort] || SORTS.updated;
  const from = "FROM business_profiles b JOIN users u ON u.id = b.user_id";
  const [rows, count] = await Promise.all([
    db.query(`SELECT ${LIST_COLUMNS} ${from} ${where} ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add(offset)}`, params),
    db.query(`SELECT COUNT(*)::int AS total ${from} ${where}`, params.slice(0, params.length - 2))
  ]);
  return res.json({ businesses: rows.rows, pagination: core.pagination(page, limit, count.rows[0].total), labels: { status: STATUS_LABELS, request: REQUEST_LABELS } });
}));

router.get("/businesses/export.csv", core.requirePermission("businesses.read"), core.asyncRoute(async (req, res) => {
  const { params, where } = buildFilter(req.query);
  const rows = await db.query(`SELECT ${LIST_COLUMNS} FROM business_profiles b JOIN users u ON u.id = b.user_id ${where} ORDER BY b.created_at DESC LIMIT 10000`, params);
  await core.audit(req, { action: "businesses.exported", targetType: "business", details: { filters: req.query, rows: rows.rowCount } });
  core.sendCsv(res, `galaxy-businesses-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: "Business ID", key: "id" }, { label: "Name", key: "name" }, { label: "Owner", value: (r) => `@${r.username}` },
    { label: "Category", key: "category" }, { label: "City", key: "city" }, { label: "Country", key: "country" },
    { label: "Status", key: "status" }, { label: "Verified", value: (r) => (r.is_verified ? "yes" : "no") },
    { label: "Listed on Discover", value: (r) => (r.is_listed ? "yes" : "no") }, { label: "Rating", key: "rating" },
    { label: "Reviews", key: "review_count" }, { label: "Open reports", key: "open_report_count" }, { label: "Created", key: "created_at" }
  ], rows.rows);
}));

async function loadBusiness(id) {
  if (!core.isUuid(id)) throw core.fail(400, "Invalid business ID.");
  const r = await db.query(
    `SELECT ${LIST_COLUMNS}, b.description, b.phone, b.whatsapp, b.website, b.address, b.hours,
            va.display_name AS verified_by_name, sa.display_name AS status_changed_by_name,
            (SELECT COUNT(*) FROM business_saves s WHERE s.business_id = b.user_id)::int AS save_count,
            (SELECT COUNT(*) FROM business_posts p WHERE p.business_id = b.user_id)::int AS post_count
     FROM business_profiles b JOIN users u ON u.id = b.user_id
     LEFT JOIN admin_accounts va ON va.id = b.verified_by
     LEFT JOIN admin_accounts sa ON sa.id = b.status_changed_by
     WHERE b.user_id = $1`, [id]).catch(async (error) => {
    // business_posts may not exist on older databases.
    if (error.code !== "42P01") throw error;
    return db.query(`SELECT ${LIST_COLUMNS}, b.description, b.phone, b.whatsapp, b.website, b.address, b.hours, NULL AS verified_by_name,
                       NULL AS status_changed_by_name, 0 AS save_count, 0 AS post_count
                     FROM business_profiles b JOIN users u ON u.id = b.user_id WHERE b.user_id = $1`, [id]);
  });
  if (!r.rowCount) throw core.fail(404, "Business not found. The owner may have deleted it.");
  return r.rows[0];
}

const EVENT_COLUMNS = `e.id, e.request_id, e.document_id, e.actor_type, e.action, e.previous_status, e.new_status, e.reason, e.details, e.created_at,
  a.display_name AS admin_name, ou.username AS owner_username`;
const EVENT_FROM = `FROM business_admin_events e LEFT JOIN admin_accounts a ON a.id = e.actor_admin_id LEFT JOIN users ou ON ou.id = e.actor_user_id`;

router.get("/businesses/:id", core.requirePermission("businesses.read"), core.asyncRoute(async (req, res) => {
  const business = await loadBusiness(req.params.id);
  const [requests, events, reports] = await Promise.all([
    db.query(
      `SELECT vr.id, vr.status, vr.legal_name, vr.submitted_at, vr.updated_at, vr.reviewed_at, vr.decision_reason,
              (SELECT COUNT(*) FROM business_verification_documents d WHERE d.request_id = vr.id)::int AS document_count
       FROM business_verification_requests vr WHERE vr.business_id = $1 ORDER BY vr.submitted_at DESC LIMIT 20`, [business.id]),
    db.query(`SELECT ${EVENT_COLUMNS} ${EVENT_FROM} WHERE e.business_id = $1 ORDER BY e.created_at DESC LIMIT 100`, [business.id]),
    can(req.admin, "moderation.read")
      ? db.query(`SELECT r.id, r.reason, r.status, r.priority, r.created_at FROM user_reports r
                  WHERE r.target_type = 'business' AND r.target_id = $1 ORDER BY r.created_at DESC LIMIT 20`, [business.id])
      : { rows: [] }
  ]);
  return res.json({ business, requests: requests.rows, events: events.rows, reports: reports.rows, labels: { status: STATUS_LABELS, request: REQUEST_LABELS } });
}));

// Status changes. Restricted and suspended businesses are hidden from
// Discover, search and the feed; suspended owners also can't edit or post.
const STATUS_MESSAGES = {
  restricted: (name, reason) => `${name} is hidden from Discover for now. Reason: ${reason}`,
  suspended: (name, reason) => `${name} has been suspended on Galaxy Discover. Reason: ${reason}`,
  active: (name) => `${name} is active on Galaxy Discover again.`
};
router.post("/businesses/:id/status", core.requireAllowedOrigin, core.requirePermission("businesses.suspend"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid business ID." });
  const next = String(req.body?.status || "");
  if (!STATUS_LABELS[next]) return res.status(400).json({ error: "Choose active, restricted or suspended." });
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  const client = await db.connect();
  let b;
  try {
    await client.query("BEGIN");
    b = (await client.query("SELECT user_id, name, status FROM business_profiles WHERE user_id = $1 FOR UPDATE", [req.params.id])).rows[0];
    if (!b) throw core.fail(404, "Business not found.");
    if (b.status === next) throw core.fail(409, `This business is already ${STATUS_LABELS[next].toLowerCase()}.`);
    await client.query(
      `UPDATE business_profiles SET status = $2, status_reason = $3, status_changed_at = NOW(), status_changed_by = $4, updated_at = NOW() WHERE user_id = $1`,
      [b.user_id, next, next === "active" ? null : reason, req.admin.id]);
    await logEvent(client, { businessId: b.user_id, actorType: "admin", adminId: req.admin.id, action: "business.status_changed", previous: b.status, next, reason });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await core.notifyUser(b.user_id, STATUS_MESSAGES[next](b.name, reason), { kind: `business_${next}`, business_id: b.user_id });
  await core.audit(req, { action: `business.${next === "active" ? "reinstated" : next}`, targetType: "business", targetId: b.user_id, reason, details: { previous: b.status, next } });
  return res.json({ business: await loadBusiness(b.user_id) });
}));

router.post("/businesses/:id/verification/revoke", core.requireAllowedOrigin, core.requirePermission("businesses.verify"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid business ID." });
  const { reason, error } = core.readReason(req.body);
  if (error) return res.status(400).json({ error });
  const client = await db.connect();
  let b;
  try {
    await client.query("BEGIN");
    b = (await client.query("SELECT user_id, name, is_verified FROM business_profiles WHERE user_id = $1 FOR UPDATE", [req.params.id])).rows[0];
    if (!b) throw core.fail(404, "Business not found.");
    if (!b.is_verified) throw core.fail(409, "This business isn't verified.");
    await client.query("UPDATE business_profiles SET is_verified = FALSE, verified_at = NULL, verified_by = NULL, updated_at = NOW() WHERE user_id = $1", [b.user_id]);
    await logEvent(client, { businessId: b.user_id, actorType: "admin", adminId: req.admin.id, action: "verification.revoked", previous: "verified", next: "unverified", reason });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await core.notifyUser(b.user_id, `${b.name} is no longer verified. Reason: ${reason}`, { kind: "business_verification_revoked", business_id: b.user_id });
  await core.audit(req, { action: "business.verification_revoked", targetType: "business", targetId: b.user_id, reason });
  return res.json({ business: await loadBusiness(b.user_id) });
}));

// ---------- Verification requests ----------
const REQUEST_COLUMNS = `vr.id, vr.business_id, vr.status, vr.legal_name, vr.registration_number, vr.registration_country, vr.owner_note,
  vr.info_request, vr.decision_reason, vr.assigned_to, vr.reviewed_at, vr.submitted_at, vr.updated_at,
  b.name AS business_name, b.category, b.city, b.country, b.is_verified, b.status AS business_status,
  u.username, u.display_name, u.avatar_url, aa.display_name AS assignee_name, ra.display_name AS reviewer_name,
  (SELECT COUNT(*) FROM business_verification_documents d WHERE d.request_id = vr.id)::int AS document_count,
  (SELECT COUNT(*) FROM business_verification_documents d WHERE d.request_id = vr.id AND d.review_status = 'pending')::int AS pending_document_count`;
const REQUEST_FROM = `FROM business_verification_requests vr
  JOIN business_profiles b ON b.user_id = vr.business_id JOIN users u ON u.id = b.user_id
  LEFT JOIN admin_accounts aa ON aa.id = vr.assigned_to LEFT JOIN admin_accounts ra ON ra.id = vr.reviewed_by`;

router.get("/business-verification/requests", core.requirePermission("businesses.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query);
  const params = [];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const where = [];
  const status = String(req.query.status || "open_all");
  if (status === "open_all") where.push(`vr.status = ANY(${add(OPEN)})`);
  else if (REQUEST_LABELS[status]) where.push(`vr.status = ${add(status)}`);
  else if (status !== "all") return res.status(400).json({ error: "Unknown status filter." });
  if (req.query.assigned === "me") where.push(`vr.assigned_to = ${add(req.admin.id)}`);
  else if (req.query.assigned === "none") where.push("vr.assigned_to IS NULL");
  const q = String(req.query.q || "").trim().slice(0, 100);
  if (q) {
    const like = add(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
    where.push(`(b.name ILIKE ${like} OR vr.legal_name ILIKE ${like} OR u.username ILIKE ${like} OR vr.registration_number ILIKE ${like})`);
  }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const order = req.query.sort === "newest" ? "vr.submitted_at DESC" : "vr.submitted_at ASC";
  const [rows, count] = await Promise.all([
    db.query(`SELECT ${REQUEST_COLUMNS} ${REQUEST_FROM} ${w} ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add(offset)}`, params),
    db.query(`SELECT COUNT(*)::int AS total ${REQUEST_FROM} ${w}`, params.slice(0, params.length - 2))
  ]);
  return res.json({ requests: rows.rows, pagination: core.pagination(page, limit, count.rows[0].total), labels: REQUEST_LABELS });
}));

router.get("/business-verification/assignees", core.requirePermission("businesses.read"), core.asyncRoute(async (_req, res) => {
  const r = await db.query(
    `SELECT DISTINCT a.id, a.display_name FROM admin_accounts a
     JOIN admin_account_roles ar ON ar.admin_id = a.id JOIN admin_roles ro ON ro.id = ar.role_id
     LEFT JOIN admin_role_permissions rp ON rp.role_id = ro.id LEFT JOIN admin_permissions p ON p.id = rp.permission_id
     WHERE a.is_active AND (ro.name = 'super_admin' OR p.name = 'businesses.verify') ORDER BY a.display_name`);
  return res.json({ assignees: r.rows });
}));

async function loadRequest(id, conn = db) {
  if (!core.isUuid(id)) throw core.fail(400, "Invalid request ID.");
  const r = await conn.query(`SELECT ${REQUEST_COLUMNS} ${REQUEST_FROM} WHERE vr.id = $1`, [id]);
  if (!r.rowCount) throw core.fail(404, "Verification request not found.");
  return r.rows[0];
}

router.get("/business-verification/requests/:id", core.requirePermission("businesses.read"), core.asyncRoute(async (req, res) => {
  const request = await loadRequest(req.params.id);
  const canSeeDocs = can(req.admin, "businesses.verify");
  const [docs, events, earlier] = await Promise.all([
    db.query(`SELECT ${DOC_COLUMNS}, a.display_name AS reviewer_name FROM business_verification_documents d
              LEFT JOIN admin_accounts a ON a.id = d.reviewed_by WHERE d.request_id = $1 ORDER BY d.uploaded_at`, [request.id]),
    db.query(`SELECT ${EVENT_COLUMNS} ${EVENT_FROM} WHERE e.request_id = $1 ORDER BY e.created_at DESC LIMIT 100`, [request.id]),
    db.query(`SELECT id, status, submitted_at, decision_reason FROM business_verification_requests
              WHERE business_id = $1 AND id <> $2 ORDER BY submitted_at DESC LIMIT 10`, [request.business_id, request.id])
  ]);
  return res.json({
    request, documents: docs.rows, can_view_documents: canSeeDocs, events: events.rows, earlier: earlier.rows,
    labels: REQUEST_LABELS, doc_labels: DOC_LABELS
  });
}));

// Streams a document to an administrator who can verify businesses. The
// file never has a public address; each view is written to the audit log.
router.get("/business-verification/documents/:id/file", core.requirePermission("businesses.verify"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid document ID." });
  const r = await db.query("SELECT id, request_id, business_id, file_name, mime_type, content FROM business_verification_documents WHERE id = $1", [req.params.id]);
  const d = r.rows[0];
  if (!d) return res.status(404).json({ error: "Document not found." });
  await core.audit(req, { action: "business.document_viewed", targetType: "business", targetId: d.business_id, details: { document: d.id, request: d.request_id, file: d.file_name } });
  res.set({
    "Content-Type": d.mime_type,
    "Content-Length": d.content.length,
    "Content-Disposition": `inline; filename="${encodeURIComponent(d.file_name)}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    "Cache-Control": "no-store, private"
  });
  return res.end(d.content);
}));

// Take a request (assign) and/or start reviewing it.
router.patch("/business-verification/requests/:id", core.requireAllowedOrigin, core.requirePermission("businesses.verify"), core.asyncRoute(async (req, res) => {
  const body = req.body || {};
  const client = await db.connect();
  const changes = {};
  let r;
  try {
    await client.query("BEGIN");
    r = await loadRequest(req.params.id, client);
    await client.query("SELECT 1 FROM business_verification_requests WHERE id = $1 FOR UPDATE", [r.id]);
    if (!OPEN.includes(r.status)) throw core.fail(409, "This request is closed.");
    if (body.assigned_to !== undefined && (body.assigned_to || null) !== (r.assigned_to || null)) {
      if (body.assigned_to && !core.isUuid(body.assigned_to)) throw core.fail(400, "Invalid assignee.");
      if (body.assigned_to) {
        const ok = await client.query("SELECT 1 FROM admin_accounts WHERE id = $1 AND is_active", [body.assigned_to]);
        if (!ok.rowCount) throw core.fail(400, "That administrator isn't active.");
      }
      await client.query("UPDATE business_verification_requests SET assigned_to = $2, updated_at = NOW() WHERE id = $1", [r.id, body.assigned_to || null]);
      changes.assigned_to = [r.assigned_to, body.assigned_to || null];
      await logEvent(client, { businessId: r.business_id, requestId: r.id, actorType: "admin", adminId: req.admin.id, action: "verification.assigned", previous: r.status, next: r.status, details: { assigned_to: body.assigned_to || null } });
    }
    if (body.status === "in_review" && r.status === "pending") {
      await client.query("UPDATE business_verification_requests SET status = 'in_review', assigned_to = COALESCE(assigned_to, $2), updated_at = NOW() WHERE id = $1", [r.id, req.admin.id]);
      changes.status = [r.status, "in_review"];
      await logEvent(client, { businessId: r.business_id, requestId: r.id, actorType: "admin", adminId: req.admin.id, action: "verification.review_started", previous: r.status, next: "in_review" });
    } else if (body.status !== undefined && body.status !== r.status) {
      throw core.fail(409, "Use approve, reject or ask for more information to change this request.");
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (Object.keys(changes).length) await core.audit(req, { action: "business_verification.updated", targetType: "business", targetId: r.business_id, details: { request: r.id, ...changes } });
  return res.json({ request: await loadRequest(r.id) });
}));

router.post("/business-verification/documents/:id/review", core.requireAllowedOrigin, core.requirePermission("businesses.verify"), core.asyncRoute(async (req, res) => {
  if (!core.isUuid(req.params.id)) return res.status(400).json({ error: "Invalid document ID." });
  const decision = String(req.body?.decision || "");
  if (!["accepted", "rejected"].includes(decision)) return res.status(400).json({ error: "Choose accept or reject." });
  const note = String(req.body?.note || "").trim().slice(0, 500);
  if (decision === "rejected" && note.length < 3) return res.status(400).json({ error: "Say why the document was rejected (the owner sees this)." });
  const client = await db.connect();
  let d;
  try {
    await client.query("BEGIN");
    d = (await client.query(
      `SELECT d.id, d.request_id, d.business_id, d.file_name, d.doc_type, d.review_status, vr.status AS request_status
       FROM business_verification_documents d JOIN business_verification_requests vr ON vr.id = d.request_id
       WHERE d.id = $1 FOR UPDATE OF d, vr`, [req.params.id])).rows[0];
    if (!d) throw core.fail(404, "Document not found.");
    if (!OPEN.includes(d.request_status)) throw core.fail(409, "This request is closed, so its documents can't be changed.");
    await client.query(
      "UPDATE business_verification_documents SET review_status = $2, review_note = $3, reviewed_by = $4, reviewed_at = NOW() WHERE id = $1",
      [d.id, decision, note || null, req.admin.id]);
    // Reviewing a document starts the review if nobody had.
    if (d.request_status === "pending") {
      await client.query("UPDATE business_verification_requests SET status = 'in_review', assigned_to = COALESCE(assigned_to, $2), updated_at = NOW() WHERE id = $1", [d.request_id, req.admin.id]);
      await logEvent(client, { businessId: d.business_id, requestId: d.request_id, actorType: "admin", adminId: req.admin.id, action: "verification.review_started", previous: "pending", next: "in_review" });
    }
    await logEvent(client, {
      businessId: d.business_id, requestId: d.request_id, documentId: d.id, actorType: "admin", adminId: req.admin.id,
      action: `document.${decision}`, previous: d.review_status, next: decision, reason: note || null, details: { file: d.file_name, type: d.doc_type }
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await core.audit(req, { action: `business.document_${decision}`, targetType: "business", targetId: d.business_id, reason: note || null, details: { document: d.id, request: d.request_id, previous: d.review_status } });
  const doc = await db.query(`SELECT ${DOC_COLUMNS} FROM business_verification_documents d WHERE d.id = $1`, [d.id]);
  return res.json({ document: doc.rows[0] });
}));

// Approve, reject, or send back to the owner for more information.
router.post("/business-verification/requests/:id/decision", core.requireAllowedOrigin, core.requirePermission("businesses.verify"), core.asyncRoute(async (req, res) => {
  const decision = String(req.body?.decision || "");
  if (!["approve", "reject", "needs_info"].includes(decision)) return res.status(400).json({ error: "Choose approve, reject or ask for more information." });
  const { reason, error } = core.readReason(req.body, { required: decision !== "approve", max: 1000 });
  if (error) return res.status(400).json({ error: decision === "needs_info" ? "Say what the owner needs to send (at least 3 characters)." : error });
  const client = await db.connect();
  let r;
  const next = { approve: "approved", reject: "rejected", needs_info: "needs_info" }[decision];
  try {
    await client.query("BEGIN");
    r = await loadRequest(req.params.id, client);
    await client.query("SELECT 1 FROM business_verification_requests WHERE id = $1 FOR UPDATE", [r.id]);
    if (!OPEN.includes(r.status)) throw core.fail(409, "This request is already closed.");
    if (decision === "needs_info" && r.status === "needs_info") throw core.fail(409, "You're already waiting for the owner.");
    if (decision === "approve") {
      const docs = (await client.query("SELECT review_status FROM business_verification_documents WHERE request_id = $1", [r.id])).rows;
      if (docs.some((x) => x.review_status === "pending")) throw core.fail(409, "Review every document before approving.");
      if (!docs.some((x) => x.review_status === "accepted")) throw core.fail(409, "Accept at least one document before approving.");
      if (r.business_status === "suspended") throw core.fail(409, "Reinstate this business before verifying it.");
      await client.query("UPDATE business_profiles SET is_verified = TRUE, verified_at = NOW(), verified_by = $2, updated_at = NOW() WHERE user_id = $1", [r.business_id, req.admin.id]);
    }
    const closing = decision !== "needs_info";
    await client.query(
      `UPDATE business_verification_requests SET status = $2, updated_at = NOW(),
         info_request = CASE WHEN $3 THEN $4 ELSE info_request END,
         decision_reason = CASE WHEN $5 THEN $4 ELSE decision_reason END,
         reviewed_by = CASE WHEN $5 THEN $6::uuid ELSE reviewed_by END,
         reviewed_at = CASE WHEN $5 THEN NOW() ELSE reviewed_at END,
         assigned_to = COALESCE(assigned_to, $6::uuid)
       WHERE id = $1`,
      [r.id, next, decision === "needs_info", reason || null, closing, req.admin.id]);
    await logEvent(client, {
      businessId: r.business_id, requestId: r.id, actorType: "admin", adminId: req.admin.id,
      action: { approve: "verification.approved", reject: "verification.rejected", needs_info: "verification.info_requested" }[decision],
      previous: r.status, next, reason: reason || null
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const messages = {
    approve: `${r.business_name} is now verified on Galaxy Discover.`,
    reject: `Your verification request for ${r.business_name} wasn't approved. Reason: ${reason}`,
    needs_info: `Galaxy needs more information to verify ${r.business_name}: ${reason}`
  };
  await core.notifyUser(r.business_id, messages[decision], { kind: `business_verification_${next}`, business_id: r.business_id, request_id: r.id });
  await core.audit(req, { action: `business.verification_${next}`, targetType: "business", targetId: r.business_id, reason: reason || null, details: { request: r.id, previous: r.status } });
  return res.json({ request: await loadRequest(r.id) });
}));

module.exports = router;
