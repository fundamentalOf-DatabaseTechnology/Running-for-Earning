/**
 * Temporary test data for the product/redemption flow.
 *
 *   node scripts/seed-products.js
 *
 * Creates (idempotently) a third-party partner, a runner with points, and a
 * small product catalogue. Safe to run multiple times.
 */
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
require('dotenv').config();

const User = require('../models/User');
const Product = require('../models/Product');

const SALT_ROUNDS = 10;

const PARTNER = {
  username: 'RunGear Partner',
  email: 'partner@runearn.dev',
  password: 'Partner123!',
  role: 'third_party'
};

const RUNNER = {
  username: 'Alex Runner',
  email: 'runner@runearn.dev',
  password: 'Runner123!',
  role: 'runner',
  points: 500
};

const PRODUCTS = [
  {
    name: 'Performance Running Socks',
    description: 'Moisture-wicking socks for long distance training.',
    imageUrl: 'https://images.unsplash.com/photo-1586350977771-b3b0abd50c82?w=600',
    pointsCost: 80,
    stock: 25
  },
  {
    name: 'Insulated Water Bottle',
    description: '750 ml stainless steel bottle that keeps drinks cold for 24h.',
    imageUrl: 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?w=600',
    pointsCost: 150,
    stock: 10
  },
  {
    name: 'Reflective Night Vest',
    description: 'High-visibility vest with reflective strips for evening runs.',
    imageUrl: 'https://images.unsplash.com/photo-1517649763962-0c623066013b?w=600',
    pointsCost: 220,
    stock: 4
  }
];

async function upsertUser({ username, email, password, role, points }) {
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  return User.findOneAndUpdate(
    { email },
    {
      $set: { username, role },
      $setOnInsert: { password: passwordHash, points: points ?? 0 }
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );
}

async function main() {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGO_URI / MONGODB_URI is not configured');
  }

  await mongoose.connect(uri);

  // Users created before the points field existed have no value to decrement.
  const backfilled = await User.updateMany(
    { points: { $exists: false } },
    { $set: { points: 0 } }
  );
  if (backfilled.modifiedCount > 0) {
    console.log(`Backfilled points for ${backfilled.modifiedCount} existing user(s)`);
  }

  const partner = await upsertUser(PARTNER);
  const runner = await upsertUser(RUNNER);

  for (const product of PRODUCTS) {
    await Product.findOneAndUpdate(
      { name: product.name, createdBy: partner._id },
      { $set: { ...product, createdBy: partner._id, isActive: true } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    console.log(`Product ready: ${product.name} (${product.pointsCost} pts, stock ${product.stock})`);
  }

  // Top the demo runner back up so repeated seeding stays usable.
  await User.updateOne(
    { _id: runner._id, points: { $lt: RUNNER.points } },
    { $set: { points: RUNNER.points } }
  );

  console.log('\nTest accounts');
  console.log(`  third_party  ${PARTNER.email} / ${PARTNER.password}`);
  console.log(`  runner       ${RUNNER.email} / ${RUNNER.password} (${RUNNER.points} points)`);

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Seeding failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
