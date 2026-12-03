/**
 * One-off migration: bring redemptions created before vouchers/idempotency
 * existed up to the current schema, then build the new unique indexes.
 *
 *   node scripts/backfill-redemptions.js
 *
 * Legacy rows get a generated `voucherCode`, a `legacy-<id>` idempotency key
 * (unique per row, so the compound index can be built) and their old
 * `completed` status mapped to `active`. Safe to re-run.
 */
require('dotenv').config();
const crypto = require('crypto');
const mongoose = require('mongoose');
const Redemption = require('../models/Redemption');

const VOUCHER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VOUCHER_LENGTH = 8;

function generateVoucherCode() {
  const bytes = crypto.randomBytes(VOUCHER_LENGTH);
  let code = 'RDM-';

  for (const byte of bytes) {
    code += VOUCHER_ALPHABET[byte % VOUCHER_ALPHABET.length];
  }

  return code;
}

async function main() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected');

  const legacy = await mongoose.connection.db
    .collection('redemptions')
    .find({ $or: [{ voucherCode: { $exists: false } }, { idempotencyKey: { $exists: false } }] })
    .toArray();

  for (const redemption of legacy) {
    const update = {};

    if (!redemption.idempotencyKey) {
      update.idempotencyKey = `legacy-${redemption._id}`;
    }

    if (!redemption.voucherCode) {
      let voucherCode = generateVoucherCode();
      while (await Redemption.exists({ voucherCode })) {
        voucherCode = generateVoucherCode();
      }
      update.voucherCode = voucherCode;
    }

    if (redemption.status === 'completed') update.status = 'active';
    if (redemption.status === 'cancelled') update.status = 'expired';

    await mongoose.connection.db
      .collection('redemptions')
      .updateOne({ _id: redemption._id }, { $set: update });

    console.log(`  ${redemption._id}: ${update.voucherCode ?? 'kept voucher'} (${update.status ?? redemption.status})`);
  }

  const synced = await Redemption.syncIndexes();

  console.log(`\nMigrated ${legacy.length} legacy redemptions`);
  console.log(`Indexes: ${synced.join(', ')}`);

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Migration failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
