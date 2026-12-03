const mongoose = require('mongoose');

const reactionSchema = new mongoose.Schema(
  {
    activityId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Activity',
      required: true,
      index: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    type: {
      type: String,
      enum: ['like', 'clap', 'fire'],
      default: 'like'
    }
  },
  { timestamps: true }
);

// One reaction per user per activity.
reactionSchema.index({ activityId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('Reaction', reactionSchema);
