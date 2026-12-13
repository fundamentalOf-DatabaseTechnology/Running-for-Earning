const express = require('express');
const HeatmapCell = require('../models/HeatmapCell');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// A full heatmap is thousands of cells and the app draws it on a phone, so the
// endpoint caps the payload instead of streaming the whole collection.
const DEFAULT_LIMIT = 5000;
const MAX_LIMIT = 5000;

const toPositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

// GET /api/heatmap — aggregated GPS hexagons, busiest first.
//
// Only what the map draws is projected: the response is dominated by the per-cell
// objects, and this endpoint is fetched on a phone.
router.get('/', requireAuth, async (req, res) => {
  const limit = Math.min(toPositiveInt(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);

  try {
    const [cells, total] = await Promise.all([
      HeatmapCell.find({})
        .select('center_lat center_lng point_count user_count -_id')
        .sort({ point_count: -1 })
        .limit(limit)
        // Read-only path: plain objects, no hydration.
        .lean(),
      // Metadata fast-path; exactness is not needed to tell the client whether
      // the response was capped.
      HeatmapCell.estimatedDocumentCount()
    ]);

    return res.json({
      cells,
      limit,
      total,
      // True when the collection holds more cells than were returned.
      truncated: total > cells.length
    });
  } catch (err) {
    console.error('Get heatmap error:', err);
    return res.status(500).json({ message: 'Failed to load the heatmap' });
  }
});

module.exports = router;
