const mongoose = require('mongoose');

const splitSchema = new mongoose.Schema(
  {
    km: {
      type: Number,
      required: true,
      min: 1
    },
    pace: {
      type: String,
      required: true,
      trim: true
    }
  },
  { _id: false }
);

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
    // Derived from distance (< 1 km sprint, >= 1 km run). Sprints earn a flat
    // award subject to a daily cap; runs earn 20 points per km uncapped.
    activityType: {
      type: String,
      enum: ['run', 'sprint'],
      default: 'run',
      required: true
    },
    averagePace: {
      type: String,
      trim: true
    },
    // GPS track stored as a single GeoJSON object (LineString or Feature),
    // instead of a separate collection of points.
    routeGeoJSON: {
      type: Object,
      default: null
    },
    // One record per completed kilometre; served by GET /:id/route.
    splits: {
      type: [splitSchema],
      default: []
    },
    images: {
      type: [String],
      default: []
    },
    // Only "public" is implemented today; the other values are reserved so
    // existing documents keep validating once scoping is added.
    visibility: {
      type: String,
      enum: ['public', 'private', 'followers'],
      default: 'public',
      required: true
    },
    // Processing lifecycle. A submitted run is stored as `pending` and the
    // points/ledger work happens out of band (Kafka consumer), so the request
    // never blocks on the hash chain.
    //   pending -> processing -> completed
    //                |            \-> rejected (anti-cheat, re-checked server side)
    //                \-> failed (worker gave up)
    // `processing` exists so the consumer can *claim* a row atomically, which is
    // what makes at-least-once Kafka delivery safe (no double-awarded points).
    // `completed` is the approved/paid state — the API spec calls it "approved".
    status: {
      type: String,
      enum: ['pending', 'processing', 'completed', 'rejected', 'failed'],
      // Existing rows predate the field and are all fully processed, so the
      // default keeps them visible in feeds without a migration.
      default: 'completed',
      required: true
    },
    // Mirrors the ledger entry written for this run (0 until processed).
    earnedPoints: {
      type: Number,
      default: 0,
      min: 0
    },
    // True when a sprint completed but earned 0 points because the runner had
    // already hit the daily sprint cap. Lets the client explain the zero.
    sprintCapReached: {
      type: Boolean,
      default: false,
      required: true
    },
    processedAt: {
      type: Date,
      default: null
    },
    // Human-readable reason when `status` is `rejected` / `failed`.
    rejectionReason: {
      type: String,
      trim: true,
      default: null
    }
  },
  { timestamps: true }
);

// Supports the "recent activities for a user" query.
activitySchema.index({ userId: 1, createdAt: -1 });

// Supports the public feed query.
activitySchema.index({ visibility: 1, createdAt: -1 });

// Lets a run be listed as "still processing" without a collection scan.
activitySchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Activity', activitySchema);
