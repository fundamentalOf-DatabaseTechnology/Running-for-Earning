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
    },
    // Hash chain: each entry commits to the previous one, so editing or
    // removing history invalidates every hash after it.
    prevHash: {
      type: String,
      required: true
    },
    currentHash: {
      type: String,
      required: true,
      unique: true
    },
    // Reserved for a future proof-of-work scheme; not part of the hash today.
    nonce: {
      type: Number,
      default: 0
    }
  },
  { timestamps: true }
);

// Supports "latest entries for a user" and balance aggregation.
pointLedgerSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('PointLedger', pointLedgerSchema);
