const express = require('express');
const mongoose = require('mongoose');
const Chat = require('../models/Chat');
const Message = require('../models/Message');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const { sendNotification } = require('../utils/notifications');
const {
  createGroupChat,
  findOrCreateChat,
  findOrCreateOrganizationChat,
  isParticipant,
  toChatSummary,
  toMessagePayload
} = require('../utils/chat');

const router = express.Router();

const MAX_ENVELOPE_FIELD_LENGTH = 12000;
const MAX_MESSAGE_TEXT_LENGTH = 2000;
const MAX_GROUP_MEMBERS = 50;
const SUPPORTED_SCHEME = 'x25519-v1';
const POPULATE_PARTICIPANTS = { path: 'participants', select: 'username avatarUrl chatPublicKey' };
const POPULATE_LAST_MESSAGE = {
  path: 'lastMessage',
  select: 'text scheme ciphertext nonce senderKey wrappedKey keyNonce wrappedKeys createdAt senderId'
};

const isValidId = (id) => mongoose.isValidObjectId(id);

const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== '';

/** Loads a chat for the caller, or sends the matching 400/404/403 response. */
async function loadChatForCaller(req, res) {
  if (!isValidId(req.params.chatId)) {
    res.status(400).json({ message: 'Invalid chat id' });
    return null;
  }

  const chat = await Chat.findById(req.params.chatId);

  if (!chat) {
    res.status(404).json({ message: 'Chat not found' });
    return null;
  }

  if (!isParticipant(chat, req.user._id)) {
    res.status(403).json({ message: 'You are not a participant in this chat' });
    return null;
  }

  return chat;
}

async function respondWithChat(res, chat, viewerId, status, created) {
  await chat.populate([POPULATE_PARTICIPANTS, POPULATE_LAST_MESSAGE]);

  return res.status(status).json({
    chat: toChatSummary(chat, viewerId),
    created
  });
}

/** Rejects ids that are not users, and drops the caller + duplicates. */
async function resolveMembers(rawIds, callerId) {
  const ids = Array.isArray(rawIds)
    ? [...new Set(rawIds.filter(isValidId).map(String))].filter((id) => id !== String(callerId))
    : [];

  if (ids.length === 0) {
    return { error: 'Select at least one other member' };
  }

  if (ids.length + 1 > MAX_GROUP_MEMBERS) {
    return { error: `A chat can have at most ${MAX_GROUP_MEMBERS} members` };
  }

  const users = await User.find({ _id: { $in: ids } }).select('_id');

  if (users.length !== ids.length) {
    return { error: 'One or more members do not exist' };
  }

  return { ids };
}

// GET /api/chats/contacts — people you follow who follow you back.
router.get('/contacts', requireAuth, async (req, res) => {
  try {
    const me = await User.findById(req.user._id).select('following followers').lean();
    const followingIds = new Set((me?.following ?? []).map(String));
    const mutualIds = (me?.followers ?? [])
      .map(String)
      .filter((id) => followingIds.has(id));

    if (mutualIds.length === 0) {
      return res.json({ contacts: [] });
    }

    const [contacts, directChats] = await Promise.all([
      User.find({ _id: { $in: mutualIds } })
        .select('username avatarUrl')
        .sort({ username: 1 }),
      Chat.find({
        kind: 'direct',
        participants: { $all: [req.user._id, ...mutualIds] }
      }).select('participants')
    ]);

    const chatByUser = new Map();
    for (const chat of directChats) {
      const other = chat.participants
        .map(String)
        .find((participantId) => participantId !== String(req.user._id));
      if (other) chatByUser.set(other, String(chat._id));
    }

    return res.json({
      contacts: contacts.map((contact) => ({
        id: String(contact._id),
        username: contact.username,
        avatarUrl: contact.avatarUrl ?? null,
        chatId: chatByUser.get(String(contact._id)) ?? null
      }))
    });
  } catch (err) {
    console.error('List chat contacts error:', err);
    return res.status(500).json({ message: 'Failed to load contacts' });
  }
});

