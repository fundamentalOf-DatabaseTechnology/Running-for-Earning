/**
 * Suite 13 (Sprint 5, Epic E12): run routes ("Historical Maps").
 * AC-12.1 – AC-12.14 (server) and the server half of AC-12.19 (R12.7 fallback) on real PostgreSQL 16 via the
 * Sprint 1 harness (real createApp on an ephemeral port, real TCP, no DB mocks).
 *
 * The R12.7 block at the end drives the REAL client module `src/client/views/runSubmit.ts` (`submitRunWithRoute`)
 * against this real server: `fetch` is wrapped only to point the client's API_BASE at the test server and to add
 * the rr_session cookie (Node's fetch has no cookie jar). Nothing else is faked.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureSchema } from '../../src/server/db.js';
import { ROUTE_LIMITS } from '../../src/server/validation.js';
import { API_BASE, ApiFailure } from '../../src/client/api';
import { submitRunWithRoute } from '../../src/client/views/runSubmit';
import {
  addEarning,
  api,
  count,
  createItem,
  db,
  ITERATIONS,
  ledgerCount,
  onboard,
  redeem,
  registerUser,
  resetDb,
  startServer,
  stopServer,
  sumDelta,
  type TestUser,
} from './helpers.js';

beforeAll(startServer);
afterAll(stopServer);
beforeEach(resetDb);
afterEach(() => {
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------ helpers */

type Pt = { lat: number; lng: number; ts: number };
type Res = { status: number; body: any; text: string; headers: Record<string, any> };

const MIN = 60_000;
const HOUR = 60 * MIN;
const KB = 1024;
const S2_RUN_KEYS = ['created_at', 'distance_km', 'duration_seconds', 'id', 'ledger_id', 'points_awarded', 'started_at'];
const NOT_FOUND_TEXT = '{"error":"Run not found.","code":"RUN_NOT_FOUND"}';

/** Onboarded user, balance 250 (welcome bonus). */
async function runner(): Promise<TestUser> {
  const u = await registerUser();
  const ob = await onboard(u);
  if (ob.status !== 200) throw new Error(`onboarding failed: ${ob.status} ${JSON.stringify(ob.body)}`);
  return u;
}

/** now - msAgo, rounded to the second (stable across replays). */
function startAt(msAgo = 2 * HOUR): string {
  const d = new Date(Date.now() - msAgo);
  d.setUTCMilliseconds(0);
  return d.toISOString();
}

/** S2 body: 5.25 km / 1800 s (105 PTS), started 2 h ago. */
function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { distance_km: 5.25, duration_seconds: 1800, started_at: startAt(), idempotency_key: randomUUID(), ...over };
}

/**
 * n points inside the run window of `b` (started_at .. started_at + duration), ts strictly increasing.
 * `long` = max-length coordinates (-89.1xxxxx / -179.1xxxxx, 6 decimals, never a trailing zero).
 */
function route(b: Record<string, unknown>, n: number, opts: { long?: boolean; seed?: number } = {}): Pt[] {
  const start = Date.parse(String(b.started_at));
  const durMs = Number(b.duration_seconds) * 1000;
  const step = Math.max(1, Math.floor(durMs / (n + 1)));
  const seed = opts.seed ?? 0;
  return Array.from({ length: n }, (_, i) =>
    opts.long
      ? { lat: r6(-(89 + (100001 + i * 10) / 1e6)), lng: r6(-(179 + (100001 + i * 10) / 1e6)), ts: start + 412 + i * step }
      : {
          lat: Math.round((51.5 + seed * 0.01 + i * 1.3e-5) * 1e6) / 1e6,
          lng: Math.round((-0.12 + i * 1.7e-5) * 1e6) / 1e6,
          ts: start + 412 + i * step,
        },
  );
}

function postRun(u: TestUser, b: Record<string, unknown> | string): Promise<Res> {
  const req = api().post('/api/runs').set('Cookie', u.cookie);
  if (typeof b === 'string') return req.set('Content-Type', 'application/json').send(b) as unknown as Promise<Res>;
  return req.send(b) as unknown as Promise<Res>;
}

function getRun(u: TestUser | null, id: string | number): Promise<Res> {
  const req = api().get(`/api/runs/${id}`);
  return (u ? req.set('Cookie', u.cookie) : req) as unknown as Promise<Res>;
}

async function runCount(userId?: number): Promise<number> {
  return userId === undefined ? count('SELECT 1 FROM runs') : count('SELECT 1 FROM runs WHERE user_id = $1', [userId]);
}

async function snapshot(userId: number) {
  return { runs: await runCount(userId), ledger: await ledgerCount(userId), sum: await sumDelta(userId) };
}

async function storedRoute(runId: number): Promise<Pt[] | null> {
  const r = await db.query<{ route_data: Pt[] | null }>('SELECT route_data FROM runs WHERE id = $1', [runId]);
  return r.rows[0].route_data;
}

const r6 = (v: number) => {
  const x = Math.round(v * 1e6) / 1e6;
  return x === 0 ? 0 : x;
};

/** Every point_ledger row, for the append-only check. */
async function ledgerRows() {
  return (await db.query('SELECT * FROM point_ledger ORDER BY id')).rows;
}

/** A JSON body padded with an ignored field to exactly `bytes` bytes. */
function paddedJson(b: Record<string, unknown>, bytes: number): string {
  const base = JSON.stringify({ ...b, qa_pad: '' });
  const need = bytes - Buffer.byteLength(base);
  if (need < 0) throw new Error(`body already ${Buffer.byteLength(base)} B > ${bytes}`);
  const s = JSON.stringify({ ...b, qa_pad: 'x'.repeat(need) });
  expect(Buffer.byteLength(s)).toBe(bytes);
  return s;
}

/** Direct SQL run INSERT (bypasses the API) with its own run_credit row; returns the run id. */
let directSeq = 0;
async function directInsert(userId: number, routeSql: string | null, params: unknown[] = []): Promise<number> {
  const n = ++directSeq;
  const led = await db.query<{ id: number }>(
    `INSERT INTO point_ledger (user_id, delta, reason, expires_at) VALUES ($1, 20, 'run_credit', now() + interval '12 months') RETURNING id`,
    [userId],
  );
  try {
    const r = await db.query<{ id: number }>(
      `INSERT INTO runs (user_id, distance_km, duration_seconds, started_at, points_awarded, ledger_id, idempotency_key, route_data)
       VALUES ($1, 1, 600, now() - make_interval(hours => $2::int), 20, $3, $4, ${routeSql ?? 'NULL'}) RETURNING id`,
      [userId, n, led.rows[0].id, `direct-${n}`, ...params],
    );
    return r.rows[0].id;
  } catch (err) {
    // the orphan credit stays (ledger is append-only); it does not affect these assertions
    throw err;
  }
}

/* ================================================================== AC-12.1 / AC-12.2 schema */

