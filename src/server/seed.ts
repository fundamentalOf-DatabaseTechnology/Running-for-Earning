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
 * - KAN-6 (US-03): "Presentation Runner" — a login-able, fully onboarded
 *   demo account with a presentation-ready FR-3.3 ledger (staggered PAST
 *   created_at dates, signed deltas, clean 1,800 PTS balance) and an
 *   FR-3.4 expiring-soon story: the two oldest earning entries
 *   (+500 / +150, earned 340/338 days ago) expire ~25/~27 days after
 *   seeding, so the expiring-soon widget shows "650 PTS" during the demo.
 *   Earning entries get expires_at = created_at + 12 months (D1/D5),
 *   redemptions keep expires_at NULL. Upserted by email (password
 *   refreshed on every run); the ledger is inserted only when the user
 *   has no ledger rows yet, so the whole account is idempotent and never
 *   duplicates demo history.
 *
 * Idempotency: KAN-4 + KAN-6 accounts upsert by email; KAN-5 demo
 * accounts are skipped when a user with the same display_name already
 * exists. Deliberately does NOT use the reason 'welcome_bonus' — that
 * reason is reserved for the one-time onboarding bonus (AC-11) and is
 * guarded by a partial unique index. Targets the DEV database
 * (DATABASE_URL) only — never the test database.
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
  /** Days before seeding the entry was "earned/redeemed" (staggered past dates). */
  daysAgo?: number;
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

/**
 * KAN-6: presentation-ready demo account (login-able, onboarded, rich
 * FR-3.3 ledger history + FR-3.4 expiring-soon story). Balance totals a
 * clean 1,800 PTS: +2600 earned / −800 redeemed.
 */
const PRESENTATION_ACCOUNT = {
  email: 'presentation@runningrewards.test',
  password: 'Present#2026Run',
  displayName: 'Presentation Runner',
  gender: 'Male',
  dateOfBirth: '1988-09-12',
  weightKg: 72,
  heightCm: 178,
  weeklyGoalKm: 30,
  ledger: [
    { delta: 500, reason: 'run_credit — 10km weekend run', daysAgo: 340 },
    { delta: 150, reason: 'run_credit — 3km lunch run', daysAgo: 338 },
    { delta: 300, reason: 'run_credit — 5km tempo run', daysAgo: 200 },
    { delta: 1000, reason: 'run_credit — half marathon milestone', daysAgo: 120 },
    { delta: -300, reason: 'redemption — Water Bottle', daysAgo: 60 },
    { delta: 250, reason: 'run_credit — 8km trail run', daysAgo: 45 },
    { delta: -500, reason: 'redemption — Running Socks', daysAgo: 10 },
    { delta: 400, reason: 'run_credit — 7km interval session', daysAgo: 20 },
  ] as DemoLedgerRow[],
};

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

  await seedPresentationAccount(pool);

  await seedRewardCatalog(pool);

  await closePool();
}

/**
 * KAN-7 (US-04/D3): the reward catalog — 12 items spanning apparel,
 * hydration gear, race passes, and accessories, every one with a bundled
 * royalty-free photographic thumbnail (Unsplash License — see
 * src/client/public/img/rewards/ATTRIBUTIONS.md).
 *
 * Includes the BRD-mandated edge-case fixtures:
 * - "VIP Trail Race Entry Pass": stock = 1 (AC-20 concurrency race test).
 * - "Reflective Windbreaker Jacket": stock = 0 (AC-7 out-of-stock path).
 *
 * Per-item voucher_valid_days (D1) makes voucher expiry heterogeneous.
 * Idempotent: upserted by slug; re-running never duplicates items or
 * resets stock that was consumed during manual QA (stock only moves via
 * SQL/seed per D3). Targets the DEV database only.
 */
