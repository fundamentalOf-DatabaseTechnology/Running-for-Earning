const express = require('express');
const mongoose = require('mongoose');
const Event = require('../models/Event');
const EventParticipant = require('../models/EventParticipant');
const Organization = require('../models/Organization');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

const isValidId = (id) => mongoose.isValidObjectId(id);

const startOfToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

/** Populated participant -> predictable payload (avatarUrl always present). */
const toParticipant = (participant) => {
  const user = participant.userId;
  const isPopulated = user && typeof user === 'object' && user.username !== undefined;

  return {
    _id: participant._id,
    status: participant.status,
    registeredAt: participant.registeredAt,
    userId: isPopulated
      ? {
          _id: user._id,
          username: user.username,
          avatarUrl: user.avatarUrl ?? null
        }
      : user
  };
};

const countRegistered = (eventId) =>
  EventParticipant.countDocuments({ eventId, status: 'registered' });

// POST /api/events — admins and third parties publish events.
router.post('/', requireAuth, requireRole('admin', 'third_party'), async (req, res) => {
  const { title, description, date, location, distanceKm, organizationId, maxParticipants } =
    req.body || {};

  const trimmedTitle = typeof title === 'string' ? title.trim() : '';
  const trimmedLocation = typeof location === 'string' ? location.trim() : '';
  const distance = Number(distanceKm);
  const capacity = maxParticipants === undefined || maxParticipants === null || maxParticipants === ''
    ? 0
    : Number(maxParticipants);

  if (!trimmedTitle) {
    return res.status(400).json({ message: 'title is required' });
  }

  if (!trimmedLocation) {
    return res.status(400).json({ message: 'location is required' });
  }

  const parsedDate = new Date(date);
  if (!date || Number.isNaN(parsedDate.getTime())) {
    return res.status(400).json({ message: 'date must be a valid date' });
  }

  if (parsedDate.getTime() <= Date.now()) {
    return res.status(400).json({ message: 'date must be in the future' });
  }

  if (!Number.isFinite(distance) || distance <= 0) {
    return res.status(400).json({ message: 'distanceKm must be a number greater than 0' });
  }

  if (!Number.isInteger(capacity) || capacity < 0) {
    return res.status(400).json({ message: 'maxParticipants must be a whole number of 0 or more' });
  }

  if (description !== undefined && description !== null && typeof description !== 'string') {
    return res.status(400).json({ message: 'description must be a string' });
  }

  try {
    let organization = null;

    if (organizationId !== undefined && organizationId !== null && organizationId !== '') {
      if (!isValidId(organizationId)) {
        return res.status(400).json({ message: 'organizationId must be a valid organization id' });
      }

      organization = await Organization.findById(organizationId).select('_id');
      if (!organization) {
        return res.status(404).json({ message: 'Organization not found' });
      }
    }

    const event = await Event.create({
      title: trimmedTitle,
      description: typeof description === 'string' ? description.trim() : undefined,
      date: parsedDate,
      location: trimmedLocation,
      distanceKm: distance,
      organizationId: organization ? organization._id : undefined,
      createdBy: req.user._id,
      maxParticipants: capacity
    });

    return res.status(201).json({ event });
  } catch (err) {
    console.error('Create event error:', err);
    return res.status(500).json({ message: 'Failed to create event' });
  }
});

// GET /api/events/my — runner's own registrations.
// Declared before "/:id" so "my" is never parsed as an event id.
router.get('/my', requireAuth, requireRole('runner'), async (req, res) => {
  try {
    const registrations = await EventParticipant.find({
      userId: req.user._id,
      status: 'registered'
    })
      .populate({
        path: 'eventId',
        populate: [
          { path: 'organizationId', select: 'name' },
          { path: 'createdBy', select: 'username' }
        ]
      })
      .lean();

    const events = registrations
      .filter((registration) => registration.eventId)
      .map((registration) => ({
        ...registration.eventId,
        registrationId: registration._id,
        registeredAt: registration.registeredAt
      }))
      .sort((a, b) => new Date(a.date) - new Date(b.date));

    return res.json({ events });
  } catch (err) {
    console.error('List my events error:', err);
    return res.status(500).json({ message: 'Failed to load your events' });
  }
});

