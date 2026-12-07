/**
 * Fills one runner account with realistic demo data.
 *
 *   node scripts/seed-user-data.js prabesh@gmail.com
 *
 * Creates runs (with GPS routes that follow streets and park paths, plus
 * realistic splits), reactions and comments from other users, event
 * registrations and an organization membership. Point and stat totals are
 * recomputed from the seeded activities so they stay consistent.
 * Re-running replaces the demo runs instead of duplicating them.
 */
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
require('dotenv').config();

const Activity = require('../models/Activity');
const Comment = require('../models/Comment');
const Event = require('../models/Event');
const EventParticipant = require('../models/EventParticipant');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const PointLedger = require('../models/PointLedger');
const { addLedgerEntry } = require('../utils/hashChain');
const Reaction = require('../models/Reaction');
const UserBadge = require('../models/UserBadge');
const { getOrCreateEventParticipantBadge } = require('../utils/badges');
const User = require('../models/User');

const POINTS_PER_KM = 20;
const BASE_LAT = 49.4875;
const BASE_LNG = 8.466;

const RUNS = [
  // The newest run is dated today so the dashboard's "This week" hero always has
  // data, whichever weekday the seed happens to be run on.
  { daysAgo: 0, hour: 7, distanceKm: 8.2, durationMinutes: 44, name: 'Morning loop', shape: 'loop' },
  { daysAgo: 2, hour: 18, distanceKm: 5.1, durationMinutes: 29, name: 'Easy shakeout', shape: 'loop' },
  { daysAgo: 4, hour: 6, distanceKm: 12.4, durationMinutes: 63, name: 'Long run', shape: 'loop' },
  { daysAgo: 6, hour: 19, distanceKm: 6.3, durationMinutes: 34, name: 'Tempo', shape: 'loop' },
  { daysAgo: 8, hour: 7, distanceKm: 10.0, durationMinutes: 52, name: 'Steady 10K', shape: 'loop' },
  { daysAgo: 11, hour: 17, distanceKm: 4.6, durationMinutes: 26, name: 'Recovery jog', shape: 'loop' },
  {
    daysAgo: 13,
    hour: 8,
    distanceKm: 21.1,
    durationMinutes: 112,
    name: 'Half marathon',
    shape: 'out-and-back'
  },
  { daysAgo: 16, hour: 18, distanceKm: 7.5, durationMinutes: 41, name: 'Riverside', shape: 'loop' },
  { daysAgo: 19, hour: 6, distanceKm: 5.0, durationMinutes: 27, name: 'Park laps', shape: 'loop' },
  { daysAgo: 22, hour: 9, distanceKm: 15.0, durationMinutes: 79, name: 'Weekend long', shape: 'loop' },
  {
    daysAgo: 26,
    hour: 7,
    distanceKm: 3.2,
    durationMinutes: 19,
    name: 'First run back',
    shape: 'point-to-point'
  }
];

const toPace = (secondsPerKm) => {
  const safe = Math.max(1, Math.round(secondsPerKm));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
};

// --- route + split simulation ------------------------------------------------

/** Deterministic PRNG (mulberry32) so re-seeding reproduces the same routes. */
const createRandom = (seed) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const METERS_PER_DEGREE_LAT = 111320;
const EARTH_RADIUS_M = 6371000;

const toRadians = (value) => (value * Math.PI) / 180;

/** Move `meters` from a point along `bearing` (0 = north, π/2 = east). */
const shiftPoint = (lat, lng, meters, bearing) => {
  const dLat = (meters * Math.cos(bearing)) / METERS_PER_DEGREE_LAT;
  const dLng = (meters * Math.sin(bearing)) / (METERS_PER_DEGREE_LAT * Math.cos(toRadians(lat)));

  return [lat + dLat, lng + dLng];
};

const bearingBetween = (fromLat, fromLng, toLat, toLng) => {
  const dLat = toLat - fromLat;
  const dLng = (toLng - fromLng) * Math.cos(toRadians(fromLat));

  return Math.atan2(dLng, dLat);
};