const REWARD_ITEMS: Array<{
  slug: string;
  title: string;
  description: string;
  terms: string;
  cost: number;
  stock: number;
  fulfillment: 'digital' | 'physical';
  image: string;
  voucherValidDays: number;
}> = [
  {
    slug: 'energy-gel-pack',
    title: 'Energy Gel Pack (6x)',
    description:
      'Six isotonic endurance energy gels with electrolytes and 22g fast-absorbing carbohydrates.',
    terms:
      'Redeem in-app to generate a unique Voucher Code valid online or at any participating partner nutrition counter. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 350,
    stock: 20,
    fulfillment: 'digital',
    image: '/img/rewards/energy-gel-pack.jpg',
    voucherValidDays: 120,
  },
  {
    slug: 'water-bottle',
    title: 'Insulated Water Bottle',
    description:
      'Double-walled 750ml stainless steel hydration flask with high-flow athletic spout.',
    terms:
      'Physical item: confirm your shipping address at checkout for complimentary delivery within 5-7 business days. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 500,
    stock: 15,
    fulfillment: 'physical',
    image: '/img/rewards/water-bottle.jpg',
    voucherValidDays: 180,
  },
  {
    slug: 'city-10k-race-pass',
    title: 'City 10K Race Entry Pass',
    description:
      'Complimentary entry bib for the annual City 10K — chip-timed course with a scenic waterfront finish.',
    terms:
      'Apply your generated race registration code on the official event registration portal. Codes are non-transferable. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 650,
    stock: 25,
    fulfillment: 'digital',
    image: '/img/rewards/city-10k-race-pass.jpg',
    voucherValidDays: 90,
  },
  {
    slug: 'running-shoes',
    title: 'Trail Running Shoes',
    description:
      'Cushioned all-terrain running shoes with a grippy outsole and breathable engineered mesh upper.',
    terms:
      'Redeem in-app to generate a unique Voucher Code valid online or at any participating partner running store. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 600,
    stock: 8,
    fulfillment: 'digital',
    image: '/img/rewards/running-shoes.jpg',
    voucherValidDays: 365,
  },
  {
    slug: 'running-shorts',
    title: 'Lightweight Running Shorts',
    description:
      'Featherlight 5-inch running shorts with a zip pocket, reflective trim, and anti-chafe liner.',
    terms:
      'Physical item: confirm your shipping address at checkout for complimentary delivery within 5-7 business days. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 700,
    stock: 12,
    fulfillment: 'physical',
    image: '/img/rewards/running-shorts.jpg',
    voucherValidDays: 180,
  },
  {
    slug: 'running-cap',
    title: 'Featherweight Running Cap',
    description:
      'Laser-perforated breathable running cap with reflective night-visibility trim.',
    terms:
      'Physical item: confirm your shipping address at checkout for complimentary delivery within 5-7 business days. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 750,
    stock: 6,
    fulfillment: 'physical',
    image: '/img/rewards/running-cap.jpg',
    voucherValidDays: 180,
  },
  {
    slug: 'performance-tee',
    title: 'Performance Running Tee',
    description:
      'Silky quick-dry running tee with flatlock seams and a tapered athletic fit.',
    terms:
      'Physical item: confirm your shipping address at checkout for complimentary delivery within 5-7 business days. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 800,
    stock: 10,
    fulfillment: 'physical',
    image: '/img/rewards/performance-tee.jpg',
    voucherValidDays: 180,
  },
  {
    slug: 'vip-trail-race-pass',
    title: 'VIP Trail Race Entry Pass',
    description:
      'Complimentary entry bib for the upcoming City 10K & Trail Challenge (limited — 1 remaining slot!).',
    terms:
      'Apply your generated race pass code on the official event registration portal. Passes are non-transferable and strictly limited. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 900,
    stock: 1,
    fulfillment: 'digital',
    image: '/img/rewards/vip-trail-race-pass.jpg',
    voucherValidDays: 90,
  },
  {
    slug: 'sport-sunglasses',
    title: 'Sport Shield Sunglasses',
    description:
      'Impact-resistant wraparound sport sunglasses with UV400 lenses and a no-slip nose bridge.',
    terms:
      'Physical item: confirm your shipping address at checkout for complimentary delivery within 5-7 business days. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 1100,
    stock: 5,
    fulfillment: 'physical',
    image: '/img/rewards/sport-sunglasses.jpg',
    voucherValidDays: 180,
  },
  {
    slug: 'hydration-vest',
    title: 'Hydration Race Vest',
    description:
      '5L trail race vest with two soft-flask pockets and a bounce-free ergonomic harness.',
    terms:
      'Physical item: confirm your shipping address at checkout for complimentary delivery within 5-7 business days. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 1200,
    stock: 4,
    fulfillment: 'physical',
    image: '/img/rewards/hydration-vest.jpg',
    voucherValidDays: 180,
  },
  {
    slug: 'wireless-earbuds',
    title: 'Wireless Sport Earbuds',
    description:
      'Sweat-resistant wireless earbuds with an ear-hook design and 8 hours of playback.',
    terms:
      'Physical item: confirm your shipping address at checkout for complimentary delivery within 5-7 business days. Points are deducted atomically upon confirmation and cannot be refunded once issued.',
    cost: 1400,
    stock: 7,
    fulfillment: 'physical',
    image: '/img/rewards/wireless-earbuds.jpg',
    voucherValidDays: 365,
  },
  {
    slug: 'windbreaker-jacket',
    title: 'Reflective Windbreaker Jacket',
    description:
      'Ultralight packable wind-resistant shell designed for early-morning and night road runs.',
    terms:
      'Currently out of stock — check back after the next restock. Points are only deducted on a successful redemption.',
    cost: 1500,
    stock: 0,
    fulfillment: 'physical',
    image: '/img/rewards/windbreaker-jacket.jpg',
    voucherValidDays: 365,
  },
];