// GET /api/chats/organizations — clubs this user can run a chat for.
router.get('/organizations', requireAuth, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const memberships = await OrganizationMember.find({
      userId: req.user._id,
      status: 'approved',
      ...(isAdmin ? {} : { orgRole: { $in: ['owner', 'manager'] } })
    }).select('organizationId orgRole');

    if (memberships.length === 0) {
      return res.json({ organizations: [] });
    }

    const organizationIds = memberships.map((membership) => membership.organizationId);
    const [organizations, chats] = await Promise.all([
      Organization.find({ _id: { $in: organizationIds } }).select('name logoUrl'),
      Chat.find({ organizationId: { $in: organizationIds } }).select('organizationId participants')
    ]);

    const chatByOrg = new Map(
      chats.map((chat) => [String(chat.organizationId), String(chat._id)])
    );
    const roleByOrg = new Map(
      memberships.map((membership) => [String(membership.organizationId), membership.orgRole])
    );

    return res.json({
      organizations: organizations.map((organization) => ({
        id: String(organization._id),
        name: organization.name,
        logoUrl: organization.logoUrl ?? null,
        orgRole: roleByOrg.get(String(organization._id)) ?? 'member',
        chatId: chatByOrg.get(String(organization._id)) ?? null
      }))
    });
  } catch (err) {
    console.error('List chat organizations error:', err);
    return res.status(500).json({ message: 'Failed to load clubs' });
  }
});

// POST /api/chats — open (or reuse) the 1-on-1 room with another user.
router.post('/', requireAuth, async (req, res) => {
  const { recipientId } = req.body || {};

  if (!isValidId(recipientId)) {
    return res.status(400).json({ message: 'recipientId must be a valid user id' });
  }

  if (String(recipientId) === String(req.user._id)) {
    return res.status(400).json({ message: 'You cannot start a chat with yourself' });
  }

  try {
    const recipient = await User.findById(recipientId).select('_id');

    if (!recipient) {
      return res.status(404).json({ message: 'Recipient not found' });
    }

    const { chat, created } = await findOrCreateChat(req.user._id, recipient._id);

    return respondWithChat(res, chat, req.user._id, created ? 201 : 200, created);
  } catch (err) {
    console.error('Open chat error:', err);
    return res.status(500).json({ message: 'Failed to open the chat' });
  }
});

// POST /api/chats/group — start an ad-hoc group chat.
router.post('/group', requireAuth, async (req, res) => {
  const { name, memberIds } = req.body || {};
  const trimmedName = typeof name === 'string' ? name.trim() : '';

  if (!trimmedName) {
    return res.status(400).json({ message: 'name is required' });
  }

  if (trimmedName.length > 60) {
    return res.status(400).json({ message: 'name must be 60 characters or fewer' });
  }

  try {
    const { ids, error } = await resolveMembers(memberIds, req.user._id);

    if (error) {
      return res.status(400).json({ message: error });
    }

    const chat = await createGroupChat({
      name: trimmedName,
      participantIds: [req.user._id, ...ids],
      createdBy: req.user._id
    });

    return respondWithChat(res, chat, req.user._id, 201, true);
  } catch (err) {
    console.error('Create group chat error:', err);
    return res.status(500).json({ message: 'Failed to create the group chat' });
  }
});

// POST /api/chats/organization — open the club room (owners/managers only).
router.post('/organization', requireAuth, async (req, res) => {
  const { organizationId } = req.body || {};

  if (!isValidId(organizationId)) {
    return res.status(400).json({ message: 'organizationId must be a valid id' });
  }

  try {
    const membership = await OrganizationMember.findOne({
      organizationId,
      userId: req.user._id,
      status: 'approved'
    }).select('orgRole');

    const isAdmin = req.user.role === 'admin';

    if (!isAdmin && (!membership || !['owner', 'manager'].includes(membership.orgRole))) {
      return res
        .status(403)
        .json({ message: 'Only club owners or managers can start the club chat' });
    }

    const organization = await Organization.findById(organizationId).select('name');

    if (!organization) {
      return res.status(404).json({ message: 'Organization not found' });
    }

    // Everyone approved in the club joins, so membership stays in sync on every open.
    const approved = await OrganizationMember.find({
      organizationId,
      status: 'approved'
    }).select('userId');

    const participantIds = [
      ...new Set([String(req.user._id), ...approved.map((member) => String(member.userId))])
    ];

    const { chat, created } = await findOrCreateOrganizationChat({
      organizationId,
      name: organization.name,
      participantIds,
      createdBy: req.user._id
    });

    return respondWithChat(res, chat, req.user._id, created ? 201 : 200, created);
  } catch (err) {
    console.error('Open club chat error:', err);
    return res.status(500).json({ message: 'Failed to open the club chat' });
  }
});

