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
    points: {
      type: Number,
      default: 0,
      min: 0
    },
    isBanned: {
      type: Boolean,
      default: false
    },
    bannedAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

userSchema.methods.toJSON = function () {
  const user = this.toObject();
  delete user.password;
  return user;
};

module.exports = mongoose.model('User', userSchema);
