const mongoose = require('mongoose');

/**
 * One aggregated H3 hexagon of GPS activity.
 *
 * This collection is **derived data**, produced and wholly replaced by
 * `spark/heatmap_job.py`; nothing in the API writes it. Two consequences:
 *
 *  - `collection` is set explicitly. Mongoose would otherwise pluralise the
 *    model to `heatmapcells`, while the batch job writes `heatmap_cells`.
 *  - the documents carry no `createdAt`/`updatedAt` — the job rebuilds the whole
 *    collection each run, so a per-cell timestamp would be meaningless. Use the
 *    cell counts, not timestamps, to reason about freshness.
 *
 * `timestamps: true` is kept for consistency with the other models but nothing
 * populates those paths for documents written by the job.
 */
const heatmapCellSchema = new mongoose.Schema(
  {
    // H3 index. The app renders these as a soft density cloud, so the resolution
    // is what decides whether the map reads as routes or as isolated dots: the
    // batch job defaults to 10 (~66 m per hexagon), fine enough that neighbouring
    // cells blend into a continuous band.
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
    // Distinct runners. The batch job only publishes cells with at least three,
    // which is what stops a single person's route being exposed.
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

// Mirrors the indexes spark/heatmap_job.py recreates after every overwrite write
// (that write drops the collection, so declaring them here keeps a fresh
// database — or a `syncIndexes()` run — consistent with a populated one).
heatmapCellSchema.index({ h3_index: 1 }, { unique: true });
// Also serves the "busiest cells first" sort: a single-field index can be
// scanned in reverse for a descending sort.
heatmapCellSchema.index({ point_count: 1 });

module.exports = mongoose.model('HeatmapCell', heatmapCellSchema);
