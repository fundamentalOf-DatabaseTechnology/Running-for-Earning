/**
 * One-off migration: move users off the removed `User.points` field and onto
 * the append-only PointLedger collection.
 *
 *   node scripts/migrate-legacy-points.js
 *
 * For every user that still has a `points` value and no ledger entries yet, a
 * single `legacy_backfill` entry is written so nothing is lost. Users that
 * already have ledger rows (seeded or earned after the refactor) are left
 * untouched, then `points` is unset from every user document.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');
const PointLedger = require('../models/PointLedger');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected');

  const legacyUsers = await User.collection
    .find({ points: { $exists: true } }, { projection: { username: 1, points: 1 } })
    .toArray();

  let backfilled = 0;

  for (const user of legacyUsers) {
    const balance = Number(user.points) || 0;
    const existing = await PointLedger.countDocuments({ userId: user._id });

    if (balance !== 0 && existing === 0) {
      await PointLedger.create({
        userId: user._id,
        delta: balance,
        reason: 'legacy_backfill'
      });
      backfilled += 1;
      console.log(`  ${user.username}: ledger entry +${balance}`);
    }
  }

  const result = await User.collection.updateMany(
    { points: { $exists: true } },
    { $unset: { points: '' } }
  );

  console.log(`\nBackfilled ${backfilled} of ${legacyUsers.length} legacy users`);
  console.log(`Unset legacy points on ${result.modifiedCount} users`);

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Migration failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
