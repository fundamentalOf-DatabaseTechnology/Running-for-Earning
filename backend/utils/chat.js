const Chat = require('../models/Chat');

const isParticipant = (chat, userId) =>
  (chat.participants ?? []).some((participantId) => String(participantId) === String(userId));

const toUserRef = (user) => {
  if (!user) return null;
  const isPopulated = typeof user === 'object' && user.username !== undefined;

  if (!isPopulated) return { id: String(user), username: '', avatarUrl: null, chatPublicKey: null };

  return {
    id: String(user._id),
    username: user.username,
    avatarUrl: user.avatarUrl ?? null,
    // Needed by the client to derive the pairwise key and the safety number.
    chatPublicKey: user.chatPublicKey ?? null
  };
};

/** One row of the inbox: the other person plus the last message envelope. */
function toChatSummary(chat, viewerId) {
  const participants = (chat.participants ?? []).map(toUserRef);
  const otherUser =
    participants.find((participant) => participant.id !== String(viewerId)) ?? null;
  const lastMessage = chat.lastMessage;

  return {
    id: String(chat._id),
    participants,
    otherUser,
    lastMessage:
      lastMessage && typeof lastMessage === 'object' && lastMessage.ciphertext !== undefined
        ? {
            id: String(lastMessage._id),
            scheme: lastMessage.scheme ?? 'x25519-v1',
            ciphertext: lastMessage.ciphertext,
            nonce: lastMessage.nonce,
            senderKey: lastMessage.senderKey,
            wrappedKey: lastMessage.wrappedKey,
            keyNonce: lastMessage.keyNonce,
            senderId: lastMessage.senderId ? String(lastMessage.senderId) : null,
            createdAt: lastMessage.createdAt ?? null
          }
        : null,
    createdAt: chat.createdAt ?? null,
    updatedAt: chat.updatedAt ?? null
  };
}

function toMessagePayload(message) {
  const sender = toUserRef(message.senderId);

  return {
    id: String(message._id),
    chatId: String(message.chatId),
    senderId: sender?.id ?? null,
    sender,
    scheme: message.scheme ?? 'x25519-v1',
    ciphertext: message.ciphertext,
    nonce: message.nonce,
    senderKey: message.senderKey,
    wrappedKey: message.wrappedKey,
    keyNonce: message.keyNonce,
    readBy: (message.readBy ?? []).map(String),
    createdAt: message.createdAt ?? null
  };
}

/**
 * Returns the 1-on-1 room for these two users, creating it once. The unique
 * `pairKey` index means a concurrent second insert loses the race: we then read
 * back the winner instead of failing.
 */
async function findOrCreateChat(firstUserId, secondUserId) {
  const pairKey = Chat.pairKeyFor(firstUserId, secondUserId);
  const existing = await Chat.findOne({ pairKey });

  if (existing) return { chat: existing, created: false };

  try {
    const chat = await Chat.create({
      participants: [firstUserId, secondUserId],
      pairKey
    });

    return { chat, created: true };
  } catch (err) {
    if (err.code === 11000) {
      const chat = await Chat.findOne({ pairKey });
      if (chat) return { chat, created: false };
    }

    throw err;
  }
}

module.exports = {
  isParticipant,
  toChatSummary,
  toMessagePayload,
  findOrCreateChat
};
