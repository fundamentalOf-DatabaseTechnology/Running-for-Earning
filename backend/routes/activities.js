const express = require('express');
const mongoose = require('mongoose');
const Activity = require('../models/Activity');
const Comment = require('../models/Comment');
const Reaction = require('../models/Reaction');
const User = require('../models/User');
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
    const activities = await Activity.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(RECENT_LIMIT);

    return res.json({ activities });
  } catch (err) {
    console.error('Get recent activities error:', err);
    return res.status(500).json({ message: 'Failed to load recent activities' });
  }
});

// POST /api/activities
router.post('/', requireAuth, async (req, res) => {
  const { distanceKm, durationMinutes, averagePace, routeGeoJSON, images } = req.body || {};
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

  if (
    routeGeoJSON !== undefined &&
    (routeGeoJSON === null || typeof routeGeoJSON !== 'object' || Array.isArray(routeGeoJSON))
  ) {
    return res.status(400).json({ message: 'routeGeoJSON must be an object' });
  }

  try {
    const activity = await Activity.create({
      userId: req.user._id,
      distanceKm: distance,
      durationMinutes: duration,
      averagePace: averagePace || toPaceString(duration, distance),
      routeGeoJSON,
      images: images || []
    });

    const earnedPoints = Math.floor(distance * POINTS_PER_KM);

    // One $inc keeps the stats and the points balance consistent: all four
    // counters move together or not at all, so concurrent runs cannot drop updates.
    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      {
        $inc: {
          'stats.totalRuns': 1,
          'stats.totalDistanceKm': distance,
          'stats.totalTimeMinutes': duration,
          points: earnedPoints
        }
      },
      { returnDocument: 'after', projection: { stats: 1, points: 1 } }
    );

    return res.status(201).json({
      activity: { ...activity.toJSON(), earnedPoints },
      earnedPoints,
      stats: updatedUser?.stats ?? null,
      points: updatedUser?.points ?? null
    });
  } catch (err) {
    console.error('Create activity error:', err);
    return res.status(500).json({ message: 'Failed to create activity' });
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
    const activity = await Activity.findById(req.params.id).select('_id');
    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    const comment = await Comment.create({
      activityId: activity._id,
      userId: req.user._id,
      text: trimmed
    });
    await comment.populate('userId', 'username avatarUrl');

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