const Activity = require('../models/Activity');
const User = require('../models/User');
const SprintQuota = require('../models/SprintQuota');
const { addLedgerEntry } = require('./hashChain');
const { getBalance } = require('./ledger');
const { sendNotification } = require('./notifications');
const { classifyActivityType, validateRun } = require('./antiCheat');

const POINTS_PER_KM = 20;
// Flat award for a sprint (< 1 km), capped per UTC day so short runs cannot be
// farmed. Normal runs stay 20 pts/km with no cap.
const SPRINT_POINTS = 5;
const SPRINT_DAILY_CAP = 5;

/**
 * The pipeline splits run handling into two halves so the compute half needs no
 * database access — which is exactly what lets PySpark replace it untouched.
 *
 *   computeRunVerdict()  pure: anti-cheat + points.        (run-processor.js today,
 *                                                           the Spark job later)
 *   applyRunVerdict()    DB: claim the row, award, notify. (the API's
 *                                                           run-processed consumer)
 */

/**
 * Decides what a run is worth. No I/O, so it is safe to run in a Spark executor
 * or a plain Node worker.
 *
 * The route already ran this before publishing; repeating it here means a
 * message injected straight onto the topic still cannot award points for an
 * impossible pace.
 *
 * The activity type is derived from distance here (not read from the event):
 * < 1 km is a sprint and earns a flat SPRINT_POINTS, >= 1 km is a run earning
 * POINTS_PER_KM per km.
 *
 * @returns {{ok: boolean, status: 'completed'|'rejected', earnedPoints: number,
 *            distanceKm: number, durationMinutes: number, activityType: 'run'|'sprint',
 *            rejectionReason: string|null}}
 */
function computeRunVerdict(event) {
  const verdict = validateRun({
    distanceKm: event?.distanceKm,
    durationMinutes: event?.durationMinutes
  });

  if (!verdict.ok) {
    return {
      ok: false,
      status: 'rejected',
      earnedPoints: 0,
      distanceKm: Number(event?.distanceKm) || 0,
      durationMinutes: Number(event?.durationMinutes) || 0,
      activityType: classifyActivityType(Number(event?.distanceKm)),
      rejectionReason: verdict.message
    };
  }

  return {
    ok: true,
    status: 'completed',
    earnedPoints:
      verdict.activityType === 'sprint'
        ? SPRINT_POINTS
        : Math.floor(verdict.distanceKm * POINTS_PER_KM),
    distanceKm: verdict.distanceKm,
    durationMinutes: verdict.durationMinutes,
    activityType: verdict.activityType,
    rejectionReason: null
  };
}

function utcDayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/**
 * Atomically takes one sprint award slot for the runner's UTC day.
 * Returns false when the daily cap is already reached.
 */
async function reserveSprintSlot(userId, day) {
  try {
    await SprintQuota.updateOne(
      { userId, day },
      { $setOnInsert: { count: 0 } },
      { upsert: true }
    );
  } catch (err) {
    // Concurrent first insert of the day — the row exists now.
    if (err?.code !== 11000) throw err;
  }

  const reserved = await SprintQuota.findOneAndUpdate(
    { userId, day, count: { $lt: SPRINT_DAILY_CAP } },
    { $inc: { count: 1 } },
    { returnDocument: 'after' }
  );

  return Boolean(reserved);
}

async function releaseSprintSlot(userId, day) {
  await SprintQuota.updateOne(
    { userId, day, count: { $gt: 0 } },
    { $inc: { count: -1 } }
  );
}

/**
 * Applies a verdict to the stored activity and the user's points.
 *
 * Idempotent: Kafka delivers at-least-once, so the row is *claimed* with a
 * conditional update (only a `pending` row matches). A redelivered verdict finds
 * nothing to claim and returns early — without that guard a retry would append a
 * second ledger entry and double the runner's points.
 *
 * @param {{activityId: string, userId?: string, status: 'completed'|'rejected',
 *          earnedPoints?: number, rejectionReason?: string|null}} verdict
 */
