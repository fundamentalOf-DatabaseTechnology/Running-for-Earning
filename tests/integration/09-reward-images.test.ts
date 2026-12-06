/**
 * Suite 9 (Sprint 3, Epic E7): POST /api/admin/rewards/items/:id/image - admin-only reward image upload
 * to object storage, plus the COALESCE(image_url, image) read paths. AC-7.1 - AC-7.13.
 *
 * Real PostgreSQL 16 + the real app over TCP (Sprint 1 harness). Object storage is an in-memory fake
 * injected with setObjectStorage(); a socket guard fails the file if anything connects off-host.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { imageHooks } from '../../src/server/admin.js';
import { ensureSchema } from '../../src/server/db.js';
import { readStorageConfig, S3ObjectStorage, setObjectStorage, type ObjectStorage } from '../../src/server/storage.js';
import {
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
  userWithPoints,
  type TestUser,
} from './helpers.js';

/* ------------------------------------------------------------------ no-network guard */

const offHostConnects: string[] = [];
const origConnect = net.Socket.prototype.connect;
function isLocal(host: unknown): boolean {
  return host === undefined || host === '127.0.0.1' || host === 'localhost' || host === '::1';
}
beforeAll(() => {
  (net.Socket.prototype as any).connect = function (this: net.Socket, ...args: any[]) {
    const a0 = args[0];
    const host = typeof a0 === 'object' && a0 !== null ? a0.host : typeof args[1] === 'string' ? args[1] : undefined;
    const path = typeof a0 === 'object' && a0 !== null ? a0.path : undefined;
    if (!path && !isLocal(host)) offHostConnects.push(String(host));
    return (origConnect as any).apply(this, args);
  };
});
afterAll(() => {
  (net.Socket.prototype as any).connect = origConnect;
});

/* ------------------------------------------------------------------ fake storage */

const BASE = 'https://cdn.example.test';

class FakeObjectStorage implements ObjectStorage {
  puts: Array<{ key: string; body: Buffer; contentType: string; cacheControl: string }> = [];
  deletes: string[] = [];
  failPut = false;
  failDelete = false;
  urlBase = BASE;
  async putObject(p: { key: string; body: Buffer; contentType: string; cacheControl: string }): Promise<void> {
    if (this.failPut) {
      const e = new Error('connect ECONNREFUSED s3.internal secret-ish detail AKIAFAKEFAKEFAKEFAKE');
      e.name = 'S3ServiceException';
      throw e;
    }
    this.puts.push({ ...p, body: Buffer.from(p.body) });
  }
  async deleteObject(key: string): Promise<void> {
    this.deletes.push(key);
    if (this.failDelete) throw new Error('delete failed');
  }
  publicUrl(key: string): string {
    return `${this.urlBase}/${key}`;
  }
}

let fake: FakeObjectStorage;

/* ------------------------------------------------------------------ fixtures */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
const WEBP = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const TEXT = Buffer.from('this is not an image at all\n');
const RIFF_WAVE = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WAVEfmt '), Buffer.alloc(16)]);
const MAX = 2_097_152;
const KEY_RE = (id: number, ext: string) => new RegExp(`^rewards/${id}/[0-9a-f-]{36}\\.${ext}$`);
const UUID_KEY_RE = /^rewards\/\d+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/;
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

function pngOfSize(n: number): Buffer {
  const b = Buffer.alloc(n, 0);
  PNG.copy(b, 0, 0, Math.min(PNG.length, n));
  return b;
}

async function adminUser(): Promise<TestUser> {
  const u = await registerUser();
  await db.query('UPDATE users SET is_admin = true WHERE id = $1', [u.id]);
  return u;
}

function upload(u: TestUser | null, itemId: number | string, file: Buffer, contentType: string, filename = 'x.bin') {
  let req = api().post(`/api/admin/rewards/items/${itemId}/image`);
  if (u) req = req.set('Cookie', u.cookie);
  return req.attach('image', file, { filename, contentType });
}

