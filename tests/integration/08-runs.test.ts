/**
 * Suite 8 (Sprint 2, Epic E6): POST /api/runs - run logging, > 25 km/h anti-cheat, +20 PTS/km run credit.
 * AC-6.1 - AC-6.24 on real PostgreSQL 16 via the Sprint 1 harness (real createApp on an ephemeral port).
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureSchema } from '../../src/server/db.js';
import { runHooks } from '../../src/server/runs.js';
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
  delete runHooks.afterLedgerInsert;
});

/* ------------------------------------------------------------------ helpers */

type Res = { status: number; body: any; headers: Record<string, any> };

/** Onboarded user, balance 250 (welcome bonus). */
async function runner(): Promise<TestUser> {
  const u = await registerUser();
  const ob = await onboard(u);
  if (ob.status !== 200) throw new Error(`onboarding failed: ${ob.status} ${JSON.stringify(ob.body)}`);
  return u;
}

/** ISO UTC string for now - ms (JS clock; DB and host share the same clock). */
function ago(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Fixed default start = now - 2h, rounded to the second (stable across replays in a test). */
function startAt(msAgo = 2 * HOUR): string {
  const d = new Date(Date.now() - msAgo);
  d.setUTCMilliseconds(0);
  return d.toISOString();
}

function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { distance_km: 5.25, duration_seconds: 1800, started_at: startAt(), idempotency_key: randomUUID(), ...over };
}

function postRun(u: TestUser, b: Record<string, unknown>, headerKey?: string) {
  let req = api().post('/api/runs').set('Cookie', u.cookie);
  if (headerKey !== undefined) req = req.set('Idempotency-Key', headerKey);
  return req.send(b);
}

async function runCount(userId?: number): Promise<number> {
  return userId === undefined ? count('SELECT 1 FROM runs') : count('SELECT 1 FROM runs WHERE user_id = $1', [userId]);
}

async function snapshot(userId: number) {
  return { runs: await runCount(userId), ledger: await ledgerCount(userId), sum: await sumDelta(userId) };
}

function summary(rs: Res[]): string {
  return JSON.stringify(rs.map((r) => [r.status, r.body?.code ?? r.body?.run?.id]));
}

