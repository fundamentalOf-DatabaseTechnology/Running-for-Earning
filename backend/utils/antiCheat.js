// Server-side run limits. A manipulated client can post whatever it likes to
// POST /api/activities, so these checks are the only thing standing between a
// forged run and the point ledger. Total distance is deliberately unlimited —
// only the pace has to be humanly possible.
//
// A sprint is legitimately faster than any sustained effort, so the floor is a
// function of distance: short efforts are allowed to average faster. The type
// itself is derived from distance (< 1 km sprint, >= 1 km run) — a client cannot
// pick "sprint" to relax the check.
const SPRINT_MAX_DISTANCE_KM = 1;

// Upper distance bound (km) of each tier and the fastest humanly possible average
// pace (min/km) for that distance, derived from world-record paces with a small
// safety margin. 2.8 min/km (a 1h58 marathon split) for runs over 5 km.
const PACE_TIERS = [
  { maxDistanceKm: 0.2, minPace: 1.55 },
  { maxDistanceKm: 0.4, minPace: 1.75 },
  { maxDistanceKm: 0.8, minPace: 2.0 },
  { maxDistanceKm: 1.5, minPace: 2.2 },
  { maxDistanceKm: 5, minPace: 2.55 },
  { maxDistanceKm: Infinity, minPace: 2.8 }
];

// Kept for callers that only need the sustained-run floor.
const MIN_PACE_MINUTES_PER_KM = 2.8;

const REJECTIONS = {
  invalid_data: 'Invalid run data.',
  impossible_pace: 'Run rejected: Pace is physically impossible. Anti-cheat triggered.'
};

/** < 1 km is a sprint (flat points + daily cap); >= 1 km is a normal run. */
function classifyActivityType(distanceKm) {
  return Number(distanceKm) < SPRINT_MAX_DISTANCE_KM ? 'sprint' : 'run';
}

function minPaceForDistance(distanceKm) {
  const distance = Number(distanceKm);

  if (!Number.isFinite(distance) || distance <= 0) {
    return MIN_PACE_MINUTES_PER_KM;
  }

  const tier = PACE_TIERS.find((entry) => distance <= entry.maxDistanceKm);
  return (tier ?? PACE_TIERS[PACE_TIERS.length - 1]).minPace;
}

/**
 * Validates a submitted run before it is stored.
 *
 * @returns {{ ok: true, distanceKm: number, durationMinutes: number, pace: number,
 *             activityType: 'run'|'sprint' }
 *   | { ok: false, code: string, message: string }}
 */
function validateRun({ distanceKm, durationMinutes }) {
  const distance = Number(distanceKm);
  const duration = Number(durationMinutes);

  if (
    !Number.isFinite(distance) ||
    !Number.isFinite(duration) ||
    distance <= 0 ||
    duration <= 0
  ) {
    return { ok: false, code: 'invalid_data', message: REJECTIONS.invalid_data };
  }

  const pace = duration / distance;
  const minPace = minPaceForDistance(distance);

  // The epsilon absorbs binary float noise (11.62 / 4.15 === 2.7999999999999994)
  // so a run that is exactly on the floor is allowed.
  if (pace < minPace - 1e-9) {
    return { ok: false, code: 'impossible_pace', message: REJECTIONS.impossible_pace };
  }

  return {
    ok: true,
    distanceKm: distance,
    durationMinutes: duration,
    pace,
    activityType: classifyActivityType(distance)
  };
}

module.exports = {
  MIN_PACE_MINUTES_PER_KM,
  PACE_TIERS,
  REJECTIONS,
  SPRINT_MAX_DISTANCE_KM,
  classifyActivityType,
  minPaceForDistance,
  validateRun
};
