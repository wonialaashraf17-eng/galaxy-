const express = require("express");
const pool = require("../database/db");
const { requireUser } = require("../chat");

const router = express.Router({ mergeParams: true });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CURRENCIES = new Set(["UGX", "USD", "KES", "TZS", "RWF", "EUR", "GBP"]);

function safeImageUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(String(value).trim());
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// Public product / menu catalog for a listed business.
router.get("/", async (req, res) => {
  const businessId = String(req.params.businessId || "").trim();
  if (!UUID_RE.test(businessId)) {
    return res.status(400).json({ error: "Invalid business ID." });
  }

  try {
    // Hidden items and non-public listings are only visible to the owner.
    let includeUnavailable = false;
    if (req.query.all === "1") {
      const { findUser } = require("../business");
      const viewer = await findUser(req).catch(() => null);
      includeUnavailable = Boolean(viewer && viewer.id === businessId);
    }
    const result = await pool.query(
      `SELECT p.id, p.business_id, p.name, p.description, p.price_amount, p.currency,
              p.image_url, p.is_available, p.sort_order, p.created_at, p.updated_at
       FROM business_products p
       JOIN business_profiles b ON b.user_id = p.business_id
       WHERE p.business_id = $1
         AND ((b.is_listed = TRUE AND b.status = 'active') OR $2 = TRUE)
         AND (p.is_available = TRUE OR $2 = TRUE)
       ORDER BY p.sort_order ASC, p.created_at DESC
       LIMIT 100`,
      [businessId, includeUnavailable]
    );
    return res.json({ products: result.rows });
  } catch (error) {
    console.error("List business products failed:", error.message);
    return res.status(500).json({ error: "Could not load catalog." });
  }
});

// Add a product or menu item (business owner only).
router.post("/", requireUser, async (req, res) => {
  const businessId = String(req.params.businessId || "").trim();
  if (!UUID_RE.test(businessId)) {
    return res.status(400).json({ error: "Invalid business ID." });
  }
  if (businessId !== req.user.id) {
    return res.status(403).json({ error: "Only the business owner can manage this catalog." });
  }

  const name = String(req.body.name || "").trim();
  const description = String(req.body.description || "").trim().slice(0, 600);
  const priceAmount = Number(req.body.price_amount ?? req.body.price);
  const currency = String(req.body.currency || "UGX").trim().toUpperCase();
  const imageUrl = safeImageUrl(req.body.image_url);
  const sortOrder = Math.trunc(Number(req.body.sort_order) || 0);

  if (!name || name.length > 120) {
    return res.status(400).json({ error: "Enter a product name (1–120 characters)." });
  }
  if (!Number.isFinite(priceAmount) || priceAmount < 0) {
    return res.status(400).json({ error: "Enter a valid non-negative price." });
  }
  if (!CURRENCIES.has(currency)) {
    return res.status(400).json({ error: "Unsupported currency." });
  }

  try {
    const result = await pool.query(
      `INSERT INTO business_products
         (business_id, name, description, price_amount, currency, image_url, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, business_id, name, description, price_amount, currency, image_url, is_available, sort_order, created_at, updated_at`,
      [businessId, name, description, priceAmount, currency, imageUrl, sortOrder]
    );
    return res.status(201).json({ product: result.rows[0] });
  } catch (error) {
    console.error("Create business product failed:", error.message);
    return res.status(500).json({ error: "Could not add product." });
  }
});

// Update a product or menu item (business owner only).
router.patch("/:productId", requireUser, async (req, res) => {
  const businessId = String(req.params.businessId || "").trim();
  const productId = String(req.params.productId || "").trim();
  if (!UUID_RE.test(businessId) || !UUID_RE.test(productId)) {
    return res.status(400).json({ error: "Invalid ID." });
  }
  if (businessId !== req.user.id) {
    return res.status(403).json({ error: "Only the business owner can manage this catalog." });
  }

  const updates = [];
  const params = [];
  const push = (col, val) => {
    params.push(val);
    updates.push(`${col} = $${params.length}`);
  };

  if (req.body.name !== undefined) {
    const name = String(req.body.name || "").trim();
    if (!name || name.length > 120) return res.status(400).json({ error: "Invalid product name." });
    push("name", name);
  }
  if (req.body.description !== undefined) {
    push("description", String(req.body.description || "").trim().slice(0, 600));
  }
  if (req.body.price_amount !== undefined || req.body.price !== undefined) {
    const price = Number(req.body.price_amount ?? req.body.price);
    if (!Number.isFinite(price) || price < 0) return res.status(400).json({ error: "Invalid price." });
    push("price_amount", price);
  }
  if (req.body.currency !== undefined) {
    const currency = String(req.body.currency || "").trim().toUpperCase();
    if (!CURRENCIES.has(currency)) return res.status(400).json({ error: "Unsupported currency." });
    push("currency", currency);
  }
  if (req.body.image_url !== undefined) {
    push("image_url", safeImageUrl(req.body.image_url));
  }
  if (req.body.is_available !== undefined) {
    push("is_available", Boolean(req.body.is_available));
  }
  if (req.body.sort_order !== undefined) {
    push("sort_order", Math.trunc(Number(req.body.sort_order) || 0));
  }

  if (!updates.length) {
    return res.status(400).json({ error: "Nothing to update." });
  }
  updates.push("updated_at = NOW()");
  params.push(productId, businessId);

  try {
    const result = await pool.query(
      `UPDATE business_products
       SET ${updates.join(", ")}
       WHERE id = $${params.length - 1} AND business_id = $${params.length}
       RETURNING id, business_id, name, description, price_amount, currency, image_url, is_available, sort_order, created_at, updated_at`,
      params
    );
    if (!result.rowCount) {
      return res.status(404).json({ error: "Product not found." });
    }
    return res.json({ product: result.rows[0] });
  } catch (error) {
    console.error("Update business product failed:", error.message);
    return res.status(500).json({ error: "Could not update product." });
  }
});

// Delete a product or menu item (business owner only).
router.delete("/:productId", requireUser, async (req, res) => {
  const businessId = String(req.params.businessId || "").trim();
  const productId = String(req.params.productId || "").trim();
  if (!UUID_RE.test(businessId) || !UUID_RE.test(productId)) {
    return res.status(400).json({ error: "Invalid ID." });
  }
  if (businessId !== req.user.id) {
    return res.status(403).json({ error: "Only the business owner can manage this catalog." });
  }

  try {
    const result = await pool.query(
      `DELETE FROM business_products WHERE id = $1 AND business_id = $2 RETURNING id`,
      [productId, businessId]
    );
    if (!result.rowCount) {
      return res.status(404).json({ error: "Product not found." });
    }
    return res.json({ ok: true });
  } catch (error) {
    console.error("Delete business product failed:", error.message);
    return res.status(500).json({ error: "Could not delete product." });
  }
});

module.exports = router;
