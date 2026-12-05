const mongoose = require('mongoose');

// GeoJSON point ([longitude, latitude]) stored as its own schema so the parent
// path can default to "absent" — a Point with no coordinates would be rejected
// by the 2dsphere index.
const coordinatesSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['Point'],
      default: 'Point'
    },
    coordinates: {
      type: [Number],
      required: true
    }
  },
  { _id: false }
);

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
    },
    // GeoJSON point so events can be shown on a map ([longitude, latitude]).
    // `default: undefined` keeps the path absent until a location is set.
    locationCoordinates: {
      type: coordinatesSchema,
      default: undefined
    },
    coverPhotoUrl: {
      type: String,
      trim: true
    },
    // Uploaded photos live in Cloudflare R2; this array keeps the references.
    photos: [
      {
        url: { type: String, required: true, trim: true },
        uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        createdAt: { type: Date, default: Date.now },
        _id: false
      }
    ]
  },
  { timestamps: true }
);

// Supports the upcoming-events query.
eventSchema.index({ date: 1 });

// Allows "events near me" queries; the point is optional so the index is sparse.
eventSchema.index({ locationCoordinates: '2dsphere' }, { sparse: true });

module.exports = mongoose.model('Event', eventSchema);
