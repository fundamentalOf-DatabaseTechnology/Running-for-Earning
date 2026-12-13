const Activity = require('../models/Activity');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const round = (value, decimals = 2) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/** Monday 00:00 UTC of the week that contains `date`. */
function startOfIsoWeek(date = new Date()) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // getUTCDay() is 0 for Sunday, which ISO counts as the last day of the week.
  const weekday = start.getUTCDay() || 7;
  start.setUTCDate(start.getUTCDate() - (weekday - 1));
  return start;
}

/**
 * Current-week totals for one runner plus their weekly goal, so the dashboard
 * can draw a progress ring without downloading the activity history.
 */
async function getWeekProgress(userId, weeklyGoalKm) {
  const startsAt = startOfIsoWeek();

  const [aggregation] = await Activity.aggregate([
    // Rejected runs must not count towards the weekly goal.
    { $match: { userId, status: 'completed', createdAt: { $gte: startsAt } } },
    {
      $group: {
        _id: null,
        runs: { $sum: 1 },
        distanceKm: { $sum: '$distanceKm' },
        timeMinutes: { $sum: '$durationMinutes' }
      }
    }
  ]);

  const goalKm = Number(weeklyGoalKm) > 0 ? Number(weeklyGoalKm) : 0;
  const distanceKm = round(aggregation?.distanceKm ?? 0);

  return {
    startsAt,
    endsAt: new Date(startsAt.getTime() + WEEK_MS),
    runs: aggregation?.runs ?? 0,
    distanceKm,
    timeMinutes: round(aggregation?.timeMinutes ?? 0),
    goalKm,
    // 0..1, or null when the runner never set a goal.
    progress: goalKm > 0 ? Math.min(1, round(distanceKm / goalKm, 4)) : null
  };
}

module.exports = { WEEK_MS, startOfIsoWeek, getWeekProgress };
