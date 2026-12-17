const express = require('express');
const mongoose = require('mongoose');
const Activity = require('../models/Activity');
const User = require('../models/User');
const UserBadge = require('../models/UserBadge');
const { getBalance } = require('../utils/ledger');
const { getWeekProgress } = require('../utils/weekStats');
const { deleteStoredObject, isOwnedFileUrl } = require('../utils/storage');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const round = (value, decimals = 2) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const GENDERS = ['male', 'female', 'other', 'unspecified'];

// 32-byte X25519 public key in base64 (44 chars with padding).
const BASE64_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=?$/;

const isNumberInRange = (value, min, max) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** Shape a UserBadge (+ populated Badge) for API responses. */
const toBadgeJson = (userBadge) => {
  const badge = userBadge.badgeId;

  return {
    id: badge?._id ?? null,
    name: badge?.name ?? 'Badge',
    description: badge?.description ?? '',
    iconUrl: badge?.iconUrl ?? null,
    eventId: userBadge.eventId ?? null,
    awardedAt: userBadge.awardedAt
  };
};

/** Follow lists only ever expose id, username and avatar. */
const toPublicUserList = (users) =>
  (users ?? [])
    .filter((user) => user && typeof user === 'object' && user.username !== undefined)
    .map((user) => ({
      id: user._id,
      username: user.username,
      avatarUrl: user.avatarUrl ?? null
    }));

// GET /api/users/me/stats
router.get('/me/stats', requireAuth, async (req, res) => {
  try {
    const [aggregation] = await Activity.aggregate([
      { $match: { userId: req.user._id, status: 'completed' } },
      {
        $group: {
          _id: null,
          totalRuns: { $sum: 1 },
          totalDistanceKm: { $sum: '$distanceKm' },
          totalTimeMinutes: { $sum: '$durationMinutes' },
          lastActivityAt: { $max: '$createdAt' }
        }
      }
    ]);

    const balance = await getBalance(req.user._id);
    const week = await getWeekProgress(req.user._id, req.user.healthProfile?.weeklyGoalKm);

    const stats = {
      totalRuns: aggregation?.totalRuns ?? 0,
      totalDistanceKm: round(aggregation?.totalDistanceKm ?? 0),
      totalTimeMinutes: round(aggregation?.totalTimeMinutes ?? 0),
      lastActivityAt: aggregation?.lastActivityAt ?? null
    };

    return res.json({
      user: req.user.toJSON(),
      stats,
      week,
      points: balance,
      balance
    });
  } catch (err) {
    console.error('Get user stats error:', err);
    return res.status(500).json({ message: 'Failed to load user stats' });
  }
});

// PUT /api/users/onboard — save the health profile and finish onboarding.
router.put('/onboard', requireAuth, async (req, res) => {
  const { age, gender, weightKg, heightCm, weeklyGoalKm } = req.body || {};

  if (!isNumberInRange(age, 10, 100)) {
    return res.status(400).json({ message: 'age must be a number between 10 and 100' });
  }

  if (!isNumberInRange(weightKg, 25, 300)) {
    return res.status(400).json({ message: 'weightKg must be a number between 25 and 300' });
  }

  if (!isNumberInRange(heightCm, 100, 250)) {
    return res.status(400).json({ message: 'heightCm must be a number between 100 and 250' });
  }

  if (!isNumberInRange(weeklyGoalKm, 0, 500)) {
    return res.status(400).json({ message: 'weeklyGoalKm must be a number between 0 and 500' });
  }

  if (gender !== undefined && !GENDERS.includes(gender)) {
    return res.status(400).json({ message: `gender must be one of ${GENDERS.join(', ')}` });
  }

  try {
    const user = await User.findByIdAndUpdate(
      req.user._id,
      {
        $set: {
          isOnboarded: true,
          healthProfile: {
            age,
            gender: gender ?? 'unspecified',
            weightKg,
            heightCm,
            weeklyGoalKm
          }
        }
      },
      { returnDocument: 'after', runValidators: true }
    );

    return res.json({ success: true, user });
  } catch (err) {
    console.error('Onboard user error:', err);
    return res.status(500).json({ message: 'Failed to save your health profile' });
  }
});