/** Signed difference between two bearings, in the range -π..π. */
const shortestAngle = (target, current) => {
  let delta = (target - current) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;

  return delta;
};

const haversineMeters = ([lat1, lng1], [lat2, lng2]) => {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;

  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
};

/**
 * Walk that behaves like someone running through a city: mostly straight
 * blocks, right-angle corners, the odd diagonal cut and sweeping park bends.
 */
const walkWaypoints = (meters, random, startLat, startLng, headHome) => {
  const waypoints = [[startLat, startLng]];
  let lat = startLat;
  let lng = startLng;
  let heading = random() * Math.PI * 2;
  let travelled = 0;

  while (travelled < meters) {
    const dice = random();
    let legLength;
    let steps = 1;
    let turnPerStep = 0;

    if (dice < 0.4) {
      legLength = 90 + random() * 300;
    } else if (dice < 0.68) {
      heading += (random() < 0.5 ? -1 : 1) * (Math.PI / 2) + (random() - 0.5) * 0.2;
      legLength = 80 + random() * 240;
    } else if (dice < 0.88) {
      // Park path: bend gradually over a few short segments.
      legLength = 140 + random() * 280;
      steps = 3 + Math.floor(random() * 4);
      turnPerStep = ((random() - 0.5) * 1.6) / steps;
    } else {
      heading += (random() < 0.5 ? -1 : 1) * (Math.PI / 4) + (random() - 0.5) * 0.15;
      legLength = 60 + random() * 150;
    }

    // Over the second half of a loop, gradually aim back at the start.
    if (headHome && travelled > meters * 0.55) {
      heading += shortestAngle(bearingBetween(lat, lng, startLat, startLng), heading) * 0.45;
    }

    const stepLength = legLength / steps;

    for (let index = 0; index < steps && travelled < meters; index += 1) {
      heading += turnPerStep;

      const step = Math.min(stepLength, meters - travelled);
      [lat, lng] = shiftPoint(lat, lng, step, heading);
      waypoints.push([lat, lng]);
      travelled += step;
    }
  }

  return waypoints;
};

/** Join the last point back to the start with a bent final leg, not a ruler line. */
const connectToStart = (waypoints, startLat, startLng, random) => {
  const [lat, lng] = waypoints[waypoints.length - 1];
  const gap = haversineMeters([lat, lng], [startLat, startLng]);

  if (gap < 30) {
    waypoints.push([startLat, startLng]);
    return waypoints;
  }

  const heading = bearingBetween(lat, lng, startLat, startLng);
  const bend = (random() - 0.5) * gap * 0.35;
  const [bendLat, bendLng] = shiftPoint(
    (lat + startLat) / 2,
    (lng + startLng) / 2,
    bend,
    heading + Math.PI / 2
  );

  waypoints.push([bendLat, bendLng], [startLat, startLng]);

  return waypoints;
};

/** Rescale a polyline around its start so it measures exactly `targetMeters`. */
const scaleToDistance = (waypoints, targetMeters) => {
  const [startLat, startLng] = waypoints[0];
  let length = 0;

  for (let i = 1; i < waypoints.length; i += 1) {
    length += haversineMeters(waypoints[i - 1], waypoints[i]);
  }

  const factor = targetMeters / Math.max(1, length);

  return waypoints.map(([lat, lng]) => [
    startLat + (lat - startLat) * factor,
    startLng + (lng - startLng) * factor
  ]);
};

