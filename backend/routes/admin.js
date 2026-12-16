const express = require('express');
const mongoose = require('mongoose');
const Activity = require('../models/Activity');
const Comment = require('../models/Comment');
const Event = require('../models/Event');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const PointLedger = require('../models/PointLedger');
const Product = require('../models/Product');
const UserBadge = require('../models/UserBadge');
const Reaction = require('../models/Reaction');
const Redemption = require('../models/Redemption');
const User = require('../models/User');
const { getBalance, getBalances } = require('../utils/ledger');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

const ROLES = ['admin', 'runner', 'third_party'];
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

router.use(requireAuth, requireRole('admin'));

const toPositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** Regex escaping so a search string cannot inject regex operators. */
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toAdminUser = (user, balance = 0) => ({
  id: user._id,
  username: user.username,
  email: user.email,
  role: user.role,
  points: balance,
  totalRuns: user.stats?.totalRuns ?? 0,
  isBanned: user.isBanned ?? false,
  bannedAt: user.bannedAt ?? null,
  createdAt: user.createdAt
});

// GET /api/admin/users
router.get('/users', async (req, res) => {
  const page = toPositiveInt(req.query.page, 1);
  const limit = Math.min(toPositiveInt(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);
  const { role, search } = req.query;

  if (role && !ROLES.includes(role)) {
    return res.status(400).json({ message: `role must be one of: ${ROLES.join(', ')}` });
  }

  const filter = {};
  if (role) {
    filter.role = role;
  }

  if (typeof search === 'string' && search.trim()) {
    const pattern = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ username: pattern }, { email: pattern }];
  }

  try {
    const [users, total] = await Promise.all([
      User.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      User.countDocuments(filter)
    ]);

    const balances = await getBalances(users.map((user) => user._id));

    return res.json({
      users: users.map((user) => toAdminUser(user, balances.get(String(user._id)) ?? 0)),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    });
  } catch (err) {
    console.error('Admin list users error:', err);
    return res.status(500).json({ message: 'Failed to load users' });
  }
});

// PUT /api/admin/users/:id/role
router.put('/users/:id/role', async (req, res) => {
  const { role } = req.body || {};

  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  if (!ROLES.includes(role)) {
    return res.status(400).json({ message: `role must be one of: ${ROLES.join(', ')}` });
  }

  if (String(req.params.id) === String(req.user._id)) {
    return res.status(400).json({ message: 'You cannot change your own role' });
  }

  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { $set: { role } },
      { returnDocument: 'after' }
    );

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.json({ user: toAdminUser(user, await getBalance(user._id)) });
  } catch (err) {
    console.error('Admin update role error:', err);
    return res.status(500).json({ message: 'Failed to update role' });
  }
});

// PUT /api/admin/users/:id/ban
router.put('/users/:id/ban', async (req, res) => {
  const { isBanned } = req.body || {};

  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  if (typeof isBanned !== 'boolean') {
    return res.status(400).json({ message: 'isBanned must be true or false' });
  }

  if (String(req.params.id) === String(req.user._id)) {
    return res.status(400).json({ message: 'You cannot ban yourself' });
  }

  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { $set: { isBanned, bannedAt: isBanned ? new Date() : null } },
      { returnDocument: 'after' }
    );

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.json({ user: toAdminUser(user, await getBalance(user._id)) });
  } catch (err) {
    console.error('Admin ban user error:', err);
    return res.status(500).json({ message: 'Failed to update ban status' });
  }
});

// DELETE /api/admin/users/:id
router.delete('/users/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  if (String(req.params.id) === String(req.user._id)) {
    return res.status(400).json({ message: 'You cannot delete yourself' });
  }

  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Cascade the user's own data. Organizations, events and products they
    // created are kept (they may have other members/participants) and simply
    // lose their creator reference.
    const [activities, reactions, comments, redemptions, memberships, ledger, badges] =
      await Promise.all([
        Activity.deleteMany({ userId: user._id }),
        Reaction.deleteMany({ userId: user._id }),
        Comment.deleteMany({ userId: user._id }),
        Redemption.deleteMany({ userId: user._id }),
        OrganizationMember.deleteMany({ userId: user._id }),
        PointLedger.deleteMany({ userId: user._id }),
        UserBadge.deleteMany({ userId: user._id })
      ]);

    // Drop the user from everyone else's follow graph so counts stay accurate.
    await User.updateMany(
      {},
      { $pull: { followers: user._id, following: user._id } }
    );

    await User.deleteOne({ _id: user._id });

    return res.json({
      success: true,
      message: 'User deleted',
      deleted: {
        activities: activities.deletedCount,
        reactions: reactions.deletedCount,
        comments: comments.deletedCount,
        redemptions: redemptions.deletedCount,
        organizationMemberships: memberships.deletedCount,
        ledgerEntries: ledger.deletedCount,
        badges: badges.deletedCount
      }
    });
  } catch (err) {
    console.error('Admin delete user error:', err);
    return res.status(500).json({ message: 'Failed to delete user' });
  }
});

