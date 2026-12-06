/**
 * Suite 10 (Sprint 3, Epic E8): nightly points ETL into the "dw" star schema. AC-8.1 - AC-8.14.
 *
 * runEtl({ pool }) is called in-process against the real PostgreSQL 16 test DB; the CLI (scripts/etl.ts)
 * is spawned for the exit-code checks. resetDb() drops both "public" and "dw" before every test.
 * Every in-process run is wrapped by etl(), which asserts the ledger checksum before == after (AC-8.9).
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureDwSchema, ETL_LOCK_KEY, etlHooks, runEtl, type EtlResult } from '../../src/server/etl.js';
import {
  addEarning,
  api,
  count,
  createItem,
  db,
  ITERATIONS,
  onboard,
  redeem,
  registerUser,
  resetDb,
  startServer,
  stopServer,
  type TestUser,
} from './helpers.js';

const URL_ = process.env.DATABASE_URL!;
const ROOT = process.cwd();

// Session time zone deliberately NOT UTC: date_key must still be the UTC date (AC-8.13).
let etlPool: pg.Pool;

beforeAll(async () => {
  await startServer();
  etlPool = new pg.Pool({ connectionString: URL_, max: 3, options: '-c timezone=America/Sao_Paulo' });
});
afterAll(async () => {
  await etlPool.end();
  await stopServer();
});
beforeEach(resetDb);
afterEach(() => {
  delete etlHooks.afterFactsInsert;
});

/* ------------------------------------------------------------------ helpers */

async function ledgerChecksum() {
  const r = await db.query(
    `SELECT count(*)::int AS n, COALESCE(SUM(delta),0)::int AS s,
            md5(COALESCE(string_agg(id||':'||user_id||':'||delta||':'||reason||':'||created_at, ',' ORDER BY id), '')) AS h
       FROM point_ledger`,
  );
  const trg = await db.query(
    `SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.point_ledger'::regclass AND NOT tgisinternal ORDER BY tgname`,
  );
  return { ...r.rows[0], triggers: trg.rows.map((t) => t.tgname) };
}

/** runEtl with the AC-8.9 ledger-untouched assertion around it. */
async function etl(opts: { pool?: pg.Pool; gapSweepIds?: number } = {}): Promise<EtlResult> {
  const before = await ledgerChecksum();
  const res = await runEtl({ pool: etlPool, gapSweepIds: 10_000, ...opts });
  const after = await ledgerChecksum();
  expect(after).toEqual(before);
  expect(after.triggers).toEqual(expect.arrayContaining(['point_ledger_no_truncate', 'point_ledger_no_update_delete']));
  return res;
}

function ok(r: EtlResult) {
  if (r.status !== 'succeeded') throw new Error(`expected succeeded, got ${JSON.stringify(r)}`);
  return r;
}

async function n(sql: string, params: unknown[] = []): Promise<number> {
  const r = await db.query(sql, params);
  return Number(Object.values(r.rows[0])[0]);
}

async function starState() {
  return {
    facts: await n('SELECT count(*) FROM dw.fact_points'),
    sum: await n('SELECT COALESCE(SUM(points),0) FROM dw.fact_points'),
    users: await n('SELECT count(*) FROM dw.dim_user'),
    dates: await n('SELECT count(*) FROM dw.dim_date'),
    succeeded: await n(`SELECT count(*) FROM dw.etl_runs WHERE status = 'succeeded'`),
  };
}