describe('Suite 13: run routes (E12)', () => {
  describe('AC-12.1 / AC-12.2 schema', () => {
    it('route_data is jsonb, nullable, no default; runs_route_data_chk exists (CASE form); ensureSchema() twice is a no-op', async () => {
      const u = await runner();
      const b = body();
      expect((await postRun(u, { ...b, route_data: route(b, 5) })).status).toBe(201);
      expect((await postRun(u, body({ started_at: startAt(3 * HOUR) }))).status).toBe(201);

      const describeSchema = async () => ({
        col: (
          await db.query(
            `SELECT data_type, is_nullable, column_default FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'runs' AND column_name = 'route_data'`,
          )
        ).rows,
        chk: (
          await db.query(
            `SELECT conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint
              WHERE conrelid = 'public.runs'::regclass AND conname = 'runs_route_data_chk'`,
          )
        ).rows,
        allCons: (
          await db.query(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.runs'::regclass ORDER BY conname`)
        ).rows,
        cols: (await db.query(`SELECT attname, attnum FROM pg_attribute WHERE attrelid = 'public.runs'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`)).rows,
        idx: (await db.query(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'runs' ORDER BY indexname`)).rows,
        trg: (await db.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.runs'::regclass AND NOT tgisinternal ORDER BY tgname`)).rows,
        data: (await db.query<{ h: string }>(`SELECT md5(string_agg(to_jsonb(t)::text, ',' ORDER BY id)) AS h FROM runs t`)).rows[0].h,
      });

      const s1 = await describeSchema();
      expect(s1.col).toEqual([{ data_type: 'jsonb', is_nullable: 'YES', column_default: null }]);
      expect(s1.chk).toHaveLength(1);
      expect(s1.chk[0].contype).toBe('c');
      expect(s1.chk[0].def).toMatch(/route_data IS NULL/);
      expect(s1.chk[0].def).toMatch(/CASE\s+WHEN \(jsonb_typeof\(route_data\) = 'array'::text\)/);
      expect(s1.chk[0].def).toMatch(/jsonb_array_length\(route_data\) >= 2/);
      expect(s1.chk[0].def).toMatch(/jsonb_array_length\(route_data\) <= 2000/);
      expect(s1.chk[0].def).toMatch(/ELSE false/);
      expect(s1.idx.filter((i: any) => /route_data/.test(i.indexdef))).toEqual([]); // no index on route_data
      expect(s1.trg.map((t: any) => t.tgname)).toEqual(['runs_no_truncate', 'runs_no_update_delete']);

      await ensureSchema();
      await ensureSchema();
      expect(await describeSchema()).toEqual(s1);
    });

    it('upgrade from a pre-S5 schema with existing runs: route_data NULL, every other column identical; GET → has_route false', async () => {
      const u = await runner();
      const a = await postRun(u, body());
      const b2 = await postRun(u, body({ started_at: startAt(3 * HOUR), distance_km: 1.234, duration_seconds: 600 }));
      expect([a.status, b2.status]).toEqual([201, 201]);
      // Recreate the pre-Sprint-5 shape (DDL fires no row trigger).
      await db.query('ALTER TABLE runs DROP COLUMN route_data');
      const hash = async () =>
        (await db.query<{ h: string }>(`SELECT md5(string_agg((to_jsonb(t) - 'route_data')::text, ',' ORDER BY id)) AS h FROM runs t`)).rows[0].h;
      const before = await hash();
      const ledgerBefore = await ledgerRows();

      await ensureSchema();
      expect(await hash()).toBe(before);
      expect(await ledgerRows()).toEqual(ledgerBefore);
      expect(await count('SELECT 1 FROM runs WHERE route_data IS NOT NULL')).toBe(0);
      expect(await count(`SELECT 1 FROM pg_constraint WHERE conname = 'runs_route_data_chk'`)).toBe(1);
      for (const id of [a.body.run.id, b2.body.run.id]) {
        const g = await getRun(u, id);
        expect(g.status).toBe(200);
        expect(g.body.run).toMatchObject({ id, has_route: false, route_data: null });
      }
      // the upgraded schema accepts routes
      const b3 = body({ started_at: startAt(4 * HOUR) });
      expect((await postRun(u, { ...b3, route_data: route(b3, 3) })).status).toBe(201);
    });

    it('direct SQL: scalar / string / object / [] / 1 / 2 001 elements fail with runs_route_data_chk (never "cannot get array length"); 2 and 2 000 succeed', async () => {
      const u = await runner();
      const bad: Array<[string, string]> = [
        ['number scalar', `'5'::jsonb`],
        ['string scalar', `'"abc"'::jsonb`],
        ['boolean scalar', `'true'::jsonb`],
        ['json null', `'null'::jsonb`],
        ['object', `'{"lat":1,"lng":2,"ts":3}'::jsonb`],
        ['empty array', `'[]'::jsonb`],
        ['1 element', `'[{"lat":1,"lng":2,"ts":3}]'::jsonb`],
        ['2001 elements', `(SELECT jsonb_agg(jsonb_build_object('lat', 1, 'lng', 2, 'ts', g)) FROM generate_series(1, 2001) g)`],
      ];
      for (const [name, sql] of bad) {
        let msg = '';
        try {
          await directInsert(u.id, sql);
        } catch (e) {
          msg = String((e as Error).message) + ' ' + String((e as { constraint?: string }).constraint ?? '');
        }
        expect(msg, name).toMatch(/runs_route_data_chk/);
        expect(msg, name).not.toMatch(/cannot get array length/);
      }
      expect(await runCount(u.id)).toBe(0);
      const ok2 = await directInsert(u.id, `'[{"lat":1,"lng":2,"ts":3},{"lat":1,"lng":2,"ts":4}]'::jsonb`);
      const ok2000 = await directInsert(
        u.id,
        `(SELECT jsonb_agg(jsonb_build_object('lat', 1, 'lng', 2, 'ts', g) ORDER BY g) FROM generate_series(1, 2000) g)`,
      );
      expect((await storedRoute(ok2))!.length).toBe(2);
      expect((await storedRoute(ok2000))!.length).toBe(2000);
      // NULL is allowed
      expect(await directInsert(u.id, null)).toBeGreaterThan(0);
    });

    it('runs_immutable(): UPDATE of route_data (NULL → value, value → value, value → NULL) raises RUN_IMMUTABLE; rows unchanged', async () => {
      const u = await runner();
      const b = body();
      const withRoute = await postRun(u, { ...b, route_data: route(b, 4) });
      const without = await postRun(u, body({ started_at: startAt(3 * HOUR) }));
      expect([withRoute.status, without.status]).toEqual([201, 201]);
      const snap = async () => (await db.query('SELECT * FROM runs ORDER BY id')).rows;
      const before = await snap();
      const two = `'[{"lat":1,"lng":2,"ts":3},{"lat":1,"lng":2,"ts":4}]'::jsonb`;
      await expect(db.query(`UPDATE runs SET route_data = ${two} WHERE id = $1`, [without.body.run.id])).rejects.toThrow(/RUN_IMMUTABLE/);
      await expect(db.query(`UPDATE runs SET route_data = ${two} WHERE id = $1`, [withRoute.body.run.id])).rejects.toThrow(/RUN_IMMUTABLE/);
      await expect(db.query(`UPDATE runs SET route_data = NULL WHERE id = $1`, [withRoute.body.run.id])).rejects.toThrow(/RUN_IMMUTABLE/);
      await expect(db.query(`UPDATE runs SET route_data = route_data`)).rejects.toThrow(/RUN_IMMUTABLE/);
      await expect(db.query('DELETE FROM runs WHERE id = $1', [withRoute.body.run.id])).rejects.toThrow(/RUN_IMMUTABLE/);
      expect(await snap()).toEqual(before);
    });
  });

  /* ================================================================== AC-12.3 / AC-12.4 round trip */

  describe('AC-12.3 / AC-12.4 a route saves and comes back intact', () => {
    it('50-point route → 201 with the exact S2 response shape (no route echo); GET → has_route true, deep-equal route, private no-store', async () => {
      const u = await runner();
      const b = body();
      const pts = route(b, 50);
      const r = await postRun(u, { ...b, route_data: pts });
      expect(r.status, r.text).toBe(201);
      expect(Object.keys(r.body).sort()).toEqual(['balance', 'replayed', 'run']);
      expect(Object.keys(r.body.run).sort()).toEqual(S2_RUN_KEYS);
      expect(r.text).not.toMatch(/route_data|"lat"|"lng"/);
      expect(r.body.run.points_awarded).toBe(105);
      expect(r.body.balance).toBe(355);

      const g = await getRun(u, r.body.run.id);
      expect(g.status).toBe(200);
      expect(g.headers['cache-control']).toBe('private, no-store');
      expect(Object.keys(g.body)).toEqual(['run']);
      expect(Object.keys(g.body.run).sort()).toEqual([...S2_RUN_KEYS, 'has_route', 'route_data'].sort());
      const { has_route, route_data, ...s2 } = g.body.run;
      expect(s2).toEqual(r.body.run); // same id, distance, duration, started_at, points, ledger_id, created_at
      expect(has_route).toBe(true);
      expect(route_data).toEqual(pts); // same order, same ts, same coordinates
      // DB holds exactly the 3 keys per point
      const stored = (await storedRoute(r.body.run.id))!;
      expect(stored).toEqual(pts);
      for (const p of stored) expect(Object.keys(p).sort()).toEqual(['lat', 'lng', 'ts']);
    });

    it('precision rule: 7+ decimal coordinates are stored and returned rounded to 6 decimals (no -0); ts unchanged', async () => {
      const u = await runner();
      const b = body();
      const start = Date.parse(String(b.started_at));
      const sent: Pt[] = [
        { lat: 51.5073519, lng: -0.1277583, ts: start + 1000 },
        { lat: 51.12345649, lng: 13.98765451, ts: start + 2000 },
        { lat: -0.0000001, lng: 0.0000004, ts: start + 3000 }, // rounds to 0, must not become -0
        { lat: 89.9999999, lng: -179.9999999, ts: start + 4000 }, // rounds to 90 / -180 (in range)
        { lat: 12.5, lng: -45, ts: start + 5000 }, // fewer decimals are fine
      ];
      const r = await postRun(u, { ...b, route_data: sent });
      expect(r.status, r.text).toBe(201);
      const g = await getRun(u, r.body.run.id);
      const got = g.body.run.route_data as Pt[];
      expect(got).toEqual(sent.map((p) => ({ lat: r6(p.lat), lng: r6(p.lng), ts: p.ts })));
      expect(got[0]).toEqual({ lat: 51.507352, lng: -0.127758, ts: start + 1000 });
      expect(got[3]).toEqual({ lat: 90, lng: -180, ts: start + 4000 });
      expect(Object.is(got[2].lat, -0)).toBe(false);
      for (const p of got) {
        for (const v of [p.lat, p.lng]) expect((String(v).split('.')[1] ?? '').length).toBeLessThanOrEqual(6);
      }
      // raw text in the DB has no 7th decimal either
      const txt = (await db.query<{ t: string }>('SELECT route_data::text AS t FROM runs WHERE id = $1', [r.body.run.id])).rows[0].t;
      expect(txt).not.toMatch(/\.\d{7}/);
      expect(txt).not.toMatch(/-0[,}]/);
    });

    it('AC-12.4: no route_data key, and route_data: null → 201; GET → has_route false, route_data null (200, not 404)', async () => {
      const u = await runner();
      const a = await postRun(u, body());
      const n = await postRun(u, body({ started_at: startAt(3 * HOUR), route_data: null }));
      for (const r of [a, n]) {
        expect(r.status, r.text).toBe(201);
        expect(Object.keys(r.body.run).sort()).toEqual(S2_RUN_KEYS);
        const g = await getRun(u, r.body.run.id);
        expect(g.status).toBe(200);
        expect(g.body.run.has_route).toBe(false);
        expect(g.body.run.route_data).toBeNull();
        expect(await storedRoute(r.body.run.id)).toBeNull();
      }
    });
  });

  /* ================================================================== AC-12.5 validation */

  describe('AC-12.5 route validation', () => {
    it('each invalid route → 400 VALIDATION_ERROR with ONLY fields.route_data; nothing persisted; the same key then succeeds without a route', async () => {
      const u = await runner();
      const cases: Array<[string, (b: Record<string, unknown>) => unknown]> = [
        ['object, not an array', (b) => ({ lat: 1, lng: 2, ts: Date.parse(String(b.started_at)) })],
        ['string', () => 'route'],
        ['number', () => 5],
        ['boolean', () => true],
        ['empty array', () => []],
        ['1 point', (b) => route(b, 1)],
        ['2 001 points', (b) => route(b, 2001)],
        ['an element is null', (b) => [route(b, 2)[0], null]],
        ['an element is an array', (b) => [route(b, 2)[0], [1, 2, 3]]],
        ['missing ts', (b) => route(b, 3).map((p, i) => (i === 1 ? { lat: p.lat, lng: p.lng } : p))],
        ['missing lat', (b) => route(b, 3).map((p, i) => (i === 2 ? { lng: p.lng, ts: p.ts } : p))],
        ['extra key alt', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, alt: 30 } : p))],
        ['extra key accuracy on every point', (b) => route(b, 3).map((p) => ({ ...p, accuracy: 5 }))],
        ['wrong key name latitude', (b) => route(b, 3).map((p, i) => (i === 0 ? { latitude: p.lat, lng: p.lng, ts: p.ts } : p))],
        ['lat 90.000001', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lat: 90.000001 } : p))],
        ['lat -90.000001', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lat: -90.000001 } : p))],
        ['lng -180.000001', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lng: -180.000001 } : p))],
        ['lng 180.000001', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lng: 180.000001 } : p))],
        ['lat as a string', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lat: String(p.lat) } : p))],
        ['lng as a string', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lng: String(p.lng) } : p))],
        ['lat null (what JSON.stringify makes of NaN/Infinity)', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lat: null } : p))],
        ['lat "NaN"', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lat: 'NaN' } : p))],
        ['lng boolean', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, lng: true } : p))],
        ['ts 1.5 (fractional)', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, ts: p.ts + 0.5 } : p))],
        ['ts as a string', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, ts: String(p.ts) } : p))],
        ['ts as an ISO date', (b) => route(b, 3).map((p, i) => (i === 1 ? { ...p, ts: new Date(p.ts).toISOString() } : p))],
        ['equal consecutive ts', (b) => route(b, 3).map((p, i, a) => (i === 2 ? { ...p, ts: a[1].ts } : p))],
        ['decreasing ts', (b) => route(b, 3).map((p, i, a) => (i === 2 ? { ...p, ts: a[1].ts - 1 } : p))],
        ['ts in seconds, not ms', (b) => route(b, 3).map((p) => ({ ...p, ts: Math.floor(p.ts / 1000) }))],
        ['first ts 121 s before started_at', (b) => route(b, 3).map((p, i) => (i === 0 ? { ...p, ts: Date.parse(String(b.started_at)) - 121_000 } : p))],
        ['first ts 120 001 ms before started_at', (b) => route(b, 3).map((p, i) => (i === 0 ? { ...p, ts: Date.parse(String(b.started_at)) - 120_001 } : p))],
        ['last ts 121 s after the run end', (b) => route(b, 3).map((p, i) => (i === 2 ? { ...p, ts: Date.parse(String(b.started_at)) + 1_800_000 + 121_000 } : p))],
        ['last ts 120 001 ms after the run end', (b) => route(b, 3).map((p, i) => (i === 2 ? { ...p, ts: Date.parse(String(b.started_at)) + 1_800_000 + 120_001 } : p))],
      ];
      const ledgerBefore = await ledgerRows();
      const keys: string[] = [];
      for (let i = 0; i < cases.length; i++) {
        const [name, make] = cases[i];
        const b = body({ started_at: startAt(2 * HOUR + i * MIN) });
        keys.push(String(b.idempotency_key));
        const r = await postRun(u, { ...b, route_data: make(b) });
        expect(r.status, `${name}: ${r.text}`).toBe(400);
        expect(r.body.code, name).toBe('VALIDATION_ERROR');
        expect(Object.keys(r.body.fields ?? {}), name).toEqual(['route_data']);
        expect(typeof r.body.fields.route_data, name).toBe('string');
      }
      expect(await runCount()).toBe(0);
      expect(await ledgerRows()).toEqual(ledgerBefore);
      // key not consumed: every key now succeeds without a route
      for (let i = 0; i < cases.length; i++) {
        const r = await postRun(u, body({ started_at: startAt(2 * HOUR + i * MIN), idempotency_key: keys[i] }));
        expect(r.status, `${cases[i][0]} (resend): ${r.text}`).toBe(201);
        expect(r.body.replayed).toBe(false);
      }
      expect(await runCount(u.id)).toBe(cases.length);
      expect(await ledgerCount(u.id, 'run_credit')).toBe(cases.length);
    });

    it('message for > 2 000 points is "Route can have at most 2000 points."; ROUTE_LIMITS matches the spec', async () => {
      expect(ROUTE_LIMITS).toEqual({ min_points: 2, max_points: 2000, ts_tolerance_ms: 120000, coord_decimals: 6 });
      const u = await runner();
      const b = body();
      const r = await postRun(u, { ...b, route_data: route(b, 2001) });
      expect(r.status).toBe(400);
      expect(r.body.fields).toEqual({ route_data: 'Route can have at most 2000 points.' });
    });

    it('non-finite numbers (1e400 → Infinity after JSON.parse) are rejected with fields.route_data; a literal NaN is MALFORMED_JSON', async () => {
      const u = await runner();
      const b = body();
      const pts = route(b, 3);
      const raw = JSON.stringify({ ...b, route_data: pts }).replace(`"lat":${pts[1].lat}`, '"lat":1e400');
      expect(raw).toContain('1e400');
      const r = await postRun(u, raw);
      expect(r.status, r.text).toBe(400);
      expect(Object.keys(r.body.fields)).toEqual(['route_data']);
      const nan = JSON.stringify({ ...b, route_data: pts }).replace(`"lat":${pts[1].lat}`, '"lat":NaN');
      const r2 = await postRun(u, nan);
      expect(r2.status).toBe(400);
      expect(r2.body.code).toBe('MALFORMED_JSON');
      expect(await runCount()).toBe(0);
    });

    it('boundaries pass: exactly 2 and 2 000 points; ts exactly started_at − 120 000 ms and end + 120 000 ms; lat ±90, lng ±180', async () => {
      const u = await runner();
      const b1 = body({ started_at: startAt(2 * HOUR) });
      const b2 = body({ started_at: startAt(3 * HOUR) });
      const b3 = body({ started_at: startAt(4 * HOUR) });
      const b4 = body({ started_at: startAt(5 * HOUR) });
      const s3 = Date.parse(String(b3.started_at));
      const edgeTs: Pt[] = [
        { lat: 1, lng: 1, ts: s3 - 120_000 },
        { lat: 1.000001, lng: 1, ts: s3 + 900_000 },
        { lat: 1.000002, lng: 1, ts: s3 + 1_800_000 + 120_000 },
      ];
      const s4 = Date.parse(String(b4.started_at));
      const extremes: Pt[] = [
        { lat: 90, lng: 180, ts: s4 },
        { lat: -90, lng: -180, ts: s4 + 1 },
        { lat: 0, lng: 0, ts: s4 + 2 },
      ];
      for (const [b, pts] of [
        [b1, route(b1, 2)],
        [b2, route(b2, 2000)],
        [b3, edgeTs],
        [b4, extremes],
      ] as Array<[Record<string, unknown>, Pt[]]>) {
        const r = await postRun(u, { ...b, route_data: pts });
        expect(r.status, r.text).toBe(201);
        expect((await getRun(u, r.body.run.id)).body.run.route_data).toEqual(pts);
      }
    });

    it('a bad distance_km AND a bad route → both field errors together; a bad started_at skips the ts window check (only started_at reported)', async () => {
      const u = await runner();
      const b = body({ distance_km: 'five' });
      const r = await postRun(u, { ...b, route_data: route(body(), 1) });
      expect(r.status).toBe(400);
      expect(Object.keys(r.body.fields).sort()).toEqual(['distance_km', 'route_data']);
      const r2 = await postRun(u, body({ duration_seconds: 0, started_at: 'nope', route_data: 'x' }));
      expect(Object.keys(r2.body.fields).sort()).toEqual(['duration_seconds', 'route_data', 'started_at']);
      // started_at invalid → the window is unknown, so an otherwise well-formed route is not reported
      const good = body();
      const r3 = await postRun(u, { ...good, started_at: 'not a date', route_data: route(good, 3).map((p) => ({ ...p, ts: p.ts - 10 * HOUR })) });
      expect(r3.status).toBe(400);
      expect(Object.keys(r3.body.fields)).toEqual(['started_at']);
      expect(await runCount()).toBe(0);
    });
  });

  /* ================================================================== AC-12.6 / AC-12.7 idempotency and credit */

  describe('AC-12.6 / AC-12.7 the route never affects idempotency or credit', () => {
    it('same key + same fields + same route ×3 → 201 then 200 replays; one run, one run_credit; balance = SUM(delta)', async () => {
      const u = await runner();
      const b = body();
      const full = { ...b, route_data: route(b, 20) };
      const rs: Res[] = [];
      for (let i = 0; i < 3; i++) rs.push(await postRun(u, full));
      expect(rs.map((r) => r.status)).toEqual([201, 200, 200]);
      expect(rs[1].headers['idempotent-replayed']).toBe('true');
      expect(rs[1].body.run).toEqual(rs[0].body.run);
      expect(rs[2].body.run).toEqual(rs[0].body.run);
      for (const r of rs) expect(Object.keys(r.body.run).sort()).toEqual(S2_RUN_KEYS);
      expect(await runCount(u.id)).toBe(1);
      expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
      expect(await sumDelta(u.id)).toBe(355);
      expect(rs[2].body.balance).toBe(355);
    });

    it('same key + same S2 fields + a DIFFERENT route, NO route, or null → 200 replay; the stored route is unchanged', async () => {
      const u = await runner();
      const b = body();
      const original = route(b, 10);
      const first = await postRun(u, { ...b, route_data: original });
      expect(first.status).toBe(201);
      const variants: Array<[string, Record<string, unknown>]> = [
        ['different route', { ...b, route_data: route(b, 30, { seed: 7 }) }],
        ['no route', { ...b }],
        ['route null', { ...b, route_data: null }],
        ['2 000-point route', { ...b, route_data: route(b, 2000, { long: true }) }],
      ];
      for (const [name, v] of variants) {
        const r = await postRun(u, v);
        expect(r.status, name).toBe(200);
        expect(r.body.replayed, name).toBe(true);
        expect(r.body.run, name).toEqual(first.body.run);
      }
      expect(await storedRoute(first.body.run.id)).toEqual(original);
      expect(await runCount(u.id)).toBe(1);
      expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
    });

    it('a run first saved WITHOUT a route stays route-less when the same key is replayed WITH a route', async () => {
      const u = await runner();
      const b = body();
      const first = await postRun(u, b);
      expect(first.status).toBe(201);
      const replay = await postRun(u, { ...b, route_data: route(b, 10) });
      expect(replay.status).toBe(200);
      expect(replay.body.run).toEqual(first.body.run);
      expect(await storedRoute(first.body.run.id)).toBeNull();
      expect((await getRun(u, first.body.run.id)).body.run.has_route).toBe(false);
    });

    it('same key + different distance (with a route) → 422 IDEMPOTENCY_KEY_MISMATCH, nothing changes', async () => {
      const u = await runner();
      const b = body();
      const first = await postRun(u, { ...b, route_data: route(b, 5) });
      const before = await snapshot(u.id);
      const r = await postRun(u, { ...b, distance_km: 5.3, route_data: route(b, 5) });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
      expect(await snapshot(u.id)).toEqual(before);
      expect(await storedRoute(first.body.run.id)).toEqual(route(b, 5));
    });

    it('AC-12.7: points = floor(distance_m / 50) whatever the route geometry (2 points 10 km apart, or a 2 000-point route)', async () => {
      const u = await runner();
      const table: Array<[number, number]> = [
        [5.25, 105],
        [0.149, 2],
        [1.0, 20],
        [10.049, 200],
      ];
      for (let i = 0; i < table.length; i++) {
        const [km, pts] = table[i];
        const b = body({ distance_km: km, duration_seconds: 3600, started_at: startAt(2 * HOUR + i * HOUR) });
        const s = Date.parse(String(b.started_at));
        const geometry =
          i % 2 === 0
            ? [
                { lat: 51.5, lng: -0.12, ts: s },
                { lat: 51.59, lng: -0.12, ts: s + 1000 }, // ~10 km apart, nothing to do with distance_km
              ]
            : route(b, 2000, { long: true });
        const withRoute = await postRun(u, { ...b, route_data: geometry });
        expect(withRoute.status, withRoute.text).toBe(201);
        expect(withRoute.body.run.points_awarded).toBe(pts);
        const led = await db.query('SELECT delta FROM point_ledger WHERE id = $1', [withRoute.body.run.ledger_id]);
        expect(led.rows[0].delta).toBe(pts);
      }
      expect(await sumDelta(u.id)).toBe(250 + 105 + 2 + 20 + 200);
    });

    it('AC-12.7: a route-carrying run above 25 km/h → 422 SPEED_LIMIT_EXCEEDED, nothing stored; exactly 25 km/h with a route → 201', async () => {
      const u = await runner();
      const b = body({ distance_km: 10, duration_seconds: 1439 });
      const before = await snapshot(u.id);
      const r = await postRun(u, { ...b, route_data: route(b, 50) });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('SPEED_LIMIT_EXCEEDED');
      expect(await snapshot(u.id)).toEqual(before);
      // key not consumed; 1440 s = exactly 25 km/h
      const ok = { ...b, duration_seconds: 1440 };
      const r2 = await postRun(u, { ...ok, route_data: route(ok, 50) });
      expect(r2.status, r2.text).toBe(201);
      expect(r2.body.run.points_awarded).toBe(200);
    });
  });

  /* ================================================================== AC-12.8 – AC-12.10 ownership and auth */

  describe('AC-12.8 – AC-12.10 ownership, ids, auth, caching', () => {
    it('B asking for A\'s run, an unknown id and malformed ids → byte-identical 404 RUN_NOT_FOUND with private, no-store; B\'s own run → 200', async () => {
      const a = await runner();
      const bUser = await runner();
      const ba = body();
      const runA = await postRun(a, { ...ba, route_data: route(ba, 10) });
      const bb = body();
      const runB = await postRun(bUser, { ...bb, route_data: route(bb, 4) });
      expect([runA.status, runB.status]).toEqual([201, 201]);

      const ref = await getRun(bUser, runA.body.run.id); // another user's run
      const misses = [
        ref,
        await getRun(bUser, runA.body.run.id + 1000), // unknown
        await getRun(bUser, 2147483647), // max int4, does not exist
        ...(await Promise.all(['abc', '0', '-1', '1.5', '01', '2147483648', '99999999999', '1e3', '0x10', 'null', `${runA.body.run.id}abc`].map((id) => getRun(bUser, id)))),
      ];
      for (const m of misses) {
        expect(m.status).toBe(404);
        expect(m.text).toBe(NOT_FOUND_TEXT);
        expect(m.headers['cache-control']).toBe('private, no-store');
        expect(m.headers['content-type']).toBe(ref.headers['content-type']);
        expect(m.headers['content-length']).toBe(ref.headers['content-length']);
      }
      expect(ref.text).not.toMatch(/lat|lng|distance|route|user|email/i);

      const own = await getRun(bUser, runB.body.run.id);
      expect(own.status).toBe(200);
      expect(own.body.run.route_data).toEqual(route(bb, 4));
      // A can read their own
      expect((await getRun(a, runA.body.run.id)).body.run.route_data).toEqual(route(ba, 10));
    });

    it('AC-12.10: user_id in query or body never changes the result', async () => {
      const a = await runner();
      const bUser = await runner();
      const ba = body();
      const runA = await postRun(a, { ...ba, route_data: route(ba, 3) });
      const id = runA.body.run.id;
      const viaQuery = await api().get(`/api/runs/${id}?user_id=${a.id}`).set('Cookie', bUser.cookie);
      const viaBody = await api().get(`/api/runs/${id}`).set('Cookie', bUser.cookie).send({ user_id: a.id });
      for (const r of [viaQuery, viaBody]) {
        expect(r.status).toBe(404);
        expect(r.text).toBe(NOT_FOUND_TEXT);
      }
      const ownWithOther = await api().get(`/api/runs/${id}?user_id=${bUser.id}`).set('Cookie', a.cookie);
      expect(ownWithOther.status).toBe(200);
      expect(ownWithOther.body.run.id).toBe(id);
    });

    it('AC-12.9: no cookie, unknown cookie, expired session → 401 UNAUTHENTICATED, also for a valid id and for a malformed id (401 first)', async () => {
      const u = await runner();
      const b = body();
      const run = await postRun(u, { ...b, route_data: route(b, 3) });
      const id = run.body.run.id;
      const results = [
        await getRun(null, id),
        await getRun(null, 'abc'),
        await api().get(`/api/runs/${id}`).set('Cookie', 'rr_session=' + 'A'.repeat(43)),
      ];
      await db.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [u.id]);
      results.push(await getRun(u, id), await getRun(u, '01'));
      for (const r of results) {
        expect(r.status).toBe(401);
        expect(r.body.code).toBe('UNAUTHENTICATED');
        expect(r.text).not.toMatch(/lat|lng|route_data/);
      }
    });

    it('AC-12.14: GET of a 2 000-point route responds in < 500 ms (median of 5; max logged)', async () => {
      const u = await runner();
      const b = body();
      const r = await postRun(u, { ...b, route_data: route(b, 2000, { long: true }) });
      expect(r.status).toBe(201);
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const g = await getRun(u, r.body.run.id);
        times.push(performance.now() - t0);
        expect(g.status).toBe(200);
        expect(g.body.run.route_data).toHaveLength(2000);
      }
      times.sort((x, y) => x - y);
      console.log(`[perf] GET /api/runs/:id (2 000 points) ms: median ${times[2].toFixed(1)}, max ${times[4].toFixed(1)}`);
      expect(times[2]).toBeLessThan(500);
    });
  });

  /* ================================================================== AC-12.11 / AC-12.12 legacy runs and lists */

  describe('AC-12.11 / AC-12.12 legacy runs and GET /api/profile', () => {
    it('ledger items carry run: {id, has_route} only for run_credit rows with a runs row; no route_data / lat / lng anywhere', async () => {
      const u = await runner(); // welcome bonus 250
      const b1 = body({ started_at: startAt(2 * HOUR) });
      const withRoute = await postRun(u, { ...b1, route_data: route(b1, 2000, { long: true }) });
      const manual = await postRun(u, body({ started_at: startAt(3 * HOUR) }));
      expect([withRoute.status, manual.status]).toEqual([201, 201]);
      const legacy = await directInsert(u.id, null); // a run as stored before Sprint 5
      const seedCredit = await addEarning(u.id, 40); // seed/demo run_credit, no runs row
      const expiring = await addEarning(u.id, 30, {
        createdAt: new Date(Date.now() - 400 * 24 * HOUR).toISOString(),
        expiresAt: new Date(Date.now() - 24 * HOUR).toISOString(),
      });
      const item = await createItem({ cost: 100, stock: 5 });
      const red = await redeem(u, item);
      expect(red.status, JSON.stringify(red.body)).toBe(201);

      const p = await api().get('/api/profile').set('Cookie', u.cookie);
      expect(p.status).toBe(200);
      expect(p.text).not.toMatch(/route_data/);
      expect(p.text).not.toMatch(/"lat"|"lng"/);
      expect(p.text).not.toContain('-89.1');
      const items = p.body.ledger.items as Array<{ id: number; reason: string; run: unknown }>;
      for (const it of items) expect(it).toHaveProperty('run');
      const byLedger = new Map(items.map((i) => [i.id, i]));
      expect(byLedger.get(withRoute.body.run.ledger_id)!.run).toEqual({ id: withRoute.body.run.id, has_route: true });
      expect(byLedger.get(manual.body.run.ledger_id)!.run).toEqual({ id: manual.body.run.id, has_route: false });
      const legacyLedger = (await db.query('SELECT ledger_id FROM runs WHERE id = $1', [legacy])).rows[0].ledger_id;
      expect(byLedger.get(legacyLedger)!.run).toEqual({ id: legacy, has_route: false });
      expect(byLedger.get(seedCredit)!.run).toBeNull();
      expect(byLedger.get(expiring)!.run).toBeNull();
      for (const reason of ['welcome_bonus', 'redemption', 'expiry_adjustment']) {
        const rows = items.filter((i) => i.reason === reason);
        expect(rows.length, reason).toBeGreaterThan(0);
        for (const r of rows) expect(r.run, reason).toBeNull();
      }
      for (const it of items) {
        if (it.run !== null) expect(Object.keys(it.run as object).sort()).toEqual(['has_route', 'id']);
      }
      // AC-12.11: the legacy run opens with 200 has_route false
      const g = await getRun(u, legacy);
      expect(g.status).toBe(200);
      expect(g.body.run).toMatchObject({ id: legacy, has_route: false, route_data: null });
      // balance invariant
      expect(p.body.balance).toBe(await sumDelta(u.id));
    });

    it('R12.8 static gate: list SQL never selects route_data (profile.ts only uses `route_data IS NOT NULL`); runs.ts selects it only in GET /:id', () => {
      const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/--.*$/gm, '');
      const profile = strip(readFileSync('src/server/profile.ts', 'utf8'));
      const mentions = profile.match(/[\w.]*route_data[^\n]{0,14}/g) ?? [];
      expect(mentions.length).toBeGreaterThan(0);
      for (const m of mentions) expect(m).toMatch(/route_data IS NOT NULL/);
      const runs = strip(readFileSync('src/server/runs.ts', 'utf8'));
      const selects = runs.match(/SELECT[^`]*route_data[^`]*`/g) ?? [];
      expect(selects).toHaveLength(1);
      expect(selects[0]).toMatch(/WHERE id = \$1 AND user_id = \$2/);
      expect(runs).toMatch(/const RUN_COLUMNS = 'id, distance_km, duration_seconds, started_at, points_awarded, ledger_id, created_at';/);
      // no other server module reads route_data
      for (const f of ['auth.ts', 'rewards.ts', 'admin.ts', 'staff.ts', 'ledger.ts', 'etl.ts', 'onboarding.ts']) {
        expect(readFileSync(`src/server/${f}`, 'utf8'), f).not.toMatch(/route_data/);
      }
    });
  });

  /* ================================================================== AC-12.13 body limits */

  describe('AC-12.13 large routes and body limits', () => {
    it('a 2 000-point route with max-length numbers (body > 32 kB) → 201 and comes back intact', async () => {
      const u = await runner();
      const b = body();
      const pts = route(b, 2000, { long: true });
      const raw = JSON.stringify({ ...b, route_data: pts });
      const size = Buffer.byteLength(raw);
      expect(size).toBeGreaterThan(32 * KB);
      expect(size).toBeLessThan(256 * KB);
      console.log(`[size] 2 000-point POST body: ${size} B`);
      const r = await postRun(u, raw);
      expect(r.status, r.text.slice(0, 200)).toBe(201);
      const g = await getRun(u, r.body.run.id);
      expect(g.body.run.route_data).toEqual(pts);
      const sz = await db.query<{ n: number; pg: number }>(
        `SELECT jsonb_array_length(route_data) AS n, pg_column_size(route_data) AS pg FROM runs WHERE id = $1`,
        [r.body.run.id],
      );
      expect(sz.rows[0].n).toBe(2000);
      console.log(`[size] stored route pg_column_size: ${sz.rows[0].pg} B`);
    });

    it('/api/runs limit is exactly 256 kb: 262 144 B → accepted, 262 145 B → 413 PAYLOAD_TOO_LARGE, nothing persisted, key not consumed', async () => {
      const u = await runner();
      const b = body();
      const pts = route(b, 2000, { long: true });
      const atLimit = await postRun(u, paddedJson({ ...b, route_data: pts }, 256 * KB));
      expect(atLimit.status, atLimit.text.slice(0, 200)).toBe(201);

      const b2 = body({ started_at: startAt(3 * HOUR) });
      const before = await snapshot(u.id);
      const ledgerBefore = await ledgerRows();
      const over = await postRun(u, paddedJson({ ...b2, route_data: route(b2, 2000, { long: true }) }, 256 * KB + 1));
      expect(over.status).toBe(413);
      expect(over.body).toEqual({ error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' });
      // a really large route too (5 000 points ≈ 280 kB)
      const big = await postRun(u, { ...b2, route_data: route(b2, 5000, { long: true }) });
      expect(big.status).toBe(413);
      expect(big.body.code).toBe('PAYLOAD_TOO_LARGE');
      expect(await snapshot(u.id)).toEqual(before);
      expect(await ledgerRows()).toEqual(ledgerBefore);
      // the same key then works without the route
      const resend = await postRun(u, b2);
      expect(resend.status).toBe(201);
      expect(resend.body.replayed).toBe(false);
    });

    it('every other route keeps 32 kb: PATCH /api/profile, POST /api/rewards/redeem, POST /api/auth/login with 32 769 B / 40 kB → 413', async () => {
      const u = await runner();
      const item = await createItem({ cost: 10, stock: 5 });
      const reqs: Array<[string, (s: string) => Promise<Res>]> = [
        ['PATCH /api/profile', (s) => api().patch('/api/profile').set('Cookie', u.cookie).set('Content-Type', 'application/json').send(s) as any],
        ['POST /api/rewards/redeem', (s) => api().post('/api/rewards/redeem').set('Cookie', u.cookie).set('Content-Type', 'application/json').send(s) as any],
        ['POST /api/auth/login', (s) => api().post('/api/auth/login').set('Content-Type', 'application/json').send(s) as any],
        ['POST /api/onboarding', (s) => api().post('/api/onboarding').set('Cookie', u.cookie).set('Content-Type', 'application/json').send(s) as any],
      ];
      const payloads: Record<string, Record<string, unknown>> = {
        'PATCH /api/profile': { display_name: 'QA' },
        'POST /api/rewards/redeem': { item_id: item, idempotency_key: randomUUID() },
        'POST /api/auth/login': { email: u.email, password: 'x' },
        'POST /api/onboarding': {},
      };
      for (const [name, send] of reqs) {
        for (const size of [32 * KB + 1, 40 * KB]) {
          const r = await send(paddedJson(payloads[name], size));
          expect(r.status, `${name} ${size}`).toBe(413);
          expect(r.body.code, name).toBe('PAYLOAD_TOO_LARGE');
        }
      }
      // and 32 768 B is still parsed on those routes (not 413)
      const ok = await reqs[0][1](paddedJson({ display_name: 'QA Runner 2' }, 32 * KB));
      expect(ok.status).not.toBe(413);
      // a 40 kB body to /api/runs is fine
      const b = body();
      const runOk = await postRun(u, paddedJson(b, 40 * KB));
      expect(runOk.status).toBe(201);
      expect(await ledgerCount(u.id, 'redemption')).toBe(0);
    });
  });

  /* ================================================================== concurrency and ledger invariants */

  describe('Concurrency and ledger invariants', () => {
    it(`10 parallel POSTs, same key + same route → one 201, nine 200 replays, one run, one run_credit, route stored once (x${ITERATIONS}, fresh schema)`, async () => {
      for (let it = 0; it < ITERATIONS; it++) {
        if (it > 0) await resetDb();
        const u = await runner();
        const b = body();
        const pts = route(b, 500);
        const rs = (await Promise.all(Array.from({ length: 10 }, () => postRun(u, { ...b, route_data: pts })))) as Res[];
        const st = rs.map((r) => r.status).sort();
        expect(st, `iteration ${it}: ${JSON.stringify(rs.map((r) => [r.status, r.body?.code]))}`).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
        const ids = new Set(rs.map((r) => r.body.run.id));
        expect(ids.size).toBe(1);
        expect(await runCount(u.id)).toBe(1);
        expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
        expect(await sumDelta(u.id)).toBe(355);
        expect(await storedRoute([...ids][0])).toEqual(pts);
        for (const r of rs) expect(r.body.balance).toBe(355);
      }
    }, 300_000);

    it(`10 parallel POSTs, same key, each with a DIFFERENT route → one 201; the stored route is the 201 request's; the rest replay (x${ITERATIONS})`, async () => {
      for (let it = 0; it < ITERATIONS; it++) {
        if (it > 0) await resetDb();
        const u = await runner();
        const b = body();
        const routes = Array.from({ length: 10 }, (_, i) => route(b, 20 + i, { seed: i }));
        const rs = (await Promise.all(routes.map((pts) => postRun(u, { ...b, route_data: pts })))) as Res[];
        const winners = rs.map((r, i) => [r.status, i] as const).filter(([s]) => s === 201);
        expect(winners, JSON.stringify(rs.map((r) => r.status))).toHaveLength(1);
        expect(rs.filter((r) => r.status === 200)).toHaveLength(9);
        const runId = rs[winners[0][1]].body.run.id;
        expect(await storedRoute(runId)).toEqual(routes[winners[0][1]]);
        expect(await runCount(u.id)).toBe(1);
        expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
      }
    }, 300_000);

    it(`5 parallel different runs of one user, each with its own route → five rows, no route mixed up, SUM = balance (x${ITERATIONS})`, async () => {
      for (let it = 0; it < ITERATIONS; it++) {
        if (it > 0) await resetDb();
        const u = await runner();
        const bodies = Array.from({ length: 5 }, (_, i) => body({ started_at: startAt(2 * HOUR + i * HOUR) }));
        const routes = bodies.map((b, i) => route(b, 10 + i * 100, { seed: i }));
        const rs = (await Promise.all(bodies.map((b, i) => postRun(u, { ...b, route_data: routes[i] })))) as Res[];
        expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
        for (let i = 0; i < 5; i++) expect(await storedRoute(rs[i].body.run.id)).toEqual(routes[i]);
        expect(await sumDelta(u.id)).toBe(250 + 5 * 105);
        expect(Math.max(...rs.map((r) => r.body.balance))).toBe(250 + 5 * 105);
      }
    }, 300_000);

    it('ledger stays append-only and balance = SUM(delta) across route saves, rejections (400/413/422), replays and reads', async () => {
      const u = await runner();
      let ledger = await ledgerRows();
      const expectAppendOnly = async (added: number) => {
        const now = await ledgerRows();
        expect(now.slice(0, ledger.length)).toEqual(ledger); // existing rows never change
        expect(now.length - ledger.length).toBe(added);
        ledger = now;
      };
      const b1 = body();
      const ok = await postRun(u, { ...b1, route_data: route(b1, 100) });
      expect(ok.status).toBe(201);
      await expectAppendOnly(1);
      await postRun(u, { ...b1, route_data: route(b1, 100) }); // replay
      await postRun(u, { ...b1, route_data: route(b1, 3, { seed: 4 }) }); // replay, other route
      await expectAppendOnly(0);
      const b2 = body({ started_at: startAt(3 * HOUR) });
      expect((await postRun(u, { ...b2, route_data: route(b2, 1) })).status).toBe(400);
      expect((await postRun(u, { ...b2, route_data: route(b2, 5000, { long: true }) })).status).toBe(413);
      const fast = { ...b2, distance_km: 20, duration_seconds: 600 };
      expect((await postRun(u, { ...fast, route_data: route(fast, 5) })).status).toBe(422);
      await getRun(u, ok.body.run.id);
      await expectAppendOnly(0);
      const ok2 = await postRun(u, b2);
      expect(ok2.status).toBe(201);
      await expectAppendOnly(1);
      const me = await api().get('/api/auth/me').set('Cookie', u.cookie);
      const sum = await sumDelta(u.id);
      expect(sum).toBe(250 + 105 + 105);
      expect(ok2.body.balance).toBe(sum);
      expect(me.body.balance).toBe(sum);
      // every run_credit links 1:1 to a run
      expect(await count(`SELECT 1 FROM point_ledger pl LEFT JOIN runs r ON r.ledger_id = pl.id WHERE pl.user_id = $1 AND pl.reason = 'run_credit' AND r.id IS NULL`, [u.id])).toBe(0);
    });
  });

  /* ================================================================== AC-12.19 R12.7 fallback: REAL client module ↔ real server */

  describe('AC-12.19 R12.7 fallback: real submitRunWithRoute against the real server', () => {
    type Call = { url: string; key: string | null; body: Record<string, unknown> };
    let calls: Call[];

    /** Point the client's API_BASE at the test server and add the session cookie. Never reaches the network. */
    function wireClient(u: TestUser) {
      calls = [];
      const base = (api().get('/') as unknown as { url: string }).url.replace(/\/$/, '');
      const realFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
        if (!String(input).startsWith(API_BASE + '/api/')) throw new Error(`unexpected URL ${input}`);
        const url = base + String(input).slice(API_BASE.length);
        const headers: Record<string, string> = { ...(init.headers as Record<string, string>), Cookie: u.cookie };
        calls.push({ url, key: headers['Idempotency-Key'] ?? null, body: JSON.parse(String(init.body)) });
        return realFetch(url, { ...init, headers, credentials: undefined });
      });
    }

    function payloadOf(b: Record<string, unknown>) {
      return { distance_km: b.distance_km as number, duration_seconds: b.duration_seconds as number, started_at: b.started_at as string };
    }

    it('valid route → ONE POST, 201, routeSaved true; GET returns the route', async () => {
      const u = await runner();
      wireClient(u);
      const b = body();
      const pts = route(b, 40);
      const onRouteRejected = vi.fn();
      const out = await submitRunWithRoute(payloadOf(b), String(b.idempotency_key), pts, { onRouteRejected });
      expect(out!.routeSaved).toBe(true);
      expect(out!.result.balance).toBe(355);
      expect(calls).toHaveLength(1);
      expect(onRouteRejected).not.toHaveBeenCalled();
      expect(await storedRoute(out!.result.run.id)).toEqual(pts);
    });

    it('route rejected by the server (GPS clock 10 min off) → 400 {route_data} → ONE re-send, same key, no route → 201; credited once', async () => {
      const u = await runner();
      wireClient(u);
      const b = body();
      const skewed = route(b, 30).map((p) => ({ ...p, ts: p.ts + 10 * MIN + 1_800_000 }));
      const onRouteRejected = vi.fn();
      const out = await submitRunWithRoute(payloadOf(b), String(b.idempotency_key), skewed, { onRouteRejected });
      expect(calls).toHaveLength(2);
      expect(calls[0].body.route_data).toBeDefined();
      expect(Object.keys(calls[1].body).sort()).toEqual(['distance_km', 'duration_seconds', 'idempotency_key', 'started_at']);
      expect(calls[1].key).toBe(calls[0].key);
      expect(calls[1].body.idempotency_key).toBe(b.idempotency_key);
      expect(onRouteRejected).toHaveBeenCalledTimes(1);
      expect(out!.routeSaved).toBe(false);
      expect(out!.result.replayed).toBe(false);
      expect(out!.result.balance).toBe(355);
      expect(await runCount(u.id)).toBe(1);
      expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
      expect(await storedRoute(out!.result.run.id)).toBeNull();
      // a later replay of the same run (e.g. Try again) is a 200 replay, still credited once
      const again = await submitRunWithRoute(payloadOf(b), String(b.idempotency_key), null);
      expect(again!.result.replayed).toBe(true);
      expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
      expect(await sumDelta(u.id)).toBe(355);
    });

    it('route > 256 kb (5 000 points) → real 413 PAYLOAD_TOO_LARGE → ONE re-send, same key, no route → 201; credited once', async () => {
      const u = await runner();
      wireClient(u);
      const b = body();
      const out = await submitRunWithRoute(payloadOf(b), String(b.idempotency_key), route(b, 5000, { long: true }));
      expect(calls).toHaveLength(2);
      expect(calls[1].body.route_data).toBeUndefined();
      expect(calls[1].key).toBe(calls[0].key);
      expect(out!.routeSaved).toBe(false);
      expect(out!.result.replayed).toBe(false);
      expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
      expect(await storedRoute(out!.result.run.id)).toBeNull();
    });

    it('400 with distance_km AND route_data → terminal: ONE POST, ApiFailure thrown, nothing persisted', async () => {
      const u = await runner();
      wireClient(u);
      const b = body({ distance_km: 0.05 });
      const err = await submitRunWithRoute(payloadOf(b), String(b.idempotency_key), route(body(), 1).concat(route(body(), 1))).catch((e) => e);
      expect(err).toBeInstanceOf(ApiFailure);
      expect(err.status).toBe(400);
      expect(Object.keys(err.body.fields).sort()).toEqual(['distance_km', 'route_data']);
      expect(calls).toHaveLength(1);
      expect(await runCount()).toBe(0);
    });

    it('route-only 400, then the re-send fails terminally (409 RUN_ALREADY_LOGGED / 422 SPEED) → exactly 2 POSTs, no loop', async () => {
      const u = await runner();
      const b0 = body();
      expect((await postRun(u, b0)).status).toBe(201); // occupies started_at
      wireClient(u);
      const dup = body({ started_at: b0.started_at });
      const e1 = await submitRunWithRoute(payloadOf(dup), String(dup.idempotency_key), route(dup, 1).concat([{ lat: 1, lng: 1, ts: 1 }])).catch((e) => e);
      expect(e1).toBeInstanceOf(ApiFailure);
      expect(e1.code).toBe('RUN_ALREADY_LOGGED');
      expect(calls).toHaveLength(2);

      calls = [];
      const fast = body({ distance_km: 10, duration_seconds: 600, started_at: startAt(5 * HOUR) });
      const e2 = await submitRunWithRoute(payloadOf(fast), String(fast.idempotency_key), [{ lat: 1, lng: 1, ts: 1 }, { lat: 1, lng: 1, ts: 2 }]).catch((e) => e);
      expect(e2.code).toBe('SPEED_LIMIT_EXCEEDED');
      expect(calls).toHaveLength(2);
      expect(calls[1].body.route_data).toBeUndefined();
      expect(await runCount(u.id)).toBe(1);
    });

    it('a route with < 2 points sends no route_data key at all (one POST)', async () => {
      const u = await runner();
      wireClient(u);
      const b = body();
      const out = await submitRunWithRoute(payloadOf(b), String(b.idempotency_key), route(b, 1));
      expect(calls).toHaveLength(1);
      expect('route_data' in calls[0].body).toBe(false);
      expect(out!.routeSaved).toBe(false);
    });
  });
});
