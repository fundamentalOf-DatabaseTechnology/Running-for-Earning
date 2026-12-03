/**
 * Fills one runner account with realistic demo data.
 *
 *   node scripts/seed-user-data.js prabesh@gmail.com
 *
 * Creates runs (with GPS routes and splits), reactions and comments from other
 * users, event registrations and an organization membership. Point and stat
 * totals are recomputed from the seeded activities so they stay consistent.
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
const User = require('../models/User');

const POINTS_PER_KM = 20;
const BASE_LAT = 49.4875;
const BASE_LNG = 8.466;

const RUNS = [
  { daysAgo: 1, hour: 7, distanceKm: 8.2, durationMinutes: 44, name: 'Morning loop' },
  { daysAgo: 2, hour: 18, distanceKm: 5.1, durationMinutes: 29, name: 'Easy shakeout' },
  { daysAgo: 4, hour: 6, distanceKm: 12.4, durationMinutes: 63, name: 'Long run' },
  { daysAgo: 6, hour: 19, distanceKm: 6.3, durationMinutes: 34, name: 'Tempo' },
  { daysAgo: 8, hour: 7, distanceKm: 10.0, durationMinutes: 52, name: 'Steady 10K' },
  { daysAgo: 11, hour: 17, distanceKm: 4.6, durationMinutes: 26, name: 'Recovery jog' },
  { daysAgo: 13, hour: 8, distanceKm: 21.1, durationMinutes: 112, name: 'Half marathon' },
  { daysAgo: 16, hour: 18, distanceKm: 7.5, durationMinutes: 41, name: 'Riverside' },
  { daysAgo: 19, hour: 6, distanceKm: 5.0, durationMinutes: 27, name: 'Park laps' },
  { daysAgo: 22, hour: 9, distanceKm: 15.0, durationMinutes: 79, name: 'Weekend long' },
  { daysAgo: 26, hour: 7, distanceKm: 3.2, durationMinutes: 19, name: 'First run back' }
];

const toPace = (secondsPerKm) => {
  const safe = Math.max(1, Math.round(secondsPerKm));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
};

/** A believable wobbling route heading roughly east from the start point. */
const buildRoute = (distanceKm, seed) => {
  const points = Math.max(24, Math.round(distanceKm * 12));
  const coordinates = [];
  let lat = BASE_LAT;
  let lng = BASE_LNG;
  let heading = (seed % 40) / 100;

  for (let i = 0; i < points; i += 1) {
    heading += ((seed * (i + 3)) % 17 - 8) / 3000;
    const stepKm = distanceKm / points;

    lat += (stepKm / 111) * Math.cos(heading);
    lng += (stepKm / (111 * Math.cos((lat * Math.PI) / 180))) * Math.sin(heading);
    coordinates.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
  }

  return { type: 'LineString', coordinates };
};

const buildSplits = (distanceKm, durationMinutes) => {
  const paceSeconds = (durationMinutes * 60) / distanceKm;
  const splits = [];

  for (let km = 1; km <= Math.floor(distanceKm); km += 1) {
    const drift = ((km * 7) % 9) - 4; // ±4 s per km, deterministic
    splits.push({ km, pace: toPace(paceSeconds + drift) });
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
      routeGeoJSON: buildRoute(run.distanceKm, index + 1),
      splits: buildSplits(run.distanceKm, run.durationMinutes),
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
        'stats.totalTimeMinutes': totalMinutes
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
      status: 'approved'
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
  console.log(`  club joined    ${joinedClub ? organization.name : 'n/a'}`);
  console.log(`\nLogin with ${email} / ${password}`);

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Seeding failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
