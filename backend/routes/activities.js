const express = require('express');
const mongoose = require('mongoose');
const Activity = require('../models/Activity');
const Comment = require('../models/Comment');
const Reaction = require('../models/Reaction');
const User = require('../models/User');
const { getBalance } = require('../utils/ledger');
const { addLedgerEntry } = require('../utils/hashChain');
const { sendNotification } = require('../utils/notifications');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const RECENT_LIMIT = 5;
const POINTS_PER_KM = 20;
const REACTION_TYPES = ['like', 'clap', 'fire'];
const COMMENT_MAX_LENGTH = 500;

const isValidId = (id) => mongoose.isValidObjectId(id);

/** Reaction totals for one activity plus the caller's current reaction. */
const summarizeReactions = async (activityId, userId) => {
  const groups = await Reaction.aggregate([
    { $match: { activityId: new mongoose.Types.ObjectId(String(activityId)) } },
    { $group: { _id: '$type', count: { $sum: 1 } } }
  ]);

  const reactions = { like: 0, clap: 0, fire: 0 };
  for (const group of groups) {
    reactions[group._id] = group.count;
  }

  const mine = await Reaction.findOne({ activityId, userId }).select('type').lean();

  return {
    reactions,
    reactionCount: reactions.like + reactions.clap + reactions.fire,
    myReaction: mine?.type ?? null
  };
};

const toCommentPayload = (comment) => {
  const user = comment.userId && typeof comment.userId === 'object' ? comment.userId : null;

  return {
    _id: comment._id,
    text: comment.text,
    createdAt: comment.createdAt,
    user: user
      ? { _id: user._id, username: user.username, avatarUrl: user.avatarUrl ?? null }
      : null
  };
};

const toPaceString = (durationMinutes, distanceKm) => {
  if (!distanceKm || distanceKm <= 0) {
    return null;
  }

  const secondsPerKm = Math.round((durationMinutes * 60) / distanceKm);
  const minutes = Math.floor(secondsPerKm / 60);
  const seconds = secondsPerKm % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

// GET /api/activities/recent
router.get('/recent', requireAuth, async (req, res) => {
  try {
    // Route and splits are heavy and only needed by GET /:id/route.
    const activities = await Activity.find({ userId: req.user._id })
      .select('-routeGeoJSON -splits')
      .sort({ createdAt: -1 })
      .limit(RECENT_LIMIT);

    return res.json({ activities });
  } catch (err) {
    console.error('Get recent activities error:', err);
    return res.status(500).json({ message: 'Failed to load recent activities' });
  }
});

const isCoordinate = (point) =>
  Array.isArray(point) &&
  point.length >= 2 &&
  point.slice(0, 2).every((value) => typeof value === 'number' && Number.isFinite(value));

/** A GeoJSON LineString needs a `coordinates` array of at least two positions. */
const validateRoute = (route) => {
  if (route === undefined || route === null) {
    return null;
  }

  if (typeof route !== 'object' || Array.isArray(route)) {
    return 'routeGeoJSON must be an object';
  }

  if (route.type !== 'LineString') {
    return 'routeGeoJSON.type must be "LineString"';
  }

  if (!Array.isArray(route.coordinates) || route.coordinates.length < 2) {
    return 'routeGeoJSON.coordinates must contain at least 2 positions';
  }

  if (!route.coordinates.every(isCoordinate)) {
    return 'routeGeoJSON.coordinates must be [longitude, latitude] pairs';
  }

  return null;
};

/** Splits arrive as [{ km, pace }] — one per kilometre. */
const validateSplits = (splits) => {
  if (splits === undefined || splits === null) {
    return null;
  }

  if (!Array.isArray(splits)) {
    return 'splits must be an array';
  }

  const isValid = splits.every(
    (split) =>
      split &&
      typeof split === 'object' &&
      Number.isFinite(Number(split.km)) &&
      Number(split.km) >= 1 &&
      typeof split.pace === 'string' &&
      split.pace.trim().length > 0
  );

  return isValid ? null : 'splits must be an array of { km, pace } objects';
};

// POST /api/activities
router.post('/', requireAuth, async (req, res) => {
  const { distanceKm, durationMinutes, averagePace, routeGeoJSON, splits, images } = req.body || {};
  const distance = Number(distanceKm);
  const duration = Number(durationMinutes);

  if (!Number.isFinite(distance) || distance <= 0) {
    return res.status(400).json({ message: 'distanceKm must be a number greater than 0' });
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    return res.status(400).json({ message: 'durationMinutes must be a number greater than 0' });
  }

  if (images !== undefined && (!Array.isArray(images) || images.some((url) => typeof url !== 'string'))) {
    return res.status(400).json({ message: 'images must be an array of URLs' });
  }

  const routeError = validateRoute(routeGeoJSON);
  if (routeError) {
    return res.status(400).json({ message: routeError });
  }

  const splitsError = validateSplits(splits);
  if (splitsError) {
    return res.status(400).json({ message: splitsError });
  }

  try {
    const activity = await Activity.create({
      userId: req.user._id,
      distanceKm: distance,
      durationMinutes: duration,
      averagePace: averagePace || toPaceString(duration, distance),
      routeGeoJSON: routeGeoJSON ?? null,
      splits: splits ?? [],
      images: images || []
    });

    const earnedPoints = Math.floor(distance * POINTS_PER_KM);

    // Stats stay on the user; points now live in the ledger as an append-only
    // entry, so the balance is always the sum of the user's entries.
    const [updatedUser] = await Promise.all([
      User.findByIdAndUpdate(
        req.user._id,
        {
          $inc: {
            'stats.totalRuns': 1,
            'stats.totalDistanceKm': distance,
            'stats.totalTimeMinutes': duration
          }
        },
        { returnDocument: 'after', projection: { stats: 1 } }
      ),
      addLedgerEntry(req.user._id, earnedPoints, 'run_earned')
    ]);

    const balance = await getBalance(req.user._id);

    return res.status(201).json({
      activity: { ...activity.toJSON(), earnedPoints },
      earnedPoints,
      stats: updatedUser?.stats ?? null,
      points: balance,
      balance
    });
  } catch (err) {
    console.error('Create activity error:', err);
    return res.status(500).json({ message: 'Failed to create activity' });
  }
});

// GET /api/activities/:id — single activity (public ones readable by anyone).
router.get('/:id', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid activity id' });
  }

  try {
    const activity = await Activity.findById(req.params.id)
      .select('-routeGeoJSON -splits')
      .populate('userId', 'username avatarUrl');

    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    const isOwner = String(activity.userId?._id) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';

    if (activity.visibility !== 'public' && !isOwner && !isAdmin) {
      return res.status(403).json({ message: 'This activity is private' });
    }

    return res.json({ activity, isOwner });
  } catch (err) {
    console.error('Get activity error:', err);
    return res.status(500).json({ message: 'Failed to load activity' });
  }
});