// GET /api/admin/stats — the dashboard snapshot: totals, 7-day trend, the
// points economy, moderation signals and the newest rows in each stream.
router.get('/stats', async (req, res) => {
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  // Start of the oldest day in the trend window, so the range is 7 whole days.
  const trendStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);

  try {
    const [
      roleCounts,
      bannedUsers,
      newUsers7d,
      totalActivities,
      distanceAgg,
      totalRedemptions,
      activeVouchers,
      totalOrganizations,
      totalEvents,
      upcomingEvents,
      pendingClubRequests,
      activeProducts,
      lowStockProducts,
      pointsAgg,
      trendRows,
      recentUsers,
      recentActivities,
      recentRedemptions
    ] = await Promise.all([
      User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
      User.countDocuments({ isBanned: true }),
      User.countDocuments({ createdAt: { $gte: sevenDaysAgo } }),
      Activity.countDocuments(),
      Activity.aggregate([{ $group: { _id: null, total: { $sum: '$distanceKm' } } }]),
      Redemption.countDocuments(),
      Redemption.countDocuments({ status: 'active' }),
      Organization.countDocuments(),
      Event.countDocuments(),
      Event.countDocuments({ date: { $gte: now } }),
      OrganizationMember.countDocuments({ status: 'pending' }),
      Product.countDocuments({ isActive: true }),
      Product.countDocuments({ isActive: true, stock: { $lte: 5 } }),
      PointLedger.aggregate([
        {
          $group: {
            _id: null,
            issued: {
              $sum: { $cond: [{ $gt: ['$delta', 0] }, '$delta', 0] }
            },
            redeemed: {
              $sum: { $cond: [{ $lt: ['$delta', 0] }, { $multiply: ['$delta', -1] }, 0] }
            }
          }
        }
      ]),
      Activity.aggregate([
        { $match: { createdAt: { $gte: trendStart } } },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m-%d', date: '$createdAt' }
            },
            runs: { $sum: 1 },
            distanceKm: { $sum: '$distanceKm' }
          }
        }
      ]),
      User.find()
        .sort({ createdAt: -1 })
        .limit(5)
        .select('username role avatarUrl isBanned createdAt'),
      Activity.find()
        .sort({ createdAt: -1 })
        .limit(5)
        .populate('userId', 'username'),
      Redemption.find()
        .sort({ createdAt: -1 })
        .limit(5)
        .populate('userId', 'username')
        .populate('productId', 'name')
    ]);

    const byRole = { admin: 0, runner: 0, third_party: 0 };
    for (const row of roleCounts) {
      if (row._id in byRole) {
        byRole[row._id] = row.count;
      }
    }

    // Fill the gaps so the chart always renders seven bars.
    const byDate = new Map(trendRows.map((row) => [row._id, row]));
    const trend = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const day = new Date(trendStart);
      day.setDate(trendStart.getDate() + offset);
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(
        day.getDate()
      ).padStart(2, '0')}`;
      const row = byDate.get(key);

      trend.push({
        date: key,
        runs: row?.runs ?? 0,
        distanceKm: Math.round((row?.distanceKm ?? 0) * 100) / 100
      });
    }

    const round = (value) => Math.round(value * 100) / 100;
    const issued = pointsAgg[0]?.issued ?? 0;
    const redeemed = pointsAgg[0]?.redeemed ?? 0;

    return res.json({
      totalUsers: byRole.admin + byRole.runner + byRole.third_party,
      usersByRole: byRole,
      bannedUsers,
      newUsers7d,
      totalActivities,
      totalDistanceKm: round(distanceAgg[0]?.total ?? 0),
      totalRedemptions,
      activeVouchers,
      totalOrganizations,
      totalEvents,
      upcomingEvents,
      pendingClubRequests,
      totalProducts: activeProducts,
      lowStockProducts,
      points: {
        issued: round(issued),
        redeemed: round(redeemed),
        outstanding: round(issued - redeemed)
      },
      trend,
      recentUsers: recentUsers.map((user) => ({
        id: user._id,
        username: user.username,
        role: user.role,
        avatarUrl: user.avatarUrl ?? null,
        isBanned: user.isBanned ?? false,
        createdAt: user.createdAt
      })),
      recentActivities: recentActivities.map((activity) => ({
        id: activity._id,
        username: activity.userId?.username ?? 'Unknown',
        distanceKm: activity.distanceKm,
        durationMinutes: activity.durationMinutes,
        activityType: activity.activityType ?? 'run',
        createdAt: activity.createdAt
      })),
      recentRedemptions: recentRedemptions.map((redemption) => ({
        id: redemption._id,
        username: redemption.userId?.username ?? 'Unknown',
        productName: redemption.productId?.name ?? 'Reward',
        pointsSpent: redemption.pointsSpent,
        status: redemption.status,
        createdAt: redemption.createdAt
      }))
    });
  } catch (err) {
    console.error('Admin stats error:', err);
    return res.status(500).json({ message: 'Failed to load platform statistics' });
  }
});

module.exports = router;
