/**
 * Backfills the async-processing fields on activities that predate them.
 *
 * Runs used to be settled synchronously, so an old document has no `status` and
 * already earned its points. Mongoose validates on read but never rewrites, so
 * without this the rows are correct only because the schema default happens to
 * match — any raw query (`$match`, aggregation, `.lean()`) would see `undefined`.
 *
 * Safe to re-run: it only touches documents where the field is missing.
 *
 *   node backend/scripts/backfill-activity-status.js
 */
const mongoose = require('mongoose');
require('dotenv').config();
const Activity = require('../models/Activity');

async function main() {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGO_URI / MONGODB_URI is not configured');

  await mongoose.connect(uri);

  const missingStatus = await Activity.updateMany(
    { status: { $exists: false } },
    { $set: { status: 'completed', processedAt: new Date() } }
  );

  // Runs created between the schema change and this backfill were saved with
  // `earnedPoints` absent rather than 0.
  const missingPoints = await Activity.updateMany(
    { earnedPoints: { $exists: false } },
    { $set: { earnedPoints: 0 } }
  );

  const byStatus = await Activity.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);

  console.log('Backfill complete');
  console.log(`  status set on      ${missingStatus.modifiedCount} activity(ies)`);
  console.log(`  earnedPoints set on ${missingPoints.modifiedCount} activity(ies)`);
  console.log('  current distribution:');
  for (const row of byStatus) {
    console.log(`    ${row._id ?? '(none)'}: ${row.count}`);
  }

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Backfill failed:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
