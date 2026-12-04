const mongoose = require('mongoose');

const userBadgeSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    badgeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Badge',
      required: true,
      index: true
    },
    // Set when the badge was earned at an event (organizer check-in).
    eventId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Event'
    },
    awardedAt: {
      type: Date,
      default: Date.now
    }
  },
  { timestamps: true }
);

// A user earns a given badge only once.
userBadgeSchema.index({ userId: 1, badgeId: 1 }, { unique: true });

// Supports "badges earned at this event" and the newest-first profile list.
userBadgeSchema.index({ userId: 1, awardedAt: -1 });

module.exports = mongoose.model('UserBadge', userBadgeSchema);
