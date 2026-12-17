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

const toLastMessage = (lastMessage) => {
  if (
    !lastMessage ||
    typeof lastMessage !== 'object' ||
    (lastMessage.text == null && lastMessage.ciphertext == null)
  ) {
    return null;
  }

  return {
    id: String(lastMessage._id),
    text: lastMessage.text ?? null,
    scheme: lastMessage.scheme ?? 'x25519-v1',
    ciphertext: lastMessage.ciphertext ?? null,
    nonce: lastMessage.nonce ?? null,
    senderKey: lastMessage.senderKey ?? null,
    wrappedKey: lastMessage.wrappedKey ?? null,
    keyNonce: lastMessage.keyNonce ?? null,
    wrappedKeys: (lastMessage.wrappedKeys ?? []).map((entry) => ({
      userId: String(entry.userId),
      key: entry.key,
      nonce: entry.nonce
    })),
    senderId: lastMessage.senderId ? String(lastMessage.senderId) : null,
    createdAt: lastMessage.createdAt ?? null
  };
};

/**
 * One row of the inbox. Direct chats expose the other person; groups and club
 * chats expose the title plus every participant (the client needs each identity
 * key to seal a message for the whole room).
 */
function toChatSummary(chat, viewerId) {
  const participants = (chat.participants ?? []).map(toUserRef);
  const otherUser =
    participants.find((participant) => participant.id !== String(viewerId)) ?? null;

  return {
    id: String(chat._id),
    kind: chat.kind ?? 'direct',
    name: chat.name ?? null,
    organizationId: chat.organizationId ? String(chat.organizationId) : null,
    createdBy: chat.createdBy ? String(chat.createdBy) : null,
    participants,
    participantCount: participants.length,
    otherUser,
    lastMessage: toLastMessage(chat.lastMessage),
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
    text: message.text ?? null,
    scheme: message.scheme ?? 'x25519-v1',
    ciphertext: message.ciphertext ?? null,
    nonce: message.nonce ?? null,
    senderKey: message.senderKey ?? null,
    wrappedKey: message.wrappedKey ?? null,
    keyNonce: message.keyNonce ?? null,
    wrappedKeys: (message.wrappedKeys ?? []).map((entry) => ({
      userId: String(entry.userId),
      key: entry.key,
      nonce: entry.nonce
    })),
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
      kind: 'direct',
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

/**
 * One room per club, keyed by `org:<organizationId>`. `participantIds` is the
 * current approved membership, so re-opening the chat also syncs anyone who
 * joined or left the club since it was created.
 */
async function findOrCreateOrganizationChat({ organizationId, name, participantIds, createdBy }) {
  const pairKey = `org:${String(organizationId)}`;
  const existing = await Chat.findOne({ pairKey });

  if (existing) {
    existing.participants = participantIds;
    if (name) existing.name = name;
    await existing.save();
    return { chat: existing, created: false };
  }

  try {
    const chat = await Chat.create({
      kind: 'organization',
      name,
      organizationId,
      createdBy,
      participants: participantIds,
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

/** Ad-hoc group chat: no pair key to collide on, so a plain insert is enough. */
function createGroupChat({ name, participantIds, createdBy }) {
  return Chat.create({
    kind: 'group',
    name,
    createdBy,
    participants: participantIds
  });
}

module.exports = {
  isParticipant,
  toChatSummary,
  toMessagePayload,
  findOrCreateChat,
  findOrCreateOrganizationChat,
  createGroupChat
};