// GET /api/chats — the caller's inbox, newest activity first.
router.get('/', requireAuth, async (req, res) => {
  try {
    const chats = await Chat.find({ participants: req.user._id })
      .sort({ updatedAt: -1 })
      .populate(POPULATE_PARTICIPANTS)
      .populate(POPULATE_LAST_MESSAGE);

    return res.json({ chats: chats.map((chat) => toChatSummary(chat, req.user._id)) });
  } catch (err) {
    console.error('List chats error:', err);
    return res.status(500).json({ message: 'Failed to load chats' });
  }
});

// GET /api/chats/:chatId — one room's summary (title, members, last message).
router.get('/:chatId', requireAuth, async (req, res) => {
  try {
    const chat = await loadChatForCaller(req, res);
    if (!chat) return undefined;

    await chat.populate([POPULATE_PARTICIPANTS, POPULATE_LAST_MESSAGE]);

    return res.json({ chat: toChatSummary(chat, req.user._id) });
  } catch (err) {
    console.error('Get chat error:', err);
    return res.status(500).json({ message: 'Failed to load the chat' });
  }
});

// GET /api/chats/:chatId/messages — the conversation, oldest first.
router.get('/:chatId/messages', requireAuth, async (req, res) => {
  try {
    const chat = await loadChatForCaller(req, res);
    if (!chat) return undefined;

    const messages = await Message.find({ chatId: chat._id })
      .sort({ createdAt: 1, _id: 1 })
      .populate('senderId', 'username avatarUrl chatPublicKey');

    return res.json({ messages: messages.map(toMessagePayload) });
  } catch (err) {
    console.error('List chat messages error:', err);
    return res.status(500).json({ message: 'Failed to load messages' });
  }
});

