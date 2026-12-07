/**
 * Suite 12 (Sprint 4, E11): staff voucher validation, POST /api/staff/vouchers/redeem.
 * Real Express app + real PostgreSQL 16, no DB mocks. AC-11.15 – AC-11.26 and every row of the API contract.
 *
 * Fixtures: admins A1/A2 (is_admin via SQL, as R11.2 says), an onboarded runner R with vouchers redeemed
 * through the API (Active; one back-dated so it is Expired; one marked used by R via E5), a non-admin N.
 * `staffRateLimit` (clock + counter) and `staffHooks` are restored after every test.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureSchema } from '../../src/server/db.js';
import { staffHooks, staffRateLimit } from '../../src/server/staff.js';
import {
  addEarning,
  api,
  count,
  createItem,
  db,
  ITERATIONS,
  onboard,
  ONBOARDING,
  redeem,
  registerUser,
  resetDb,
  sha256,
  startServer,
  stockOf,
  stopServer,
  tokenOf,
  type TestUser,
} from './helpers.js';

const PATH = '/api/staff/vouchers/redeem';
const FIELD_MSG = 'Enter a code like RUN-ABC-1234.';
const realNow = staffRateLimit.now;
/** Each race iteration recreates the schema (~3-7 s on a Docker Desktop host), so the loops need more than 60 s. */
const RACE_TIMEOUT = 300_000;

beforeAll(startServer);
afterAll(stopServer);
beforeEach(resetDb);
afterEach(() => {
  staffRateLimit.reset();
  staffRateLimit.now = realNow;
  delete staffHooks.afterUpdate;
});

/* ------------------------------------------------------------------ fixtures */

async function staff(name: string): Promise<TestUser> {
  const u = await registerUser();
  await db.query('UPDATE users SET is_admin = true, display_name = $2 WHERE id = $1', [u.id, name]);
  return u;
}

/** Onboarded runner with plenty of points (display name "Demo Runner", DOB from ONBOARDING). */
async function runner(): Promise<TestUser> {
  const u = await registerUser();
  const ob = await onboard(u);
  if (ob.status !== 200) throw new Error(`onboard failed ${ob.status}`);
  await db.query(`UPDATE users SET display_name = 'Demo Runner' WHERE id = $1`, [u.id]);
  await addEarning(u.id, 100_000);
  return u;
}

interface Voucher {
  id: number;
  voucher_code: string;
}

async function voucherFor(u: TestUser, opts: { physical?: boolean; validDays?: number } = {}): Promise<Voucher> {
  const item = await createItem({ cost: 100, stock: 100, fulfillment: opts.physical ? 'physical' : 'digital', validDays: opts.validDays ?? 30 });
  const extra = opts.physical
    ? { address: { name: 'Secret Name', street: '1 Hidden Lane', city: 'Privacyville', postal_code: 'PV1 2XY', country: 'GB' } }
    : {};
  const r = await redeem(u, item, randomUUID(), extra);
  if (r.status !== 201) throw new Error(`redeem failed ${r.status} ${JSON.stringify(r.body)}`);
  return { id: r.body.redemption.id, voucher_code: r.body.redemption.voucher_code };
}

/** An Expired voucher: redeemed through the API, then created_at back-dated beyond voucher_valid_days. */
async function expiredVoucher(u: TestUser): Promise<Voucher> {
  const v = await voucherFor(u, { validDays: 30 });
  await db.query('ALTER TABLE redemptions DISABLE TRIGGER USER');
  try {
    await db.query(`UPDATE redemptions SET created_at = now() - interval '31 days' WHERE id = $1`, [v.id]);
  } finally {
    await db.query('ALTER TABLE redemptions ENABLE TRIGGER USER');
  }
  return v;
}

function validate(u: TestUser | null, code: unknown, key: string | null = randomUUID(), opts: { bodyKey?: unknown; cookie?: string } = {}) {
  let req = api().post(PATH);
  const cookie = opts.cookie ?? u?.cookie;
  if (cookie) req = req.set('Cookie', cookie);
  if (key !== null) req = req.set('Idempotency-Key', key);
  const body: Record<string, unknown> = {};
  if (code !== undefined) body.voucher_code = code;
  if (opts.bodyKey !== undefined) body.idempotency_key = opts.bodyKey;
  return req.send(body);
}

async function row(id: number) {
  const r = await db.query<{ used_at: Date | null; used_by_user_id: number | null; used_idempotency_key: string | null }>(
    'SELECT used_at, used_by_user_id, used_idempotency_key FROM redemptions WHERE id = $1',
    [id],
  );
  return r.rows[0];
}

/** Hash of every redemptions column except the three E11 ones (to prove nothing else changes). */
async function otherColumnsHash(): Promise<string> {
  const r = await db.query<{ h: string }>(
    `SELECT md5(string_agg((to_jsonb(t) - 'used_at' - 'used_by_user_id' - 'used_idempotency_key')::text, ',' ORDER BY id)) AS h FROM redemptions t`,
  );
  return r.rows[0].h;
}

async function ledgerTotals() {
  const r = await db.query<{ n: number; s: number }>('SELECT count(*)::int AS n, COALESCE(SUM(delta),0)::int AS s FROM point_ledger');
  return r.rows[0];
}