// GET /api/users/me/badges — badges earned by the caller, newest first.
router.get('/me/badges', requireAuth, async (req, res) => {
  try {
    const userBadges = await UserBadge.find({ userId: req.user._id })
      .sort({ awardedAt: -1 })
      .populate('badgeId', 'name description iconUrl');

    return res.json({ badges: userBadges.map(toBadgeJson) });
  } catch (err) {
    console.error('Get user badges error:', err);
    return res.status(500).json({ message: 'Failed to load badges' });
  }
});

// PUT /api/users/me/profile — edit bio, avatar and health profile.
// Declared before "/:id/profile" so "me" is never treated as an id.
router.put('/me/profile', requireAuth, async (req, res) => {
  const { bio, avatarUrl, healthProfile } = req.body || {};
  const update = {};

  if (bio !== undefined) {
    if (typeof bio !== 'string' || bio.length > 280) {
      return res.status(400).json({ message: 'bio must be a string of at most 280 characters' });
    }
    update.bio = bio.trim();
  }

  if (avatarUrl !== undefined) {
    if (avatarUrl !== null && typeof avatarUrl !== 'string') {
      return res.status(400).json({ message: 'avatarUrl must be a string or null' });
    }
    update.avatarUrl = avatarUrl ? avatarUrl.trim() : null;
  }

  if (healthProfile !== undefined) {
    if (healthProfile === null || typeof healthProfile !== 'object') {
      return res.status(400).json({ message: 'healthProfile must be an object' });
    }

    const current = req.user.healthProfile ?? {};
    const merged = {
      age: healthProfile.age ?? current.age,
      gender: healthProfile.gender ?? current.gender ?? 'unspecified',
      weightKg: healthProfile.weightKg ?? current.weightKg,
      heightCm: healthProfile.heightCm ?? current.heightCm,
      weeklyGoalKm: healthProfile.weeklyGoalKm ?? current.weeklyGoalKm
    };

    if (!isNumberInRange(merged.age, 10, 100)) {
      return res.status(400).json({ message: 'age must be a number between 10 and 100' });
    }
    if (!isNumberInRange(merged.weightKg, 25, 300)) {
      return res.status(400).json({ message: 'weightKg must be a number between 25 and 300' });
    }
    if (!isNumberInRange(merged.heightCm, 100, 250)) {
      return res.status(400).json({ message: 'heightCm must be a number between 100 and 250' });
    }
    if (!isNumberInRange(merged.weeklyGoalKm, 0, 500)) {
      return res.status(400).json({ message: 'weeklyGoalKm must be a number between 0 and 500' });
    }
    if (!GENDERS.includes(merged.gender)) {
      return res.status(400).json({ message: `gender must be one of ${GENDERS.join(', ')}` });
    }

    update.healthProfile = merged;
  }

  if (Object.keys(update).length === 0) {
    return res.status(400).json({ message: 'Provide bio, avatarUrl or healthProfile' });
  }

  try {
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: update },
      { returnDocument: 'after', runValidators: true }
    );

    return res.json({ success: true, user });
  } catch (err) {
    console.error('Update profile error:', err);
    return res.status(500).json({ message: 'Failed to update your profile' });
  }
});

// DELETE /api/users/me/avatar — clear the avatar and remove the stored file.
router.delete('/me/avatar', requireAuth, async (req, res) => {
  const previous = req.user.avatarUrl;

  try {
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { avatarUrl: null } },
      { returnDocument: 'after' }
    );

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Only files this app stored are deleted; external URLs are just unlinked.
    if (isOwnedFileUrl(previous)) {
      await deleteStoredObject(previous);
    }

    return res.json({ success: true, avatarUrl: null });
  } catch (err) {
    console.error('Delete avatar error:', err);
    return res.status(500).json({ message: 'Failed to remove your photo' });
  }
});

