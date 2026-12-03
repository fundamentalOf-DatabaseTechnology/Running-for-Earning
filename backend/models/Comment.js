const mongoose = require('mongoose');

const commentSchema = new mongoose.Schema(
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
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500
    }
  },
  { timestamps: true }
);

// Supports "comments for an activity, oldest first".
commentSchema.index({ activityId: 1, createdAt: 1 });

module.exports = mongoose.model('Comment', commentSchema);
