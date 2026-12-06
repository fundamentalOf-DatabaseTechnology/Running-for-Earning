/**
 * Suite 7: ledger and redemption immutability at the DB level.
 * AC-3.8 / Q8 (point_ledger append-only), AC-5.11 / Q17 (redemptions guard)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addEarning, api, createItem, db, redeem, registerUser, resetDb, startServer, stopServer, sumDelta, userWithPoints } from './helpers.js';

beforeAll(startServer);
afterAll(stopServer);
beforeEach(resetDb);

function srcFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? srcFiles(p) : [p];
  });
}

describe('Suite 7: immutability', () => {
  it('AC-3.8 / Q8: UPDATE, DELETE and TRUNCATE on point_ledger raise LEDGER_APPEND_ONLY; the row is unchanged', async () => {
    const u = await registerUser();
    const id = await addEarning(u.id, 100);
    await expect(db.query('UPDATE point_ledger SET delta = 1 WHERE id = $1', [id])).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    await expect(db.query('DELETE FROM point_ledger WHERE id = $1', [id])).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    await expect(db.query('TRUNCATE point_ledger CASCADE')).rejects.toThrow(/LEDGER_APPEND_ONLY/);
    const r = await db.query('SELECT delta FROM point_ledger WHERE id = $1', [id]);
    expect(r.rows).toEqual([{ delta: 100 }]);
    expect(await sumDelta(u.id)).toBe(100);
  });

  it('Q8 static gate: no UPDATE/DELETE/TRUNCATE of point_ledger anywhere in src/', () => {
    const re = /update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger/i;
    const hits = srcFiles('src')
      .filter((f) => /\.(ts|tsx|js)$/.test(f))
      .filter((f) => re.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('AC-5.11 / Q17: the redemptions guard rejects other-column updates, clearing used_at and a second set', async () => {
    const u = await userWithPoints(1000);
    const item = await createItem({ cost: 100, stock: 5 });
    const red = await redeem(u, item);
    const id = red.body.redemption.id;
    await expect(db.query('UPDATE redemptions SET cost = 1 WHERE id = $1', [id])).rejects.toThrow(/REDEMPTION_IMMUTABLE/);
    const use = await api().post(`/api/rewards/vouchers/${id}/use`).set('Cookie', u.cookie);
    expect(use.status).toBe(200);
    await expect(db.query('UPDATE redemptions SET used_at = NULL WHERE id = $1', [id])).rejects.toThrow(/REDEMPTION_USED_AT_ONCE/);
    await expect(db.query('UPDATE redemptions SET used_at = now() WHERE id = $1', [id])).rejects.toThrow(/REDEMPTION_USED_AT_ONCE/);
    const r = await db.query<{ cost: number; used_at: Date }>('SELECT cost, used_at FROM redemptions WHERE id = $1', [id]);
    expect(r.rows[0].cost).toBe(100);
    expect(r.rows[0].used_at.toISOString()).toBe(use.body.voucher.used_at);
  });

  it('Q17: used_at < created_at violates redemptions_used_at_chk', async () => {
    const u = await userWithPoints(1000);
    const item = await createItem({ cost: 100, stock: 5 });
    const red = await redeem(u, item);
    await expect(
      db.query(`UPDATE redemptions SET used_at = created_at - interval '1 day' WHERE id = $1`, [red.body.redemption.id]),
    ).rejects.toThrow(/redemptions_used_at_chk/);
  });
});
