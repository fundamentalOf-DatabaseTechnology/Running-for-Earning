const express = require('express');
const mongoose = require('mongoose');
const Event = require('../models/Event');
const EventParticipant = require('../models/EventParticipant');
const User = require('../models/User');
const UserBadge = require('../models/UserBadge');
const { getOrCreateEventParticipantBadge } = require('../utils/badges');
const { sendNotification } = require('../utils/notifications');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

// POST /api/organizer/scan-user — check a runner in at an event and award the
// participation badge.
router.post('/scan-user', requireAuth, requireRole('admin', 'third_party'), async (req, res) => {
  const { scannedUserId, eventId } = req.body || {};

  if (!mongoose.isValidObjectId(scannedUserId)) {
    return res.status(400).json({ message: 'scannedUserId must be a valid user id' });
  }

  if (!mongoose.isValidObjectId(eventId)) {
    return res.status(400).json({ message: 'eventId must be a valid event id' });
  }

  try {
    const event = await Event.findById(eventId);

    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    // Organizers can only scan at their own events; admins can scan anywhere.
    const isOwner = String(event.createdBy) === String(req.user._id);
    if (!isOwner && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'This event was not created by you' });
    }

    const user = await User.findById(scannedUserId).select('username email avatarUrl role');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (user.isBanned) {
      return res.status(403).json({ message: 'Account is banned' });
    }

    const badge = await getOrCreateEventParticipantBadge();

    const alreadyAwarded = await UserBadge.findOne({ userId: user._id, badgeId: badge._id });
    if (alreadyAwarded) {
      return res.status(409).json({
        message: 'User already registered for this event',
        alreadyAwarded: true,
        user: { id: user._id, username: user.username, avatarUrl: user.avatarUrl ?? null },
        badge: { id: badge._id, name: badge.name }
      });
    }

    let userBadge;
    try {
      userBadge = await UserBadge.create({
        userId: user._id,
        badgeId: badge._id,
        eventId: event._id
      });
    } catch (err) {
      // A parallel scan won the unique-index race.
      if (err.code === 11000) {
        return res.status(409).json({
          message: 'User already registered for this event',
          alreadyAwarded: true,
          user: { id: user._id, username: user.username, avatarUrl: user.avatarUrl ?? null },
          badge: { id: badge._id, name: badge.name }
        });
      }
      throw err;
    }

    // Keep the denormalised copy on the user in sync (idempotent add).
    await User.updateOne({ _id: user._id }, { $addToSet: { badges: badge._id } });

    await sendNotification({
      recipientId: user._id,
      type: 'badge',
      title: `New badge: ${badge.name}`,
      body: `${req.user.username} checked you in at ${event.title}`,
      data: {
        badgeId: String(badge._id),
        badgeName: badge.name,
        eventId: String(event._id),
        eventTitle: event.title
      }
    });

    const registration = await EventParticipant.findOne({
      eventId: event._id,
      userId: user._id,
      status: 'registered'
    }).select('_id');

    return res.status(201).json({
      success: true,
      message: `${user.username} checked in`,
      user: {
        id: user._id,
        username: user.username,
        avatarUrl: user.avatarUrl ?? null,
        registeredForEvent: Boolean(registration)
      },
      badge: {
        id: badge._id,
        name: badge.name,
        awardedAt: userBadge.awardedAt
      },
      event: { id: event._id, title: event.title, date: event.date }
    });
  } catch (err) {
    console.error('Scan user error:', err);
    return res.status(500).json({ message: 'Failed to check in this user' });
  }
});

module.exports = router;
