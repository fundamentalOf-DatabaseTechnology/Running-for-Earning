const mongoose = require('mongoose');

const redemptionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true
    },
    pointsSpent: {
      type: Number,
      required: true,
      min: 1
    },
    // Client-generated retry token: a repeated request returns the first
    // redemption instead of spending points twice.
    idempotencyKey: {
      type: String,
      required: true,
      trim: true
    },
    voucherCode: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true
    },
    usedAt: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: ['active', 'used', 'expired'],
      default: 'active'
    }
  },
  { timestamps: true }
);

// One redemption per retry token, enforced by the database so two concurrent
// attempts cannot both insert.
redemptionSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true });

// Supports the "my redemptions, newest first" query.
redemptionSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('Redemption', redemptionSchema);
