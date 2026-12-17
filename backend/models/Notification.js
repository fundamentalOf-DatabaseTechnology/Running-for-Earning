const mongoose = require('mongoose');

/**
 * In-app notification. Written by `utils/notifications.js`, which also pushes it
 * over Socket.io (online) or FCM (offline).
 */
const notificationSchema = new mongoose.Schema(
  {
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    // What produced it; the client uses this to pick an icon and a route.
    type: {
      type: String,
      enum: ['comment', 'badge', 'redemption', 'message', 'system'],
      default: 'system',
      required: true
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120
    },
    body: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500
    },
    // Small routing payload (activityId, badgeId, voucherCode, ...). Kept flat
    // and string-only so it can be reused verbatim as FCM `data`.
    data: {
      type: Map,
      of: String,
      default: () => new Map()
    },
    readAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

// Inbox listing: newest first, per recipient.
notificationSchema.index({ recipientId: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', notificationSchema);
