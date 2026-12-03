const express = require('express');
const mongoose = require('mongoose');
const Product = require('../models/Product');
const Redemption = require('../models/Redemption');
const User = require('../models/User');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

const releaseStock = (productId) =>
  Product.updateOne({ _id: productId }, { $inc: { stock: 1 } });

const refundPoints = (userId, points) =>
  User.updateOne({ _id: userId }, { $inc: { points } });

// POST /api/redemptions — spend points on a product.
router.post('/', requireAuth, requireRole('runner'), async (req, res) => {
  const { productId } = req.body || {};

  if (!mongoose.isValidObjectId(productId)) {
    return res.status(400).json({ message: 'productId must be a valid product id' });
  }

  try {
    const product = await Product.findOne({ _id: productId, isActive: true });

    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    // Reserve one unit first so concurrent redemptions cannot oversell.
    const reservedProduct = await Product.findOneAndUpdate(
      { _id: product._id, isActive: true, stock: { $gt: 0 } },
      { $inc: { stock: -1 } },
      { returnDocument: 'after' }
    );

    if (!reservedProduct) {
      return res.status(409).json({ message: 'Product is out of stock' });
    }

    const pointsCost = reservedProduct.pointsCost;

    // Checking the balance in the update filter makes the test and the
    // deduction a single atomic step, so points can never go negative.
    const chargedUser = await User.findOneAndUpdate(
      { _id: req.user._id, points: { $gte: pointsCost } },
      { $inc: { points: -pointsCost } },
      { returnDocument: 'after' }
    );

    if (!chargedUser) {
      await releaseStock(reservedProduct._id);
      return res.status(400).json({ message: 'Not enough points to redeem this product' });
    }

    let redemption;
    try {
      redemption = await Redemption.create({
        userId: chargedUser._id,
        productId: reservedProduct._id,
        pointsSpent: pointsCost,
        status: 'completed'
      });
    } catch (err) {
      await Promise.all([
        refundPoints(chargedUser._id, pointsCost),
        releaseStock(reservedProduct._id)
      ]);
      throw err;
    }

    return res.status(201).json({
      success: true,
      remainingPoints: chargedUser.points,
      redemption
    });
  } catch (err) {
    console.error('Create redemption error:', err);
    return res.status(500).json({ message: 'Failed to redeem product' });
  }
});

// GET /api/redemptions/my — the runner's own history, newest first.
router.get('/my', requireAuth, requireRole('runner'), async (req, res) => {
  try {
    const redemptions = await Redemption.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .populate('productId', 'name imageUrl pointsCost');

    return res.json({ redemptions });
  } catch (err) {
    console.error('List redemptions error:', err);
    return res.status(500).json({ message: 'Failed to load redemptions' });
  }
});

module.exports = router;