/** AC-8.3: per-user SUM(points) = SUM(delta) for every user (FULL JOIN), plus global count/sum. */
async function expectReconciled() {
  const mism = await db.query(
    `SELECT u.id, COALESCE(l.s,0) AS ledger, COALESCE(f.s,0) AS facts
       FROM users u
       LEFT JOIN (SELECT user_id, SUM(delta) s FROM point_ledger GROUP BY 1) l ON l.user_id = u.id
       FULL JOIN (SELECT user_id, SUM(points) s FROM dw.fact_points GROUP BY 1) f ON f.user_id = u.id
      WHERE COALESCE(l.s,0) IS DISTINCT FROM COALESCE(f.s,0)`,
  );
  expect(mism.rows).toEqual([]);
  expect(await n('SELECT count(*) FROM dw.fact_points')).toBe(await n('SELECT count(*) FROM point_ledger'));
  expect(await n('SELECT COALESCE(SUM(points),0) FROM dw.fact_points')).toBe(await n('SELECT COALESCE(SUM(delta),0) FROM point_ledger'));
  expect(await n('SELECT count(*) - count(DISTINCT ledger_id) FROM dw.fact_points')).toBe(0);
}

const HOUR = 3_600_000;
function startedAt(msAgo: number): string {
  const d = new Date(Date.now() - msAgo);
  d.setUTCMilliseconds(0);
  return d.toISOString();
}

