/**
 * Creates dummy runners and overlapping runs so the GPS heatmap has data.
 *
 *   node scripts/seed-heatmap-data.js
 *   node scripts/seed-heatmap-data.js --clean    # remove the dummy data again
 *
 * The heatmap publishes an H3 cell only when at least three *distinct* runners
 * passed through it (`--min-users 3` in spark/heatmap_job.py), so a database with
 * a single runner's history produces an empty map. This script seeds three
 * dedicated demo runners who all cover the same three loops, which makes every
 * cell along those loops pass the k-anonymity gate.
 *
 * Each runner also has one private loop that nobody else covers, so the seeded
 * data proves the privacy filter works: those cells must NOT appear in
 * `heatmap_cells`.
 *
 * After seeding, generate the cells:
 *
 *   spark-submit --packages org.mongodb.spark:mongo-spark-connector_2.13:11.2.0 ^
 *       spark/heatmap_job.py
 *
 * Re-runnable: the demo users are upserted by email and their activities are
 * deleted and re-created, so repeated runs never duplicate points.
 */
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
require('dotenv').config();

const Activity = require('../models/Activity');
const User = require('../models/User');

const SALT_ROUNDS = 10;
const DEMO_PASSWORD = 'HeatDemo123!';

// Kathmandu, matching the fallback region in the heatmap screen.
const ORIGIN = { lat: 27.7172, lng: 85.324 };

// Loops every demo runner covers, so cells along them reach 3 distinct users.
const SHARED_LOOPS = [
  { name: 'Ringside loop', latOffset: 0.0, lngOffset: 0.0, radiusKm: 1.1 },
  { name: 'Riverside loop', latOffset: 0.055, lngOffset: 0.045, radiusKm: 0.95 },
  { name: 'Hilltop loop', latOffset: -0.048, lngOffset: 0.065, radiusKm: 0.8 }
];

// One loop per runner that nobody else covers — must be filtered out.
const PRIVATE_LOOPS = [
  { name: 'Private loop A', latOffset: 0.02, lngOffset: -0.075, radiusKm: 0.6 },
  { name: 'Private loop B', latOffset: -0.085, lngOffset: -0.02, radiusKm: 0.55 },
  { name: 'Private loop C', latOffset: 0.095, lngOffset: -0.055, radiusKm: 0.5 }
];

const RUNNERS = [
  { username: 'Heat Demo Asha', email: 'heat.demo.1@runearn.dev' },
  { username: 'Heat Demo Bikash', email: 'heat.demo.2@runearn.dev' },
  { username: 'Heat Demo Chandani', email: 'heat.demo.3@runearn.dev' }
];

const KM_PER_DEG_LAT = 111.32;

/**
 * Ring of GPS fixes around a centre, ~18 m apart, with a slow per-runner wobble.
 * Deterministic (no Math.random) so re-seeding produces the same map.
 */
function buildLoop({ latOffset, lngOffset, radiusKm }, seed) {
  const centerLat = ORIGIN.lat + latOffset;
  const centerLng = ORIGIN.lng + lngOffset;
  const lngScale = Math.cos((centerLat * Math.PI) / 180);

  const circumferenceKm = 2 * Math.PI * radiusKm;
  const steps = Math.max(40, Math.round((circumferenceKm * 1000) / 18));
  const coordinates = [];
  let wobble = seed * 0.13;

  for (let i = 0; i <= steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2 + seed * 0.02;

    // A ~35 m wander keeps the three runners' tracks visually distinct while
    // staying inside the same res-8 hexagons, so the cells still overlap.
    wobble += 0.21;
    const radiusWithJitterKm = radiusKm + (Math.sin(wobble) * 35) / 1000;

    coordinates.push([
      Number((centerLng + ((radiusWithJitterKm / KM_PER_DEG_LAT) * Math.sin(angle)) / lngScale).toFixed(6)),
      Number((centerLat + (radiusWithJitterKm / KM_PER_DEG_LAT) * Math.cos(angle)).toFixed(6))
    ]);
  }

  return {
    distanceKm: Number(circumferenceKm.toFixed(2)),
    // ~6 min/km, well inside the 2.8 min/km anti-cheat floor.
    durationMinutes: Math.max(1, Math.round(circumferenceKm * 6)),
    coordinates
  };
}

async function connect() {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGO_URI / MONGODB_URI is not configured in backend/.env');
  }
  await mongoose.connect(uri);
  console.log(`Connected to ${mongoose.connection.name}`);
  return uri;
}

async function clean(users) {
  for (const user of users) {
    const removed = await Activity.deleteMany({ userId: user._id });
    console.log(`  ${user.email}: removed ${removed.deletedCount} activity(ies)`);
  }
}

async function main() {
  const shouldClean = process.argv.includes('--clean');
  await connect();

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, SALT_ROUNDS);
  const users = [];

  for (const runner of RUNNERS) {
    // Upsert by email so re-running does not pile up users.
    const user = await User.findOneAndUpdate(
      { email: runner.email },
      {
        $set: { username: runner.username, role: 'runner', isOnboarded: true },
        $setOnInsert: { password: passwordHash }
      },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    );

    users.push(user);
  }

  console.log(`${shouldClean ? 'Cleaning' : 'Seeding'} ${users.length} demo runner(s)`);
  await clean(users);

  if (shouldClean) {
    console.log('\nDone — activities removed. Re-run without --clean to seed again.');
    await mongoose.disconnect();
    return;
  }

  let created = 0;

  for (const [index, user] of users.entries()) {
    const loops = [...SHARED_LOOPS, PRIVATE_LOOPS[index]];

    for (const [loopIndex, loop] of loops.entries()) {
      const route = buildLoop(loop, index * 7 + loopIndex * 3);
      const isPrivateLoop = loopIndex === loops.length - 1;

      await Activity.create({
        userId: user._id,
        distanceKm: route.distanceKm,
        durationMinutes: route.durationMinutes,
        averagePace: '6:00',
        routeGeoJSON: { type: 'LineString', coordinates: route.coordinates },
        splits: [],
        images: [],
        visibility: 'public',
        // The Spark job only counts completed (or pre-migration) runs, and
        // anti-cheat must not reject these: 6 min/km is a realistic pace.
        status: 'completed'
      });

      created += 1;
      console.log(
        `  ${user.username} → ${loop.name} ` +
          `(${route.distanceKm} km, ${route.coordinates.length} fixes)` +
          `${isPrivateLoop ? '  [private: 1 runner, must be filtered]' : ''}`
      );
    }
  }

  console.log(`\nCreated ${created} activities across ${users.length} runners.`);
  console.log(`Login: ${RUNNERS[0].email} / ${DEMO_PASSWORD}`);
  console.log('\nNext: run spark/heatmap_job.py to build heatmap_cells.');

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Seed failed:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
