const mongoose = require('mongoose');

const CHAT_KINDS = ['direct', 'group', 'organization'];

/** Canonical "a:b" key for a pair of user ids, so a room is unique per pair. */
function pairKeyFor(firstUserId, secondUserId) {
  return [String(firstUserId), String(secondUserId)].sort().join(':');
}

const chatSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: CHAT_KINDS,
      default: 'direct',
      required: true,
      index: true
    },
    participants: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true
        }
      ],
      validate: {
        // Kind-specific arity is checked in the hook below; a fresh club can
        // legitimately start with only its manager in the room.
        validator: (value) => Array.isArray(value) && value.length >= 1,
        message: 'A chat needs at least one participant'
      }
    },
    // Only groups and club chats carry a title; direct chats are labelled with
    // the other participant.
    name: {
      type: String,
      trim: true,
      default: null
    },
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      default: null
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    // Unique multikey indexes do not work for participant sets, so a single
    // sorted/uniqueness key is what keeps one room per pair, per org, etc.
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

// Derived from the participants so the invariant holds for every writer.
chatSchema.statics.pairKeyFor = pairKeyFor;

/**
 * Direct chats get the sorted pair key, club chats the org id (one room per
 * club), and ad-hoc groups a random token so the unique index still applies.
 */
chatSchema.pre('validate', function setPairKey() {
  const participants = this.participants ?? [];

  if (this.kind === 'direct') {
    if (participants.length !== 2) {
      this.invalidate('participants', 'A direct chat needs exactly two participants');
      return;
    }

    this.pairKey = pairKeyFor(participants[0], participants[1]);
    return;
  }

  if (this.kind === 'organization') {
    if (!this.organizationId) {
      this.invalidate('organizationId', 'A club chat needs an organization');
      return;
    }

    this.pairKey = `org:${String(this.organizationId)}`;
    return;
  }

  if (participants.length < 2) {
    this.invalidate('participants', 'A group chat needs at least two participants');
    return;
  }

  if (!this.pairKey) {
    this.pairKey = `group:${new mongoose.Types.ObjectId().toString()}`;
  }
});

// Inbox lookup ("my chats, newest first") and per-user membership checks.
chatSchema.index({ participants: 1, updatedAt: -1 });

module.exports = mongoose.model('Chat', chatSchema);
module.exports.CHAT_KINDS = CHAT_KINDS;
