import { getPool } from '../db';

/**
 * Per-email consecutive-failure lockout for US-01 (KAN-4).
 *
 * Coordinator decision #5: 5 consecutive failed attempts per email trigger a
 * 15-minute lockout. Counters live in `login_attempts` keyed by the
 * normalized email so the rule also covers unknown (unregistered) addresses
 * without revealing whether an account exists.
 */

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

export interface LockState {
  failedCount: number;
  lockedUntil: Date | null;
}

/**
 * Whether the email is currently locked out. Expired lockouts are treated as
 * not locked; the counter restarts from 1 on the next failure.
 */
export async function isLocked(normalizedEmail: string): Promise<boolean> {
  const result = await getPool().query(
    `SELECT locked_until FROM login_attempts
      WHERE email_norm = $1 AND locked_until IS NOT NULL AND locked_until > now()`,
    [normalizedEmail],
  );
  return result.rows.length > 0;
}

/**
 * Atomically record one failed attempt and return the resulting lock state.
 * A failure while an earlier lockout has already expired restarts the
 * consecutive-failure count from 1.
 */
export async function recordFailedAttempt(normalizedEmail: string): Promise<LockState> {
  const result = await getPool().query(
    `INSERT INTO login_attempts (email_norm, failed_count, locked_until)
     VALUES ($1, 1, NULL)
     ON CONFLICT (email_norm) DO UPDATE SET
       failed_count = CASE
         WHEN login_attempts.locked_until IS NOT NULL AND login_attempts.locked_until > now()
           THEN login_attempts.failed_count + 1
         WHEN login_attempts.locked_until IS NOT NULL AND login_attempts.locked_until <= now()
           THEN 1
         ELSE login_attempts.failed_count + 1
       END,
       locked_until = CASE
         WHEN login_attempts.locked_until IS NOT NULL AND login_attempts.locked_until > now()
           THEN now() + make_interval(mins => $2)
         WHEN login_attempts.failed_count + 1 >= $3
           THEN now() + make_interval(mins => $2)
         ELSE NULL
       END,
       updated_at = now()
     RETURNING failed_count, locked_until`,
    [normalizedEmail, LOCKOUT_MINUTES, MAX_FAILED_ATTEMPTS],
  );
  const row = result.rows[0];
  return { failedCount: row.failed_count, lockedUntil: row.locked_until === null ? null : new Date(row.locked_until) };
}

/**
 * Combined guard used by the login route: returns the current lock state and
 * atomically consumes the attempt as a failure when `isFailure` is true.
 * Never reveals whether the account exists (same call for both paths).
 */
export async function applyAttempt(normalizedEmail: string, isFailure: boolean): Promise<void> {
  if (isFailure) {
    await recordFailedAttempt(normalizedEmail);
  } else {
    await clearFailures(normalizedEmail);
  }
}

/** Reset the counter after a successful login (AC-5: counter resets on success). */
export async function clearFailures(normalizedEmail: string): Promise<void> {
  await getPool().query('DELETE FROM login_attempts WHERE email_norm = $1', [normalizedEmail]);
}
