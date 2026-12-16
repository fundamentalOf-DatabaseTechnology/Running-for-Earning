/**
 * Creates dummy runners and overlapping runs so the GPS heatmap has data.
 *
 *   node scripts/seed-heatmap-data.js
 *   node scripts/seed-heatmap-data.js --clean    # remove the dummy data again
 *
 * The heatmap publishes an H3 cell only when at least three *distinct* runners
 * passed through it (`--min-users 3` in spark/heatmap_job.py), so a database with
 * a single runner's history produces an empty map. This script seeds twelve
 * demo runners spread over four German cities — Berlin, Hamburg, Munich and
 * Cologne, three runners each. Within a city all three cover the same three
 * loops, which makes every cell along those loops pass the k-anonymity gate.
 *
 * Each runner also has one private loop that nobody else covers, so the seeded
 * data proves the privacy filter works: those cells must NOT appear in
 * `heatmap_cells`.
 *
 * The runners also follow each other: every runner follows the other eleven and
 * is followed back, so the social screens have a populated graph.
 *
 * After seeding, generate the cells:
 *
 *   spark-submit --packages org.mongodb.spark:mongo-spark-connector_2.13:11.2.0 ^
 *       spark/heatmap_job.py
 *
 * Re-runnable: the demo users are upserted by email and their activities are
 * deleted and re-created, so repeated runs never duplicate points. Changing the
 * city list in a later run therefore also moves the demo data.
 */
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
require('dotenv').config();

const Activity = require('../models/Activity');
const User = require('../models/User');

const SALT_ROUNDS = 10;
const DEMO_PASSWORD = 'HeatDemo123!';

// One city per heatmap cluster. Loops are offsets from the city centre, so the
// three runners of a city share the same three loops.
const CITIES = [
  {
    name: 'Berlin',
    // Tiergarten.
    origin: { lat: 52.5145, lng: 13.3501 },
    sharedLoops: [
      { name: 'Tiergarten loop', latOffset: 0.0, lngOffset: 0.0, radiusKm: 1.15 },
      { name: 'Landwehrkanal loop', latOffset: -0.018, lngOffset: 0.032, radiusKm: 0.9 },
      { name: 'Tempelhofer Feld loop', latOffset: -0.04, lngOffset: 0.055, radiusKm: 1.25 }
    ],
    runners: [
      { username: 'Lena Hoffmann', email: 'heat.demo.1@runearn.dev' },
      { username: 'Jonas Weber', email: 'heat.demo.2@runearn.dev' },
      { username: 'Mia Schneider', email: 'heat.demo.3@runearn.dev' }
    ]
  },
  {
    name: 'Hamburg',
    // Aussenalster.
    origin: { lat: 53.565, lng: 10.0 },
    sharedLoops: [
      { name: 'Alster loop', latOffset: 0.0, lngOffset: 0.0, radiusKm: 1.55 },
      { name: 'Stadtpark loop', latOffset: 0.015, lngOffset: 0.06, radiusKm: 1.0 },
      { name: 'Elbstrand loop', latOffset: -0.058, lngOffset: -0.045, radiusKm: 1.1 }
    ],
    runners: [
      { username: 'Finn Krueger', email: 'heat.demo.4@runearn.dev' },
      { username: 'Hannah Becker', email: 'heat.demo.5@runearn.dev' },
      { username: 'Luca Fischer', email: 'heat.demo.6@runearn.dev' }
    ]
  },
  {
    name: 'Munich',
    // Englischer Garten.
    origin: { lat: 48.152, lng: 11.588 },
    sharedLoops: [
      { name: 'Englischer Garten loop', latOffset: 0.0, lngOffset: 0.0, radiusKm: 1.35 },
      { name: 'Isar loop', latOffset: -0.02, lngOffset: 0.02, radiusKm: 1.0 },
      { name: 'Olympiapark loop', latOffset: 0.045, lngOffset: -0.075, radiusKm: 0.9 }
    ],
    runners: [
      { username: 'Maximilian Bauer', email: 'heat.demo.7@runearn.dev' },
      { username: 'Sophie Keller', email: 'heat.demo.8@runearn.dev' },
      { username: 'Tobias Wolf', email: 'heat.demo.9@runearn.dev' }
    ]
  },
  {
    name: 'Cologne',
    // Rheinufer.
    origin: { lat: 50.9375, lng: 6.9603 },
    sharedLoops: [
      { name: 'Rheinufer loop', latOffset: 0.0, lngOffset: 0.0, radiusKm: 1.2 },
      { name: 'Stadtwald loop', latOffset: -0.03, lngOffset: 0.04, radiusKm: 1.0 },
      { name: 'Rheinauhafen loop', latOffset: -0.02, lngOffset: -0.01, radiusKm: 0.7 }
    ],
    runners: [
      { username: 'Elena Braun', email: 'heat.demo.10@runearn.dev' },
      { username: 'Niklas Hartmann', email: 'heat.demo.11@runearn.dev' },
      { username: 'Clara Vogel', email: 'heat.demo.12@runearn.dev' }
    ]
  }
];