// GET /api/events — upcoming events with counts.
router.get('/', requireAuth, async (req, res) => {
  try {
    const events = await Event.find({ date: { $gte: startOfToday() } })
      .sort({ date: 1 })
      .populate('organizationId', 'name')
      .populate('createdBy', 'username')
      .lean();

    const eventIds = events.map((event) => event._id);

    const [counts, mine] = await Promise.all([
      EventParticipant.aggregate([
        { $match: { eventId: { $in: eventIds }, status: 'registered' } },
        { $group: { _id: '$eventId', count: { $sum: 1 } } }
      ]),
      EventParticipant.find({ eventId: { $in: eventIds }, userId: req.user._id }).lean()
    ]);

    const countByEvent = new Map(counts.map((row) => [String(row._id), row.count]));
    const myStatusByEvent = new Map(
      mine.map((row) => [String(row.eventId), row.status])
    );

    return res.json({
      events: events.map((event) => ({
        ...event,
        participantCount: countByEvent.get(String(event._id)) ?? 0,
        isRegistered: myStatusByEvent.get(String(event._id)) === 'registered'
      }))
    });
  } catch (err) {
    console.error('List events error:', err);
    return res.status(500).json({ message: 'Failed to load events' });
  }
});

// GET /api/events/:id — details with participants.
router.get('/:id', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid event id' });
  }

  try {
    const event = await Event.findById(req.params.id)
      .populate('organizationId', 'name')
      .populate('createdBy', 'username');

    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    const [participants, myRegistration] = await Promise.all([
      EventParticipant.find({ eventId: event._id, status: 'registered' })
        .sort({ registeredAt: 1 })
        .populate('userId', 'username avatarUrl'),
      EventParticipant.findOne({ eventId: event._id, userId: req.user._id })
    ]);

    return res.json({
      event,
      participants: participants.map(toParticipant),
      participantCount: participants.length,
      myStatus: myRegistration?.status ?? null
    });
  } catch (err) {
    console.error('Get event error:', err);
    return res.status(500).json({ message: 'Failed to load event' });
  }
});

// POST /api/events/:id/register — runners sign up.
router.post('/:id/register', requireAuth, requireRole('runner'), async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid event id' });
  }

  try {
    const event = await Event.findById(req.params.id);

    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    if (new Date(event.date).getTime() <= Date.now()) {
      return res.status(400).json({ message: 'This event has already taken place' });
    }

    const existing = await EventParticipant.findOne({
      eventId: event._id,
      userId: req.user._id
    });

    if (existing && existing.status === 'registered') {
      return res.status(409).json({ message: 'You are already registered for this event' });
    }

    const registered = await countRegistered(event._id);

    if (event.maxParticipants > 0 && registered >= event.maxParticipants) {
      return res.status(409).json({ message: 'This event is full' });
    }

    // Re-registering after a cancellation reuses the unique record.
    const registration = existing
      ? await EventParticipant.findByIdAndUpdate(
          existing._id,
          { $set: { status: 'registered', registeredAt: new Date() } },
          { returnDocument: 'after' }
        )
      : await EventParticipant.create({
          eventId: event._id,
          userId: req.user._id,
          status: 'registered'
        });

    // The capacity test and the insert are separate operations, so a burst of
    // concurrent sign-ups can overshoot. Resolve it deterministically: everyone
    // computes the same (registeredAt, _id) ordering and only the first
    // maxParticipants records survive, so exactly one winner emerges instead of
    // every contender rolling itself back.
    if (event.maxParticipants > 0) {
      const registeredList = await EventParticipant.find({
        eventId: event._id,
        status: 'registered'
      })
        .select('_id registeredAt')
        .sort({ registeredAt: 1, _id: 1 })
        .lean();

      const kept = new Set(
        registeredList.slice(0, event.maxParticipants).map((row) => String(row._id))
      );

      if (!kept.has(String(registration._id))) {
        await EventParticipant.deleteOne({ _id: registration._id });
        return res.status(409).json({ message: 'This event is full' });
      }
    }

    return res.status(201).json({ registration });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'You are already registered for this event' });
    }
    console.error('Register for event error:', err);
    return res.status(500).json({ message: 'Failed to register for event' });
  }
});

// DELETE /api/events/:id/register — soft cancel.
router.delete('/:id/register', requireAuth, requireRole('runner'), async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid event id' });
  }

  try {
    const cancelled = await EventParticipant.findOneAndUpdate(
      { eventId: req.params.id, userId: req.user._id, status: 'registered' },
      { $set: { status: 'cancelled' } },
      { returnDocument: 'after' }
    );

    if (!cancelled) {
      return res.status(404).json({ message: 'You are not registered for this event' });
    }

    return res.json({ success: true, message: 'Registration cancelled' });
  } catch (err) {
    console.error('Cancel event registration error:', err);
    return res.status(500).json({ message: 'Failed to cancel registration' });
  }
});

module.exports = router;
