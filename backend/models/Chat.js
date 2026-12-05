const mongoose = require('mongoose');

/** Canonical "a:b" key for a pair of user ids, so a room is unique per pair. */
function pairKeyFor(firstUserId, secondUserId) {
  return [String(firstUserId), String(secondUserId)].sort().join(':');
}

const chatSchema = new mongoose.Schema(
  {
    participants: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true
        }
      ],
      validate: {
        validator: (value) => Array.isArray(value) && value.length === 2,
        message: 'A chat has exactly two participants'
      }
    },
    // Unique multikey indexes do not work for pairs (each user id may appear in
    // many rooms), so the sorted pair string is what enforces one room per pair.
    pairKey: {
      type: String,
      required: true,
      unique: true
    },
    lastMessage: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null
    }
  },
  { timestamps: true }
);

// Derived from `participants` so the invariant holds for every writer.
chatSchema.statics.pairKeyFor = pairKeyFor;

// Mongoose 9 hooks are sync/async functions — no `next` callback.
chatSchema.pre('validate', function setPairKey() {
  if (Array.isArray(this.participants) && this.participants.length === 2) {
    this.pairKey = pairKeyFor(this.participants[0], this.participants[1]);
  }
});

// Inbox lookup ("my chats, newest first") and per-user membership checks.
chatSchema.index({ participants: 1, updatedAt: -1 });

module.exports = mongoose.model('Chat', chatSchema);