/** A believable GPS track: streets, corners, park bends and receiver wobble. */
const buildRoute = (distanceKm, seed, shape = 'loop') => {
  const random = createRandom(Math.round(seed * 104729) + 7);
  const targetMeters = distanceKm * 1000;
  const startLat = BASE_LAT + (random() - 0.5) * 0.02;
  const startLng = BASE_LNG + (random() - 0.5) * 0.03;

  let waypoints;

  if (shape === 'out-and-back') {
    const outward = walkWaypoints(targetMeters / 2, random, startLat, startLng, false);
    waypoints = outward.concat(outward.slice(0, -1).reverse());
  } else {
    waypoints = walkWaypoints(
      targetMeters * 0.94,
      random,
      startLat,
      startLng,
      shape === 'loop'
    );

    if (shape === 'loop') connectToStart(waypoints, startLat, startLng, random);
  }

  const scaled = scaleToDistance(waypoints, targetMeters);

  // Densify to ~14 m samples and add receiver noise: a couple of metres of
  // jitter plus a slow wander, so the line looks tracked rather than drawn.
  const coordinates = [];
  let drift = random() * Math.PI * 2;

  for (let i = 1; i < scaled.length; i += 1) {
    const [fromLat, fromLng] = scaled[i - 1];
    const [toLat, toLng] = scaled[i];
    const parts = Math.max(1, Math.round(haversineMeters([fromLat, fromLng], [toLat, toLng]) / 14));
    const heading = bearingBetween(fromLat, fromLng, toLat, toLng);

    for (let part = 0; part < parts; part += 1) {
      const ratio = part / parts;
      const baseLat = fromLat + (toLat - fromLat) * ratio;
      const baseLng = fromLng + (toLng - fromLng) * ratio;

      drift += (random() - 0.5) * 0.35;
      const noise = (random() - 0.5) * 2.4 + Math.sin(drift) * 1.6;
      const [lat, lng] = shiftPoint(baseLat, baseLng, noise, heading + Math.PI / 2);

      coordinates.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
    }
  }

  const last = scaled[scaled.length - 1];
  coordinates.push([Number(last[1].toFixed(6)), Number(last[0].toFixed(6))]);

  return { type: 'LineString', coordinates };
};

/**
 * Splits from an effort curve instead of a fixed offset: a slower first
 * kilometre, small mean-reverting surges and a kick at the end, rescaled so the
 * splits add up to the recorded duration.
 */
const buildSplits = (distanceKm, durationMinutes, seed) => {
  const random = createRandom(Math.round(seed * 7717) + 3);
  const totalSeconds = durationMinutes * 60;
  const segments = Math.max(1, Math.round(distanceKm * 10));
  const segmentKm = distanceKm / segments;
  const basePace = totalSeconds / distanceKm;

  let wobble = 0;
  const paces = [];

  for (let i = 0; i < segments; i += 1) {
    const progress = i / segments;
    const warmUp = progress < 0.12 ? 24 * (1 - progress / 0.12) : 0;
    const kick = progress > 0.94 ? -18 * ((progress - 0.94) / 0.06) : 0;

    wobble = wobble * 0.86 + (random() - 0.5) * 4.4;
    paces.push(Math.max(150, basePace + warmUp + kick + wobble));
  }

  const elapsed = paces.reduce((sum, pace) => sum + pace * segmentKm, 0);
  const correction = totalSeconds / elapsed;

  const splits = [];
  for (let km = 1; km <= Math.floor(distanceKm); km += 1) {
    const from = Math.round(((km - 1) / distanceKm) * segments);
    const to = Math.max(from + 1, Math.round((km / distanceKm) * segments));
    const slice = paces.slice(from, to).map((pace) => pace * correction);
    const mean = slice.reduce((sum, pace) => sum + pace, 0) / slice.length;

    splits.push({ km, pace: toPace(mean) });
  }

  return splits;
};

const daysAgoAt = (days, hour) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, (days * 7) % 60, 0, 0);
  return date;
};

