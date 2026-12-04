const express = require('express');
const mongoose = require('mongoose');
const Activity = require('../models/Activity');
const User = require('../models/User');
const UserBadge = require('../models/UserBadge');
const { getBalance } = require('../utils/ledger');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const round = (value, decimals = 2) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const GENDERS = ['male', 'female', 'other', 'unspecified'];

const isNumberInRange = (value, min, max) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** Shape a UserBadge (+ populated Badge) for API responses. */
const toBadgeJson = (userBadge) => {
  const badge = userBadge.badgeId;

  return {
    id: badge?._id ?? null,
    name: badge?.name ?? 'Badge',
    description: badge?.description ?? '',
    iconUrl: badge?.iconUrl ?? null,
    eventId: userBadge.eventId ?? null,
    awardedAt: userBadge.awardedAt
  };
};

// GET /api/users/me/stats
router.get('/me/stats', requireAuth, async (req, res) => {
  try {
    const [aggregation] = await Activity.aggregate([
      { $match: { userId: req.user._id } },
      {
        $group: {
          _id: null,
          totalRuns: { $sum: 1 },
          totalDistanceKm: { $sum: '$distanceKm' },
          totalTimeMinutes: { $sum: '$durationMinutes' },
          lastActivityAt: { $max: '$createdAt' }
        }
      }
    ]);

    const balance = await getBalance(req.user._id);

    const stats = {
      totalRuns: aggregation?.totalRuns ?? 0,
      totalDistanceKm: round(aggregation?.totalDistanceKm ?? 0),
      totalTimeMinutes: round(aggregation?.totalTimeMinutes ?? 0),
      lastActivityAt: aggregation?.lastActivityAt ?? null
    };

    return res.json({
      user: req.user.toJSON(),
      stats,
      points: balance,
      balance
    });
  } catch (err) {
    console.error('Get user stats error:', err);
    return res.status(500).json({ message: 'Failed to load user stats' });
  }
});

// PUT /api/users/onboard — save the health profile and finish onboarding.
router.put('/onboard', requireAuth, async (req, res) => {
  const { age, gender, weightKg, heightCm, weeklyGoalKm } = req.body || {};

  if (!isNumberInRange(age, 10, 100)) {
    return res.status(400).json({ message: 'age must be a number between 10 and 100' });
  }

  if (!isNumberInRange(weightKg, 25, 300)) {
    return res.status(400).json({ message: 'weightKg must be a number between 25 and 300' });
  }

  if (!isNumberInRange(heightCm, 100, 250)) {
    return res.status(400).json({ message: 'heightCm must be a number between 100 and 250' });
  }

  if (!isNumberInRange(weeklyGoalKm, 0, 500)) {
    return res.status(400).json({ message: 'weeklyGoalKm must be a number between 0 and 500' });
  }

  if (gender !== undefined && !GENDERS.includes(gender)) {
    return res.status(400).json({ message: `gender must be one of ${GENDERS.join(', ')}` });
  }

  try {
    const user = await User.findByIdAndUpdate(
      req.user._id,
      {
        $set: {
          isOnboarded: true,
          healthProfile: {
            age,
            gender: gender ?? 'unspecified',
            weightKg,
            heightCm,
            weeklyGoalKm
          }
        }
      },
      { returnDocument: 'after', runValidators: true }
    );

    return res.json({ success: true, user });
  } catch (err) {
    console.error('Onboard user error:', err);
    return res.status(500).json({ message: 'Failed to save your health profile' });
  }
});

// GET /api/users/me/badges — badges earned by the caller, newest first.
router.get('/me/badges', requireAuth, async (req, res) => {
  try {
    const userBadges = await UserBadge.find({ userId: req.user._id })
      .sort({ awardedAt: -1 })
      .populate('badgeId', 'name description iconUrl');

    return res.json({ badges: userBadges.map(toBadgeJson) });
  } catch (err) {
    console.error('Get user badges error:', err);
    return res.status(500).json({ message: 'Failed to load badges' });
  }
});

// GET /api/users/:id/public — what an organizer sees after scanning a runner.
router.get('/:id/public', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  try {
    const user = await User.findById(req.params.id).select('username avatarUrl role');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const userBadges = await UserBadge.find({ userId: user._id })
      .sort({ awardedAt: -1 })
      .populate('badgeId', 'name description iconUrl');

    return res.json({
      user: {
        id: user._id,
        username: user.username,
        avatarUrl: user.avatarUrl ?? null,
        role: user.role
      },
      badges: userBadges.map(toBadgeJson)
    });
  } catch (err) {
    console.error('Get public user error:', err);
    return res.status(500).json({ message: 'Failed to load user' });
  }
});

module.exports = router;
