const express = require('express');
const Activity = require('../models/Activity');
const { getBalance } = require('../utils/ledger');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const round = (value, decimals = 2) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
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

module.exports = router;
