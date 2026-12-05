const mongoose = require('mongoose');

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
    //   K          = SHA256(DH(senderIdentity, recipientIdentity) ||
    //                       DH(ephemeral, recipientIdentity))
    //   ciphertext = XSalsa20-Poly1305(K, nonce, plaintext)
    //   wrappedKey = XSalsa20-Poly1305(SHA256(DH(senderIdentity, senderIdentity)),
    //                                  keyNonce, K)   <- the sender's own copy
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
    // The message key sealed for the sender so they can re-read their history.
    wrappedKey: {
      type: String,
      required: true
    },
    keyNonce: {
      type: String,
      required: true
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
