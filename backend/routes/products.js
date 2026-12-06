const express = require('express');
const Product = require('../models/Product');
const { requireAuth, requireRole } = require('../middleware/auth');
const { deleteStoredObject, isOwnedFileUrl } = require('../utils/storage');

const router = express.Router();

const parsePointsCost = (value) => {
  const pointsCost = Number(value);
  return Number.isFinite(pointsCost) && pointsCost >= 1 ? pointsCost : null;
};

const parseStock = (value) => {
  if (value === undefined || value === null || value === '') {
    return 0;
  }

  const stock = Number(value);
  return Number.isInteger(stock) && stock >= 0 ? stock : null;
};

const parseOptionalText = (value) => {
  if (value === undefined || value === null) {
    return null;
  }

  return typeof value === 'string' ? value.trim() : null;
};

// POST /api/products — third parties add products runners can redeem.
router.post('/', requireAuth, requireRole('third_party'), async (req, res) => {
  const { name, description, imageUrl, pointsCost, stock } = req.body || {};

  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName) {
    return res.status(400).json({ message: 'name is required' });
  }

  const parsedCost = parsePointsCost(pointsCost);
  if (parsedCost === null) {
    return res.status(400).json({ message: 'pointsCost must be a number of at least 1' });
  }

  const parsedStock = parseStock(stock);
  if (parsedStock === null) {
    return res.status(400).json({ message: 'stock must be a whole number of at least 0' });
  }

  if (description !== undefined && description !== null && typeof description !== 'string') {
    return res.status(400).json({ message: 'description must be a string' });
  }

  if (imageUrl !== undefined && imageUrl !== null && typeof imageUrl !== 'string') {
    return res.status(400).json({ message: 'imageUrl must be a string' });
  }

  try {
    const product = await Product.create({
      name: trimmedName,
      description: parseOptionalText(description) || undefined,
      imageUrl: parseOptionalText(imageUrl) || undefined,
      pointsCost: parsedCost,
      stock: parsedStock,
      createdBy: req.user._id
    });

    return res.status(201).json({ product });
  } catch (err) {
    console.error('Create product error:', err);
    return res.status(500).json({ message: 'Failed to create product' });
  }
});

// GET /api/products/mine — the caller's own catalogue (including inactive/out of stock).
router.get('/mine', requireAuth, requireRole('third_party'), async (req, res) => {
  try {
    const products = await Product.find({ createdBy: req.user._id }).sort({ createdAt: -1 });

    return res.json({ products });
  } catch (err) {
    console.error('List own products error:', err);
    return res.status(500).json({ message: 'Failed to load products' });
  }
});

// GET /api/products — catalogue of redeemable products for runners.
router.get('/', requireAuth, requireRole('runner'), async (req, res) => {
  try {
    const products = await Product.find({ isActive: true, stock: { $gt: 0 } })
      .sort({ pointsCost: 1, createdAt: -1 })
      .populate('createdBy', 'username');

    return res.json({ products });
  } catch (err) {
    console.error('List products error:', err);
    return res.status(500).json({ message: 'Failed to load products' });
  }
});

/** Only the vendor that created the product (or an admin) may change its photo. */
const canEditProduct = (product, user) =>
  String(product.createdBy) === String(user._id) || user.role === 'admin';

// PUT /api/products/:id/image — attach or replace the product photo.
router.put('/:id/image', requireAuth, requireRole('third_party', 'admin'), async (req, res) => {
  const { imageUrl } = req.body || {};

  if (typeof imageUrl !== 'string' || imageUrl.trim().length === 0) {
    return res.status(400).json({ message: 'imageUrl is required' });
  }

  let parsed;
  try {
    parsed = new URL(imageUrl.trim());
  } catch {
    return res.status(400).json({ message: 'imageUrl must be an absolute http(s) URL' });
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return res.status(400).json({ message: 'imageUrl must be an absolute http(s) URL' });
  }

  try {
    const product = await Product.findById(req.params.id);

    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    if (!canEditProduct(product, req.user)) {
      return res.status(403).json({ message: 'Only the product owner can change its photo' });
    }

    const previous = product.imageUrl;
    product.imageUrl = imageUrl.trim();
    await product.save();

    if (previous && previous !== product.imageUrl && isOwnedFileUrl(previous)) {
      await deleteStoredObject(previous);
    }

    return res.json({ success: true, product });
  } catch (err) {
    console.error('Update product image error:', err);
    return res.status(500).json({ message: 'Failed to update the product photo' });
  }
});

// DELETE /api/products/:id/image — remove the product photo.
router.delete('/:id/image', requireAuth, requireRole('third_party', 'admin'), async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);

    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    if (!canEditProduct(product, req.user)) {
      return res.status(403).json({ message: 'Only the product owner can change its photo' });
    }

    const previous = product.imageUrl;
    product.imageUrl = undefined;
    await product.save();

    if (isOwnedFileUrl(previous)) {
      await deleteStoredObject(previous);
    }

    return res.json({ success: true, product });
  } catch (err) {
    console.error('Delete product image error:', err);
    return res.status(500).json({ message: 'Failed to remove the product photo' });
  }
});

module.exports = router;
