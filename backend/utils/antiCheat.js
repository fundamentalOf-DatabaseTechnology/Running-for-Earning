// Server-side run limits. A manipulated client can post whatever it likes to
// POST /api/activities, so these checks are the only thing standing between a
// forged run and the point ledger. Total distance is deliberately unlimited —
// only the pace has to be humanly possible.
//
// 2.8 min/km (a 1h58 marathon split) is faster than any human has sustained,
// so anything below that is forged rather than fast.
const MIN_PACE_MINUTES_PER_KM = 2.8;

const REJECTIONS = {
  invalid_data: 'Invalid run data.',
  impossible_pace: 'Run rejected: Pace is physically impossible. Anti-cheat triggered.'
};

/**
 * Validates a submitted run before it is stored.
 *
 * @returns {{ ok: true, distanceKm: number, durationMinutes: number, pace: number }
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

  // The epsilon absorbs binary float noise (11.62 / 4.15 === 2.7999999999999994)
  // so a run that is exactly 2:48 min/km is allowed.
  if (pace < MIN_PACE_MINUTES_PER_KM - 1e-9) {
    return { ok: false, code: 'impossible_pace', message: REJECTIONS.impossible_pace };
  }

  return { ok: true, distanceKm: distance, durationMinutes: duration, pace };
}

module.exports = {
  MIN_PACE_MINUTES_PER_KM,
  REJECTIONS,
  validateRun
};