// GET /api/activities/:id/route — heavy route payload, owner or admin only.
router.get('/:id/route', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid activity id' });
  }

  try {
    const activity = await Activity.findById(req.params.id).select('userId routeGeoJSON splits');

    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    const isOwner = String(activity.userId) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: 'You can only view your own activity routes' });
    }

    return res.json({
      routeGeoJSON: activity.routeGeoJSON ?? null,
      splits: activity.splits ?? []
    });
  } catch (err) {
    console.error('Get activity route error:', err);
    return res.status(500).json({ message: 'Failed to load activity route' });
  }
});

// POST /api/activities/:id/react — toggle or switch a reaction.
router.post('/:id/react', requireAuth, async (req, res) => {
  const { type } = req.body || {};

  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid activity id' });
  }

  if (!REACTION_TYPES.includes(type)) {
    return res.status(400).json({ message: `type must be one of: ${REACTION_TYPES.join(', ')}` });
  }

  try {
    const activity = await Activity.findById(req.params.id).select('_id');
    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    const existing = await Reaction.findOne({ activityId: activity._id, userId: req.user._id });

    if (!existing) {
      await Reaction.create({ activityId: activity._id, userId: req.user._id, type });
    } else if (existing.type === type) {
      await Reaction.deleteOne({ _id: existing._id });
    } else {
      existing.type = type;
      await existing.save();
    }

    return res.json(await summarizeReactions(activity._id, req.user._id));
  } catch (err) {
    if (err.code === 11000) {
      // Two concurrent "react" calls: the other one created the record first.
      return res.json(await summarizeReactions(req.params.id, req.user._id));
    }
    console.error('React to activity error:', err);
    return res.status(500).json({ message: 'Failed to update reaction' });
  }
});

// GET /api/activities/:id/comments — oldest first, with commenter info.
router.get('/:id/comments', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid activity id' });
  }

  try {
    const activity = await Activity.findById(req.params.id).select('_id');
    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    const comments = await Comment.find({ activityId: activity._id })
      .sort({ createdAt: 1 })
      .populate('userId', 'username avatarUrl');

    return res.json({ comments: comments.map(toCommentPayload) });
  } catch (err) {
    console.error('List comments error:', err);
    return res.status(500).json({ message: 'Failed to load comments' });
  }
});

// POST /api/activities/:id/comments — add a comment.
router.post('/:id/comments', requireAuth, async (req, res) => {
  const { text } = req.body || {};
  const trimmed = typeof text === 'string' ? text.trim() : '';

  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid activity id' });
  }

  if (!trimmed) {
    return res.status(400).json({ message: 'text is required' });
  }

  if (trimmed.length > COMMENT_MAX_LENGTH) {
    return res.status(400).json({ message: `text must be ${COMMENT_MAX_LENGTH} characters or fewer` });
  }

  try {
    const activity = await Activity.findById(req.params.id).select('_id userId');
    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    const comment = await Comment.create({
      activityId: activity._id,
      userId: req.user._id,
      text: trimmed
    });
    await comment.populate('userId', 'username avatarUrl');

    // Notify the run's owner, unless they are commenting on their own run.
    if (String(activity.userId) !== String(req.user._id)) {
      await sendNotification({
        recipientId: activity.userId,
        type: 'comment',
        title: `${req.user.username} commented on your run`,
        body: trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed,
        data: {
          activityId: String(activity._id),
          commentId: String(comment._id),
          actorUsername: req.user.username
        }
      });
    }

    return res.status(201).json({ comment: toCommentPayload(comment) });
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ message: err.message });
    }
    console.error('Create comment error:', err);
    return res.status(500).json({ message: 'Failed to create comment' });
  }
});

module.exports = router;