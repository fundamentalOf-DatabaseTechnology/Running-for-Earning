const express = require('express');
const HeatmapCell = require('../models/HeatmapCell');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// A full heatmap is thousands of cells and the app draws it on a phone, so the
// endpoint caps the payload instead of streaming the whole collection.
const DEFAULT_LIMIT = 5000;
const MAX_LIMIT = 5000;

// k-anonymity floor: a hexagon is only exposed once at least this many distinct
// runners have passed through it, so no cell can reveal one person's route.
//
// The threshold lives here, at read time, rather than in the jobs: both
// `spark/heatmap_stream.py` and `spark/heatmap_job.py` write every cell they
// see with its true user_count, because a cell below the floor still has to
// accumulate points in case another runner passes through later.
const MIN_DISTINCT_RUNNERS = 3;
const VISIBLE_CELL = { user_count: { $gte: MIN_DISTINCT_RUNNERS } };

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
      HeatmapCell.find(VISIBLE_CELL)
        .select('center_lat center_lng point_count user_count -_id')
        .sort({ point_count: -1 })
        .limit(limit)
        // Read-only path: plain objects, no hydration.
        .lean(),
      // Only visible cells are counted, so `truncated` reflects what the client
      // can be shown. This is a real count, not an estimate: the collection also
      // holds cells below the k-anonymity floor, which estimatedDocumentCount
      // would include.
      HeatmapCell.countDocuments(VISIBLE_CELL)
    ]);

    return res.json({
      cells,
      limit,
      total,
      // True when there are more visible cells than were returned.
      truncated: total > cells.length
    });
  } catch (err) {
    console.error('Get heatmap error:', err);
    return res.status(500).json({ message: 'Failed to load the heatmap' });
  }
});

module.exports = router;