async function applyRunVerdict(verdict) {
  const activityId = verdict?.activityId ? String(verdict.activityId) : null;

  if (!activityId) {
    return { ok: false, duplicate: false, reason: 'missing activityId' };
  }

  let claimed;

  try {
    claimed = await Activity.findOneAndUpdate(
      { _id: activityId, status: 'pending' },
      { $set: { status: 'processing' } },
      { returnDocument: 'after' }
    );
  } catch (err) {
    console.error('Run claim failed:', activityId, err.message);
    return { ok: false, duplicate: false, activityId, reason: 'claim failed' };
  }

  if (!claimed) {
    // Either already settled, or there is no such run. Report the stored state so
    // a caller can answer the client without touching the ledger again.
    const existing = await Activity.findById(activityId)
      .select('status earnedPoints userId rejectionReason')
      .lean()
      .catch(() => null);

    return {
      ok: Boolean(existing && existing.status === 'completed'),
      duplicate: true,
      activityId,
      status: existing?.status ?? 'missing',
      earnedPoints: existing?.earnedPoints ?? 0,
      userId: existing?.userId ? String(existing.userId) : null,
      rejectionReason: existing?.rejectionReason ?? null
    };
  }

  const userId = claimed.userId;
  const activityType = classifyActivityType(claimed.distanceKm);
  const isSprint = activityType === 'sprint';
  let quotaDay = null;
  let quotaReserved = false;

  try {
    if (verdict.status === 'rejected') {
      const reason = verdict.rejectionReason || 'Run rejected.';

      await Activity.updateOne(
        { _id: activityId },
        {
          $set: {
            status: 'rejected',
            earnedPoints: 0,
            processedAt: new Date(),
            rejectionReason: reason
          }
        }
      );

      await sendNotification({
        recipientId: userId,
        type: 'system',
        title: 'Run rejected',
        body: reason,
        data: { activityId, status: 'rejected' }
      });

      return {
        ok: false,
        duplicate: false,
        activityId,
        userId: String(userId),
        status: 'rejected',
        earnedPoints: 0,
        rejectionReason: reason
      };
    }

    let earnedPoints = Math.max(0, Math.floor(Number(verdict.earnedPoints) || 0));

    if (isSprint) {
      // Flat award, capped per UTC day. The conditional increment is the atomic
      // gate, so concurrent/redelivered verdicts cannot exceed the cap.
      earnedPoints = SPRINT_POINTS;
      quotaDay = utcDayKey();
      quotaReserved = await reserveSprintSlot(userId, quotaDay);

      if (!quotaReserved) {
        const updatedUser = await User.findByIdAndUpdate(
          userId,
          {
            $inc: {
              'stats.totalRuns': 1,
              'stats.totalDistanceKm': claimed.distanceKm,
              'stats.totalTimeMinutes': claimed.durationMinutes
            }
          },
          { returnDocument: 'after', projection: { stats: 1 } }
        );

        await Activity.updateOne(
          { _id: activityId },
          {
            $set: {
              status: 'completed',
              earnedPoints: 0,
              processedAt: new Date(),
              rejectionReason: null,
              sprintCapReached: true
            }
          }
        );

        await sendNotification({
          recipientId: userId,
          type: 'system',
          title: 'Sprint limit reached',
          body: 'Daily sprint limit reached — this sprint earned no points.',
          data: {
            activityId,
            status: 'completed',
            earnedPoints: '0',
            activityType,
            reason: 'sprint_daily_cap'
          }
        });

        return {
          ok: true,
          duplicate: false,
          activityId,
          userId: String(userId),
          status: 'completed',
          earnedPoints: 0,
          capped: true,
          stats: updatedUser?.stats ?? null
        };
      }
    }

    // Ledger + stats together. The hash-chained ledger is the only source of
    // truth for points, and utils/hashChain is its sole writer (backend rules).
    const [updatedUser] = await Promise.all([
      User.findByIdAndUpdate(
        userId,
        {
          $inc: {
            'stats.totalRuns': 1,
            'stats.totalDistanceKm': claimed.distanceKm,
            'stats.totalTimeMinutes': claimed.durationMinutes
          }
        },
        { returnDocument: 'after', projection: { stats: 1 } }
      ),
      addLedgerEntry(userId, earnedPoints, 'run_earned')
    ]);

    const balance = await getBalance(userId);

    await Activity.updateOne(
      { _id: activityId },
      {
        $set: {
          status: 'completed',
          earnedPoints,
          processedAt: new Date(),
          rejectionReason: null,
          sprintCapReached: false
        }
      }
    );

    // Delivered over Socket.io when the runner is online, otherwise FCM.
    await sendNotification({
      recipientId: userId,
      type: 'system',
      title: isSprint ? 'Sprint processed' : 'Run processed',
      body: `${claimed.distanceKm} km accepted — +${earnedPoints} points.`,
      data: {
        activityId,
        status: 'completed',
        earnedPoints: String(earnedPoints),
        activityType,
        balance: String(balance)
      }
    });

    return {
      ok: true,
      duplicate: false,
      activityId,
      userId: String(userId),
      status: 'completed',
      earnedPoints,
      points: balance,
      stats: updatedUser?.stats ?? null
    };
  } catch (err) {
    if (quotaReserved && quotaDay) {
      await releaseSprintSlot(userId, quotaDay).catch((releaseErr) => {
        console.error('Releasing sprint quota failed:', activityId, releaseErr.message);
      });
    }

    console.error('Applying run verdict failed:', activityId, err);

    // Keep it visible rather than silently stuck in `processing`.
    await Activity.updateOne(
      { _id: activityId },
      { $set: { status: 'failed', processedAt: new Date(), rejectionReason: err.message } }
    ).catch(() => {});

    return { ok: false, duplicate: false, activityId, userId: String(userId), status: 'failed', reason: err.message };
  }
}

/**
 * Records a run that could not be queued at all (broker down). It is stored but
 * can never be processed, so the row is closed out instead of sitting `pending`
 * forever.
 */
async function markRunFailed(activityId, reason) {
  try {
    await Activity.updateOne(
      { _id: activityId, status: 'pending' },
      { $set: { status: 'failed', processedAt: new Date(), rejectionReason: reason } }
    );
  } catch (err) {
    console.error('Marking run failed:', activityId, err.message);
  }
}

module.exports = {
  POINTS_PER_KM,
  SPRINT_DAILY_CAP,
  SPRINT_POINTS,
  applyRunVerdict,
  computeRunVerdict,
  markRunFailed
};
