/**
 * Seed: reward catalog (+ an optional demo user outside production).
 *
 *   npm run seed                 catalog + demo user (unless NODE_ENV=production)
 *   npm run seed -- --no-demo    catalog only
 *
 * !!! PLACEHOLDER CATALOG (handoff Q-28): the PO has not supplied the 12-item list. Every item below
 * !!! is a placeholder built from the mockup's partial costs (350/500/600/750/900/1500) plus the
 * !!! handoff's required minimum items (Running Socks 600 digital; VIP Trail Race Entry Pass stock 1;
 * !!! at least one physical item). Replace with the PO list before release.
 *
 * Idempotent: items are inserted with ON CONFLICT (slug) DO NOTHING, so re-running never resets stock.
 * The seed never inserts a welcome_bonus ledger row (Doc §11); demo points use reason 'run_credit' (Q-27).
 */
import { loadEnv } from './env.js';
import { closePool, ensureSchema, getPool, withTransaction } from './db.js';
import { hashPassword } from './auth.js';
import { lockUser } from './ledger.js';

loadEnv();

const PLACEHOLDER_NOTE = '[Placeholder item pending PO catalog, Q-28] ';
const STD_TERMS =
  'One voucher per redemption. Points cannot be refunded once issued. Valid until the date shown on the voucher.';

interface SeedItem {
  slug: string;
  title: string;
  description: string;
  terms: string;
  cost: number;
  stock: number;
  fulfillment: 'digital' | 'physical';
  image: string | null;
  voucher_valid_days: number;
}

const item = (
  slug: string,
  title: string,
  description: string,
  cost: number,
  stock: number,
  fulfillment: 'digital' | 'physical',
  voucher_valid_days: number,
): SeedItem => ({
  slug,
  title,
  description: PLACEHOLDER_NOTE + description,
  terms: STD_TERMS + (fulfillment === 'physical' ? ' Ships to the address entered at redemption.' : ''),
  cost,
  stock,
  fulfillment,
  image: null, // no image assets yet; the UI shows its fallback
  voucher_valid_days,
});

export const PLACEHOLDER_CATALOG: SeedItem[] = [
  item('energy-gel-pack', 'Energy Gel Pack', 'A partner-store voucher for a pack of energy gels.', 350, 100, 'digital', 30),
  item('insulated-water-bottle', 'Insulated Water Bottle', 'A 750 ml insulated steel bottle, shipped to you.', 500, 25, 'physical', 90),
  item('running-socks', 'Running Socks', 'A partner-store voucher for one pair of performance running socks.', 600, 50, 'digital', 30),
  item('reflective-armband', 'Reflective Armband', 'A high-visibility reflective armband for night runs, shipped to you.', 450, 40, 'physical', 90),
  item('5k-race-entry', '5K Race Entry Voucher', 'Entry to a partner 5K race of your choice.', 750, 30, 'digital', 60),
  item('sports-massage-discount', 'Sports Massage Discount', 'A partner-clinic discount voucher for a 30-minute sports massage.', 900, 20, 'digital', 45),
  item('running-cap', 'Running Cap', 'A lightweight, breathable running cap, shipped to you.', 700, 30, 'physical', 90),
  item('coffee-voucher', 'Post-Run Coffee Voucher', 'A partner-cafe voucher for one coffee.', 200, 200, 'digital', 14),
  item('gym-day-pass', 'Gym Day Pass', 'A one-day pass at a partner gym.', 800, 25, 'digital', 30),
  item('running-shoe-discount', 'Running Shoe Discount', 'A partner-store discount voucher on running shoes.', 1200, 15, 'digital', 60),
  item('half-marathon-entry', 'Half Marathon Entry Voucher', 'Entry to a partner half marathon.', 1500, 10, 'digital', 90),
  item('vip-trail-race-pass', 'VIP Trail Race Entry Pass', 'VIP entry to the partner trail race, including the start-area lounge.', 1500, 1, 'digital', 60),
];

const DEMO = { email: 'demo.runner@example.com', password: 'Runner123', display_name: 'Demo Runner', points: 1000 };

async function seedCatalog(): Promise<number> {
  let inserted = 0;
  for (const it of PLACEHOLDER_CATALOG) {
    const r = await getPool().query(
      `INSERT INTO reward_items (slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (slug) DO NOTHING`,
      [it.slug, it.title, it.description, it.terms, it.cost, it.stock, it.fulfillment, it.image, it.voucher_valid_days],
    );
    inserted += r.rowCount ?? 0;
  }
  return inserted;
}

/** An onboarded demo user with +1000 run_credit points (never a welcome_bonus row). */
async function seedDemoUser(): Promise<boolean> {
  const passwordHash = await hashPassword(DEMO.password);
  return withTransaction(async (client) => {
    const ins = await client.query<{ id: number }>(
      `INSERT INTO users (email, password_hash, display_name, gender, date_of_birth, weight_kg, height_cm,
                          weekly_goal_km, is_onboarded)
       VALUES ($1, $2, $3, 'prefer_not_to_say', '1990-05-15', 70, 178, 20, true)
       ON CONFLICT ((lower(email))) DO NOTHING
       RETURNING id`,
      [DEMO.email, passwordHash, DEMO.display_name],
    );
    if (ins.rowCount !== 1) return false;
    const userId = ins.rows[0].id;
    await lockUser(client, userId); // §0: lock users before any ledger INSERT
    await client.query(
      `INSERT INTO point_ledger (user_id, delta, reason, expires_at)
       VALUES ($1, $2, 'run_credit', now() + interval '12 months')`,
      [userId, DEMO.points],
    );
    return true;
  });
}

async function main(): Promise<void> {
  await ensureSchema();
  const items = await seedCatalog();
  console.log(`[seed] reward_items: ${items} inserted, ${PLACEHOLDER_CATALOG.length - items} already present (PLACEHOLDER catalog, Q-28)`);
  const wantDemo = process.env.NODE_ENV !== 'production' && !process.argv.includes('--no-demo');
  if (wantDemo) {
    const created = await seedDemoUser();
    console.log(
      created
        ? `[seed] demo user created: ${DEMO.email} / ${DEMO.password} (+${DEMO.points} run_credit)`
        : `[seed] demo user already exists: ${DEMO.email}`,
    );
  }
}

main()
  .catch((err) => {
    console.error('[seed] failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