// POST /api/chats/:chatId/messages — store a message. New clients send `{ text }`;
// the legacy encrypted envelope shape is still accepted so old installs keep
// working and existing stored rows remain readable where possible.
router.post('/:chatId/messages', requireAuth, async (req, res) => {
  const payload = req.body || {};
  const { text, scheme, ciphertext, nonce, senderKey, wrappedKey, keyNonce, wrappedKeys } =
    payload;

  if (scheme !== undefined && scheme !== SUPPORTED_SCHEME) {
    return res.status(400).json({ message: `scheme must be "${SUPPORTED_SCHEME}"` });
  }

  const hasText = text !== undefined;

  if (hasText) {
    if (typeof text !== 'string' || text.trim() === '') {
      return res.status(400).json({ message: 'text must be a non-empty string' });
    }

    if (text.trim().length > MAX_MESSAGE_TEXT_LENGTH) {
      return res
        .status(400)
        .json({ message: `text must be ${MAX_MESSAGE_TEXT_LENGTH} characters or fewer` });
    }
  } else {
    const required = { ciphertext, nonce, senderKey };
    const missing = Object.keys(required).filter((key) => !isNonEmptyString(required[key]));

    if (missing.length > 0) {
      return res.status(400).json({
        message: `Encrypted message envelope incomplete: ${missing.join(', ')}`
      });
    }

    const tooLong = Object.keys(required).filter(
      (key) => required[key].length > MAX_ENVELOPE_FIELD_LENGTH
    );

    if (tooLong.length > 0) {
      return res.status(400).json({
        message: `Encrypted message envelope too large: ${tooLong.join(', ')}`
      });
    }
  }

  try {
    const chat = await loadChatForCaller(req, res);
    if (!chat) return undefined;

    const isDirect = (chat.kind ?? 'direct') === 'direct';
    const cleanText = hasText ? text.trim() : null;
    let messageFields;

    if (hasText) {
      messageFields = { text: cleanText };
    } else {
      const wraps = Array.isArray(wrappedKeys) ? wrappedKeys : [];
      let keyEntries = [];

      if (isDirect) {
        if (!isNonEmptyString(wrappedKey) || !isNonEmptyString(keyNonce)) {
          return res
            .status(400)
            .json({ message: 'Encrypted message envelope incomplete: wrappedKey, keyNonce' });
        }

        if (
          wrappedKey.length > MAX_ENVELOPE_FIELD_LENGTH ||
          keyNonce.length > MAX_ENVELOPE_FIELD_LENGTH
        ) {
          return res
            .status(400)
            .json({ message: 'Encrypted message envelope too large: wrappedKey, keyNonce' });
        }
      } else {
        if (wraps.length === 0) {
          return res
            .status(400)
            .json({ message: 'Encrypted message envelope incomplete: wrappedKeys' });
        }

        const participantIds = new Set((chat.participants ?? []).map(String));
        const invalid = wraps.some(
          (entry) =>
            !entry ||
            !isValidId(entry.userId) ||
            !participantIds.has(String(entry.userId)) ||
            !isNonEmptyString(entry.key) ||
            !isNonEmptyString(entry.nonce) ||
            entry.key.length > MAX_ENVELOPE_FIELD_LENGTH ||
            entry.nonce.length > MAX_ENVELOPE_FIELD_LENGTH
        );

        if (invalid) {
          return res.status(400).json({
            message: 'wrappedKeys must hold a sealed key for participants of this chat'
          });
        }

        keyEntries = wraps.map((entry) => ({
          userId: entry.userId,
          key: entry.key.trim(),
          nonce: entry.nonce.trim()
        }));
      }

      messageFields = {
        ciphertext: ciphertext.trim(),
        nonce: nonce.trim(),
        senderKey: senderKey.trim(),
        wrappedKey: isDirect ? wrappedKey.trim() : null,
        keyNonce: isDirect ? keyNonce.trim() : null,
        wrappedKeys: keyEntries
      };
    }

    const message = await Message.create({
      chatId: chat._id,
      senderId: req.user._id,
      scheme: SUPPORTED_SCHEME,
      ...messageFields,
      // The sender has obviously seen their own message.
      readBy: [req.user._id]
    });

    chat.lastMessage = message._id;
    await chat.save();

    await message.populate('senderId', 'username avatarUrl chatPublicKey');

    // Not awaited: push delivery must not delay the send response.
    const recipients = (chat.participants ?? [])
      .map(String)
      .filter((participantId) => participantId !== String(req.user._id));
    const senderName = req.user.username ?? 'Someone';
    const title = (
      isDirect
        ? senderName
        : `${senderName} in ${chat.name ?? (chat.kind === 'organization' ? 'club chat' : 'group chat')}`
    ).slice(0, 120);
    const body = cleanText
      ? cleanText.length > 140
        ? `${cleanText.slice(0, 137)}...`
        : cleanText
      : isDirect
        ? 'Sent you a new message'
        : 'New message';

    if (recipients.length > 0) {
      Promise.allSettled(
        recipients.map((recipientId) =>
          sendNotification({
            recipientId,
            type: 'message',
            title,
            body,
            data: {
              chatId: String(chat._id),
              kind: chat.kind ?? 'direct',
              senderId: String(req.user._id),
              actorUsername: senderName
            }
          })
        )
      ).catch(() => {});
    }

    return res.status(201).json({ message: toMessagePayload(message) });
  } catch (err) {
    console.error('Send chat message error:', err);
    return res.status(500).json({ message: 'Failed to send the message' });
  }
});

module.exports = router;
