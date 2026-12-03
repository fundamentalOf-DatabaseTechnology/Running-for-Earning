const mongoose = require('mongoose');

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    description: {
      type: String,
      trim: true
    },
    imageUrl: {
      type: String,
      trim: true
    },
    pointsCost: {
      type: Number,
      required: true,
      min: 1
    },
    stock: {
      type: Number,
      default: 0,
      min: 0
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  { timestamps: true }
);

// Supports the runner catalogue query: active products with stock, cheapest first.
productSchema.index({ isActive: 1, stock: 1, pointsCost: 1 });

module.exports = mongoose.model('Product', productSchema);
