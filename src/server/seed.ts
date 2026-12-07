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
 *
 * Photos (Sprint 4 E10): each item has a hotlinked Unsplash photo in reward_items.image_url (S4-Q-4; the
 * legacy `image` column stays NULL). Existing rows are backfilled only where image_url AND image are both
 * NULL (R10.3), so an admin upload is never overwritten and stock is never touched. Photographer credits
 * are comments only (S4-Q-2; Unsplash License, attribution not required). An item whose photo could not be
 * verified keeps image_url NULL and the UI shows its placeholder.
 *
 * Importing this module has no side effects (tests import seedCatalog); main() runs only when executed.
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './env.js';
import { closePool, ensureSchema, getPool, withTransaction, type Queryable } from './db.js';
import { hashPassword } from './auth.js';
import { lockUser } from './ledger.js';

const PLACEHOLDER_NOTE = '[Placeholder item pending PO catalog, Q-28] ';
const STD_TERMS =
  'One voucher per redemption. Points cannot be refunded once issued. Valid until the date shown on the voucher.';

export interface SeedItem {
  slug: string;
  title: string;
  description: string;
  terms: string;
  cost: number;
  stock: number;
  fulfillment: 'digital' | 'physical';
  /** R10.1: seeded photos go into image_url. null only where no verified photo exists (see the item). */
  image_url: string | null;
  voucher_valid_days: number;
}

/** R10.2: the size/format parameters every seeded Unsplash URL carries. */
const UNSPLASH_PARAMS = 'w=800&q=80&auto=format&fit=crop';
const unsplash = (photoId: string): string => `https://images.unsplash.com/${photoId}?${UNSPLASH_PARAMS}`;

const item = (
  slug: string,
  title: string,
  description: string,
  cost: number,
  stock: number,
  fulfillment: 'digital' | 'physical',
  voucher_valid_days: number,
  image_url: string | null,
): SeedItem => ({
  slug,
  title,
  description: PLACEHOLDER_NOTE + description,
  terms: STD_TERMS + (fulfillment === 'physical' ? ' Ships to the address entered at redemption.' : ''),
  cost,
  stock,
  fulfillment,
  image_url,
  voucher_valid_days,
});

export const PLACEHOLDER_CATALOG: SeedItem[] = [
  item('energy-gel-pack', 'Energy Gel Pack', 'A partner-store voucher for a pack of energy gels.', 350, 100, 'digital', 30,
    // No verifiable Unsplash photo of energy gels was found (S4 Dev notes); the UI shows the placeholder.
    null),
  item('insulated-water-bottle', 'Insulated Water Bottle', 'A 750 ml insulated steel bottle, shipped to you.', 500, 25, 'physical', 90,
    // Photo by Martin Sanchez on Unsplash — https://unsplash.com/photos/igSCxtyORzY
    unsplash('photo-1506353219544-65860ffc5f41')),
  item('running-socks', 'Running Socks', 'A partner-store voucher for one pair of performance running socks.', 600, 50, 'digital', 30,
    // Photo by Anna Evans on Unsplash — https://unsplash.com/photos/90kNrvWerXs
    unsplash('photo-1730447153639-f559d50a91ec')),
  item('reflective-armband', 'Reflective Armband', 'A high-visibility reflective armband for night runs, shipped to you.', 450, 40, 'physical', 90,
    // Photo by Filip Mroz on Unsplash — https://unsplash.com/photos/XCkRGOX2VgM
    unsplash('photo-1480179087180-d9f0ec044897')),
  item('5k-race-entry', '5K Race Entry Voucher', 'Entry to a partner 5K race of your choice.', 750, 30, 'digital', 60,
    // Photo by Miguel A Amutio on Unsplash — https://unsplash.com/photos/QDv-uBc-poY
    unsplash('photo-1613936360976-8f35cf0e5461')),
  item('sports-massage-discount', 'Sports Massage Discount', 'A partner-clinic discount voucher for a 30-minute sports massage.', 900, 20, 'digital', 45,
    // Photo by yury kirillov on Unsplash — https://unsplash.com/photos/pbUWW-CBoqY
    unsplash('photo-1649751361457-01d3a696c7e6')),
  item('running-cap', 'Running Cap', 'A lightweight, breathable running cap, shipped to you.', 700, 30, 'physical', 90,
    // Photo by Mediamodifier on Unsplash — https://unsplash.com/photos/t8HiP3e5abg
    unsplash('photo-1588850561407-ed78c282e89b')),
  item('coffee-voucher', 'Post-Run Coffee Voucher', 'A partner-cafe voucher for one coffee.', 200, 200, 'digital', 14,
    // Photo by Yoshiko Evanka on Unsplash — https://unsplash.com/photos/6rvanRNA2Jc
    unsplash('photo-1543233604-3baca4d35513')),
  item('gym-day-pass', 'Gym Day Pass', 'A one-day pass at a partner gym.', 800, 25, 'digital', 30,
    // Photo by Risen Wang on Unsplash — https://unsplash.com/photos/20jX9b35r_M
    unsplash('photo-1571902943202-507ec2618e8f')),
  item('running-shoe-discount', 'Running Shoe Discount', 'A partner-store discount voucher on running shoes.', 1200, 15, 'digital', 60,
    // Photo by Martin Katler on Unsplash — https://unsplash.com/photos/Y4fKN-RlMV4
    unsplash('photo-1562183241-b937e95585b6')),
  item('half-marathon-entry', 'Half Marathon Entry Voucher', 'Entry to a partner half marathon.', 1500, 10, 'digital', 90,
    // Photo by Mārtiņš Zemlickis on Unsplash — https://unsplash.com/photos/NPFu4GfFZ7E
    unsplash('photo-1452626038306-9aae5e071dd3')),
  item('vip-trail-race-pass', 'VIP Trail Race Entry Pass', 'VIP entry to the partner trail race, including the start-area lounge.', 1500, 1, 'digital', 60,
    // Photo by Markus Spiske on Unsplash — https://unsplash.com/photos/eRINBXKOqIA
    unsplash('photo-1702449414685-1ed9316b7253')),
];

