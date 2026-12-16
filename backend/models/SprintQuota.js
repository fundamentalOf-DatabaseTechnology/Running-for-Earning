const mongoose = require('mongoose');

// One row per runner per UTC day. `count` is the number of sprint awards
// already granted that day; the unique index and the conditional `count < cap`
// update in utils/runProcessing.js are what keep the cap atomic under
// at-least-once Kafka delivery.
const sprintQuotaSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    // YYYY-MM-DD (UTC) — the cap resets at UTC midnight.
    day: {
      type: String,
      required: true
    },
    count: {
      type: Number,
      default: 0,
      min: 0,
      required: true
    }
  },
  { timestamps: true, collection: 'sprint_quotas' }
);

sprintQuotaSchema.index({ userId: 1, day: 1 }, { unique: true });

module.exports = mongoose.model('SprintQuota', sprintQuotaSchema);
