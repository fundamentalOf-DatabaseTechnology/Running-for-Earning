import 'dotenv/config';
import { getPool, closePool } from './db';
import { hashPassword } from './auth/password';

/**
 * Seed accounts for QA/Dev only (US-01, KAN-4). Registration (sign-up) is a
 * future story, so QA uses these accounts to exercise login.
 *
 * Run with:  npm run seed
 * Idempotent: re-running updates the passwords of existing accounts.
 */
const SEED_ACCOUNTS = [
  { email: 'runner.qa@runningrewards.test', password: 'Runner#2026', displayName: 'QA Runner' },
  { email: 'dev@runningrewards.test', password: 'Dev#2026pass', displayName: 'Dev Runner' },
];

async function main(): Promise<void> {
  const pool = getPool();
  for (const account of SEED_ACCOUNTS) {
    const hash = await hashPassword(account.password);
    await pool.query(
      `INSERT INTO users (display_name, date_of_birth, email, password_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (lower(email)) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [account.displayName, '1990-01-01', account.email, hash],
    );
    console.log(`Seeded QA account: ${account.email}`);
  }
  await closePool();
}

main().catch((error) => {
  console.error('Seeding failed:', error);
  process.exit(1);
});
