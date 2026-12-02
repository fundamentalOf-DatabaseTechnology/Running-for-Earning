import 'dotenv/config';
import { getPool, closePool } from './db';
import { hashPassword } from './auth/password';

/**
 * Dev/QA seed script (dev tooling — not app feature code). Union of:
 *
 * - KAN-4 (US-01): QA/dev login accounts (email + hashed password; on
 *   conflict the password is refreshed). is_onboarded stays false, so a
 *   seeded login routes into the KAN-5 onboarding flow.
 * - KAN-5 (US-02): two onboarding demo accounts on the DEV database:
 *   "Demo Runner": fully onboarded (is_onboarded = true) with ledger rows
 *   +1000 / +500 (run credits) and -250 (redemption) => balance 1,250.
 *   "New Runner": is_onboarded = false, no ledger rows — exercises the
 *   onboarding gate (AC-1) on next app load.
 *
 * Idempotency: KAN-4 accounts upsert by email; KAN-5 demo accounts are
 * skipped when a user with the same display_name already exists.
 * Deliberately does NOT use the reason 'welcome_bonus' — that reason is
 * reserved for the one-time onboarding bonus (AC-11) and is guarded by a
 * partial unique index.
 *
 * Run via `npm run seed` (see scripts/dev-up.sh) with DATABASE_URL set
 * (see src/.env.example).
 */

const QA_ACCOUNTS = [
  { email: 'runner.qa@runningrewards.test', password: 'Runner#2026', displayName: 'QA Runner' },
  { email: 'dev@runningrewards.test', password: 'Dev#2026pass', displayName: 'Dev Runner' },
];

interface DemoLedgerRow {
  delta: number;
  reason: string;
}

interface DemoAccount {
  displayName: string;
  gender: string | null;
  dateOfBirth: string;
  weightKg: number | null;
  heightCm: number | null;
  weeklyGoalKm: number | null;
  isOnboarded: boolean;
  ledger: DemoLedgerRow[];
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    displayName: 'Demo Runner',
    gender: 'Prefer not to say',
    dateOfBirth: '1990-05-15',
    weightKg: 70,
    heightCm: 175,
    weeklyGoalKm: 25,
    isOnboarded: true,
    ledger: [
      { delta: 1000, reason: 'run_credit — 10km run' },
      { delta: 500, reason: 'run_credit — 5km run' },
      { delta: -250, reason: 'redemption — Water Bottle' },
    ],
  },
  {
    displayName: 'New Runner',
    gender: null,
    dateOfBirth: '2000-01-01',
    weightKg: null,
    heightCm: null,
    weeklyGoalKm: null,
    isOnboarded: false,
    ledger: [],
  },
];

async function main(): Promise<void> {
  const pool = getPool();

  for (const account of QA_ACCOUNTS) {
    const hash = await hashPassword(account.password);
    await pool.query(
      `INSERT INTO users (display_name, date_of_birth, email, password_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (lower(email)) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [account.displayName, '1990-01-01', account.email, hash],
    );
    console.log(`Seeded QA account: ${account.email}`);
  }

  for (const account of DEMO_ACCOUNTS) {
    const existing = await pool.query('SELECT id FROM users WHERE display_name = $1', [
      account.displayName,
    ]);
    if (existing.rows.length > 0) {
      console.log(`skipped: "${account.displayName}" already exists (user id ${existing.rows[0].id})`);
      continue;
    }

    const inserted = await pool.query<{ id: number }>(
      `INSERT INTO users (display_name, gender, date_of_birth, weight_kg, height_cm, weekly_goal_km, is_onboarded)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        account.displayName,
        account.gender,
        account.dateOfBirth,
        account.weightKg,
        account.heightCm,
        account.weeklyGoalKm,
        account.isOnboarded,
      ],
    );
    const userId = inserted.rows[0].id;

    for (const entry of account.ledger) {
      // KAN-6 (D5): earning entries (delta > 0) carry the uniform 12-month
      // expiry; non-earning entries (redemptions) keep expires_at NULL.
      await pool.query(
        `INSERT INTO point_ledger (user_id, delta, reason, expires_at)
         VALUES ($1, $2, $3, CASE WHEN $2 > 0 THEN now() + INTERVAL '12 months' ELSE NULL END)`,
        [userId, entry.delta, entry.reason],
      );
    }

    const balance = await pool.query<{ balance: string }>(
      'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM point_ledger WHERE user_id = $1',
      [userId],
    );
    console.log(
      `created: "${account.displayName}" (user id ${userId}, is_onboarded=${account.isOnboarded}, balance=${balance.rows[0].balance})`,
    );
  }

  await closePool();
}

main().catch((error: unknown) => {
  console.error('seed failed:', error);
  process.exit(1);
});