// POST /api/users/device-token — register (or clear) this device's FCM token.
router.post('/device-token', requireAuth, async (req, res) => {
  const { deviceToken } = req.body || {};

  const clears = deviceToken === null || deviceToken === '';
  if (!clears && typeof deviceToken !== 'string') {
    return res.status(400).json({ message: 'deviceToken must be a string or null' });
  }

  const token = clears ? null : deviceToken.trim();

  if (token !== null && (token.length < 10 || token.length > 4096)) {
    return res.status(400).json({ message: 'deviceToken must be between 10 and 4096 characters' });
  }

  try {
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { deviceToken: token } },
      { returnDocument: 'after' }
    ).select('deviceToken');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.json({ success: true, deviceToken: user.deviceToken });
  } catch (err) {
    console.error('Register device token error:', err);
    return res.status(500).json({ message: 'Failed to register the device token' });
  }
});

// PUT /api/users/me/chat-key — publish this device's X25519 public key.
// A differing key is refused by default so history is not silently orphaned;
// the client can pass `rotate: true` to recover automatically after app data
// was wiped or on a new device (older messages then stay unreadable).
router.put('/me/chat-key', requireAuth, async (req, res) => {
  const { chatPublicKey, rotate } = req.body || {};

  if (typeof chatPublicKey !== 'string' || chatPublicKey.trim() === '') {
    return res.status(400).json({ message: 'chatPublicKey is required (base64)' });
  }

  const key = chatPublicKey.trim();

  if (!BASE64_KEY_PATTERN.test(key)) {
    return res.status(400).json({ message: 'chatPublicKey must be a base64 encoded key' });
  }

  try {
    if (rotate === true) {
      const existing = await User.findById(req.user._id).select('chatPublicKey');

      if (!existing) {
        return res.status(404).json({ message: 'User not found' });
      }

      const rotated = Boolean(existing.chatPublicKey && existing.chatPublicKey !== key);

      if (existing.chatPublicKey !== key) {
        await User.updateOne({ _id: req.user._id }, { $set: { chatPublicKey: key } });
      }

      return res.json({ success: true, chatPublicKey: key, rotated });
    }

    const updated = await User.findOneAndUpdate(
      { _id: req.user._id, $or: [{ chatPublicKey: null }, { chatPublicKey: key }] },
      { $set: { chatPublicKey: key } },
      { returnDocument: 'after' }
    ).select('chatPublicKey');

    if (!updated) {
      const existing = await User.findById(req.user._id).select('chatPublicKey');

      if (!existing) {
        return res.status(404).json({ message: 'User not found' });
      }

      return res.status(409).json({
        message:
          'A chat key is already registered for this account; it cannot be replaced because existing messages are encrypted for it',
        chatPublicKey: existing.chatPublicKey
      });
    }

    return res.json({ success: true, chatPublicKey: updated.chatPublicKey, rotated: false });
  } catch (err) {
    console.error('Register chat key error:', err);
    return res.status(500).json({ message: 'Failed to register the chat key' });
  }
});

// GET /api/users/:id/followers — who follows this user.
router.get('/:id/followers', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  try {
    const user = await User.findById(req.params.id)
      .select('followers')
      .populate('followers', 'username avatarUrl');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.json({ users: toPublicUserList(user.followers) });
  } catch (err) {
    console.error('List followers error:', err);
    return res.status(500).json({ message: 'Failed to load followers' });
  }
});

// GET /api/users/:id/following — who this user follows.
router.get('/:id/following', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  try {
    const user = await User.findById(req.params.id)
      .select('following')
      .populate('following', 'username avatarUrl');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.json({ users: toPublicUserList(user.following) });
  } catch (err) {
    console.error('List following error:', err);
    return res.status(500).json({ message: 'Failed to load following' });
  }
});

