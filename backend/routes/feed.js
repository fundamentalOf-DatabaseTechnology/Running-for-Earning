const express = require('express');
const Activity = require('../models/Activity');
const Reaction = require('../models/Reaction');
const Comment = require('../models/Comment');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

const toPositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

// GET /api/feed — activities from the people you follow plus your own runs.
// `?filter=global` shows the whole platform instead (default: following).
router.get('/', requireAuth, async (req, res) => {
  const page = toPositiveInt(req.query.page, 1);
  const limit = Math.min(toPositiveInt(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);
  const skip = (page - 1) * limit;
  const scope = req.query.filter === 'global' ? 'global' : 'following';

  try {
    // Only settled, accepted runs are public. A `pending` run has no verified
    // points yet and a `rejected` one failed anti-cheat, so neither belongs in
    // someone else's feed.
    const filter = { visibility: 'public', status: 'completed' };

    if (scope === 'following') {
      // A runner always sees their own activities, even before following anyone.
      filter.userId = { $in: [...(req.user.following ?? []), req.user._id] };
    }

    const [activities, total] = await Promise.all([
      // routeGeoJSON is intentionally projected out: it is the largest field
      // and the feed never renders it.
      Activity.find(filter)
        .select('-routeGeoJSON')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('userId', 'username avatarUrl')
        .lean(),
      Activity.countDocuments(filter)
    ]);

    const activityIds = activities.map((activity) => activity._id);

    const [reactionGroups, commentGroups, myReactions] = await Promise.all([
      Reaction.aggregate([
        { $match: { activityId: { $in: activityIds } } },
        { $group: { _id: { activityId: '$activityId', type: '$type' }, count: { $sum: 1 } } }
      ]),
      Comment.aggregate([
        { $match: { activityId: { $in: activityIds } } },
        { $group: { _id: '$activityId', count: { $sum: 1 } } }
      ]),
      Reaction.find({ activityId: { $in: activityIds }, userId: req.user._id })
        .select('activityId type')
        .lean()
    ]);

    const reactionsByActivity = new Map();
    for (const group of reactionGroups) {
      const key = String(group._id.activityId);
      const summary = reactionsByActivity.get(key) ?? { like: 0, clap: 0, fire: 0 };
      summary[group._id.type] = group.count;
      reactionsByActivity.set(key, summary);
    }

    const commentsByActivity = new Map(
      commentGroups.map((group) => [String(group._id), group.count])
    );
    const myReactionByActivity = new Map(
      myReactions.map((reaction) => [String(reaction.activityId), reaction.type])
    );

    return res.json({
      activities: activities.map((activity) => {
        const user = activity.userId && typeof activity.userId === 'object' ? activity.userId : null;
        const reactions = reactionsByActivity.get(String(activity._id)) ?? {
          like: 0,
          clap: 0,
          fire: 0
        };

        return {
          _id: activity._id,
          user: user
            ? { _id: user._id, username: user.username, avatarUrl: user.avatarUrl ?? null }
            : null,
          distanceKm: activity.distanceKm,
          durationMinutes: activity.durationMinutes,
          averagePace: activity.averagePace ?? null,
          images: activity.images ?? [],
          createdAt: activity.createdAt,
          reactions,
          reactionCount: reactions.like + reactions.clap + reactions.fire,
          commentCount: commentsByActivity.get(String(activity._id)) ?? 0,
          myReaction: myReactionByActivity.get(String(activity._id)) ?? null
        };
      }),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      filter: scope
    });
  } catch (err) {
    console.error('Get feed error:', err);
    return res.status(500).json({ message: 'Failed to load feed' });
  }
});

module.exports = router;