async function itemRow(id: number) {
  const r = await db.query(
    `SELECT id, slug, title, description, terms, cost, stock, fulfillment, image, image_url, voucher_valid_days,
            md5(row(id, slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days)::text) AS other
       FROM reward_items WHERE id = $1`,
    [id],
  );
  return r.rows[0];
}

async function ledgerTotals() {
  const r = await db.query<{ n: number; s: number }>('SELECT count(*)::int AS n, COALESCE(SUM(delta),0)::int AS s FROM point_ledger');
  return r.rows[0];
}

/** Three items so the "item 3" of the spec exists; returns [id1, id2, id3]. */
async function threeItems(): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < 3; i++) ids.push(await createItem({ cost: 100, stock: 10 }));
  return ids;
}

function noStack(body: unknown) {
  const s = JSON.stringify(body);
  expect(s).not.toMatch(/\bat\s+\S+\s+\(|\.ts:\d+|node_modules|S3ServiceException|ECONNREFUSED|AKIA/);
}

/* ------------------------------------------------------------------ lifecycle */

beforeAll(startServer);
afterAll(async () => {
  setObjectStorage(null);
  await stopServer();
});
beforeEach(async () => {
  await resetDb();
  fake = new FakeObjectStorage();
  setObjectStorage(fake);
});
afterEach(() => {
  delete imageHooks.afterPut;
  setObjectStorage(fake);
});

/* ------------------------------------------------------------------ tests */

describe('Suite 9: reward images (E7)', () => {
  it('AC-7.1: schema is idempotent; image_url varchar(512) nullable no default + CHECK; users.is_admin boolean NOT NULL DEFAULT false', async () => {
    await ensureSchema();
    await ensureSchema();
    const cols = await db.query(
      `SELECT table_name, column_name, data_type, character_maximum_length, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name = 'reward_items' AND column_name = 'image_url')
                                        OR (table_name = 'users' AND column_name = 'is_admin'))
        ORDER BY table_name`,
    );
    const [ri, us] = cols.rows;
    expect(ri).toMatchObject({ data_type: 'character varying', character_maximum_length: 512, is_nullable: 'YES', column_default: null });
    expect(us).toMatchObject({ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' });
    expect(await count(`SELECT 1 FROM pg_constraint WHERE conname = 'reward_items_image_url_chk'`)).toBe(1);
    // CHECK rejects non-http URLs and whitespace.
    const id = await createItem({ cost: 10, stock: 1 });
    await expect(db.query(`UPDATE reward_items SET image_url = 'ftp://x/y.png' WHERE id = $1`, [id])).rejects.toThrow(/reward_items_image_url_chk/);
    await expect(db.query(`UPDATE reward_items SET image_url = 'https://x/a b.png' WHERE id = $1`, [id])).rejects.toThrow(/reward_items_image_url_chk/);
  });

  it('AC-7.1: upgrading a Sprint 2 DB (columns absent, rows seeded) leaves image_url NULL, is_admin false, other columns identical', async () => {
    await registerUser();
    await registerUser();
    const ids = await threeItems();
    await db.query(`UPDATE reward_items SET image = 'https://legacy.example/x.png' WHERE id = $1`, [ids[0]]);
    // Recreate the Sprint 2 shape: the two Sprint 3 columns do not exist yet.
    await db.query('ALTER TABLE reward_items DROP COLUMN image_url; ALTER TABLE users DROP COLUMN is_admin;');
    const hash = async (table: string, drop: string) =>
      (await db.query(`SELECT md5(string_agg((to_jsonb(t) - $1::text)::text, ',' ORDER BY id)) AS h FROM ${table} t`, [drop])).rows[0].h as string;
    const riBefore = await hash('reward_items', 'image_url');
    const usBefore = await hash('users', 'is_admin');
    await ensureSchema();
    expect(await hash('reward_items', 'image_url')).toBe(riBefore);
    expect(await hash('users', 'is_admin')).toBe(usBefore);
    expect(await count('SELECT 1 FROM reward_items WHERE image_url IS NOT NULL')).toBe(0);
    expect(await count('SELECT 1 FROM users WHERE is_admin')).toBe(0);
    expect(await count('SELECT 1 FROM reward_items')).toBe(3);
  });

  describe('AC-7.2 / AC-7.3 / AC-7.4: happy path and read paths', () => {
    for (const [name, bytes, type, ext] of [
      ['PNG', PNG, 'image/png', 'png'],
      ['JPEG', JPEG, 'image/jpeg', 'jpg'],
      ['WebP', WEBP, 'image/webp', 'webp'],
    ] as const) {
      it(`AC-7.2: admin uploads a ${name} -> 200, one put with the sniffed type + immutable cache, full URL stored, nothing else changes`, async () => {
        const admin = await adminUser();
        const ids = await threeItems();
        const id = ids[2];
        const before = await itemRow(id);
        const ledgerBefore = await ledgerTotals();

        const res = await upload(admin, id, bytes, type, `My Photo ../../evil.${ext}`);
        expect(res.status).toBe(200);
        expect(fake.puts).toHaveLength(1);
        const put = fake.puts[0];
        expect(put.key).toMatch(KEY_RE(id, ext));
        expect(put.key).toMatch(UUID_KEY_RE);
        expect(put.key).not.toMatch(/evil|Photo/);
        expect(put.contentType).toBe(type);
        expect(put.cacheControl).toBe('public, max-age=31536000, immutable');
        expect(put.body.equals(bytes)).toBe(true);

        const url = `${BASE}/${put.key}`;
        const after = await itemRow(id);
        expect(after.image_url).toBe(url);
        expect(after.other).toBe(before.other); // cost, stock, image, ... unchanged
        expect(res.body.item).toEqual({ id, slug: before.slug, title: before.title, image_url: url, image: url });
        expect(await ledgerTotals()).toEqual(ledgerBefore);
        expect(fake.deletes).toEqual([]);
      });
    }

    it('AC-7.3: catalog, item detail, redeem response, wallet and voucher detail return image = COALESCE(image_url, image)', async () => {
      const admin = await adminUser();
      const ids = await threeItems();
      const [legacyId, plainId, id] = ids;
      await db.query(`UPDATE reward_items SET image = 'https://legacy.example/legacy.png' WHERE id = ANY($1)`, [[legacyId, id]]);
      const runner = await userWithPoints(1000);

      // A voucher redeemed BEFORE the upload must show the new URL afterwards (read-time COALESCE).
      const early = await redeem(runner, id);
      expect(early.status).toBe(201);
      expect(early.body.redemption.item.image).toBe('https://legacy.example/legacy.png');

      const up = await upload(admin, id, PNG, 'image/png');
      expect(up.status).toBe(200);
      const url = up.body.item.image_url as string;
      expect(up.body.item.image).toBe(url);

      const cat = await api().get('/api/rewards/catalog').set('Cookie', runner.cookie);
      expect(cat.status).toBe(200);
      const byId = new Map((cat.body.items as any[]).map((i) => [i.id, i]));
      expect(byId.get(id).image).toBe(url);
      expect(byId.get(legacyId).image).toBe('https://legacy.example/legacy.png'); // legacy column still served
      expect(byId.get(plainId).image).toBeNull(); // no image at all -> null
      expect(Object.keys(byId.get(id))).not.toContain('image_url'); // client contract unchanged

      const det = await api().get(`/api/rewards/items/${id}`).set('Cookie', runner.cookie);
      expect(det.status).toBe(200);
      expect(det.body.item.image).toBe(url);
      const detPlain = await api().get(`/api/rewards/items/${plainId}`).set('Cookie', runner.cookie);
      expect(detPlain.body.item.image).toBeNull();

      const late = await redeem(runner, id);
      expect(late.status).toBe(201);
      expect(late.body.redemption.item.image).toBe(url);

      const wallet = await api().get('/api/rewards/wallet').set('Cookie', runner.cookie);
      expect(wallet.status).toBe(200);
      expect(wallet.body.vouchers).toHaveLength(2);
      for (const v of wallet.body.vouchers) expect(v.item.image).toBe(url);

      const vd = await api().get(`/api/rewards/vouchers/${early.body.redemption.id}`).set('Cookie', runner.cookie);
      expect(vd.status).toBe(200);
      expect(vd.body.voucher.item.image).toBe(url);
    });

    it('AC-7.4: a second upload -> new key, image_url = newest, old object NOT deleted', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      const a = await upload(admin, id, PNG, 'image/png');
      const b = await upload(admin, id, WEBP, 'image/webp');
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(fake.puts).toHaveLength(2);
      expect(fake.puts[0].key).not.toBe(fake.puts[1].key);
      expect((await itemRow(id)).image_url).toBe(`${BASE}/${fake.puts[1].key}`);
      expect(fake.deletes).toEqual([]);
    });
  });

  describe('AC-7.5 / AC-7.6 / AC-7.12: authentication and authorization', () => {
    it('AC-7.5: no cookie, unknown cookie, expired session -> 401 UNAUTHENTICATED; no put; image_url unchanged', async () => {
      const [, , id] = await threeItems();
      const u = await adminUser();
      const noCookie = await upload(null, id, PNG, 'image/png');
      expect(noCookie.status).toBe(401);
      expect(noCookie.body.code).toBe('UNAUTHENTICATED');

      const unknown = await upload({ id: 0, email: '', cookie: `rr_session=${'a'.repeat(43)}` }, id, PNG, 'image/png');
      expect(unknown.status).toBe(401);
      expect(unknown.body.code).toBe('UNAUTHENTICATED');

      await db.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [u.id]);
      const expired = await upload(u, id, PNG, 'image/png');
      expect(expired.status).toBe(401);
      expect(expired.body.code).toBe('UNAUTHENTICATED');

      expect(fake.puts).toEqual([]);
      expect((await itemRow(id)).image_url).toBeNull();
    });

    it('AC-7.6: a normal (onboarded) user -> 403 FORBIDDEN; no put', async () => {
      const [, , id] = await threeItems();
      const u = await registerUser();
      expect((await onboard(u)).status).toBe(200);
      const res = await upload(u, id, PNG, 'image/png');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(res.body.error).toBe('Only admins can change reward images.');
      expect(fake.puts).toEqual([]);
      expect((await itemRow(id)).image_url).toBeNull();
    });

    it('edge: a big body from a non-admin / anonymous caller is rejected (403 / 401) before the body is read', async () => {
      const [, , id] = await threeItems();
      const u = await registerUser();
      const port = new URL((api() as any).get('/').url).port;
      // Declare a 5 MB multipart body but send only the first 1 KiB: a response proves the server did not wait
      // for (buffer) the body. A server that parsed first would hang until our 5 s timeout.
      async function partialPost(cookie: string | null): Promise<{ status: number; body: any }> {
        return new Promise((resolve, reject) => {
          const boundary = '----qa' + randomUUID();
          const req = http.request({
            host: '127.0.0.1',
            port: Number(port),
            method: 'POST',
            path: `/api/admin/rewards/items/${id}/image`,
            headers: {
              'Content-Type': `multipart/form-data; boundary=${boundary}`,
              'Content-Length': String(5 * 1024 * 1024),
              ...(cookie ? { Cookie: cookie } : {}),
            },
          });
          const timer = setTimeout(() => {
            req.destroy();
            reject(new Error('server waited for the body (no response within 5 s)'));
          }, 5000);
          req.on('response', (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
              clearTimeout(timer);
              req.destroy();
              resolve({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : null });
            });
          });
          req.on('error', () => undefined); // reset after we got the response is fine
          req.write(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="big.png"\r\nContent-Type: image/png\r\n\r\n`);
          req.write(pngOfSize(1024));
        });
      }
      const forbidden = await partialPost(u.cookie);
      expect(forbidden.status).toBe(403);
      expect(forbidden.body.code).toBe('FORBIDDEN');
      const anon = await partialPost(null);
      expect(anon.status).toBe(401);
      expect(fake.puts).toEqual([]);

      // And a full 5 MB body from a non-admin via supertest still gets the 403 JSON.
      const full = await upload(u, id, pngOfSize(5 * 1024 * 1024), 'image/png').catch((e) => e);
      if (full instanceof Error) {
        // A reset while still sending is acceptable per Dev notes; the key point is: no put.
        expect(String(full.message)).toMatch(/EPIPE|ECONNRESET|socket hang up/);
      } else {
        expect(full.status).toBe(403);
      }
      expect(fake.puts).toEqual([]);
    });

    it('AC-7.12: is_admin in register / onboarding / profile bodies is ignored or rejected; /auth/me reports is_admin', async () => {
      const email = `qa.escalate.${Date.now()}@example.com`;
      const reg = await api().post('/api/auth/register').send({ email, password: 'Runner123', display_name: 'Mallory', is_admin: true });
      expect(reg.status).toBe(201);
      expect(reg.body.user.is_admin).toBe(false);
      const cookie = (reg.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('rr_session='))!.split(';')[0];
      const u: TestUser = { id: reg.body.user.id, email, cookie };

      const ob = await api()
        .post('/api/onboarding')
        .set('Cookie', u.cookie)
        .send({ display_name: 'Mallory', gender: 'prefer_not_to_say', date_of_birth: '1995-04-12', weight_kg: 68, height_cm: 175, weekly_goal_km: 15, is_admin: true });
      expect([200, 400]).toContain(ob.status);
      if (ob.status !== 200) expect((await onboard(u)).status).toBe(200);

      const patch = await api().patch('/api/profile').set('Cookie', u.cookie).send({ weekly_goal_km: 20, is_admin: true });
      expect([200, 400]).toContain(patch.status);
      const patchOnly = await api().patch('/api/profile').set('Cookie', u.cookie).send({ is_admin: true });
      expect(patchOnly.status).toBe(400);

      const row = await db.query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE id = $1', [u.id]);
      expect(row.rows[0].is_admin).toBe(false);
      const me = await api().get('/api/auth/me').set('Cookie', u.cookie);
      expect(me.status).toBe(200);
      expect(me.body.user.is_admin).toBe(false);

      // And the escalation attempt still cannot upload.
      const [, , id] = await threeItems();
      expect((await upload(u, id, PNG, 'image/png')).status).toBe(403);

      const admin = await adminUser();
      const meAdmin = await api().get('/api/auth/me').set('Cookie', admin.cookie);
      expect(meAdmin.body.user.is_admin).toBe(true);
    });
  });

  describe('AC-7.7 / AC-7.8 / AC-7.9: type, size and shape', () => {
    const bad: Array<[string, Buffer, string]> = [
      ['GIF declared image/gif', GIF, 'image/gif'],
      ['SVG declared image/svg+xml', SVG, 'image/svg+xml'],
      ['text renamed x.png declared image/png (sniff fails)', TEXT, 'image/png'],
      ['PNG bytes declared image/jpeg (mismatch)', PNG, 'image/jpeg'],
      ['JPEG bytes declared image/png (mismatch)', JPEG, 'image/png'],
      ['PNG declared application/octet-stream', PNG, 'application/octet-stream'],
      ['JPEG declared non-standard image/jpg', JPEG, 'image/jpg'],
      ['RIFF/WAVE declared image/webp', RIFF_WAVE, 'image/webp'],
      ['GIF bytes declared image/png', GIF, 'image/png'],
    ];
    it('AC-7.7: wrong magic bytes or mismatched/unsupported declared type -> 415 with allowed; no put; DB unchanged', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      const before = await itemRow(id);
      for (const [label, bytes, type] of bad) {
        const res = await upload(admin, id, bytes, type, 'x.png');
        expect(res.status, label).toBe(415);
        expect(res.body.code, label).toBe('UNSUPPORTED_IMAGE_TYPE');
        expect(res.body.allowed, label).toEqual(ALLOWED);
      }
      expect(fake.puts).toEqual([]);
      expect(await itemRow(id)).toEqual(before);
    });

    it('declared type is normalised (case, parameters) but must still equal the sniffed type', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      const ok = await upload(admin, id, PNG, 'IMAGE/PNG; charset=x');
      expect(ok.status).toBe(200);
      expect(fake.puts[0].contentType).toBe('image/png');
    });

    it('AC-7.8: exactly 2 MiB -> 200; 2 MiB + 1 -> 413 FILE_TOO_LARGE max_bytes; 0 bytes -> 400 fields.image', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();

      const exact = await upload(admin, id, pngOfSize(MAX), 'image/png');
      expect(exact.status).toBe(200);
      expect(fake.puts).toHaveLength(1);
      expect(fake.puts[0].body.length).toBe(MAX);
      const urlAfterExact = (await itemRow(id)).image_url;

      const over = await upload(admin, id, pngOfSize(MAX + 1), 'image/png');
      expect(over.status).toBe(413);
      expect(over.body.code).toBe('FILE_TOO_LARGE');
      expect(over.body.max_bytes).toBe(MAX);
      expect(fake.puts).toHaveLength(1);

      const empty = await upload(admin, id, Buffer.alloc(0), 'image/png');
      expect(empty.status).toBe(400);
      expect(empty.body.code).toBe('VALIDATION_ERROR');
      expect(empty.body.fields.image).toBeTruthy();
      expect(fake.puts).toHaveLength(1);
      expect((await itemRow(id)).image_url).toBe(urlAfterExact);
    });

    it('AC-7.9: JSON body, wrong field name, two image parts, extra file field -> 400 fields.image; no put', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      const path = `/api/admin/rewards/items/${id}/image`;

      const json = await api().post(path).set('Cookie', admin.cookie).send({ image: PNG.toString('base64') });
      const noBody = await api().post(path).set('Cookie', admin.cookie);
      const wrongField = await api().post(path).set('Cookie', admin.cookie).attach('file', PNG, { filename: 'x.png', contentType: 'image/png' });
      const two = await api()
        .post(path)
        .set('Cookie', admin.cookie)
        .attach('image', PNG, { filename: 'a.png', contentType: 'image/png' })
        .attach('image', PNG, { filename: 'b.png', contentType: 'image/png' });
      const extra = await api()
        .post(path)
        .set('Cookie', admin.cookie)
        .attach('image', PNG, { filename: 'a.png', contentType: 'image/png' })
        .attach('other', PNG, { filename: 'b.png', contentType: 'image/png' });
      const textFieldsOnly = await api().post(path).set('Cookie', admin.cookie).field('image', 'not a file');
      const malformed = await api()
        .post(path)
        .set('Cookie', admin.cookie)
        .set('Content-Type', 'multipart/form-data; boundary=zzz')
        .send('--zzz\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nabc');

      for (const [label, r] of [
        ['json', json],
        ['no body', noBody],
        ['field "file"', wrongField],
        ['two image parts', two],
        ['extra file field', extra],
        ['text field only', textFieldsOnly],
        ['malformed multipart', malformed],
      ] as const) {
        expect(r.status, label).toBe(400);
        expect(r.body.code, label).toBe('VALIDATION_ERROR');
        expect(r.body.fields?.image, label).toBeTruthy();
      }
      expect(fake.puts).toEqual([]);
      expect((await itemRow(id)).image_url).toBeNull();
    });

    it('AC-7.9: bad :id -> 400 fields.id; unknown id 999999 -> 404 UNKNOWN_ITEM with no put', async () => {
      const admin = await adminUser();
      await threeItems();
      for (const bad of ['abc', '0', '-1', '2147483648', '1.5']) {
        const r = await upload(admin, bad, PNG, 'image/png');
        expect(r.status, bad).toBe(400);
        expect(r.body.code, bad).toBe('VALIDATION_ERROR');
        expect(r.body.fields?.id, bad).toBe('Must be a positive integer.');
      }
      const unknown = await upload(admin, 999999, PNG, 'image/png');
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('UNKNOWN_ITEM');
      expect(fake.puts).toEqual([]);
    });
  });

  describe('AC-7.10: storage failures and orphan cleanup', () => {
    it('storage not configured -> 503 STORAGE_NOT_CONFIGURED; the rest of the server still works', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      setObjectStorage(null);
      const res = await upload(admin, id, PNG, 'image/png');
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('STORAGE_NOT_CONFIGURED');
      expect(res.body.error).toBe('Image uploads are not set up on this server.');
      const health = await api().get('/api/rewards/catalog').set('Cookie', admin.cookie);
      expect(health.status).toBe(200);
      const me = await api().get('/api/auth/me').set('Cookie', admin.cookie);
      expect(me.status).toBe(200);
      expect((await itemRow(id)).image_url).toBeNull();
    });

    it('storage not configured beats parsing: 503 before the body is validated (JSON body)', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      setObjectStorage(null);
      const res = await api().post(`/api/admin/rewards/items/${id}/image`).set('Cookie', admin.cookie).send({});
      expect(res.status).toBe(503);
    });

    it('putObject throws -> 502 STORAGE_UNAVAILABLE, DB unchanged, no stack or SDK detail in the response', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      const before = await itemRow(id);
      fake.failPut = true;
      const res = await upload(admin, id, PNG, 'image/png');
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('STORAGE_UNAVAILABLE');
      expect(res.body.error).toBe('The image could not be stored. Please try again.');
      noStack(res.body);
      expect(await itemRow(id)).toEqual(before);
      expect(fake.deletes).toEqual([]);
    });

    it('imageHooks.afterPut throws -> 500 INTERNAL_ERROR, deleteObject once with the same key, image_url unchanged', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      const first = await upload(admin, id, PNG, 'image/png');
      expect(first.status).toBe(200);
      const prevUrl = first.body.item.image_url;

      imageHooks.afterPut = async () => {
        throw new Error('simulated DB outage');
      };
      const res = await upload(admin, id, WEBP, 'image/webp');
      expect(res.status).toBe(500);
      expect(res.body.code).toBe('INTERNAL_ERROR');
      noStack(res.body);
      expect(fake.puts).toHaveLength(2);
      expect(fake.deletes).toEqual([fake.puts[1].key]);
      expect((await itemRow(id)).image_url).toBe(prevUrl);
    });

    it('a real DB failure of the UPDATE (CHECK violation from a non-http URL) -> 500, orphan deleted, image_url unchanged', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      fake.urlBase = 'ftp://bad.example';
      const res = await upload(admin, id, PNG, 'image/png');
      expect(res.status).toBe(500);
      expect(res.body.code).toBe('INTERNAL_ERROR');
      noStack(res.body);
      expect(fake.deletes).toEqual([fake.puts[0].key]);
      expect((await itemRow(id)).image_url).toBeNull();
    });

    it('item deleted between the put and the UPDATE (0 rows) -> 404 UNKNOWN_ITEM, orphan deleted', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      imageHooks.afterPut = async () => {
        await db.query('DELETE FROM reward_items WHERE id = $1', [id]);
      };
      const res = await upload(admin, id, PNG, 'image/png');
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('UNKNOWN_ITEM');
      expect(fake.deletes).toEqual([fake.puts[0].key]);
    });

    it('orphan cleanup failure is best effort: still 500, image_url unchanged', async () => {
      const admin = await adminUser();
      const [, , id] = await threeItems();
      fake.failDelete = true;
      imageHooks.afterPut = async () => {
        throw new Error('simulated');
      };
      const res = await upload(admin, id, PNG, 'image/png');
      expect(res.status).toBe(500);
      expect(fake.deletes).toHaveLength(1);
      expect((await itemRow(id)).image_url).toBeNull();
    });
  });

  describe('storage.ts config (no network)', () => {
    it('readStorageConfig: missing / invalid -> null; trailing slash stripped -> exactly one "/" between base and key', () => {
      expect(readStorageConfig({}).config).toBeNull();
      expect(readStorageConfig({ S3_BUCKET: 'b', S3_REGION: 'r' }).config).toBeNull();
      expect(readStorageConfig({ S3_BUCKET: 'b', S3_REGION: 'r', S3_PUBLIC_BASE_URL: 'ftp://x' }).config).toBeNull();
      expect(readStorageConfig({ S3_BUCKET: 'b', S3_REGION: 'r', S3_PUBLIC_BASE_URL: 'https://x/?a=1' }).config).toBeNull();
      expect(readStorageConfig({ S3_BUCKET: 'b', S3_REGION: 'r', S3_PUBLIC_BASE_URL: 'https://x/' + 'a'.repeat(200) }).config).toBeNull();
      const cfg = readStorageConfig({ S3_BUCKET: 'b', S3_REGION: 'eu-central-1', S3_PUBLIC_BASE_URL: 'https://cdn.example.com/' }).config!;
      expect(cfg.publicBaseUrl).toBe('https://cdn.example.com');
      const s = new S3ObjectStorage(cfg); // constructing the client does not connect
      expect(s.publicUrl('rewards/3/abc.png')).toBe('https://cdn.example.com/rewards/3/abc.png');
    });
  });

  it('AC-7.11: static gates - no secrets, .env.example keys empty, only storage.ts imports @aws-sdk', () => {
    const root = process.cwd();
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(join(root, 'src'));
    walk(join(root, 'scripts'));
    files.push(join(root, '.env.example'));
    const secret = /AKIA[0-9A-Z]{16}|aws_secret_access_key\s*[:=]\s*['"][^'"]+/i;
    const hits = files.filter((f) => secret.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);

    const env = readFileSync(join(root, '.env.example'), 'utf8');
    for (const k of ['S3_BUCKET', 'S3_REGION', 'S3_PUBLIC_BASE_URL', 'S3_ENDPOINT', 'S3_FORCE_PATH_STYLE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) {
      expect(env, k).toMatch(new RegExp(`^${k}=\\s*$`, 'm'));
    }
    const sdkImporters = files.filter((f) => /from\s+['"]@aws-sdk\//.test(readFileSync(f, 'utf8'))).map((f) => f.replace(/\\/g, '/'));
    expect(sdkImporters).toHaveLength(1);
    expect(sdkImporters[0]).toMatch(/src\/server\/storage\.ts$/);
    expect(readFileSync(join(root, 'src/server/admin.ts'), 'utf8')).not.toMatch(/@aws-sdk/);
  });

  it(`AC-7.13: an upload racing 5 parallel redemptions of the same item -> E4 semantics hold, image_url set, no deadlock (x${ITERATIONS})`, async () => {
    for (let iter = 0; iter < ITERATIONS; iter++) {
      if (iter > 0) {
        await resetDb();
        fake.puts = [];
      }
      const admin = await adminUser();
      const ids = [await createItem({ cost: 100, stock: 3 }), await createItem({ cost: 100, stock: 3 }), await createItem({ cost: 100, stock: 3 })];
      const id = ids[2];
      const users = await Promise.all(Array.from({ length: 5 }, () => userWithPoints(500)));
      const t0 = Date.now();
      const [up, ...reds] = await Promise.all([upload(admin, id, PNG, 'image/png'), ...users.map((u) => redeem(u, id))]);
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(up.status).toBe(200);
      const st = reds.map((r) => r.status).sort();
      expect(st).toEqual([201, 201, 201, 409, 409]);
      for (const r of reds.filter((r) => r.status === 409)) expect(r.body.code).toBe('OUT_OF_STOCK');
      const row = await itemRow(id);
      expect(row.stock).toBe(0);
      expect(row.image_url).toBe(`${BASE}/${fake.puts[0].key}`);
      expect(await count('SELECT 1 FROM redemptions WHERE item_id = $1', [id])).toBe(3);
      expect(await count(`SELECT 1 FROM point_ledger WHERE reason = 'redemption'`)).toBe(3);
      for (const r of reds.filter((r) => r.status === 201)) expect(r.body.redemption.item.image === null || r.body.redemption.item.image === row.image_url).toBe(true);
    }
  });

  it('nothing in this file connected anywhere but 127.0.0.1 (no network)', () => {
    expect(offHostConnects).toEqual([]);
  });
});
