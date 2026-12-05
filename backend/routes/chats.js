const express = require('express');
const mongoose = require('mongoose');
const Chat = require('../models/Chat');
const Message = require('../models/Message');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const {
  findOrCreateChat,
  isParticipant,
  toChatSummary,
  toMessagePayload
} = require('../utils/chat');

const router = express.Router();

const MAX_MESSAGE_LENGTH = 2000;

const isValidId = (id) => mongoose.isValidObjectId(id);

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

    await chat.populate([
      { path: 'participants', select: 'username avatarUrl' },
      { path: 'lastMessage', select: 'text createdAt senderId' }
    ]);

    return res.status(created ? 201 : 200).json({
      chat: toChatSummary(chat, req.user._id),
      created
    });
  } catch (err) {
    console.error('Open chat error:', err);
    return res.status(500).json({ message: 'Failed to open the chat' });
  }
});

// GET /api/chats — the caller's inbox, newest activity first.
router.get('/', requireAuth, async (req, res) => {
  try {
    const chats = await Chat.find({ participants: req.user._id })
      .sort({ updatedAt: -1 })
      .populate('participants', 'username avatarUrl')
      .populate('lastMessage', 'text createdAt senderId');

    return res.json({ chats: chats.map((chat) => toChatSummary(chat, req.user._id)) });
  } catch (err) {
    console.error('List chats error:', err);
    return res.status(500).json({ message: 'Failed to load chats' });
  }
});

// GET /api/chats/:chatId/messages — the conversation, oldest first.
router.get('/:chatId/messages', requireAuth, async (req, res) => {
  try {
    const chat = await loadChatForCaller(req, res);
    if (!chat) return undefined;

    const messages = await Message.find({ chatId: chat._id })
      .sort({ createdAt: 1, _id: 1 })
      .populate('senderId', 'username avatarUrl');

    return res.json({ messages: messages.map(toMessagePayload) });
  } catch (err) {
    console.error('List chat messages error:', err);
    return res.status(500).json({ message: 'Failed to load messages' });
  }
});

// POST /api/chats/:chatId/messages — send a message.
router.post('/:chatId/messages', requireAuth, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';

  if (!text) {
    return res.status(400).json({ message: 'text is required' });
  }

  if (text.length > MAX_MESSAGE_LENGTH) {
    return res
      .status(400)
      .json({ message: `text must be ${MAX_MESSAGE_LENGTH} characters or fewer` });
  }

  try {
    const chat = await loadChatForCaller(req, res);
    if (!chat) return undefined;

    const message = await Message.create({
      chatId: chat._id,
      senderId: req.user._id,
      text,
      // The sender has obviously seen their own message.
      readBy: [req.user._id]
    });

    chat.lastMessage = message._id;
    await chat.save();

    await message.populate('senderId', 'username avatarUrl');

    return res.status(201).json({ message: toMessagePayload(message) });
  } catch (err) {
    console.error('Send chat message error:', err);
    return res.status(500).json({ message: 'Failed to send the message' });
  }
});

module.exports = router;
