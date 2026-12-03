const express = require('express');
const Activity = require('../models/Activity');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const RECENT_LIMIT = 5;
const POINTS_PER_KM = 20;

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

module.exports = router;
