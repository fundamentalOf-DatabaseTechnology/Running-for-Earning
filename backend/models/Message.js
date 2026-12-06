const mongoose = require('mongoose');

const wrappedKeySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    // The per-message content key, sealed to this participant's identity key.
    key: {
      type: String,
      required: true
    },
    nonce: {
      type: String,
      required: true
    }
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    chatId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Chat',
      required: true,
      index: true
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    // Messages are stored as opaque ciphertext: the server never sees plaintext.
    // Envelope produced by frontend/src/lib/e2ee.ts:
    //   direct: K = SHA512(DH(senderIdentity, recipientIdentity) ||
    //                      DH(ephemeral, recipientIdentity))[0..32]
    //           wrappedKey = K sealed to the sender's own identity key
    //   group:  K is random per message and wrapped once per participant in
    //           `wrappedKeys`, each under the same static+ephemeral DH scheme.
    scheme: {
      type: String,
      enum: ['x25519-v1'],
      default: 'x25519-v1',
      required: true
    },
    ciphertext: {
      type: String,
      required: true
    },
    nonce: {
      type: String,
      required: true
    },
    // Ephemeral public key the sender generated for this one message.
    senderKey: {
      type: String,
      required: true
    },
    // Direct chats: the message key sealed for the sender's own log.
    wrappedKey: {
      type: String,
      default: null
    },
    keyNonce: {
      type: String,
      default: null
    },
    // Groups and club chats: one sealed copy of the content key per participant.
    wrappedKeys: {
      type: [wrappedKeySchema],
      default: []
    },
    readBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
      }
    ]
  },
  { timestamps: true }
);

// Reads a conversation oldest-first.
messageSchema.index({ chatId: 1, createdAt: 1 });

module.exports = mongoose.model('Message', messageSchema);