// One loop per runner that nobody else covers — must be filtered out. The
// offsets sit well outside the shared loops of every city.
const PRIVATE_LOOPS = [
  { name: 'Private loop A', latOffset: 0.075, lngOffset: -0.06, radiusKm: 0.5 },
  { name: 'Private loop B', latOffset: 0.095, lngOffset: 0.035, radiusKm: 0.45 },
  { name: 'Private loop C', latOffset: -0.09, lngOffset: -0.07, radiusKm: 0.55 }
];

const KM_PER_DEG_LAT = 111.32;

/**
 * Ring of GPS fixes around a centre, ~18 m apart, with a slow per-runner wobble.
 * Deterministic (no Math.random) so re-seeding produces the same map.
 */
function buildLoop(origin, { latOffset, lngOffset, radiusKm }, seed) {
  const centerLat = origin.lat + latOffset;
  const centerLng = origin.lng + lngOffset;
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

/**
 * Every demo runner follows every other demo runner, so both sides of each
 * edge match what POST/DELETE /api/users/:id/follow writes.
 */
async function linkEachOther(users) {
  for (const user of users) {
    const peers = users
      .filter((other) => !other._id.equals(user._id))
      .map((other) => other._id);

    await User.updateOne({ _id: user._id }, { $set: { followers: peers, following: peers } });
  }

  console.log(`Linked ${users.length} runners: everyone follows everyone else.`);
}

async function main() {
  const shouldClean = process.argv.includes('--clean');
  await connect();

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, SALT_ROUNDS);
  const seeded = [];

  for (const city of CITIES) {
    for (const [index, runner] of city.runners.entries()) {
      // The shared loops reach the k-anonymity gate; the private one must not.
      const loops = [...city.sharedLoops, PRIVATE_LOOPS[index]];

      const runs = loops.map((loop, loopIndex) => ({
        loop,
        route: buildLoop(city.origin, loop, seeded.length * 7 + loopIndex * 3),
        isPrivateLoop: loopIndex === loops.length - 1
      }));

      const totalKm = runs.reduce((sum, run) => sum + run.route.distanceKm, 0);
      const totalMinutes = runs.reduce((sum, run) => sum + run.route.durationMinutes, 0);

      // Upsert by email so re-running does not pile up users, and keep the
      // profile totals in step with the activities created below.
      const user = await User.findOneAndUpdate(
        { email: runner.email },
        {
          $set: {
            username: runner.username,
            role: 'runner',
            isOnboarded: true,
            stats: {
              totalRuns: runs.length,
              totalDistanceKm: Number(totalKm.toFixed(2)),
              totalTimeMinutes: totalMinutes
            }
          },
          $setOnInsert: { password: passwordHash }
        },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
      );

      seeded.push({ user, city: city.name, runs });
    }
  }

  const users = seeded.map((entry) => entry.user);

  console.log(`${shouldClean ? 'Cleaning' : 'Seeding'} ${users.length} demo runner(s)`);
  await clean(users);

  if (shouldClean) {
    console.log('\nDone — activities removed. Re-run without --clean to seed again.');
    await mongoose.disconnect();
    return;
  }

  await linkEachOther(users);

  let created = 0;

  for (const { user, city, runs } of seeded) {
    for (const { loop, route, isPrivateLoop } of runs) {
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
        `  ${user.username} (${city}) → ${loop.name} ` +
          `(${route.distanceKm} km, ${route.coordinates.length} fixes)` +
          `${isPrivateLoop ? '  [private: 1 runner, must be filtered]' : ''}`
      );
    }
  }

  console.log(
    `\nCreated ${created} activities across ${users.length} runners in ${CITIES.length} cities.`
  );
  console.log(`Each runner follows the other ${users.length - 1} and is followed back.`);
  console.log(`Login: ${CITIES[0].runners[0].email} / ${DEMO_PASSWORD}`);
  console.log('\nNext: run spark/heatmap_job.py to build heatmap_cells.');

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Seed failed:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