/** Re-express an ISO UTC instant with a +hh:mm offset (same instant). */
function withOffset(isoUtc: string, offsetMin: number): string {
  const t = new Date(Date.parse(isoUtc) + offsetMin * MIN).toISOString().slice(0, 19);
  const sign = offsetMin >= 0 ? '+' : '-';
  const a = Math.abs(offsetMin);
  return `${t}${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

function srcFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? srcFiles(p) : [p];
  });
}

/* ------------------------------------------------------------------ happy path and points */

describe('Suite 8: runs - happy path and points', () => {
  it('AC-6.1: 5.25 km / 1800 s -> 201, 105 PTS, balance 355, one ledger row and one runs row linked 1:1', async () => {
    const u = await runner();
    expect(await sumDelta(u.id)).toBe(250);
    const key = randomUUID();
    const started = withOffset(startAt(), 60); // "+01:00" offset input
    const t0 = Date.now();
    const r = await postRun(u, body({ started_at: started, idempotency_key: key }));
    const elapsed = Date.now() - t0;
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.replayed).toBe(false);
    expect(r.headers['idempotent-replayed']).toBeUndefined();
    expect(r.body.balance).toBe(355);
    expect(r.body.run).toMatchObject({ distance_km: 5.25, duration_seconds: 1800, points_awarded: 105 });
    expect(r.body.run.started_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(r.body.run.started_at)).toBe(Date.parse(started));
    expect(r.body.run.created_at).toMatch(/Z$/);

    const led = await db.query(
      `SELECT id, delta, reason, source_ledger_id, (expires_at = created_at + interval '12 months') AS twelve
         FROM point_ledger WHERE user_id = $1 AND reason = 'run_credit'`,
      [u.id],
    );
    expect(led.rows).toHaveLength(1);
    expect(led.rows[0]).toMatchObject({ id: r.body.run.ledger_id, delta: 105, reason: 'run_credit', source_ledger_id: null, twelve: true });

    const runs = await db.query(
      `SELECT id, user_id, distance_km::text AS dkm, duration_seconds, started_at, ledger_id, idempotency_key, points_awarded
         FROM runs WHERE user_id = $1`,
      [u.id],
    );
    expect(runs.rows).toHaveLength(1);
    expect(runs.rows[0]).toMatchObject({
      id: r.body.run.id,
      user_id: u.id,
      dkm: '5.250',
      duration_seconds: 1800,
      ledger_id: r.body.run.ledger_id,
      idempotency_key: key,
      points_awarded: 105,
    });
    expect(runs.rows[0].started_at.getTime()).toBe(Date.parse(started));
    expect(await sumDelta(u.id)).toBe(355);
    expect(elapsed).toBeLessThan(500); // BRD §6 target (indicative, single request)
  });

  it('AC-6.2: rounding table (floor of 20 PTS/km, 1 PTS per full 50 m), ledger delta and SQL FLOOR agree', async () => {
    const u = await runner();
    const table: Array<[number, number]> = [
      [5.0, 100],
      [5.049, 100],
      [5.05, 101],
      [42.195, 843],
      [0.1, 2],
      [250, 5000],
      [5.1, 102], // edge case: 5.1 * 1000 = 5099.999... accepted as 3 decimals
    ];
    let expected = 250;
    for (let i = 0; i < table.length; i++) {
      const [km, pts] = table[i];
      const r = await postRun(u, body({ distance_km: km, duration_seconds: 36000, started_at: startAt(DAY + 10 * HOUR + i * MIN) }));
      expect(r.status, `${km}: ${JSON.stringify(r.body)}`).toBe(201);
      expect(r.body.run.points_awarded, `${km}`).toBe(pts);
      expect(r.body.run.distance_km).toBe(km);
      expected += pts;
      expect(r.body.balance).toBe(expected);
      const row = await db.query(
        `SELECT r.points_awarded, pl.delta, (r.points_awarded = FLOOR(r.distance_km * 20)) AS floor_ok
           FROM runs r JOIN point_ledger pl ON pl.id = r.ledger_id WHERE r.id = $1`,
        [r.body.run.id],
      );
      expect(row.rows[0]).toEqual({ points_awarded: pts, delta: pts, floor_ok: true });
    }
    expect(await sumDelta(u.id)).toBe(expected);
  });

  it('AC-6.3: mixed scenario (3 runs, 1 redemption, 1 rejected run) -> last balance, /auth/me, /profile and SUM(delta) all 694', async () => {
    const u = await runner();
    const item = await createItem({ cost: 600, stock: 5 });
    const r1 = await postRun(u, body({ distance_km: 5.0, duration_seconds: 1800, started_at: startAt(5 * HOUR) }));
    const r2 = await postRun(u, body({ distance_km: 5.05, duration_seconds: 1800, started_at: startAt(4 * HOUR) }));
    expect([r1.status, r2.status]).toEqual([201, 201]);
    const rej = await postRun(u, body({ distance_km: 10, duration_seconds: 1439, started_at: startAt(3 * HOUR) }));
    expect(rej.status).toBe(422);
    expect(rej.body.code).toBe('SPEED_LIMIT_EXCEEDED');
    const r3 = await postRun(u, body({ distance_km: 42.195, duration_seconds: 14400, started_at: startAt(30 * HOUR) }));
    expect(r3.status, JSON.stringify(r3.body)).toBe(201);
    expect([r1, r2, r3].map((r) => r.body.run.points_awarded)).toEqual([100, 101, 843]);
    expect(r3.body.balance).toBe(1294);
    const red = await redeem(u, item); // last balance-bearing response
    expect(red.status, JSON.stringify(red.body)).toBe(201);
    // a second rejected run after the redemption: still nothing persisted
    const rej2 = await postRun(u, body({ distance_km: 0.1, duration_seconds: 14, started_at: startAt(6 * HOUR) }));
    expect(rej2.status).toBe(422);

    expect(red.body.balance).toBe(694);
    const me = await api().get('/api/auth/me').set('Cookie', u.cookie);
    expect(me.body.balance).toBe(694);
    const prof = await api().get('/api/profile').set('Cookie', u.cookie);
    expect(prof.body.balance).toBe(694);
    expect(await sumDelta(u.id)).toBe(694);

    expect(await ledgerCount(u.id, 'run_credit')).toBe(3);
    expect(await runCount(u.id)).toBe(3);
    const credits = prof.body.ledger.items.filter((x: { reason: string }) => x.reason === 'run_credit');
    expect(credits.map((x: { delta: number }) => x.delta)).toEqual([843, 101, 100]); // newest first
    expect(credits.every((x: { label: string }) => x.label === 'Run credit')).toBe(true);
    const ids = prof.body.ledger.items.map((x: { id: number }) => x.id);
    expect(ids).toEqual([...ids].sort((a: number, b: number) => b - a));
  });
});

/* ------------------------------------------------------------------ anti-cheat boundary */

describe('Suite 8: runs - anti-cheat speed gate', () => {
  it('AC-6.4: exactly 25 km/h is accepted (10 km / 1440 s, 5 km / 720 s), 24 km/h accepted (0.1 km / 15 s)', async () => {
    const u = await runner();
    const cases: Array<[number, number, number]> = [
      [10, 1440, 200],
      [5, 720, 100],
      [0.1, 15, 2],
    ];
    for (let i = 0; i < cases.length; i++) {
      const [km, s, pts] = cases[i];
      const r = await postRun(u, body({ distance_km: km, duration_seconds: s, started_at: startAt(2 * HOUR + i * MIN) }));
      expect(r.status, `${km}/${s}: ${JSON.stringify(r.body)}`).toBe(201);
      expect(r.body.run.points_awarded).toBe(pts);
    }
    expect(await sumDelta(u.id)).toBe(250 + 302);
  });

  it('AC-6.5: > 25 km/h -> 422 SPEED_LIMIT_EXCEEDED with speed_kmh / max_speed_kmh; nothing persisted', async () => {
    const u = await runner();
    const before = await snapshot(u.id);
    const cases: Array<[number, number, number]> = [
      [10, 1439, 25.02],
      [0.1, 14, 25.71],
      [42.195, 3600, 42.2],
    ];
    for (const [km, s, speed] of cases) {
      const r = await postRun(u, body({ distance_km: km, duration_seconds: s }));
      expect(r.status).toBe(422);
      expect(r.body).toMatchObject({
        code: 'SPEED_LIMIT_EXCEEDED',
        error: "This run is faster than 25 km/h and can't be credited. No points were awarded.",
        speed_kmh: speed,
        max_speed_kmh: 25,
      });
      expect(await snapshot(u.id)).toEqual(before);
    }
    expect(await runCount()).toBe(0);
  });

  it('AC-6.6: a rejected run does not consume the key (same key 422 then 201)', async () => {
    const u = await runner();
    const key = randomUUID();
    const started = startAt();
    const r1 = await postRun(u, body({ distance_km: 10, duration_seconds: 1439, started_at: started, idempotency_key: key }));
    expect(r1.status).toBe(422);
    const r2 = await postRun(u, body({ distance_km: 10, duration_seconds: 1440, started_at: started, idempotency_key: key }));
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(r2.body.run.points_awarded).toBe(200);
    expect(await runCount(u.id)).toBe(1);
  });

  it('AC-6.7: DB gate runs_speed_chk rejects 10 km / 1439 s, accepts 10 km / 1440 s', async () => {
    const u = await runner();
    const l1 = await addEarning(u.id, 200);
    await expect(
      db.query(
        `INSERT INTO runs (user_id, distance_km, duration_seconds, started_at, points_awarded, ledger_id, idempotency_key)
         VALUES ($1, 10.000, 1439, now() - interval '2 hours', 200, $2, 'db-gate-1')`,
        [u.id, l1],
      ),
    ).rejects.toThrow(/runs_speed_chk/);
    await db.query(
      `INSERT INTO runs (user_id, distance_km, duration_seconds, started_at, points_awarded, ledger_id, idempotency_key)
       VALUES ($1, 10.000, 1440, now() - interval '2 hours', 200, $2, 'db-gate-2')`,
      [u.id, l1],
    );
    expect(await runCount(u.id)).toBe(1);
  });
});

/* ------------------------------------------------------------------ invalid input */

describe('Suite 8: runs - invalid input', () => {
  async function expectFieldError(u: TestUser, b: Record<string, unknown>, field: string, label: string) {
    const r = await postRun(u, b);
    expect(r.status, `${label}: ${JSON.stringify(r.body)}`).toBe(400);
    expect(r.body.code, label).toBe('VALIDATION_ERROR');
    expect(r.body.fields, label).toHaveProperty(field);
    expect(typeof r.body.error).toBe('string');
  }

  it('AC-6.8: distance_km missing / string / 0 / -1 / 0.099 / 250.001 / 4 decimals / null / NaN-like -> fields.distance_km', async () => {
    const u = await runner();
    const before = await snapshot(u.id);
    const bad: unknown[] = [undefined, '5', 0, -1, 0.099, 250.001, 5.0001, null, true, [5], {}];
    for (const v of bad) {
      const b = body({ distance_km: v });
      if (v === undefined) delete b.distance_km;
      await expectFieldError(u, b, 'distance_km', `distance_km=${JSON.stringify(v)}`);
    }
    expect(await snapshot(u.id)).toEqual(before);
  });

  it('AC-6.9: duration_seconds missing / "1800" / 0 / -5 / 1800.5 / 86401 -> fields.duration_seconds', async () => {
    const u = await runner();
    const before = await snapshot(u.id);
    const bad: unknown[] = [undefined, '1800', 0, -5, 1800.5, 86401, null];
    for (const v of bad) {
      const b = body({ duration_seconds: v });
      if (v === undefined) delete b.duration_seconds;
      await expectFieldError(u, b, 'duration_seconds', `duration_seconds=${JSON.stringify(v)}`);
    }
    expect(await snapshot(u.id)).toEqual(before);
  });

  it('AC-6.10: started_at missing / naive / impossible / text / > 30 days ago / ends > 5 min in the future -> fields.started_at; multi-field', async () => {
    const u = await runner();
    const before = await snapshot(u.id);
    const bad: unknown[] = [
      undefined,
      '2026-12-05T07:30:00', // no offset
      '2026-02-30T07:30:00Z', // impossible date
      'yesterday',
      startAt(31 * DAY), // > 30 days ago
      12345,
    ];
    for (const v of bad) {
      const b = body({ started_at: v });
      if (v === undefined) delete b.started_at;
      await expectFieldError(u, b, 'started_at', `started_at=${JSON.stringify(v)}`);
    }
    // end = start + duration more than 5 minutes in the future: start 10 min ago, 20 min run -> ends +10 min
    const fut = await postRun(u, body({ started_at: startAt(10 * MIN), duration_seconds: 1200 }));
    expect(fut.status).toBe(400);
    expect(fut.body.fields.started_at).toBe("Run can't end in the future.");
    const old = await postRun(u, body({ started_at: startAt(31 * DAY) }));
    expect(old.body.fields.started_at).toBe('Run must have started within the last 30 days.');

    // several bad fields -> all in one fields object
    const multi = await postRun(u, { distance_km: '5', duration_seconds: 0, started_at: 'yesterday', idempotency_key: randomUUID() });
    expect(multi.status).toBe(400);
    expect(multi.body.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(multi.body.fields).sort()).toEqual(['distance_km', 'duration_seconds', 'started_at']);
    expect(await snapshot(u.id)).toEqual(before);
  });

  it('AC-6.10 edge: the 30-day window and the +5 min skew tolerance, measured against the DB clock', async () => {
    const u = await runner();
    const nowRow = await db.query<{ now: Date }>('SELECT now() AS now');
    const dbNow = nowRow.rows[0].now.getTime();
    const iso = (ms: number) => new Date(ms).toISOString();
    // 30 days ago + 60 s -> inside the window
    const inside = await postRun(u, body({ started_at: iso(dbNow - 30 * DAY + 60_000), duration_seconds: 1800 }));
    expect(inside.status, JSON.stringify(inside.body)).toBe(201);
    // 30 days ago - 60 s -> outside
    const outside = await postRun(u, body({ started_at: iso(dbNow - 30 * DAY - 60_000), duration_seconds: 1800 }));
    expect(outside.status).toBe(400);
    expect(outside.body.fields.started_at).toBe('Run must have started within the last 30 days.');
    // ends at now + 4 min -> accepted (tolerance); ends at now + 6 min -> rejected
    const skewOk = await postRun(u, body({ started_at: iso(dbNow - 26 * MIN), duration_seconds: 1800 }));
    expect(skewOk.status, JSON.stringify(skewOk.body)).toBe(201);
    const skewBad = await postRun(u, body({ started_at: iso(dbNow - 24 * MIN), duration_seconds: 1800 }));
    expect(skewBad.status).toBe(400);
    expect(skewBad.body.fields.started_at).toBe("Run can't end in the future.");
    expect(await runCount(u.id)).toBe(2);
  });

  it('AC-6.11: key required / invalid / header != body; header-only key works; injected user_id and points_awarded ignored', async () => {
    const u = await runner();
    const other = await runner();
    const b = body();
    delete b.idempotency_key;
    const none = await postRun(u, b);
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    for (const k of ['bad key!', '', 'x'.repeat(129), 'ключ']) {
      const r = await postRun(u, body({ idempotency_key: k }));
      expect(r.status, k).toBe(400);
      expect(r.body.code, k).toMatch(/^IDEMPOTENCY_KEY_(INVALID|REQUIRED)$/);
    }
    const bad = await postRun(u, body({ idempotency_key: 'bad key!' }));
    expect(bad.body.code).toBe('IDEMPOTENCY_KEY_INVALID');
    const diff = await postRun(u, body({ idempotency_key: 'body-key-1' }), 'header-key-1');
    expect(diff.status).toBe(400);
    expect(diff.body.code).toBe('IDEMPOTENCY_KEY_INVALID');
    expect(await runCount()).toBe(0);

    const headerOnly = await postRun(u, b, 'header-only-key');
    expect(headerOnly.status, JSON.stringify(headerOnly.body)).toBe(201);
    const k = await db.query('SELECT idempotency_key FROM runs WHERE id = $1', [headerOnly.body.run.id]);
    expect(k.rows[0].idempotency_key).toBe('header-only-key');

    const inj = await postRun(
      u,
      body({ started_at: startAt(3 * HOUR), user_id: other.id, points_awarded: 99999, points: 99999, ledger_id: 1 }),
    );
    expect(inj.status).toBe(201);
    expect(inj.body.run.points_awarded).toBe(105);
    const owner = await db.query('SELECT user_id FROM runs WHERE id = $1', [inj.body.run.id]);
    expect(owner.rows[0].user_id).toBe(u.id);
    expect(await runCount(other.id)).toBe(0);
    expect(await sumDelta(other.id)).toBe(250);
    expect(await sumDelta(u.id)).toBe(250 + 105 + 105);
  });

  it('AC-6.12: not onboarded -> 409 ONBOARDING_INCOMPLETE, no rows written', async () => {
    const u = await registerUser();
    const r = await postRun(u, body());
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('ONBOARDING_INCOMPLETE');
    expect(await runCount()).toBe(0);
    expect(await ledgerCount(u.id)).toBe(0);
  });
});

/* ------------------------------------------------------------------ unauthenticated */

describe('Suite 8: runs - unauthenticated', () => {
  it('AC-6.13: no cookie, unknown cookie, expired session -> 401 UNAUTHENTICATED JSON; nothing written', async () => {
    const u = await runner();
    const before = await snapshot(u.id);
    const noCookie = await api().post('/api/runs').send(body());
    const unknown = await api().post('/api/runs').set('Cookie', 'rr_session=' + 'A'.repeat(43)).send(body());
    await db.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [u.id]);
    const expired = await postRun(u, body());
    for (const r of [noCookie, unknown, expired]) {
      expect(r.status).toBe(401);
      expect(r.headers['content-type']).toMatch(/application\/json/);
      expect(r.body.code).toBe('UNAUTHENTICATED');
      expect(typeof r.body.error).toBe('string');
    }
    expect(await snapshot(u.id)).toEqual(before);
    expect(await runCount()).toBe(0);
  });
});

/* ------------------------------------------------------------------ idempotency */

describe('Suite 8: runs - idempotent resubmit', () => {
  it('AC-6.14: same key and payload 4x -> 201 then 3x 200 replays, identical run, 1 run, 1 credit, balance = SUM', async () => {
    const u = await runner();
    const b = body();
    const rs: Res[] = [];
    for (let i = 0; i < 4; i++) rs.push(await postRun(u, b));
    expect(rs.map((r) => r.status)).toEqual([201, 200, 200, 200]);
    for (const r of rs.slice(1)) {
      expect(r.body.replayed).toBe(true);
      expect(r.headers['idempotent-replayed']).toBe('true');
      expect(r.body.run).toEqual(rs[0].body.run);
    }
    const sum = await sumDelta(u.id);
    expect(sum).toBe(355);
    for (const r of rs) expect(r.body.balance).toBe(sum);
    expect(await runCount(u.id)).toBe(1);
    expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
  });

  it('AC-6.15: same key with started_at re-expressed in another offset (same instant) -> 200 replay; header-key replay too', async () => {
    const u = await runner();
    const key = randomUUID();
    const started = startAt();
    const first = await postRun(u, body({ started_at: withOffset(started, 60), idempotency_key: key }));
    expect(first.status).toBe(201);
    for (const off of [0, -300, 330, 90]) {
      const s = off === 0 ? started.replace('.000Z', 'Z') : withOffset(started, off);
      const r = await postRun(u, body({ started_at: s, idempotency_key: key }));
      expect(r.status, `${s}: ${JSON.stringify(r.body)}`).toBe(200);
      expect(r.body.replayed).toBe(true);
      expect(r.body.run.id).toBe(first.body.run.id);
    }
    const b = body({ started_at: started });
    delete b.idempotency_key;
    const viaHeader = await postRun(u, b, key);
    expect(viaHeader.status).toBe(200);
    expect(await runCount(u.id)).toBe(1);
  });

  it('AC-6.16: same key, different distance / duration / instant -> 422 IDEMPOTENCY_KEY_MISMATCH, nothing changes', async () => {
    const u = await runner();
    const b = body();
    expect((await postRun(u, b)).status).toBe(201);
    const before = await snapshot(u.id);
    const variants = [
      { distance_km: 5.251 },
      { duration_seconds: 1801 },
      { started_at: new Date(Date.parse(b.started_at as string) + 1000).toISOString() },
    ];
    for (const v of variants) {
      const r = await postRun(u, { ...b, ...v });
      expect(r.status, JSON.stringify(v)).toBe(422);
      expect(r.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    }
    expect(await snapshot(u.id)).toEqual(before);
  });

  it(`AC-6.17: 10 parallel same-key requests -> one 201, nine 200 replays, one run, one credit (x${ITERATIONS}, fresh schema)`, async () => {
    for (let it = 0; it < ITERATIONS; it++) {
      if (it > 0) await resetDb();
      const u = await runner();
      const b = body();
      const rs: Res[] = await Promise.all(Array.from({ length: 10 }, () => postRun(u, b)));
      expect(rs.filter((r) => r.status === 201), summary(rs)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 200 && r.body.replayed === true), summary(rs)).toHaveLength(9);
      expect(new Set(rs.map((r) => r.body.run.id)).size).toBe(1);
      expect(await runCount(u.id)).toBe(1);
      expect(await ledgerCount(u.id, 'run_credit')).toBe(1);
      expect(await sumDelta(u.id)).toBe(355);
    }
  });

  it('AC-6.17 barrier: 10 same-key requests queued on the users row lock at once -> exactly one credit', async () => {
    const u = await runner();
    const b = body();
    const holder = await db.connect();
    let rs: Res[];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [u.id]);
      const pending = Promise.all(Array.from({ length: 10 }, () => postRun(u, b)));
      let waiting = 0;
      for (let t = 0; t < 200 && waiting < 10; t++) {
        await new Promise((r) => setTimeout(r, 50));
        const w = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FROM users WHERE id = $1 FOR UPDATE%'`,
        );
        waiting = w.rows[0].n;
      }
      expect(waiting).toBe(10); // all 10 blocked simultaneously (app pool max 10)
      await holder.query('COMMIT');
      rs = await pending;
    } finally {
      holder.release();
    }
    expect(rs.filter((r) => r.status === 201), summary(rs)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 200 && r.body.replayed === true)).toHaveLength(9);
    expect(await runCount(u.id)).toBe(1);
    expect(await sumDelta(u.id)).toBe(355);
  });

  it('AC-6.18: the same key used by two users -> 201 and 201, independent rows', async () => {
    const a = await runner();
    const c = await runner();
    const b = body({ idempotency_key: 'shared-key-1' });
    const [ra, rc] = await Promise.all([postRun(a, b), postRun(c, b)]);
    expect([ra.status, rc.status]).toEqual([201, 201]);
    expect(ra.body.run.id).not.toBe(rc.body.run.id);
    expect(await runCount(a.id)).toBe(1);
    expect(await runCount(c.id)).toBe(1);
    expect(await sumDelta(a.id)).toBe(355);
    expect(await sumDelta(c.id)).toBe(355);
  });

  it(`AC-6.19: same started_at, different keys -> 201 then 409 RUN_ALREADY_LOGGED; 5 parallel -> one 201, four 409 (x${ITERATIONS})`, async () => {
    const u = await runner();
    const started = startAt();
    const r1 = await postRun(u, body({ started_at: started }));
    const r2 = await postRun(u, body({ started_at: withOffset(started, 120), distance_km: 3 }));
    expect([r1.status, r2.status]).toEqual([201, 409]);
    expect(r2.body.code).toBe('RUN_ALREADY_LOGGED');
    expect(await runCount(u.id)).toBe(1);
    expect(await ledgerCount(u.id, 'run_credit')).toBe(1);

    for (let it = 0; it < ITERATIONS; it++) {
      await resetDb();
      const v = await runner();
      const s = startAt();
      const rs: Res[] = await Promise.all(Array.from({ length: 5 }, () => postRun(v, body({ started_at: s }))));
      expect(rs.filter((r) => r.status === 201), summary(rs)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409 && r.body.code === 'RUN_ALREADY_LOGGED'), summary(rs)).toHaveLength(4);
      expect(await runCount(v.id)).toBe(1);
      expect(await ledgerCount(v.id, 'run_credit')).toBe(1);
      expect(await sumDelta(v.id)).toBe(355);
    }
  });
});

