const mongoose = require('mongoose');

const pointLedgerSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    // Positive for earnings, negative for spending.
    delta: {
      type: Number,
      required: true
    },
    reason: {
      type: String,
      required: true,
      trim: true
    }
  },
  { timestamps: true }
);

// Supports "latest entries for a user" and balance aggregation.
pointLedgerSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('PointLedger', pointLedgerSchema);
