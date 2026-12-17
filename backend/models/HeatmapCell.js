const mongoose = require('mongoose');

/**
 * One aggregated H3 hexagon of GPS activity.
 *
 * This collection is **derived data**, written by the two Spark jobs and never
 * by the API:
 *
 *  - `spark/heatmap_stream.py` updates it incrementally as runs arrive on the
 *    `heatmap-events` Kafka topic (`$inc` on point_count / user_count);
 *  - `spark/heatmap_job.py` rebuilds it from scratch from `activities` (the
 *    backfill / reset path).
 *
 * Every cell the jobs have seen is stored, including cells with fewer than
 * three distinct runners — `GET /api/heatmap` applies the k-anonymity floor at
 * read time (see `routes/heatmap.js`). Two consequences of the same split:
 *
 *  - `collection` is set explicitly. Mongoose would otherwise pluralise the
 *    model to `heatmapcells`, while the jobs write `heatmap_cells`.
 *  - documents written by the batch rebuild carry no `createdAt`/`updatedAt`;
 *    the streaming job sets `updatedAt` on the cells it touches.
 */
const heatmapCellSchema = new mongoose.Schema(
  {
    // H3 index. The app renders these as a soft density cloud, so the resolution
    // is what decides whether the map reads as routes or as isolated dots: both
    // jobs default to 10 (~66 m per hexagon), fine enough that neighbouring cells
    // blend into a continuous band.
    h3_index: {
      type: String,
      required: true,
      trim: true
    },
    // Number of GPS fixes that landed in this hexagon.
    point_count: {
      type: Number,
      required: true,
      min: 0
    },
    // Distinct runners. Cells below three are stored but never served: the
    // k-anonymity floor is applied by GET /api/heatmap, which is what stops a
    // single person's route being exposed.
    user_count: {
      type: Number,
      required: true,
      min: 0
    },
    center_lat: {
      type: Number,
      required: true,
      min: -90,
      max: 90
    },
    center_lng: {
      type: Number,
      required: true,
      min: -180,
      max: 180
    }
  },
  { collection: 'heatmap_cells', timestamps: true }
);

// Mirrors the indexes the Spark jobs ensure after every overwrite write or on
// stream start (an overwrite drops the collection, so declaring them here keeps
// a fresh database — or a `syncIndexes()` run — consistent with a populated one).
heatmapCellSchema.index({ h3_index: 1 }, { unique: true });
// Also serves the "busiest cells first" sort: a single-field index can be
// scanned in reverse for a descending sort.
heatmapCellSchema.index({ point_count: 1 });

module.exports = mongoose.model('HeatmapCell', heatmapCellSchema);