async function seedRewardCatalog(pool: import('pg').Pool): Promise<void> {
  for (const item of REWARD_ITEMS) {
    await pool.query(
      `INSERT INTO reward_items (slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (slug) DO UPDATE SET
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         terms = EXCLUDED.terms,
         cost = EXCLUDED.cost,
         fulfillment = EXCLUDED.fulfillment,
         image = EXCLUDED.image,
         voucher_valid_days = EXCLUDED.voucher_valid_days`,
      [
        item.slug,
        item.title,
        item.description,
        item.terms,
        item.cost,
        item.stock,
        item.fulfillment,
        item.image,
        item.voucherValidDays,
      ],
    );
  }
  console.log(`seeded reward catalog: ${REWARD_ITEMS.length} items (stock preserved on re-run)`);
}

/**
 * KAN-6: seed the presentation account (idempotent end to end).
 *
 * - Account: upserted by normalized email (same pattern as QA_ACCOUNTS);
 *   the password is refreshed on every run so the demo login always works.
 * - Ledger: inserted ONLY when the user has no ledger rows yet — re-running
 *   the seed never duplicates the demo history (append-only point_ledger).
 * - Dates: each entry's created_at is staggered into the past (daysAgo);
 *   earning entries get expires_at = created_at + 12 months (D1/D5), so
 *   the oldest entries land inside the 30-day expiring-soon window.
 */
async function seedPresentationAccount(pool: import('pg').Pool): Promise<void> {
  const account = PRESENTATION_ACCOUNT;
  const hash = await hashPassword(account.password);

  const upserted = await pool.query<{ id: number }>(
    `INSERT INTO users (display_name, gender, date_of_birth, weight_kg, height_cm,
                        weekly_goal_km, is_onboarded, email, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8)
     ON CONFLICT (lower(email)) DO UPDATE SET password_hash = EXCLUDED.password_hash
     RETURNING id`,
    [
      account.displayName,
      account.gender,
      account.dateOfBirth,
      account.weightKg,
      account.heightCm,
      account.weeklyGoalKm,
      account.email,
      hash,
    ],
  );
  const userId = upserted.rows[0].id;

  const existingLedger = await pool.query<{ count: number }>(
    'SELECT COUNT(*)::int AS count FROM point_ledger WHERE user_id = $1',
    [userId],
  );
  if (existingLedger.rows[0].count > 0) {
    console.log(
      `skipped ledger: "${account.displayName}" (user id ${userId}) already has ${existingLedger.rows[0].count} ledger row(s)`,
    );
    return;
  }

  for (const entry of account.ledger) {
    // Staggered past created_at; earning entries expire 12 months after
    // they were earned (NOT after seeding), redemptions never expire.
    await pool.query(
      `INSERT INTO point_ledger (user_id, delta, reason, created_at, expires_at)
       VALUES (
         $1, $2, $3,
         now() - make_interval(days => $4),
         CASE WHEN $2 > 0
              THEN now() - make_interval(days => $4) + INTERVAL '12 months'
              ELSE NULL END
       )`,
      [userId, entry.delta, entry.reason, entry.daysAgo ?? 0],
    );
  }

  const balance = await pool.query<{ balance: string }>(
    'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM point_ledger WHERE user_id = $1',
    [userId],
  );
  console.log(
    `seeded: "${account.displayName}" (user id ${userId}, email ${account.email}, balance=${balance.rows[0].balance})`,
  );
}

main().catch((error: unknown) => {
  console.error('seed failed:', error);
  process.exit(1);
});