async function main() {
  const email = (process.argv[2] || 'prabesh@gmail.com').toLowerCase();
  const password = process.argv[3] || 'Password123';

  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGO_URI / MONGODB_URI is not configured');

  await mongoose.connect(uri);
  console.log('Connected');

  let runner = await User.findOne({ email });

  if (!runner) {
    const hash = await bcrypt.hash(password, 10);
    runner = await User.create({
      username: 'Prabesh',
      email,
      password: hash,
      role: 'runner'
    });
    console.log(`Created account ${email}`);
  } else {
    console.log(`Using existing account ${email} (${runner.username})`);
  }

  console.log('\nClearing previous demo runs...');
  const oldRuns = await Activity.find({ userId: runner._id }).select('_id');
  const oldIds = oldRuns.map((run) => run._id);
  await Promise.all([
    Reaction.deleteMany({ activityId: { $in: oldIds } }),
    Comment.deleteMany({ activityId: { $in: oldIds } }),
    Activity.deleteMany({ _id: { $in: oldIds } })
  ]);

  // Other accounts used to like/comment on the runs.
  const others = await User.find({ _id: { $ne: runner._id } }).limit(4).select('_id username');
  if (others.length === 0) {
    console.log('No other users found — reactions/comments will be skipped.');
  }

  const reactions = [];
  const comments = [];
  const ledgerEntries = [];
  let totalDistance = 0;
  let totalMinutes = 0;

  console.log('\nCreating runs...');
  for (const [index, run] of RUNS.entries()) {
    const createdAt = daysAgoAt(run.daysAgo, run.hour);

    const activity = await Activity.create({
      userId: runner._id,
      distanceKm: run.distanceKm,
      durationMinutes: run.durationMinutes,
      averagePace: toPace((run.durationMinutes * 60) / run.distanceKm),
      routeGeoJSON: buildRoute(run.distanceKm, index + 1, run.shape),
      splits: buildSplits(run.distanceKm, run.durationMinutes, index + 1),
      images: [],
      visibility: index === 1 ? 'public' : 'public',
      createdAt,
      updatedAt: createdAt
    });

    totalDistance += run.distanceKm;
    totalMinutes += run.durationMinutes;

    ledgerEntries.push({
      delta: Math.floor(run.distanceKm * POINTS_PER_KM),
      reason: 'run_earned',
      createdAt
    });

    console.log(
      `  ${createdAt.toISOString().slice(0, 10)}  ${String(run.distanceKm).padStart(5)} km  ` +
        `${activity.averagePace}  ${run.name}`
    );

    for (const [otherIndex, other] of others.entries()) {
      const types = ['like', 'clap', 'fire'];
      if ((index + otherIndex) % 2 === 0) {
        reactions.push({
          activityId: activity._id,
          userId: other._id,
          type: types[(index + otherIndex) % types.length],
          createdAt,
          updatedAt: createdAt
        });
      }

      if ((index + otherIndex) % 5 === 0) {
        const texts = [
          'Strong pace! 🔥',
          'Nice one, see you on the next run.',
          'That half marathon time is impressive.',
          'Love this route along the river.'
        ];
        comments.push({
          activityId: activity._id,
          userId: other._id,
          text: texts[(index + otherIndex) % texts.length],
          createdAt: new Date(createdAt.getTime() + 3600000),
          updatedAt: new Date(createdAt.getTime() + 3600000)
        });
      }
    }
  }

  if (reactions.length) await Reaction.insertMany(reactions);
  if (comments.length) await Comment.insertMany(comments);
  console.log(`\nAdded ${reactions.length} reactions and ${comments.length} comments`);

  console.log('\nUpdating stats and rebuilding the point ledger...');
  await User.updateOne(
    { _id: runner._id },
    {
      $set: {
        'stats.totalRuns': RUNS.length,
        'stats.totalDistanceKm': Math.round(totalDistance * 100) / 100,
        'stats.totalTimeMinutes': totalMinutes,
        isOnboarded: true,
        healthProfile: {
          age: 28,
          gender: 'unspecified',
          weightKg: 71,
          heightCm: 178,
          weeklyGoalKm: 30
        }
      }
    }
  );

  // The ledger is the single source of truth: rebuild it from scratch so the
  // balance always equals welcome bonus + earned points (minus anything spent).
  // Entries are chained oldest-first, so they are written in that order.
  await PointLedger.deleteMany({ userId: runner._id });

  const chainEntries = [
    ...ledgerEntries,
    { delta: 250, reason: 'welcome_bonus', createdAt: new Date() }
  ].sort((a, b) => a.createdAt - b.createdAt);

  for (const entry of chainEntries) {
    await addLedgerEntry(runner._id, entry.delta, entry.reason, { timestamp: entry.createdAt });
  }

  const balance = await PointLedger.aggregate([
    { $match: { userId: runner._id } },
    { $group: { _id: null, total: { $sum: '$delta' } } }
  ]);

  // Sign up for the two soonest events and join one club, so those screens
  // have something to show too. A club/event is created when none exists.
  const partner = await User.findOne({ role: { $in: ['third_party', 'admin'] } });
  const organizer = partner ?? runner;

  if ((await Organization.countDocuments()) === 0) {
    await Organization.create({
      name: 'Rhein Runners',
      description: 'Weekly social runs along the river, all paces welcome.',
      createdBy: organizer._id
    });
    await OrganizationMember.create({
      organizationId: (await Organization.findOne())._id,
      userId: organizer._id,
      status: 'approved',
      orgRole: 'owner'
    });
    console.log('Created demo club "Rhein Runners"');
  }

  if ((await Event.countDocuments()) === 0) {
    const date = new Date();
    date.setDate(date.getDate() + 10);
    await Event.create({
      title: 'Riverside 10K',
      description: 'Flat and fast along the river.',
      date,
      location: 'Rhine Park',
      distanceKm: 10,
      maxParticipants: 50,
      createdBy: organizer._id
    });
    console.log('Created demo event "Riverside 10K"');
  }

  const events = await Event.find().sort({ date: 1 }).limit(2);
  let joinedEvents = 0;

  for (const event of events) {
    const existing = await EventParticipant.findOne({ eventId: event._id, userId: runner._id });
    if (!existing) {
      await EventParticipant.create({
        eventId: event._id,
        userId: runner._id,
        status: 'registered'
      });
      joinedEvents += 1;
    }
  }

  // Award the participation badge for the first joined event so the achievements
  // screen has something to show.
  let awardedBadge = 'n/a';

  if (events.length) {
    const badge = await getOrCreateEventParticipantBadge();
    const alreadyAwarded = await UserBadge.findOne({ userId: runner._id, badgeId: badge._id });

    if (!alreadyAwarded) {
      await UserBadge.create({ userId: runner._id, badgeId: badge._id, eventId: events[0]._id });
      await User.updateOne({ _id: runner._id }, { $addToSet: { badges: badge._id } });
      awardedBadge = badge.name;
    } else {
      awardedBadge = `${badge.name} (already)`;
    }
  }

  const organization = await Organization.findOne().sort({ createdAt: 1 });
  let joinedClub = false;

  if (organization) {
    const membership = await OrganizationMember.findOne({
      organizationId: organization._id,
      userId: runner._id
    });

    if (!membership) {
      await OrganizationMember.create({
        organizationId: organization._id,
        userId: runner._id,
        status: 'approved',
        joinedAt: daysAgoAt(30, 12)
      });
      joinedClub = true;
    }
  }

  console.log(`\nSummary for ${runner.username} (${email})`);
  console.log(`  runs           ${RUNS.length}`);
  console.log(`  distance       ${Math.round(totalDistance * 100) / 100} km`);
  console.log(`  time           ${totalMinutes} min`);
  console.log(`  points         ${balance[0]?.total ?? 0}`);
  console.log(`  events joined  ${joinedEvents}`);
  console.log(`  badge          ${awardedBadge}`);
  console.log(`  club joined    ${joinedClub ? organization.name : 'n/a'}`);
  console.log(`\nLogin with ${email} / ${password}`);

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Seeding failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
