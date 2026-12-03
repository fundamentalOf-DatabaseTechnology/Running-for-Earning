const mongoose = require('mongoose');

const activitySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    distanceKm: {
      type: Number,
      required: true,
      min: 0
    },
    durationMinutes: {
      type: Number,
      required: true,
      min: 0
    },
    averagePace: {
      type: String,
      trim: true
    },
    // GPS track stored as a single GeoJSON object (LineString or Feature),
    // instead of a separate collection of points.
    routeGeoJSON: {
      type: Object
    },
    images: {
      type: [String],
      default: []
    }
  },
  { timestamps: true }
);

// Supports the "recent activities for a user" query.
activitySchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('Activity', activitySchema);
