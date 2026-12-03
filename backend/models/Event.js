const mongoose = require('mongoose');

const eventSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true
    },
    description: {
      type: String,
      trim: true
    },
    date: {
      type: Date,
      required: true
    },
    location: {
      type: String,
      required: true,
      trim: true
    },
    distanceKm: {
      type: Number,
      required: true,
      min: 0
    },
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      index: true
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    // 0 means unlimited participants.
    maxParticipants: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  { timestamps: true }
);

// Supports the upcoming-events query.
eventSchema.index({ date: 1 });

module.exports = mongoose.model('Event', eventSchema);