// GET /api/users/:id/profile — full profile with stats, badges and social counts.
router.get('/:id/profile', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const isSelf = String(user._id) === String(req.user._id);

    const [[aggregation], userBadges] = await Promise.all([
      Activity.aggregate([
        { $match: { userId: user._id, status: 'completed' } },
        {
          $group: {
            _id: null,
            totalRuns: { $sum: 1 },
            totalDistanceKm: { $sum: '$distanceKm' },
            totalTimeMinutes: { $sum: '$durationMinutes' }
          }
        }
      ]),
      UserBadge.find({ userId: user._id })
        .sort({ awardedAt: -1 })
        .populate('badgeId', 'name description iconUrl')
    ]);

    const profile = {
      id: user._id,
      username: user.username,
      avatarUrl: user.avatarUrl ?? null,
      bio: user.bio ?? '',
      role: user.role,
      createdAt: user.createdAt,
      healthProfile: user.healthProfile
        ? {
            age: user.healthProfile.age ?? null,
            gender: user.healthProfile.gender ?? null,
            weightKg: user.healthProfile.weightKg ?? null,
            heightCm: user.healthProfile.heightCm ?? null,
            weeklyGoalKm: user.healthProfile.weeklyGoalKm ?? null
          }
        : null,
      stats: {
        totalRuns: aggregation?.totalRuns ?? 0,
        totalDistanceKm: round(aggregation?.totalDistanceKm ?? 0),
        totalTimeMinutes: round(aggregation?.totalTimeMinutes ?? 0)
      },
      badges: userBadges.map(toBadgeJson),
      followersCount: user.followers?.length ?? 0,
      followingCount: user.following?.length ?? 0,
      isFollowing: (user.followers ?? []).some((id) => String(id) === String(req.user._id)),
      isSelf
    };

    // The balance is private: only the owner sees their own points.
    if (isSelf) {
      profile.points = await getBalance(user._id);
    }

    return res.json({ profile });
  } catch (err) {
    console.error('Get user profile error:', err);
    return res.status(500).json({ message: 'Failed to load profile' });
  }
});

// POST /api/users/:id/follow — follow another user.
router.post('/:id/follow', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  if (String(req.params.id) === String(req.user._id)) {
    return res.status(400).json({ message: 'You cannot follow yourself' });
  }

  try {
    const target = await User.findById(req.params.id).select('_id username followers');

    if (!target) {
      return res.status(404).json({ message: 'User not found' });
    }

    // The filter excludes an existing follow, so a repeat (or a parallel
    // duplicate) matches no document and modifiedCount stays 0.
    const result = await User.updateOne(
      { _id: req.user._id, following: { $ne: target._id } },
      { $addToSet: { following: target._id } }
    );

    if (result.modifiedCount === 0) {
      return res.status(409).json({ message: 'You already follow this user' });
    }

    await User.updateOne({ _id: target._id }, { $addToSet: { followers: req.user._id } });

    const refreshed = await User.findById(target._id).select('followers');

    return res.status(201).json({
      success: true,
      isFollowing: true,
      followersCount: refreshed?.followers?.length ?? 0
    });
  } catch (err) {
    console.error('Follow user error:', err);
    return res.status(500).json({ message: 'Failed to follow this user' });
  }
});

// DELETE /api/users/:id/unfollow — stop following.
router.delete('/:id/unfollow', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  try {
    const target = await User.findById(req.params.id).select('_id');

    if (!target) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Only match when the follow exists, so an unfollow of a non-follow
    // changes nothing (timestamps would otherwise mask it in modifiedCount).
    const result = await User.updateOne(
      { _id: req.user._id, following: target._id },
      { $pull: { following: target._id } }
    );

    if (result.modifiedCount === 0) {
      return res.status(409).json({ message: 'You are not following this user' });
    }

    await User.updateOne({ _id: target._id }, { $pull: { followers: req.user._id } });

    const refreshed = await User.findById(target._id).select('followers');

    return res.json({
      success: true,
      isFollowing: false,
      followersCount: refreshed?.followers?.length ?? 0
    });
  } catch (err) {
    console.error('Unfollow user error:', err);
    return res.status(500).json({ message: 'Failed to unfollow this user' });
  }
});

// GET /api/users/:id/public — what an organizer sees after scanning a runner.
router.get('/:id/public', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }

  try {
    const user = await User.findById(req.params.id).select('username avatarUrl role');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const userBadges = await UserBadge.find({ userId: user._id })
      .sort({ awardedAt: -1 })
      .populate('badgeId', 'name description iconUrl');

    return res.json({
      user: {
        id: user._id,
        username: user.username,
        avatarUrl: user.avatarUrl ?? null,
        role: user.role
      },
      badges: userBadges.map(toBadgeJson)
    });
  } catch (err) {
    console.error('Get public user error:', err);
    return res.status(500).json({ message: 'Failed to load user' });
  }
});

module.exports = router;
