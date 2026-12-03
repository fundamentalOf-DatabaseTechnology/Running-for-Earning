/**
 * One-off migration: rebuild the hash chain for ledger entries written before
 * it existed (no `prevHash` / `currentHash`).
 *
 *   node scripts/backfill-ledger-chain.js
 *
 * Entries are walked oldest-first per user and re-hashed from their stored
 * data, so the resulting chain verifies against the current documents. Safe to
 * re-run: it recomputes from scratch instead of appending.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const PointLedger = require('../models/PointLedger');
const { GENESIS_HASH, generateHash, buildBlockData } = require('../utils/hashChain');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected');

  const userIds = await PointLedger.distinct('userId');
  let updated = 0;

  for (const userId of userIds) {
    const entries = await PointLedger.find({ userId }).sort({ createdAt: 1, _id: 1 });
    let prevHash = GENESIS_HASH;

    for (const entry of entries) {
      const currentHash = generateHash(
        buildBlockData({
          userId: entry.userId,
          delta: entry.delta,
          reason: entry.reason,
          prevHash,
          timestamp: new Date(entry.createdAt).getTime()
        })
      );

      await PointLedger.updateOne(
        { _id: entry._id },
        { $set: { prevHash, currentHash, nonce: entry.nonce ?? 0 } }
      );

      prevHash = currentHash;
      updated += 1;
    }

    console.log(`  ${userId}: ${entries.length} entries chained`);
  }

  // The unique index on currentHash can only be built once every row has one.
  await PointLedger.syncIndexes();

  console.log(`\nRe-hashed ${updated} entries across ${userIds.length} users`);

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Migration failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