async function logRun(u: TestUser, hoursAgo: number) {
  const r = await api()
    .post('/api/runs')
    .set('Cookie', u.cookie)
    .send({ distance_km: 5, duration_seconds: 1800, started_at: startedAt(hoursAgo * HOUR), idempotency_key: randomUUID() });
  if (r.status !== 201) throw new Error(`run failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

async function runner(): Promise<TestUser> {
  const u = await registerUser();
  const ob = await onboard(u);
  if (ob.status !== 200) throw new Error(`onboarding failed ${ob.status}`);
  return u;
}

/** Fixture F1 (handoff AC-E8 header). */
async function f1() {
  const A = await runner();
  const B = await runner();
  const C = await runner();
  const D = await registerUser(); // not onboarded, no ledger rows
  await logRun(A, 3);
  await logRun(A, 6);
  const item = await createItem({ cost: 100, stock: 10 });
  const red = await redeem(A, item);
  if (red.status !== 201) throw new Error(`redeem failed ${red.status}`);
  await logRun(B, 3);
  // Back-dated, already-expired earning for B; GET /profile writes the expiry_adjustment lazily.
  await addEarning(B.id, 40, { createdAt: new Date(Date.now() - 400 * 24 * HOUR).toISOString(), expiresAt: new Date(Date.now() - 2 * 24 * HOUR).toISOString() });
  const p = await api().get('/api/profile').set('Cookie', B.cookie);
  expect(p.status).toBe(200);
  expect(await count(`SELECT 1 FROM point_ledger WHERE user_id = $1 AND reason = 'expiry_adjustment'`, [B.id])).toBe(1);
  return { A, B, C, D, item };
}

/* ------------------------------------------------------------------ tests */

describe('Suite 10: points ETL (E8)', () => {
  it('AC-8.1: first load on F1 - one fact per ledger row with identical attributes, 4 dim_user rows, dims cover all keys, one succeeded run', async () => {
    await f1();
    const ledgerN = await n('SELECT count(*) FROM point_ledger');
    const maxId = await n('SELECT MAX(id) FROM point_ledger');
    const r = ok(await etl());
    expect(r).toMatchObject({ watermark_from: 0, watermark_to: maxId, rows_read: ledgerN, facts_inserted: ledgerN, users_upserted: 4 });

    // Every ledger row has exactly one fact with equal attributes and the UTC date_key.
    const diff = await db.query(
      `SELECT pl.id FROM point_ledger pl
         LEFT JOIN dw.fact_points f ON f.ledger_id = pl.id
        WHERE f.ledger_id IS NULL OR f.user_id <> pl.user_id OR f.points <> pl.delta OR f.reason <> pl.reason
           OR f.source_ledger_id IS DISTINCT FROM pl.source_ledger_id OR f.expires_at IS DISTINCT FROM pl.expires_at
           OR f.ledger_created_at <> pl.created_at
           OR f.date_key <> to_char((pl.created_at AT TIME ZONE 'UTC')::date, 'YYYYMMDD')::int`,
    );
    expect(diff.rows).toEqual([]);
    expect(await n('SELECT count(*) FROM dw.fact_points')).toBe(ledgerN);
    expect(await n(`SELECT count(DISTINCT reason) FROM dw.fact_points`)).toBe(4); // all four reasons present

    // dim_user: 4 rows incl. D; no PII columns.
    expect(await n('SELECT count(*) FROM dw.dim_user')).toBe(4);
    const cols = (
      await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'dw' AND table_name = 'dim_user' ORDER BY ordinal_position`)
    ).rows.map((c) => c.column_name);
    expect(cols).toEqual(['user_id', 'signup_date_key', 'gender', 'birth_year', 'weekly_goal_km', 'is_onboarded', 'etl_updated_at']);
    const dumped = JSON.stringify((await db.query('SELECT * FROM dw.dim_user')).rows);
    const emails = (await db.query('SELECT email, display_name FROM users')).rows;
    for (const e of emails) {
      expect(dumped).not.toContain(e.email);
    }
    expect(dumped).not.toContain('1995-04-12');
    const onb = await db.query(`SELECT birth_year, is_onboarded FROM dw.dim_user ORDER BY user_id`);
    expect(onb.rows.map((x) => x.birth_year)).toEqual([1995, 1995, 1995, null]);
    expect(onb.rows.map((x) => x.is_onboarded)).toEqual([true, true, true, false]);

    // Every referenced date exists (FKs guarantee it; assert explicitly).
    expect(await n('SELECT count(*) FROM dw.fact_points f LEFT JOIN dw.dim_date d USING (date_key) WHERE d.date_key IS NULL')).toBe(0);
    expect(await n('SELECT count(*) FROM dw.dim_user u LEFT JOIN dw.dim_date d ON d.date_key = u.signup_date_key WHERE d.date_key IS NULL')).toBe(0);

    const runs = await db.query(`SELECT status, watermark_from, watermark_to, rows_read, facts_inserted, error FROM dw.etl_runs`);
    expect(runs.rows).toEqual([{ status: 'succeeded', watermark_from: 0, watermark_to: maxId, rows_read: ledgerN, facts_inserted: ledgerN, error: null }]);
    await expectReconciled();
  });

  it('AC-8.2: run 2 and run 3 with no source change -> 0 inserted / upserted, identical counts, SUM, watermark and etl_updated_at', async () => {
    await f1();
    const r1 = ok(await etl());
    const s1 = await starState();
    const upd1 = (await db.query('SELECT user_id, etl_updated_at FROM dw.dim_user ORDER BY user_id')).rows;
    for (let i = 0; i < 2; i++) {
      const r = ok(await etl());
      expect(r).toMatchObject({ facts_inserted: 0, dates_inserted: 0, users_upserted: 0, rows_read: 0, watermark_from: r1.watermark_to, watermark_to: r1.watermark_to });
      const s = await starState();
      expect({ ...s, succeeded: 0 }).toEqual({ ...s1, succeeded: 0 });
      expect((await db.query('SELECT user_id, etl_updated_at FROM dw.dim_user ORDER BY user_id')).rows).toEqual(upd1);
      await expectReconciled();
    }
    expect(await n(`SELECT count(*) FROM dw.etl_runs WHERE status = 'succeeded'`)).toBe(3);
  });

  it('AC-8.4 + AC-8.3: incremental run loads exactly the new rows; old facts untouched; reconciled per user', async () => {
    const { A, C } = await f1();
    const r1 = ok(await etl());
    const oldFacts = (await db.query('SELECT ledger_id, etl_run_id, loaded_at, points FROM dw.fact_points ORDER BY ledger_id')).rows;
    const before = await n('SELECT count(*) FROM point_ledger');
    await logRun(A, 9);
    await logRun(A, 12);
    const item = await createItem({ cost: 50, stock: 5 });
    expect((await redeem(C, item)).status).toBe(201);
    const newRows = (await n('SELECT count(*) FROM point_ledger')) - before;
    expect(newRows).toBe(3);

    const r2 = ok(await etl());
    expect(r2.facts_inserted).toBe(newRows);
    expect(r2.watermark_from).toBe(r1.watermark_to);
    expect(r2.watermark_to).toBe(await n('SELECT MAX(id) FROM point_ledger'));
    const again = (
      await db.query('SELECT ledger_id, etl_run_id, loaded_at, points FROM dw.fact_points WHERE ledger_id = ANY($1) ORDER BY ledger_id', [
        oldFacts.map((f) => f.ledger_id),
      ])
    ).rows;
    expect(again).toEqual(oldFacts);
    expect(await n('SELECT count(DISTINCT etl_run_id) FROM dw.fact_points WHERE ledger_id > $1', [r1.watermark_to])).toBe(1);
    await expectReconciled();
  });

  it('AC-8.5: gap sweep - a late-committing ledger row below the watermark is picked up by the next run, no duplicates', async () => {
    const { A, B } = await f1();
    ok(await etl());
    const x = await db.connect();
    try {
      await x.query('BEGIN');
      const late = (
        await x.query(`INSERT INTO point_ledger (user_id, delta, reason, expires_at) VALUES ($1, 77, 'run_credit', now() + interval '1 year') RETURNING id`, [A.id])
      ).rows[0].id as number;
      const next = await addEarning(B.id, 33);
      expect(next).toBe(late + 1);

      const r1 = ok(await etl());
      expect(r1.watermark_to).toBe(next);
      expect(await n('SELECT count(*) FROM dw.fact_points WHERE ledger_id = $1', [late])).toBe(0);
      expect(await n('SELECT count(*) FROM dw.fact_points WHERE ledger_id = $1', [next])).toBe(1);

      await x.query('COMMIT');
      const r2 = ok(await etl());
      expect(r2.facts_inserted).toBe(1);
      expect(r2.watermark_to).toBe(next);
      expect(await n('SELECT count(*) FROM dw.fact_points WHERE ledger_id = $1', [late])).toBe(1);
      await expectReconciled();
      const r3 = ok(await etl());
      expect(r3.facts_inserted).toBe(0);
    } finally {
      x.release();
    }
  });

  it('AC-8.5 (negative): with gapSweepIds = 0 the late row is NOT loaded; the in-run reconciliation refuses to commit', async () => {
    const { A, B } = await f1();
    ok(await etl({ gapSweepIds: 0 }));
    const x = await db.connect();
    try {
      await x.query('BEGIN');
      const late = (
        await x.query(`INSERT INTO point_ledger (user_id, delta, reason, expires_at) VALUES ($1, 77, 'run_credit', now() + interval '1 year') RETURNING id`, [A.id])
      ).rows[0].id as number;
      const next = await addEarning(B.id, 33);
      ok(await etl({ gapSweepIds: 0 }));
      await x.query('COMMIT');

      const wmBefore = await n(`SELECT MAX(watermark_to) FROM dw.etl_runs WHERE status = 'succeeded'`);
      expect(wmBefore).toBe(next);
      const r2 = await etl({ gapSweepIds: 0 });
      // The row is missed: either a silent no-op success (bad) or a failed run caught by R8.9 (the guard).
      expect(await n('SELECT count(*) FROM dw.fact_points WHERE ledger_id = $1', [late])).toBe(0);
      expect(r2.status).toBe('failed');
      expect((r2 as { error: string }).error).toMatch(/RECONCILIATION_FAILED/);
      expect(await n(`SELECT MAX(watermark_to) FROM dw.etl_runs WHERE status = 'succeeded'`)).toBe(wmBefore);

      // Recovery: a run with the sweep loads it.
      const r3 = ok(await etl({ gapSweepIds: 10_000 }));
      expect(r3.facts_inserted).toBe(1);
      await expectReconciled();
    } finally {
      x.release();
    }
  });

  it('AC-8.6: SCD1 - changing A.weekly_goal_km updates only A (users_upserted = 1, etl_updated_at advances for A only)', async () => {
    const { A } = await f1();
    ok(await etl());
    const s1 = await starState();
    const before = (await db.query('SELECT user_id, weekly_goal_km, etl_updated_at FROM dw.dim_user ORDER BY user_id')).rows;
    const p = await api().patch('/api/profile').set('Cookie', A.cookie).send({ weekly_goal_km: 42.5 });
    expect(p.status).toBe(200);
    const r = ok(await etl());
    expect(r.users_upserted).toBe(1);
    expect(r.facts_inserted).toBe(0);
    const after = (await db.query('SELECT user_id, weekly_goal_km, etl_updated_at FROM dw.dim_user ORDER BY user_id')).rows;
    for (let i = 0; i < after.length; i++) {
      if (after[i].user_id === A.id) {
        expect(after[i].weekly_goal_km).toBe(42.5);
        expect(after[i].etl_updated_at.getTime()).toBeGreaterThan(before[i].etl_updated_at.getTime());
      } else {
        expect(after[i]).toEqual(before[i]);
      }
    }
    const s2 = await starState();
    expect({ ...s2, succeeded: 0 }).toEqual({ ...s1, succeeded: 0 });
  });

  it('AC-8.7: a failure after the fact insert rolls everything back; one failed row with watermark_to = watermark_from; rerun succeeds', async () => {
    const { A } = await f1();
    const r1 = ok(await etl());
    await logRun(A, 9);
    await registerUser(); // a new user too, so dim_user would change
    const s1 = await starState();
    etlHooks.afterFactsInsert = async () => {
      throw new Error('simulated crash after facts');
    };
    const r = await etl();
    expect(r.status).toBe('failed');
    expect((r as { error: string }).error).toMatch(/simulated crash after facts/);
    expect(await starState()).toEqual(s1);
    const failed = await db.query(`SELECT watermark_from, watermark_to, error FROM dw.etl_runs WHERE status = 'failed'`);
    expect(failed.rows).toHaveLength(1);
    expect(failed.rows[0].watermark_from).toBe(r1.watermark_to);
    expect(failed.rows[0].watermark_to).toBe(r1.watermark_to);
    expect(failed.rows[0].error).toMatch(/simulated crash after facts/);
    expect(failed.rows[0].error).not.toMatch(/\n\s+at /);

    delete etlHooks.afterFactsInsert;
    const r2 = ok(await etl());
    expect(r2.watermark_from).toBe(r1.watermark_to);
    expect(r2.facts_inserted).toBe(1);
    await expectReconciled();
  });

  it('AC-8.8: in-transaction corruption is caught by reconciliation -> failed RECONCILIATION_FAILED, nothing committed', async () => {
    await f1();
    const s0 = await starState().catch(() => null);
    expect(s0).toBeNull(); // dw does not exist yet
    etlHooks.afterFactsInsert = async (client) => {
      await client.query(`UPDATE dw.fact_points SET points = points + 1 WHERE ledger_id = (SELECT MIN(ledger_id) FROM dw.fact_points WHERE points <> -1)`);
    };
    const r = await etl();
    expect(r.status).toBe('failed');
    expect((r as { error: string }).error).toMatch(/^RECONCILIATION_FAILED/);
    expect(await starState()).toEqual({ facts: 0, sum: 0, users: 0, dates: 0, succeeded: 0 });
    expect(await n(`SELECT count(*) FROM dw.etl_runs WHERE status = 'failed' AND watermark_from = 0 AND watermark_to = 0`)).toBe(1);

    // Same on an incremental run.
    delete etlHooks.afterFactsInsert;
    ok(await etl());
    const s1 = await starState();
    await addEarning((await registerUser()).id, 10);
    etlHooks.afterFactsInsert = async (client) => {
      await client.query(`UPDATE dw.fact_points SET points = points + 1 WHERE ledger_id = (SELECT MIN(ledger_id) FROM dw.fact_points WHERE points <> -1)`);
    };
    const r2 = await etl();
    expect(r2.status).toBe('failed');
    expect(await starState()).toEqual(s1);
  });

  it(`AC-8.10: two concurrent runs (separate pools) -> {succeeded, skipped} or {succeeded, succeeded with 0}; never duplicate facts (x${ITERATIONS})`, async () => {
    const pools = [new pg.Pool({ connectionString: URL_, max: 2 }), new pg.Pool({ connectionString: URL_, max: 2 })];
    const outcomes: string[] = [];
    try {
      const { A } = await f1();
      for (let i = 0; i < ITERATIONS; i++) {
        await logRun(A, 10 + i * 2);
        await addEarning(A.id, 5 + i);
        const newRows = (await n('SELECT count(*) FROM point_ledger')) - (await n('SELECT count(*) FROM dw.fact_points').catch(() => 0));
        const before = await ledgerChecksum();
        const [a, b] = await Promise.all(pools.map((p) => runEtl({ pool: p, gapSweepIds: 10_000 })));
        expect(await ledgerChecksum()).toEqual(before);
        const st = [a.status, b.status].sort().join(',');
        outcomes.push(st);
        if (st === 'skipped,succeeded') {
          const s = [a, b].find((x) => x.status === 'succeeded') as Extract<EtlResult, { status: 'succeeded' }>;
          expect(s.facts_inserted).toBe(newRows);
        } else {
          expect(st).toBe('succeeded,succeeded');
          const inserted = [a, b].map((x) => (x as Extract<EtlResult, { status: 'succeeded' }>).facts_inserted).sort((p, q) => p - q);
          expect(inserted).toEqual([0, newRows]);
        }
        await expectReconciled();
      }
    } finally {
      await Promise.all(pools.map((p) => p.end()));
    }
    // Not asserting the mix; recorded for the report.
    console.log(`[qa] AC-8.10 concurrent outcomes: ${outcomes.join(' | ')}`);
  });

  it('AC-8.10: while another session holds advisory lock 727002, runEtl returns skipped and writes nothing (no etl_runs row)', async () => {
    await f1();
    ok(await etl());
    const s1 = await starState();
    const runsBefore = await n('SELECT count(*) FROM dw.etl_runs');
    await addEarning((await registerUser()).id, 10);
    const holder = await db.connect();
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [ETL_LOCK_KEY]);
      expect(ETL_LOCK_KEY).toBe(727002);
      const r = await etl();
      expect(r).toEqual({ status: 'skipped' });
      expect(await starState()).toEqual(s1);
      expect(await n('SELECT count(*) FROM dw.etl_runs')).toBe(runsBefore);
    } finally {
      await holder.query('SELECT pg_advisory_unlock($1)', [ETL_LOCK_KEY]);
      holder.release();
    }
    ok(await etl());
    await expectReconciled();
  });

  it('AC-8.11: empty DB -> succeeded with all counts 0 and watermark 0; ensureDwSchema twice is a no-op; DROP SCHEMA dw + rerun rebuilds', async () => {
    const r = ok(await etl());
    expect(r).toMatchObject({ watermark_from: 0, watermark_to: 0, rows_read: 0, facts_inserted: 0, users_upserted: 0, dates_inserted: 0 });
    expect(await starState()).toEqual({ facts: 0, sum: 0, users: 0, dates: 0, succeeded: 1 });

    await ensureDwSchema(db);
    await ensureDwSchema(db);
    expect(await n('SELECT count(*) FROM dw.etl_runs')).toBe(1);

    await f1();
    ok(await etl());
    const full = await starState();
    await db.query('DROP SCHEMA dw CASCADE');
    const rebuilt = ok(await etl());
    expect(rebuilt.watermark_from).toBe(0);
    const s = await starState();
    expect({ ...s, succeeded: 0 }).toEqual({ ...full, succeeded: 0 });
    await expectReconciled();
  });

  it('AC-8.12: exact dw object names exist; fact_points.ledger_id is the PK; no FK from dw into public', async () => {
    ok(await etl());
    const tables = (await db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'dw' ORDER BY 1`)).rows.map((r) => r.tablename);
    expect(tables).toEqual(['dim_date', 'dim_user', 'etl_runs', 'fact_points']);
    const names = [
      'etl_runs_job_chk', 'etl_runs_status_chk', 'etl_runs_from_chk', 'etl_runs_window_chk', 'etl_runs_error_chk',
      'dim_date_full_date_key', 'dim_date_quarter_chk', 'dim_date_month_chk', 'dim_date_iso_week_chk', 'dim_date_iso_dow_chk',
      'dim_date_key_matches_chk', 'fact_points_points_chk', 'fact_points_reason_chk',
    ];
    const cons = (
      await db.query(`SELECT conname FROM pg_constraint c JOIN pg_namespace ns ON ns.oid = c.connamespace WHERE ns.nspname = 'dw'`)
    ).rows.map((r) => r.conname);
    for (const c of names) expect(cons, c).toContain(c);
    const idx = (await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'dw'`)).rows.map((r) => r.indexname);
    for (const i of ['idx_fact_points_user_date', 'idx_fact_points_date', 'idx_etl_runs_job_status_to']) expect(idx, i).toContain(i);
    const pk = await db.query(
      `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = 'dw.fact_points'::regclass AND i.indisprimary`,
    );
    expect(pk.rows.map((r) => r.attname)).toEqual(['ledger_id']);
    expect(
      await n(
        `SELECT count(*) FROM pg_constraint c
           JOIN pg_class src ON src.oid = c.conrelid JOIN pg_namespace sn ON sn.oid = src.relnamespace
           JOIN pg_class dst ON dst.oid = c.confrelid JOIN pg_namespace dn ON dn.oid = dst.relnamespace
          WHERE c.contype = 'f' AND sn.nspname = 'dw' AND dn.nspname <> 'dw'`,
      ),
    ).toBe(0);
  });

  it('AC-8.13: UTC date boundary - 2026-12-05 23:30-02:00 -> 20261206; 2026-12-06 00:30+02:00 -> 20261205 (session TZ is not UTC)', async () => {
    const u = await registerUser();
    const late = await addEarning(u.id, 10, { createdAt: '2026-12-05 23:30:00-02:00' });
    const early = await addEarning(u.id, 11, { createdAt: '2026-12-06 00:30:00+02:00' });
    const ny = await addEarning(u.id, 12, { createdAt: '2026-12-31 23:59:59.999-00:00' });
    ok(await etl());
    const keys = await db.query(`SELECT ledger_id, date_key FROM dw.fact_points WHERE ledger_id = ANY($1) ORDER BY ledger_id`, [[late, early, ny]]);
    expect(keys.rows).toEqual([
      { ledger_id: late, date_key: 20261206 },
      { ledger_id: early, date_key: 20261205 },
      { ledger_id: ny, date_key: 20261231 },
    ]);
    const d = await db.query(`SELECT * FROM dw.dim_date WHERE date_key = 20261206`);
    expect(d.rows[0]).toMatchObject({ full_date: '2026-12-06', year: 2026, quarter: 4, month: 12, day_of_month: 6, iso_dow: 7, is_weekend: true, iso_week: 49, iso_year: 2026 });
    // dim_date is gap-free between min and max.
    const span = await db.query(`SELECT count(*)::int AS n, (MAX(full_date) - MIN(full_date) + 1)::int AS days FROM dw.dim_date`);
    expect(span.rows[0].n).toBe(span.rows[0].days);
  });

  it('AC-8.9: static gate - etl.ts and scripts/ never write to point_ledger/users or take row locks', () => {
    const files = [join(ROOT, 'src/server/etl.ts')];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(join(ROOT, 'scripts'));
    const gate = /(insert\s+into|update|delete\s+from|truncate)\s+(public\.)?(point_ledger|users)\b|for\s+(update|share)/i;
    const ledgerGate = /update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger/i;
    const hits = files.filter((f) => gate.test(readFileSync(f, 'utf8')) || ledgerGate.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  describe('AC-8.14: CLI exit codes', () => {
    const tsxCli = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const script = join(ROOT, 'scripts', 'etl.ts');
    function cli(env: Record<string, string | undefined>, cwd: string) {
      const base: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DATABASE_URL|ETL_GAP_SWEEP_IDS)$/.test(k)) base[k] = v;
      for (const [k, v] of Object.entries(env)) if (v !== undefined) base[k] = v;
      const r = spawnSync(process.execPath, [tsxCli, script], { cwd, env: base, encoding: 'utf8', timeout: 60_000 });
      const lines = r.stdout.trim().split(/\r?\n/).filter(Boolean);
      return { code: r.status, lines, stderr: r.stderr };
    }
    let tmp: string;
    beforeAll(() => {
      tmp = mkdtempSync(join(tmpdir(), 'rr-etl-qa-'));
    });
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));

    it('`npm run etl` against rr_test prints one JSON line with status succeeded and exits 0; a rerun is a no-op (exit 0)', async () => {
      await f1();
      const before = await ledgerChecksum();
      const run = () =>
        spawnSync('npm run --silent etl', { cwd: ROOT, env: { ...process.env, DATABASE_URL: URL_ }, encoding: 'utf8', shell: true, timeout: 60_000 });
      const r1 = run();
      expect(r1.status, r1.stderr).toBe(0);
      const l1 = r1.stdout.trim().split(/\r?\n/).filter(Boolean);
      expect(l1).toHaveLength(1);
      const j1 = JSON.parse(l1[0]);
      expect(j1.status).toBe('succeeded');
      expect(j1.facts_inserted).toBe(await n('SELECT count(*) FROM point_ledger'));
      const r2 = run();
      expect(r2.status).toBe(0);
      expect(JSON.parse(r2.stdout.trim())).toMatchObject({ status: 'succeeded', facts_inserted: 0 });
      expect(await ledgerChecksum()).toEqual(before);
      await expectReconciled();
    });

    it('DATABASE_URL unset (cwd without .env) -> exit 2 with a config_error JSON line', () => {
      const r = cli({}, tmp);
      expect(r.code).toBe(2);
      expect(r.lines).toHaveLength(1);
      expect(JSON.parse(r.lines[0])).toMatchObject({ status: 'config_error' });
      expect(r.stderr).toMatch(/\[etl\] configuration error: DATABASE_URL is not set/);
    });

    it('ETL_GAP_SWEEP_IDS=abc -> exit 2', () => {
      const r = cli({ DATABASE_URL: URL_, ETL_GAP_SWEEP_IDS: 'abc' }, tmp);
      expect(r.code).toBe(2);
      expect(JSON.parse(r.lines[0]).status).toBe('config_error');
    });

    it('lock held by another session -> {"status":"skipped"}, exit 3, nothing written', async () => {
      const holder = await db.connect();
      try {
        await holder.query('SELECT pg_advisory_lock($1)', [ETL_LOCK_KEY]);
        const r = cli({ DATABASE_URL: URL_ }, tmp);
        expect(r.code).toBe(3);
        expect(r.lines).toEqual(['{"status":"skipped"}']);
        expect(await n(`SELECT count(*) FROM pg_namespace WHERE nspname = 'dw'`)).toBe(0);
      } finally {
        await holder.query('SELECT pg_advisory_unlock($1)', [ETL_LOCK_KEY]);
        holder.release();
      }
    });

    it('unreachable database -> failed, exit 1 (forced failure path reachable from the CLI)', () => {
      const r = cli({ DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:1/rr_test' }, tmp);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.lines[0]).status).toBe('failed');
      expect(r.stderr).toMatch(/\[etl\] failed:/);
      expect(r.stderr).not.toMatch(/\n\s+at /);
    });
  });
});
