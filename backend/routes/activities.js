const express = require('express');
const mongoose = require('mongoose');
const Activity = require('../models/Activity');
const Comment = require('../models/Comment');
const Reaction = require('../models/Reaction');
const { getBalance } = require('../utils/ledger');
const { classifyActivityType, validateRun } = require('../utils/antiCheat');
const { isKafkaEnabled, sendHeatmapEvent, sendRunEvent } = require('../utils/kafka');
const { applyRunVerdict, computeRunVerdict, markRunFailed } = require('../utils/runProcessing');
const { sendNotification } = require('../utils/notifications');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const RECENT_LIMIT = 5;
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
//
// Runs are processed asynchronously: the row is stored as `pending`, the event is
// published to Kafka, and the response comes back immediately. Points, stats and
// the ledger hash chain are written by the processor (utils/runProcessing.js) and
// finalised through the `run-processed` consumer.
//
// The pace/anti-cheat check still runs here on purpose: it is a pure function
// with no I/O, and it is what lets the client show "Anti-Cheat Triggered" right
// away instead of failing minutes later in a background worker. The processor
// re-applies it anyway, since a message on the topic could come from anywhere.
//
// `KAFKA_ENABLED=false` keeps the old synchronous behaviour so the API is usable
// on a machine without Docker; the response shape is identical either way.
router.post('/', requireAuth, async (req, res) => {
  const { distanceKm, durationMinutes, averagePace, routeGeoJSON, splits, images } = req.body || {};

  const verdict = validateRun({ distanceKm, durationMinutes });

  if (!verdict.ok) {
    return res.status(400).json({ message: verdict.message, code: verdict.code });
  }

  const { distanceKm: distance, durationMinutes: duration, activityType } = verdict;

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

  let activity;

  try {
    activity = await Activity.create({
      userId: req.user._id,
      distanceKm: distance,
      durationMinutes: duration,
      activityType,
      averagePace: averagePace || toPaceString(duration, distance),
      routeGeoJSON: routeGeoJSON ?? null,
      splits: splits ?? [],
      images: images || [],
      status: 'pending'
    });
  } catch (err) {
    console.error('Create activity error:', err);
    return res.status(500).json({ message: 'Failed to create activity' });
  }

  // --- no broker configured: process inline so the app still works -----------
  if (!isKafkaEnabled()) {
    const computed = computeRunVerdict({ distanceKm: distance, durationMinutes: duration });
    const result = await applyRunVerdict({
      activityId: activity._id,
      status: computed.status,
      earnedPoints: computed.earnedPoints,
      rejectionReason: computed.rejectionReason
    });

    return res.status(202).json({
      message: 'Run submitted for validation',
      activityId: activity._id,
      activityType,
      status: result.status ?? 'completed',
      earnedPoints: result.earnedPoints ?? 0,
      points: result.points ?? null,
      processing: 'inline'
    });
  }

  // --- normal path: hand it to the pipeline ----------------------------------
  const runEvent = {
    activityId: activity._id,
    userId: req.user._id,
    distanceKm: distance,
    durationMinutes: duration,
    activityType,
    timestamp: activity.createdAt
  };

  try {
    await sendRunEvent(runEvent);
  } catch (err) {
    console.error('Queue activity error:', err);

    // The run is stored but will never be processed. Say so instead of returning
    // a 202 for work that cannot happen, and close the row out.
    await markRunFailed(activity._id, 'Could not be queued for processing');

    return res.status(503).json({
      message: 'Could not queue this run for processing. Please try again shortly.',
      code: 'kafka_unavailable',
      activityId: activity._id
    });
  }

  // The heatmap stream folds this run's GPS track into H3 cells. Best effort:
  // the run is already queued for scoring, so a heatmap publish failure must not
  // turn the submission into a 503 — spark/heatmap_job.py can rebuild the cells
  // from the stored activities.
  try {
    await sendHeatmapEvent(runEvent);
  } catch (err) {
    console.error('Queue heatmap event error:', err.message);
  }

  return res.status(202).json({
    message: 'Run submitted for validation',
    activityId: activity._id,
    activityType,
    status: 'pending',
    processing: 'async'
  });
});

// GET /api/activities/:id/status — cheap polling for the async lifecycle.
router.get('/:id/status', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid activity id' });
  }

  try {
    const activity = await Activity.findById(req.params.id)
      .select('userId distanceKm activityType status earnedPoints processedAt rejectionReason sprintCapReached')
      .lean();

    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    if (String(activity.userId) !== String(req.user._id) && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'This activity belongs to another user' });
    }

    // Only worth a balance read once the ledger entry exists.
    const points = activity.status === 'completed' ? await getBalance(req.user._id) : null;

    return res.json({
      activityId: activity._id,
      activityType: activity.activityType || classifyActivityType(activity.distanceKm),
      status: activity.status,
      earnedPoints: activity.earnedPoints ?? 0,
      capped: Boolean(activity.sprintCapReached),
      rejectionReason: activity.rejectionReason ?? null,
      processedAt: activity.processedAt ?? null,
      settled: activity.status === 'completed' || activity.status === 'rejected',
      points
    });
  } catch (err) {
    console.error('Get activity status error:', err);
    return res.status(500).json({ message: 'Failed to load the run status' });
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