/* ------------------------------------------------------------------ atomicity and immutability */

describe('Suite 8: runs - atomicity and immutability', () => {
  it('AC-6.20: fault after the ledger INSERT -> 500 ROLLED_BACK, nothing persisted; the same key then succeeds', async () => {
    const u = await runner();
    const before = await snapshot(u.id);
    const allLedger = await count('SELECT 1 FROM point_ledger');
    runHooks.afterLedgerInsert = async () => {
      throw new Error('QA injected fault after run_credit insert');
    };
    const b = body();
    const r = await postRun(u, b);
    expect(r.status).toBe(500);
    expect(r.body.code).toBe('ROLLED_BACK');
    expect(r.body).not.toHaveProperty('stack');
    expect(await snapshot(u.id)).toEqual(before);
    expect(await count('SELECT 1 FROM point_ledger')).toBe(allLedger);
    expect(await runCount()).toBe(0);
    delete runHooks.afterLedgerInsert;
    const ok = await postRun(u, b);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.balance).toBe(355);
  });

  it(`AC-6.21: 5 parallel different runs of one user -> five 201, SUM = 250 + sum of points, ledger links distinct (x${ITERATIONS})`, async () => {
    for (let it = 0; it < ITERATIONS; it++) {
      if (it > 0) await resetDb();
      const u = await runner();
      const kms = [1, 2.5, 5.049, 10, 21.1];
      const rs: Res[] = await Promise.all(
        kms.map((km, i) => postRun(u, body({ distance_km: km, duration_seconds: 7200, started_at: startAt(3 * HOUR + i * MIN) }))),
      );
      expect(rs.map((r) => r.status), summary(rs)).toEqual([201, 201, 201, 201, 201]);
      const pts = rs.map((r) => r.body.run.points_awarded);
      expect(pts).toEqual([20, 50, 100, 200, 422]);
      const total = 250 + pts.reduce((a, b) => a + b, 0);
      expect(await sumDelta(u.id)).toBe(total);
      expect(Math.max(...rs.map((r) => r.body.balance))).toBe(total);
      const links = await db.query(
        `SELECT r.ledger_id, r.points_awarded, pl.delta, pl.reason, pl.user_id
           FROM runs r JOIN point_ledger pl ON pl.id = r.ledger_id WHERE r.user_id = $1`,
        [u.id],
      );
      expect(links.rows).toHaveLength(5);
      expect(new Set(links.rows.map((x) => x.ledger_id)).size).toBe(5);
      for (const x of links.rows) expect(x).toMatchObject({ reason: 'run_credit', delta: x.points_awarded, user_id: u.id });
    }
  });

  it('AC-6.22: expiry is applied inside the run transaction (+100 expired -> -100 adjustment, balance 350)', async () => {
    const u = await runner();
    const exp = await addEarning(u.id, 100, {
      createdAt: new Date(Date.now() - 13 * 30 * DAY).toISOString(),
      expiresAt: new Date(Date.now() - DAY).toISOString(),
    });
    // no read in between: the run request is the first to settle expiry
    expect(await ledgerCount(u.id, 'expiry_adjustment')).toBe(0);
    const r = await postRun(u, body({ distance_km: 5.0 }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.balance).toBe(350);
    expect(await sumDelta(u.id)).toBe(350);
    const adj = await db.query(
      `SELECT delta, source_ledger_id, created_at FROM point_ledger WHERE user_id = $1 AND reason = 'expiry_adjustment'`,
      [u.id],
    );
    expect(adj.rows).toHaveLength(1);
    expect(adj.rows[0]).toMatchObject({ delta: -100, source_ledger_id: exp });
    // now() is constant per transaction: equal created_at proves the adjustment, credit and run share one txn
    const credit = await db.query(`SELECT created_at FROM point_ledger WHERE id = $1`, [r.body.run.ledger_id]);
    const run = await db.query(`SELECT created_at FROM runs WHERE id = $1`, [r.body.run.id]);
    expect(adj.rows[0].created_at.getTime()).toBe(credit.rows[0].created_at.getTime());
    expect(run.rows[0].created_at.getTime()).toBe(credit.rows[0].created_at.getTime());
    // a later read adds nothing
    const me = await api().get('/api/auth/me').set('Cookie', u.cookie);
    expect(me.body.balance).toBe(350);
    expect(await ledgerCount(u.id, 'expiry_adjustment')).toBe(1);
  });

  it('AC-6.23: UPDATE / DELETE / TRUNCATE on runs raise RUN_IMMUTABLE; rows unchanged', async () => {
    const u = await runner();
    const r = await postRun(u, body());
    expect(r.status).toBe(201);
    const snap = async () => (await db.query('SELECT * FROM runs ORDER BY id')).rows;
    const before = await snap();
    await expect(db.query('UPDATE runs SET distance_km = 1')).rejects.toThrow(/RUN_IMMUTABLE/);
    await expect(db.query('DELETE FROM runs')).rejects.toThrow(/RUN_IMMUTABLE/);
    await expect(db.query('TRUNCATE runs')).rejects.toThrow(/RUN_IMMUTABLE/);
    expect(await snap()).toEqual(before);
    // runs.user_id and runs.ledger_id are ON DELETE RESTRICT
    await expect(db.query('DELETE FROM users WHERE id = $1', [u.id])).rejects.toThrow();
    expect(await snap()).toEqual(before);
  });

  it('AC-6.23 static gates: no UPDATE/DELETE/TRUNCATE of runs or point_ledger anywhere in src/', () => {
    const files = srcFiles('src').filter((f) => /\.(ts|tsx|js|sql)$/.test(f));
    const runsRe = /update\s+runs|delete\s+from\s+runs|truncate\s+runs/i;
    const ledgerRe = /update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger/i;
    expect(files.filter((f) => runsRe.test(readFileSync(f, 'utf8')))).toEqual([]);
    expect(files.filter((f) => ledgerRe.test(readFileSync(f, 'utf8')))).toEqual([]);
  });

  it('AC-6.24: ensureSchema() twice succeeds; every E6 object exists with its exact name', async () => {
    await ensureSchema();
    await ensureSchema();
    const cons = await db.query<{ conname: string; contype: string }>(
      `SELECT conname, contype FROM pg_constraint WHERE conrelid = 'public.runs'::regclass`,
    );
    const names = cons.rows.map((c) => c.conname);
    for (const n of ['runs_distance_chk', 'runs_duration_chk', 'runs_points_chk', 'runs_speed_chk', 'runs_idem_fmt']) {
      expect(cons.rows.find((c) => c.conname === n)?.contype, n).toBe('c');
    }
    expect(cons.rows.find((c) => c.conname === 'runs_ledger_id_key')?.contype).toBe('u');
    expect(names).toContain('runs_pkey');
    const idx = await db.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'runs'`,
    );
    const idxMap = Object.fromEntries(idx.rows.map((r) => [r.indexname, r.indexdef]));
    expect(idxMap.idx_runs_user_idempotency).toMatch(/UNIQUE INDEX .* \(user_id, idempotency_key\)/);
    expect(idxMap.idx_runs_user_started_at).toMatch(/UNIQUE INDEX .* \(user_id, started_at\)/);
    const fn = await db.query(`SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                                WHERE n.nspname = 'public' AND p.proname = 'runs_immutable'`);
    expect(fn.rowCount).toBe(1);
    const trg = await db.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.runs'::regclass AND NOT tgisinternal ORDER BY tgname`,
    );
    expect(trg.rows.map((t) => t.tgname)).toEqual(['runs_no_truncate', 'runs_no_update_delete']);
    // FK actions: both ON DELETE RESTRICT ('r')
    const fks = await db.query<{ conname: string; confdeltype: string; ref: string }>(
      `SELECT conname, confdeltype, confrelid::regclass::text AS ref FROM pg_constraint
        WHERE conrelid = 'public.runs'::regclass AND contype = 'f' ORDER BY ref`,
    );
    expect(fks.rows.map((f) => [f.ref, f.confdeltype])).toEqual([
      ['point_ledger', 'r'],
      ['users', 'r'],
    ]);
    // the schema still works after re-application
    const u = await runner();
    expect((await postRun(u, body())).status).toBe(201);
  });

  it('Performance: POST /api/runs responds in < 500 ms (10 sequential requests, max and median)', async () => {
    const u = await runner();
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const r = await postRun(u, body({ started_at: startAt(3 * HOUR + i * MIN) }));
      times.push(performance.now() - t0);
      expect(r.status).toBe(201);
    }
    times.sort((a, b) => a - b);
    console.log(`[perf] POST /api/runs ms: median ${times[5].toFixed(1)}, max ${times[9].toFixed(1)}`);
    expect(times[9]).toBeLessThan(500);
  });
});
