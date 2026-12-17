const mongoose = require('mongoose');

const statsSchema = new mongoose.Schema(
  {
    totalRuns: {
      type: Number,
      default: 0,
      min: 0
    },
    totalDistanceKm: {
      type: Number,
      default: 0,
      min: 0
    },
    totalTimeMinutes: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  { _id: false }
);

const healthProfileSchema = new mongoose.Schema(
  {
    age: { type: Number, min: 10, max: 100 },
    gender: {
      type: String,
      enum: ['male', 'female', 'other', 'unspecified'],
      default: 'unspecified'
    },
    weightKg: { type: Number, min: 25, max: 300 },
    heightCm: { type: Number, min: 100, max: 250 },
    weeklyGoalKm: { type: Number, min: 0, max: 500 }
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      trim: true
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true
    },
    password: {
      type: String,
      required: true
    },
    role: {
      type: String,
      enum: ['admin', 'runner', 'third_party'],
      default: 'runner',
      required: true
    },
    avatarUrl: {
      type: String,
      trim: true
    },
    stats: {
      type: statsSchema,
      default: () => ({})
    },
    isBanned: {
      type: Boolean,
      default: false
    },
    bannedAt: {
      type: Date,
      default: null
    },
    // X25519 public key for end-to-end encrypted chat. The private key never
    // leaves the device; a differing key is only accepted through an explicit
    // recovery rotation (PUT /users/me/chat-key with rotate: true), which leaves
    // history encrypted for the old key unreadable.
    chatPublicKey: {
      type: String,
      default: null,
      trim: true
    },
    // FCM registration token for this user's current device, set by
    // POST /api/users/device-token. Null when push is unavailable/logged out.
    deviceToken: {
      type: String,
      default: null,
      trim: true
    },
    // Set once the runner finishes the health-profile onboarding step.
    isOnboarded: {
      type: Boolean,
      default: false
    },
    bio: {
      type: String,
      default: '',
      trim: true,
      maxlength: 280
    },
    // Small social graph kept as id arrays; both sides are updated together.
    followers: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
      }
    ],
    following: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
      }
    ],
    healthProfile: {
      type: healthProfileSchema,
      default: null
    },
    // Mirrors the user's UserBadge records so a profile can be read in one
    // query; UserBadge stays the source of truth for award time and event.
    badges: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Badge'
      }
    ]
  },
  { timestamps: true }
);

userSchema.methods.toJSON = function () {
  const user = this.toObject();
  delete user.password;
  return user;
};

module.exports = mongoose.model('User', userSchema);
