const mongoose = require('mongoose');

const badgeSchema = new mongoose.Schema(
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
    iconUrl: {
      type: String,
      trim: true
    }
  },
  { timestamps: true }
);

// `name` identifies a badge in the catalogue, so it must be unique.
badgeSchema.index({ name: 1 }, { unique: true });

module.exports = mongoose.model('Badge', badgeSchema);