const DEMO = { email: 'demo.runner@example.com', password: 'Runner123', display_name: 'Demo Runner', points: 1000 };

const UNSPLASH_URL_RE = /^https:\/\/images\.unsplash\.com\/photo-[A-Za-z0-9-]+\?/;
const REQUIRED_PARAMS: Record<string, string> = { w: '800', q: '80', auto: 'format', fit: 'crop' };
const OPTIONAL_PARAMS = new Set(['h', 'crop']);

/**
 * R10.2 seed-time assertion (throws before any DB access): every non-null image_url is an https Unsplash CDN
 * URL with exactly w=800&q=80&auto=format&fit=crop (any order; optionally h= / crop=), at most 512 chars,
 * and no two items share a URL. null means "no verified photo" (the item keeps the UI placeholder).
 */
export function assertCatalogImages(items: ReadonlyArray<Pick<SeedItem, 'slug' | 'image_url'>>): void {
  const seen = new Map<string, string>();
  for (const it of items) {
    const url = it.image_url;
    if (url === null) continue;
    const fail = (why: string): never => {
      throw new Error(`[seed] invalid image_url for ${it.slug}: ${why}`);
    };
    if (typeof url !== 'string') fail('not a string');
    if (url.length > 512) fail('longer than 512 characters');
    if (!UNSPLASH_URL_RE.test(url)) fail('must be https://images.unsplash.com/photo-<id>?...');
    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
    const keys = [...params.keys()];
    if (new Set(keys).size !== keys.length) fail('duplicate query parameter');
    for (const [k, v] of Object.entries(REQUIRED_PARAMS)) {
      if (params.get(k) !== v) fail(`missing ${k}=${v}`);
    }
    for (const k of keys) {
      if (!(k in REQUIRED_PARAMS) && !OPTIONAL_PARAMS.has(k)) fail(`unexpected parameter ${k}`);
    }
    const other = seen.get(url);
    if (other !== undefined) fail(`same URL as ${other}`);
    seen.set(url, it.slug);
  }
}

export interface SeedCatalogResult {
  /** rows inserted now (new slugs) */
  inserted: number;
  /** existing rows whose image_url was NULL (and legacy image NULL) and got the catalog photo now */
  imagesSet: number;
  /** existing rows left unchanged because they already had an image (admin upload, legacy, or earlier seed) */
  imagesUnchanged: number;
}

/**
 * Inserts missing catalog rows (ON CONFLICT DO NOTHING: stock is never reset), then backfills image_url on
 * existing rows only where image_url and image are both NULL (R10.3). Single autocommit statements; no users
 * lock and no ledger access. Re-running is a no-op.
 */
export async function seedCatalog(
  db: Queryable = getPool(),
  items: ReadonlyArray<SeedItem> = PLACEHOLDER_CATALOG,
): Promise<SeedCatalogResult> {
  assertCatalogImages(items);
  let inserted = 0;
  const insertedSlugs = new Set<string>();
  for (const it of items) {
    const r = await db.query(
      `INSERT INTO reward_items (slug, title, description, terms, cost, stock, fulfillment, image, image_url, voucher_valid_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9)
       ON CONFLICT (slug) DO NOTHING`,
      [it.slug, it.title, it.description, it.terms, it.cost, it.stock, it.fulfillment, it.image_url, it.voucher_valid_days],
    );
    if ((r.rowCount ?? 0) > 0) {
      inserted += 1;
      insertedSlugs.add(it.slug);
    }
  }
  let imagesSet = 0;
  let imagesUnchanged = 0;
  for (const it of items) {
    if (it.image_url === null || insertedSlugs.has(it.slug)) continue;
    const r = await db.query(
      'UPDATE reward_items SET image_url = $2 WHERE slug = $1 AND image_url IS NULL AND image IS NULL',
      [it.slug, it.image_url],
    );
    if ((r.rowCount ?? 0) > 0) imagesSet += 1;
    else imagesUnchanged += 1;
  }
  return { inserted, imagesSet, imagesUnchanged };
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
  loadEnv();
  await ensureSchema();
  const { inserted, imagesSet, imagesUnchanged } = await seedCatalog();
  console.log(
    `[seed] reward_items: ${inserted} inserted, ${PLACEHOLDER_CATALOG.length - inserted} already present (PLACEHOLDER catalog, Q-28)`,
  );
  console.log(`[seed] images: ${imagesSet} set on existing rows, ${imagesUnchanged} left unchanged (already had an image)`);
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

/** True when this file is the process entry point (tsx src/server/seed.ts or node dist/server/seed.js). */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const canon = (p: string): string => {
    let out = resolve(p);
    try {
      out = realpathSync(out);
    } catch {
      /* keep the resolved path */
    }
    return process.platform === 'win32' ? out.toLowerCase() : out;
  };
  return canon(fileURLToPath(import.meta.url)) === canon(entry);
}

if (isMainModule()) {
  main()
    .catch((err) => {
      console.error('[seed] failed:', err);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
