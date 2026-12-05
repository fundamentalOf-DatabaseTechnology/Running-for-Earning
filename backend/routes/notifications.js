const express = require('express');
const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const { requireAuth } = require('../middleware/auth');
const { toPayload } = require('../utils/notifications');

const router = express.Router();

const DEFAULT_LIMIT = 50;

// GET /api/notifications — the caller's inbox, newest first.
router.get('/', requireAuth, async (req, res) => {
  const unreadOnly = req.query.unread === 'true';
  const limit = Math.min(Number(req.query.limit) || DEFAULT_LIMIT, 100);

  try {
    const filter = { recipientId: req.user._id };
    if (unreadOnly) filter.readAt = null;

    const [notifications, unreadCount] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).limit(limit),
      Notification.countDocuments({ recipientId: req.user._id, readAt: null })
    ]);

    return res.json({
      notifications: notifications.map(toPayload),
      unreadCount,
      limit
    });
  } catch (err) {
    console.error('List notifications error:', err);
    return res.status(500).json({ message: 'Failed to load notifications' });
  }
});

// PUT /api/notifications/:id/read — mark one notification as read.
router.put('/:id/read', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid notification id' });
  }

  try {
    const notification = await Notification.findOneAndUpdate(
      { _id: req.params.id, recipientId: req.user._id },
      { $set: { readAt: new Date() } },
      { returnDocument: 'after' }
    );

    if (!notification) {
      return res.status(404).json({ message: 'Notification not found' });
    }

    return res.json({ notification: toPayload(notification) });
  } catch (err) {
    console.error('Mark notification read error:', err);
    return res.status(500).json({ message: 'Failed to update the notification' });
  }
});

// PUT /api/notifications/read-all — clear the unread badge in one call.
router.put('/read-all', requireAuth, async (req, res) => {
  try {
    const result = await Notification.updateMany(
      { recipientId: req.user._id, readAt: null },
      { $set: { readAt: new Date() } }
    );

    return res.json({ success: true, updated: result.modifiedCount });
  } catch (err) {
    console.error('Mark all notifications read error:', err);
    return res.status(500).json({ message: 'Failed to update the notifications' });
  }
});

module.exports = router;