/** Every key at any depth of a JSON value. */
function allKeys(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      allKeys(x, out);
    }
  }
  return out;
}

const FORBIDDEN_KEYS = ['email', 'user_id', 'date_of_birth', 'address', 'password_hash', 'is_admin', 'gender', 'weight_kg', 'height_cm', 'cost', 'used_by_user_id', 'used_idempotency_key', 'idempotency_key'];

function expectNoPii(body: unknown, owner: TestUser) {
  const keys = allKeys(body);
  for (const k of FORBIDDEN_KEYS) expect(keys, `key ${k}`).not.toContain(k);
  expect(keys.some((k) => /^address/.test(k))).toBe(false);
  const s = JSON.stringify(body);
  expect(s).not.toContain(owner.email);
  expect(s).not.toContain(ONBOARDING.date_of_birth);
  expect(s).not.toMatch(/Secret Name|Hidden Lane|Privacyville|PV1 2XY/);
}

const summary = (rs: Array<{ status: number; body: { code?: string; replayed?: boolean } }>) =>
  JSON.stringify(rs.map((r) => [r.status, r.body.code ?? r.body.replayed]));

/* ------------------------------------------------------------------ AC-11.15 schema */

describe('Suite 12: staff voucher validation (E11)', () => {
  describe('AC-11.15 schema', () => {
    it('ensureSchema twice; exact column/constraint/index names and shapes', async () => {
      await ensureSchema();
      await ensureSchema();
      const cols = await db.query(
        `SELECT column_name, data_type, character_maximum_length, is_nullable, column_default
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'redemptions' AND column_name IN ('used_by_user_id', 'used_idempotency_key')
          ORDER BY column_name`,
      );
      expect(cols.rows).toEqual([
        { column_name: 'used_by_user_id', data_type: 'integer', character_maximum_length: null, is_nullable: 'YES', column_default: null },
        { column_name: 'used_idempotency_key', data_type: 'character varying', character_maximum_length: 128, is_nullable: 'YES', column_default: null },
      ]);
      const fk = await db.query(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS ref
           FROM pg_constraint c WHERE c.conname = 'redemptions_used_by_user_id_fkey' AND c.conrelid = 'redemptions'::regclass`,
      );
      expect(fk.rows).toEqual([{ confdeltype: 'r', ref: 'users' }]); // r = RESTRICT
      for (const name of ['redemptions_used_idem_fmt', 'redemptions_used_by_chk']) {
        expect(await count(`SELECT 1 FROM pg_constraint WHERE conname = $1 AND conrelid = 'redemptions'::regclass AND contype = 'c'`, [name])).toBe(1);
      }
      const idx = await db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_redemptions_used_by_idempotency'`);
      expect(idx.rows).toHaveLength(1);
      expect(idx.rows[0].indexdef).toMatch(/CREATE UNIQUE INDEX/);
      expect(idx.rows[0].indexdef).toMatch(/\(used_by_user_id, used_idempotency_key\)/);
      expect(idx.rows[0].indexdef).toMatch(/WHERE \(used_by_user_id IS NOT NULL\)/);
    });

    it('upgrading a pre-Sprint-4 DB with redemptions (some E5-used) leaves the new columns NULL and every other column identical', async () => {
      const r = await runner();
      const a = await voucherFor(r);
      const b = await voucherFor(r);
      await api().post(`/api/rewards/vouchers/${b.id}/use`).set('Cookie', r.cookie).expect(200);
      await db.query(`
        DROP INDEX idx_redemptions_used_by_idempotency;
        ALTER TABLE redemptions DROP CONSTRAINT redemptions_used_by_chk;
        ALTER TABLE redemptions DROP COLUMN used_by_user_id;
        ALTER TABLE redemptions DROP COLUMN used_idempotency_key;`);
      const before = await db.query<{ h: string }>(`SELECT md5(string_agg((to_jsonb(t) - 'used_at')::text, ',' ORDER BY id)) AS h FROM redemptions t`);
      const usedBefore = await db.query(`SELECT id, used_at FROM redemptions ORDER BY id`);
      await ensureSchema();
      expect(await otherColumnsHash()).toBe(before.rows[0].h);
      expect((await db.query(`SELECT id, used_at FROM redemptions ORDER BY id`)).rows).toEqual(usedBefore.rows);
      expect(await count('SELECT 1 FROM redemptions WHERE used_by_user_id IS NOT NULL OR used_idempotency_key IS NOT NULL')).toBe(0);
      expect((await row(a.id)).used_at).toBeNull();
      expect((await row(b.id)).used_at).not.toBeNull();
    });
  });

  /* ------------------------------------------------------------------ AC-11.16 / 11.17 happy path, replay */

  describe('AC-11.16 / AC-11.17 happy path and idempotent replay', () => {
    it('200 validated: shape, attribution, no PII (incl. a physical voucher with an address), DB row, wallet, ledger and stock unchanged', async () => {
      const a1 = await staff('Counter Staff');
      const r = await runner();
      const v = await voucherFor(r, { physical: true });
      const item = (await db.query<{ item_id: number }>('SELECT item_id FROM redemptions WHERE id = $1', [v.id])).rows[0].item_id;
      const stock = await stockOf(item);
      const ledger = await ledgerTotals();
      const key = randomUUID();

      const res = await validate(a1, v.voucher_code, key);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.headers['idempotent-replayed']).toBeUndefined();
      expect(res.body.replayed).toBe(false);
      const vb = res.body.voucher;
      expect(Object.keys(vb).sort()).toEqual(
        ['created_at', 'id', 'item', 'owner', 'redemption_code', 'status', 'used_at', 'validated_by', 'voucher_code', 'voucher_expires_at'].sort(),
      );
      expect(Object.keys(vb.item).sort()).toEqual(['fulfillment', 'id', 'image', 'title']);
      expect(vb).toMatchObject({ id: v.id, voucher_code: v.voucher_code, status: 'Used', owner: { display_name: 'Demo Runner' } });
      expect(vb.owner).toEqual({ display_name: 'Demo Runner' });
      expect(vb.validated_by).toEqual({ id: a1.id, display_name: 'Counter Staff' });
      expect(vb.used_at).toEqual(expect.any(String));
      expectNoPii(res.body, r);

      const db1 = await row(v.id);
      expect(db1.used_by_user_id).toBe(a1.id);
      expect(db1.used_idempotency_key).toBe(key);
      expect(db1.used_at!.toISOString()).toBe(vb.used_at);

      const w = await api().get('/api/rewards/wallet').set('Cookie', r.cookie);
      const wv = w.body.vouchers.find((x: { id: number }) => x.id === v.id);
      expect(wv).toMatchObject({ status: 'Used', used_at: vb.used_at });
      expect(allKeys(w.body)).not.toContain('used_by_user_id'); // R11.16: owner contracts unchanged

      expect(await ledgerTotals()).toEqual(ledger);
      expect(await stockOf(item)).toBe(stock);
    });

    it('lower-case input with surrounding whitespace is normalised and accepted', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await voucherFor(r);
      const res = await validate(a1, `  ${v.voucher_code.toLowerCase()} \n`);
      expect(res.status).toBe(200);
      expect(res.body.voucher.voucher_code).toBe(v.voucher_code);
    });

    it('the key may come in the body instead of the header; equal header + body is fine', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v1 = await voucherFor(r);
      const v2 = await voucherFor(r);
      const k1 = randomUUID();
      expect((await validate(a1, v1.voucher_code, null, { bodyKey: k1 })).status).toBe(200);
      expect((await row(v1.id)).used_idempotency_key).toBe(k1);
      const k2 = randomUUID();
      expect((await validate(a1, v2.voucher_code, k2, { bodyKey: k2 })).status).toBe(200);
    });

    it('same key + code ×3 → 200 replayed:true with Idempotent-Replayed header, identical used_at/validated_by, one UPDATE', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await voucherFor(r);
      const key = randomUUID();
      const first = await validate(a1, v.voucher_code, key);
      expect(first.status).toBe(200);
      const ledger = await ledgerTotals();
      for (let i = 0; i < 3; i++) {
        const again = await validate(a1, v.voucher_code.toLowerCase(), key);
        expect(again.status).toBe(200);
        expect(again.headers['idempotent-replayed']).toBe('true');
        expect(again.body.replayed).toBe(true);
        expect(again.body.voucher.used_at).toBe(first.body.voucher.used_at);
        expect(again.body.voucher.validated_by).toEqual(first.body.voucher.validated_by);
        expectNoPii(again.body, r);
      }
      expect((await row(v.id)).used_at!.toISOString()).toBe(first.body.voucher.used_at);
      expect(await ledgerTotals()).toEqual(ledger);
    });

    it('same key + a different Active code → 422 IDEMPOTENCY_KEY_MISMATCH and the 2nd voucher stays Active; A2 may use the same key (per staff)', async () => {
      const a1 = await staff('A1');
      const a2 = await staff('A2');
      const r = await runner();
      const v1 = await voucherFor(r);
      const v2 = await voucherFor(r);
      const key = randomUUID();
      expect((await validate(a1, v1.voucher_code, key)).status).toBe(200);
      const mm = await validate(a1, v2.voucher_code, key);
      expect(mm.status).toBe(422);
      expect(mm.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_MISMATCH', error: 'This idempotency key was already used for a different voucher.' });
      expect(await row(v2.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });
      const other = await validate(a2, v2.voucher_code, key);
      expect(other.status).toBe(200);
      expect(other.body.voucher.validated_by.id).toBe(a2.id);
    });

    it('an admin may validate their own voucher', async () => {
      const a1 = await staff('A1');
      await addEarning(a1.id, 1000);
      const v = await voucherFor(a1);
      const res = await validate(a1, v.voucher_code);
      expect(res.status).toBe(200);
      expect(res.body.voucher.validated_by.id).toBe(a1.id);
    });
  });

  /* ------------------------------------------------------------------ AC-11.20 state conflicts */

  describe('AC-11.20 state conflicts (409)', () => {
    it('ALREADY_USED after a staff validation: voucher carries the original used_at and validated_by; no PII', async () => {
      const a1 = await staff('First Staff');
      const a2 = await staff('Second Staff');
      const r = await runner();
      const v = await voucherFor(r);
      const ok = await validate(a1, v.voucher_code);
      const again = await validate(a2, v.voucher_code);
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'ALREADY_USED', error: 'This voucher has already been used.' });
      expect(again.body.voucher.used_at).toBe(ok.body.voucher.used_at);
      expect(again.body.voucher.validated_by).toEqual({ id: a1.id, display_name: 'First Staff' });
      expect(again.body.voucher.status).toBe('Used');
      expectNoPii(again.body, r);
      expect((await row(v.id)).used_by_user_id).toBe(a1.id);
    });

    it('ALREADY_USED when the owner marked it used in-app (E5): validated_by null, original used_at; the key is not consumed', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await voucherFor(r);
      const fresh = await voucherFor(r);
      const use = await api().post(`/api/rewards/vouchers/${v.id}/use`).set('Cookie', r.cookie);
      expect(use.status).toBe(200);
      const key = randomUUID();
      const res = await validate(a1, v.voucher_code, key);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ALREADY_USED');
      expect(res.body.voucher.validated_by).toBeNull();
      expect(res.body.voucher.used_at).toBe(use.body.voucher.used_at);
      expect(await row(v.id)).toMatchObject({ used_by_user_id: null, used_idempotency_key: null });
      // Same key re-evaluates and gets the same 409 (nothing persisted) …
      expect((await validate(a1, v.voucher_code, key)).status).toBe(409);
      // … and the same key still works for an Active code.
      const ok = await validate(a1, fresh.voucher_code, key);
      expect(ok.status).toBe(200);
      expect(ok.body.replayed).toBe(false);
    });

    it('VOUCHER_EXPIRED: status Expired, used_at stays NULL; the key is not consumed', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await expiredVoucher(r);
      const fresh = await voucherFor(r);
      const key = randomUUID();
      const res = await validate(a1, v.voucher_code, key);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'VOUCHER_EXPIRED', error: "This voucher has expired and can't be used." });
      expect(res.body.voucher).toMatchObject({ status: 'Expired', used_at: null, validated_by: null });
      expectNoPii(res.body, r);
      expect(await row(v.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });
      expect((await validate(a1, fresh.voucher_code, key)).status).toBe(200);
    });
  });

  /* ------------------------------------------------------------------ AC-11.21 auth */

  describe('AC-11.21 auth', () => {
    it('401 UNAUTHENTICATED: no cookie, an unknown cookie, an expired session; the voucher is unchanged', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await voucherFor(r);
      const none = await validate(null, v.voucher_code);
      expect(none.status).toBe(401);
      expect(none.body.code).toBe('UNAUTHENTICATED');
      const unknown = await validate(null, v.voucher_code, randomUUID(), { cookie: `rr_session=${'ab'.repeat(32)}` });
      expect(unknown.status).toBe(401);
      expect(unknown.body.code).toBe('UNAUTHENTICATED');

      // Expired session: the admin's own valid cookie, with its session row expired in the DB.
      await db.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [sha256(tokenOf(a1.cookie))]);
      const expired = await validate(a1, v.voucher_code);
      expect(expired.status).toBe(401);
      expect(expired.body.code).toBe('UNAUTHENTICATED');
      expect(await row(v.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });
    });

    it('401 comes before body validation (no cookie + garbage body → 401, not 400)', async () => {
      const res = await api().post(PATH).set('Content-Type', 'application/json').send({ voucher_code: 'nope' });
      expect(res.status).toBe(401);
    });

    it('403 FORBIDDEN for a non-admin with the exact message, before validation; the image route keeps its own message', async () => {
      const n = await registerUser();
      const r = await runner();
      const v = await voucherFor(r);
      const res = await validate(n, v.voucher_code);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ code: 'FORBIDDEN', error: 'Only staff can validate vouchers.' });
      expect(await row(v.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });
      const bad = await validate(n, 'garbage', null);
      expect(bad.status).toBe(403);
      const item = await createItem({ cost: 10, stock: 1 });
      const img = await api()
        .post(`/api/admin/rewards/items/${item}/image`)
        .set('Cookie', n.cookie)
        .attach('image', Buffer.from([0x89, 0x50, 0x4e, 0x47]), { filename: 'x.png', contentType: 'image/png' });
      expect(img.status).toBe(403);
      expect(img.body.error).toBe('Only admins can change reward images.');
    });

    it('admin rights revoked mid-session → the next request is 403', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await voucherFor(r);
      await db.query('UPDATE users SET is_admin = false WHERE id = $1', [a1.id]);
      expect((await validate(a1, v.voucher_code)).status).toBe(403);
    });
  });

  /* ------------------------------------------------------------------ AC-11.22 validation */

  describe('AC-11.22 request validation (400)', () => {
    it('voucher_code missing / 123 / null / wrong formats / 65 chars → 400 VALIDATION_ERROR fields.voucher_code', async () => {
      const a1 = await staff('A1');
      const cases: unknown[] = [undefined, 123, null, true, ['RUN-SOC-4821'], 'RUN-SO-4821', 'RUN-SOC-482', 'RDM-12345', '', 'RUN-SOC-48211', 'RUN_SOC_4821', 'https://evil.example/RUN-SOC-4821', 'R'.repeat(65), ` ${'RUN-SOC-4821'.padEnd(64, ' ')}`];
      for (const c of cases) {
        const res = await validate(a1, c);
        expect(res.status, JSON.stringify(c)).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
        expect(res.body.fields).toEqual({ voucher_code: FIELD_MSG });
      }
    });

    it('idempotency key: missing → REQUIRED; "bad key!" / 129 chars / non-string body → INVALID; header ≠ body → INVALID', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await voucherFor(r);
      expect((await validate(a1, v.voucher_code, null)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect((await validate(a1, v.voucher_code, 'bad key!')).body.code).toBe('IDEMPOTENCY_KEY_INVALID');
      expect((await validate(a1, v.voucher_code, 'k'.repeat(129))).body.code).toBe('IDEMPOTENCY_KEY_INVALID');
      expect((await validate(a1, v.voucher_code, null, { bodyKey: 42 })).body.code).toBe('IDEMPOTENCY_KEY_INVALID');
      const mism = await validate(a1, v.voucher_code, 'key-a', { bodyKey: 'key-b' });
      expect(mism.status).toBe(400);
      expect(mism.body.code).toBe('IDEMPOTENCY_KEY_INVALID');
      expect(await row(v.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });
      // 128 chars is the maximum and is accepted.
      expect((await validate(a1, v.voucher_code, 'k'.repeat(128))).status).toBe(200);
    });

    it('MALFORMED_JSON from the global handler (admin, broken JSON)', async () => {
      const a1 = await staff('A1');
      const res = await api().post(PATH).set('Cookie', a1.cookie).set('Idempotency-Key', 'k1').set('Content-Type', 'application/json').send('{"voucher_code": ');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('MALFORMED_JSON');
    });
  });

  /* ------------------------------------------------------------------ AC-11.23 not found + rate limit */

  describe('AC-11.23 not found and rate limit (R11.14)', () => {
    it('unknown well-formed code → 404 VOUCHER_NOT_FOUND', async () => {
      const a1 = await staff('A1');
      const res = await validate(a1, 'RUN-ZZZ-0000');
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ code: 'VOUCHER_NOT_FOUND', error: 'No voucher with this code.' });
    });

    it('10 × 404 then the 11th (a valid Active code) → 429 with Retry-After/retry_after_seconds, no DB lookup; A2 unaffected; replay still works; +60 s → works again', async () => {
      let clock = 1_000_000;
      staffRateLimit.now = () => clock;
      const a1 = await staff('A1');
      const a2 = await staff('A2');
      const r = await runner();
      const done = await voucherFor(r);
      const v = await voucherFor(r);
      const v2 = await voucherFor(r);
      const doneKey = randomUUID();
      expect((await validate(a1, done.voucher_code, doneKey)).status).toBe(200);

      for (let i = 0; i < 10; i++) {
        const nf = await validate(a1, `RUN-ZZZ-${String(i).padStart(4, '0')}`);
        expect(nf.status).toBe(404);
      }
      const limited = await validate(a1, v.voucher_code);
      expect(limited.status).toBe(429);
      expect(limited.body.code).toBe('RATE_LIMITED');
      expect(limited.body.retry_after_seconds).toBe(60);
      expect(limited.headers['retry-after']).toBe('60');
      expect(limited.body.error).toBe('Too many unknown codes. Try again in 60 seconds.');
      expect(await row(v.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });

      // A2 is not limited.
      expect((await validate(a2, v2.voucher_code)).status).toBe(200);
      // A1's replay of an earlier successful key is never limited (fast path).
      const rep = await validate(a1, done.voucher_code, doneKey);
      expect(rep.status).toBe(200);
      expect(rep.body.replayed).toBe(true);

      // 59.5 s later: still limited, Retry-After rounds up to 1 (range 1…60).
      clock += 59_500;
      const still = await validate(a1, v.voucher_code);
      expect(still.status).toBe(429);
      expect(still.body.retry_after_seconds).toBe(1);
      expect(still.headers['retry-after']).toBe('1');
      // 60 s after the oldest failure: allowed again.
      clock += 500;
      expect((await validate(a1, v.voucher_code)).status).toBe(200);
    });

    it('rolling window: failures spread over time free up one by one', async () => {
      let clock = 5_000_000;
      staffRateLimit.now = () => clock;
      const a1 = await staff('A1');
      for (let i = 0; i < 10; i++) {
        expect((await validate(a1, `RUN-ZZZ-${String(i).padStart(4, '0')}`)).status).toBe(404);
        clock += 5_000; // failures at t, t+5 s, …, t+45 s
      }
      // now = t+50 s: oldest failure (t) leaves the window at t+60 s → 10 s to wait.
      const lim = await validate(a1, 'RUN-ZZZ-9999');
      expect(lim.status).toBe(429);
      expect(lim.body.retry_after_seconds).toBe(10);
      clock += 10_000; // t+60 s: one slot free → the next unknown code is a 404 (and re-fills the window)
      expect((await validate(a1, 'RUN-ZZZ-9998')).status).toBe(404);
      const lim2 = await validate(a1, 'RUN-ZZZ-9997');
      expect(lim2.status).toBe(429);
      expect(lim2.body.retry_after_seconds).toBe(5);
    });

    it('400 and 409 responses do not count: 20 × 400 and 10 × 409, then a valid code → 200', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const used = await voucherFor(r);
      const v = await voucherFor(r);
      await api().post(`/api/rewards/vouchers/${used.id}/use`).set('Cookie', r.cookie).expect(200);
      for (let i = 0; i < 20; i++) expect((await validate(a1, 'RUN-BAD')).status).toBe(400);
      for (let i = 0; i < 10; i++) expect((await validate(a1, used.voucher_code)).status).toBe(409);
      expect((await validate(a1, 'RUN-ZZZ-0001')).status).toBe(404);
      expect((await validate(a1, v.voucher_code)).status).toBe(200);
    });

    it('successes do not reset the counter; 422 mismatch is answered on the fast path even while limited', async () => {
      staffRateLimit.now = () => 9_000_000;
      const a1 = await staff('A1');
      const r = await runner();
      const v1 = await voucherFor(r);
      const v2 = await voucherFor(r);
      const k = randomUUID();
      for (let i = 0; i < 9; i++) await validate(a1, `RUN-ZZZ-${String(i).padStart(4, '0')}`);
      expect((await validate(a1, v1.voucher_code, k)).status).toBe(200);
      expect((await validate(a1, 'RUN-ZZZ-0100')).status).toBe(404); // 10th failure
      expect((await validate(a1, v2.voucher_code)).status).toBe(429);
      expect((await validate(a1, v2.voucher_code, k)).status).toBe(422);
    });
  });

  /* ------------------------------------------------------------------ AC-11.18 / 11.19 concurrency */

  describe('AC-11.18 / AC-11.19 concurrency', () => {
    it(`A1 vs A2, same code, different keys → exactly one 200 and one 409 carrying the winner (x${ITERATIONS})`, async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        await resetDb();
        const a1 = await staff('A1');
        const a2 = await staff('A2');
        const r = await runner();
        const v = await voucherFor(r);
        const ledger = await ledgerTotals();
        const rs = await Promise.all([validate(a1, v.voucher_code), validate(a2, v.voucher_code)]);
        expect(rs.map((x) => x.status).sort(), summary(rs)).toEqual([200, 409]);
        const win = rs.find((x) => x.status === 200)!;
        const lose = rs.find((x) => x.status === 409)!;
        expect(lose.body.code).toBe('ALREADY_USED');
        expect(lose.body.voucher.used_at).toBe(win.body.voucher.used_at);
        expect(lose.body.voucher.validated_by).toEqual(win.body.voucher.validated_by);
        expect((await row(v.id)).used_by_user_id).toBe(win.body.voucher.validated_by.id);
        expect(await ledgerTotals()).toEqual(ledger);
      }
    }, RACE_TIMEOUT);

    it(`10 parallel requests (A1 and A2, distinct keys) → exactly one 200 and nine 409 ALREADY_USED (x${ITERATIONS})`, async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        await resetDb();
        const a1 = await staff('A1');
        const a2 = await staff('A2');
        const r = await runner();
        const v = await voucherFor(r);
        const rs = await Promise.all(Array.from({ length: 10 }, (_, k) => validate(k % 2 ? a1 : a2, v.voucher_code)));
        const st = rs.map((x) => x.status).sort();
        expect(st, summary(rs)).toEqual([200, ...Array(9).fill(409)]);
        expect(rs.filter((x) => x.status === 409).every((x) => x.body.code === 'ALREADY_USED')).toBe(true);
        expect(await count('SELECT 1 FROM redemptions WHERE used_by_user_id IS NOT NULL')).toBe(1);
      }
    }, RACE_TIMEOUT);

    it(`10 parallel requests from A1 with the SAME key → one 200 replayed:false + nine 200 replayed:true, no 409/500 (x${ITERATIONS})`, async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        await resetDb();
        const a1 = await staff('A1');
        const r = await runner();
        const v = await voucherFor(r);
        const key = randomUUID();
        const rs = await Promise.all(Array.from({ length: 10 }, () => validate(a1, v.voucher_code, key)));
        expect(rs.map((x) => x.status), summary(rs)).toEqual(Array(10).fill(200));
        expect(rs.filter((x) => x.body.replayed === false)).toHaveLength(1);
        const replays = rs.filter((x) => x.body.replayed === true);
        expect(replays).toHaveLength(9);
        expect(replays.every((x) => x.headers['idempotent-replayed'] === 'true')).toBe(true);
        expect(new Set(rs.map((x) => x.body.voucher.used_at)).size).toBe(1);
      }
    }, RACE_TIMEOUT);

    it(`same key, two different codes in parallel → one 200 + one 422, only one voucher used (x${ITERATIONS})`, async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        await resetDb();
        const a1 = await staff('A1');
        const r = await runner();
        const v1 = await voucherFor(r);
        const v2 = await voucherFor(r);
        const key = randomUUID();
        const rs = await Promise.all([validate(a1, v1.voucher_code, key), validate(a1, v2.voucher_code, key)]);
        expect(rs.map((x) => x.status).sort(), summary(rs)).toEqual([200, 422]);
        expect(rs.find((x) => x.status === 422)!.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
        expect(await count('SELECT 1 FROM redemptions WHERE used_at IS NOT NULL')).toBe(1);
      }
    }, RACE_TIMEOUT);

    it(`staff validation racing the owner's E5 mark-as-used → exactly one wins, the other gets 409 ALREADY_USED (x${ITERATIONS})`, async () => {
      const winners = { staff: 0, owner: 0 };
      for (let i = 0; i < ITERATIONS * 2; i++) {
        await resetDb();
        const a1 = await staff('A1');
        const r = await runner();
        const v = await voucherFor(r);
        const [s, o] = await Promise.all([validate(a1, v.voucher_code), api().post(`/api/rewards/vouchers/${v.id}/use`).set('Cookie', r.cookie)]);
        expect([s.status, o.status].sort(), JSON.stringify([s.status, s.body.code, o.status, o.body.code])).toEqual([200, 409]);
        const loser = s.status === 409 ? s : o;
        expect(loser.body.code).toBe('ALREADY_USED');
        const db1 = await row(v.id);
        if (s.status === 200) {
          winners.staff++;
          expect(db1.used_by_user_id).toBe(a1.id);
          expect(o.body.voucher.used_at).toBe(s.body.voucher.used_at);
        } else {
          winners.owner++;
          expect(db1).toMatchObject({ used_by_user_id: null, used_idempotency_key: null });
          expect(s.body.voucher.validated_by).toBeNull();
          expect(s.body.voucher.used_at).toBe(o.body.voucher.used_at);
        }
      }
      expect(winners.staff + winners.owner).toBe(ITERATIONS * 2);
    }, RACE_TIMEOUT);
  });

  /* ------------------------------------------------------------------ AC-11.24 trigger + constraints */

  describe('AC-11.24 schema constraints and the redemptions_guard_update trigger', () => {
    it('direct SQL: pair without used_at, re-set after validation, pair-incomplete, other columns, and the E5 path', async () => {
      const a1 = await staff('A1');
      const a2 = await staff('A2');
      const r = await runner();
      const unused = await voucherFor(r);
      const validated = await voucherFor(r);
      const third = await voucherFor(r);
      const e5 = await voucherFor(r);
      await validate(a1, validated.voucher_code, 'staff-key-1').expect(200);
      const hash = await otherColumnsHash();

      // used_by + key with used_at left NULL → the trigger (USED_AT_ONCE) fires before the CHECK.
      await expect(db.query(`UPDATE redemptions SET used_by_user_id = $2, used_idempotency_key = 'k' WHERE id = $1`, [unused.id, a1.id])).rejects.toThrow(
        /REDEMPTION_USED_AT_ONCE/,
      );
      // Re-attribute / re-set / clear on an already-validated row.
      await expect(db.query('UPDATE redemptions SET used_by_user_id = $2 WHERE id = $1', [validated.id, a2.id])).rejects.toThrow(/REDEMPTION_USED_AT_ONCE/);
      await expect(db.query(`UPDATE redemptions SET used_idempotency_key = 'other' WHERE id = $1`, [validated.id])).rejects.toThrow(/REDEMPTION_USED_AT_ONCE/);
      await expect(db.query('UPDATE redemptions SET used_at = now() WHERE id = $1', [validated.id])).rejects.toThrow(/REDEMPTION_USED_AT_ONCE/);
      await expect(db.query('UPDATE redemptions SET used_at = NULL, used_by_user_id = NULL, used_idempotency_key = NULL WHERE id = $1', [validated.id])).rejects.toThrow(
        /REDEMPTION_USED_AT_ONCE/,
      );
      // used_at + used_by without the key → redemptions_used_by_chk.
      await expect(db.query('UPDATE redemptions SET used_at = now(), used_by_user_id = $2 WHERE id = $1', [third.id, a1.id])).rejects.toThrow(/redemptions_used_by_chk/);
      // used_at + key without used_by → redemptions_used_by_chk.
      await expect(db.query(`UPDATE redemptions SET used_at = now(), used_idempotency_key = 'k' WHERE id = $1`, [third.id])).rejects.toThrow(/redemptions_used_by_chk/);
      // Key format CHECK.
      await expect(db.query(`UPDATE redemptions SET used_at = now(), used_by_user_id = $2, used_idempotency_key = 'bad key!' WHERE id = $1`, [third.id, a1.id])).rejects.toThrow(
        /redemptions_used_idem_fmt/,
      );
      // Any other column → IMMUTABLE (also together with a legal used_at change).
      await expect(db.query('UPDATE redemptions SET cost = 1 WHERE id = $1', [unused.id])).rejects.toThrow(/REDEMPTION_IMMUTABLE/);
      await expect(db.query('UPDATE redemptions SET cost = 1, used_at = now() WHERE id = $1', [unused.id])).rejects.toThrow(/REDEMPTION_IMMUTABLE/);
      await expect(db.query(`UPDATE redemptions SET voucher_code = 'RUN-AAA-0000' WHERE id = $1`, [validated.id])).rejects.toThrow(/REDEMPTION_IMMUTABLE/);
      // The partial unique index: the same (staff, key) twice.
      await expect(db.query(`UPDATE redemptions SET used_at = now(), used_by_user_id = $2, used_idempotency_key = 'staff-key-1' WHERE id = $1`, [third.id, a1.id])).rejects.toThrow(
        /idx_redemptions_used_by_idempotency/,
      );
      // FK RESTRICT: deleting the validating staff user is refused.
      await db.query('DELETE FROM sessions WHERE user_id = $1', [a1.id]);
      await expect(db.query('DELETE FROM users WHERE id = $1', [a1.id])).rejects.toThrow(/redemptions_used_by_user_id_fkey/);

      expect(await otherColumnsHash()).toBe(hash);
      expect(await row(unused.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });
      expect(await row(validated.id)).toMatchObject({ used_by_user_id: a1.id, used_idempotency_key: 'staff-key-1' });

      // Legal transitions: E5 (used_at alone) and the staff triple in one statement.
      await db.query('UPDATE redemptions SET used_at = now() WHERE id = $1', [e5.id]);
      await db.query(`UPDATE redemptions SET used_at = now(), used_by_user_id = $2, used_idempotency_key = 'sql-key' WHERE id = $1`, [third.id, a2.id]);
      expect((await row(e5.id)).used_at).not.toBeNull();
      expect(await row(third.id)).toMatchObject({ used_by_user_id: a2.id, used_idempotency_key: 'sql-key' });
    });
  });

  /* ------------------------------------------------------------------ AC-11.25 rollback */

  describe('AC-11.25 rollback', () => {
    it('afterUpdate throws → 500 INTERNAL_ERROR, nothing persisted; hook cleared, same key → 200 replayed:false', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const v = await voucherFor(r);
      const key = randomUUID();
      const ledger = await ledgerTotals();
      staffHooks.afterUpdate = async () => {
        throw new Error('QA injected failure');
      };
      const errSpy = console.error;
      console.error = () => undefined;
      let res;
      try {
        res = await validate(a1, v.voucher_code, key);
      } finally {
        console.error = errSpy;
      }
      expect(res.status).toBe(500);
      expect(res.body.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(res.body)).not.toMatch(/QA injected|\.ts:\d+|at\s+\S+\s+\(/);
      expect(await row(v.id)).toEqual({ used_at: null, used_by_user_id: null, used_idempotency_key: null });
      delete staffHooks.afterUpdate;
      const ok = await validate(a1, v.voucher_code, key);
      expect(ok.status).toBe(200);
      expect(ok.body.replayed).toBe(false);
      expect(await ledgerTotals()).toEqual(ledger);
    });

    it('a 500 does not count toward the rate limit', async () => {
      const a1 = await staff('A1');
      const r = await runner();
      const vs: Voucher[] = [];
      for (let i = 0; i < 11; i++) vs.push(await voucherFor(r));
      staffHooks.afterUpdate = async () => {
        throw new Error('QA injected failure');
      };
      const errSpy = console.error;
      console.error = () => undefined;
      try {
        for (let i = 0; i < 10; i++) expect((await validate(a1, vs[i].voucher_code)).status).toBe(500);
      } finally {
        console.error = errSpy;
      }
      delete staffHooks.afterUpdate;
      expect((await validate(a1, vs[10].voucher_code)).status).toBe(200);
    });
  });

  /* ------------------------------------------------------------------ AC-11.26 ledger untouched */

  describe('AC-11.26 point_ledger untouched', () => {
    it('static grep of staff.ts finds no point_ledger and no FOR UPDATE on users / reward_items', async () => {
      const { readFileSync } = await import('node:fs');
      const src = readFileSync('src/server/staff.ts', 'utf8');
      expect(src).not.toMatch(/point_ledger|for\s+update\s+of\s+(u|ri)\b|from\s+users[^;]*for\s+update/i);
    });

    it('COUNT and SUM(delta) of point_ledger are identical around every kind of response', async () => {
      const a1 = await staff('A1');
      const n = await registerUser();
      const r = await runner();
      const v = await voucherFor(r);
      const ex = await expiredVoucher(r);
      const before = await ledgerTotals();
      const key = randomUUID();
      const reqs = [
        () => validate(a1, v.voucher_code, key), // 200
        () => validate(a1, v.voucher_code, key), // 200 replay
        () => validate(a1, v.voucher_code), // 409 used
        () => validate(a1, ex.voucher_code), // 409 expired
        () => validate(a1, 'RUN-ZZZ-0000'), // 404
        () => validate(a1, 'bad'), // 400
        () => validate(n, v.voucher_code), // 403
        () => validate(null, v.voucher_code), // 401
      ];
      for (const q of reqs) {
        await q();
        expect(await ledgerTotals()).toEqual(before);
      }
      expect(await count(`SELECT 1 FROM point_ledger WHERE user_id = $1`, [a1.id])).toBe(0);
    });
  });
});
