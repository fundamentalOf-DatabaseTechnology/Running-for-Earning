/**
 * End-to-end check of the redemption flow: idempotent replay, stock limits,
 * concurrent redemptions and balance consistency.
 *
 *   node server.js                      # in one terminal (dev database only!)
 *   node scripts/check-redemption-flow.js
 *
 * Needs a replica set (Atlas) because redemptions run in a transaction. It
 * creates a throwaway runner, three throwaway products and removes everything
 * again, so it is safe to re-run against the dev database.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');
const Product = require('../models/Product');
const Redemption = require('../models/Redemption');
const PointLedger = require('../models/PointLedger');
const { verifyLedgerChain } = require('../utils/hashChain');

const BASE = 'http://localhost:5000';
const stamp = Date.now();
const email = `txn.${stamp}@runearn.dev`;

const call = async (method, path, body, token) => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
};

const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const main = async () => {
  await mongoose.connect(process.env.MONGODB_URI);

  const reg = await call('POST', '/api/auth/register', {
    username: `txn${stamp}`,
    email,
    password: 'Test123!',
    role: 'runner'
  });
  const runner = reg.body.token;
  const partner = (await call('POST', '/api/auth/login', {
    email: 'partner@runearn.dev',
    password: 'Partner123!'
  })).body.token;

  const balanceOf = async () => (await call('GET', '/api/users/me/stats', null, runner)).body.balance;
  const makeProduct = async (name, pointsCost, stock) =>
    (await call('POST', '/api/products', { name: `${name} ${stamp}`, pointsCost, stock }, partner)).body.product;

  check('register grants 250', (await balanceOf()) === 250);

  // --- out of stock -------------------------------------------------------
  const single = await makeProduct('Stock One Cup', 10, 1);
  const firstBuy = await call('POST', '/api/redemptions', { productId: single._id, idempotencyKey: `oos-${stamp}-a` }, runner);
  const secondBuy = await call('POST', '/api/redemptions', { productId: single._id, idempotencyKey: `oos-${stamp}-b` }, runner);
  const singleAfter = await Product.findById(single._id);

  check('first buy of last unit is 201', firstBuy.status === 201, `status ${firstBuy.status}`);
  check('second buy is 409 out of stock', secondBuy.status === 409, `status ${secondBuy.status} ${JSON.stringify(secondBuy.body)}`);
  check('stock never goes negative', singleAfter.stock === 0, `stock ${singleAfter.stock}`);
  check('only one debit happened', (await balanceOf()) === 240, `balance ${await balanceOf()}`);

  // --- idempotent replay --------------------------------------------------
  const socks = (await call('GET', '/api/products', null, runner)).body.products.find((p) => p.stock > 0);
  const key = `replay-${stamp}`;
  const once = await call('POST', '/api/redemptions', { productId: socks._id, idempotencyKey: key }, runner);
  const twice = await call('POST', '/api/redemptions', { productId: socks._id, idempotencyKey: key }, runner);

  check('first attempt 201', once.status === 201, `status ${once.status}`);
  check('replay 200', twice.status === 200, `status ${twice.status}`);
  check('replay returns the same redemption', twice.body.redemption._id === once.body.redemption._id);
  check('replay returns the same voucher', twice.body.redemption.voucherCode === once.body.redemption.voucherCode);
  check('replay does not charge again', twice.body.remainingPoints === once.body.remainingPoints);
  check(
    'one ledger row per key',
    (await PointLedger.countDocuments({ userId: (await User.findOne({ email }))._id, reason: 'redemption' })) === 2
  );

  // --- concurrency: different keys, stock 2 -------------------------------
  const twoStock = await makeProduct('Stock Two Bottle', 10, 2);
  const before = await balanceOf();
  const burst = await Promise.all(
    [1, 2, 3, 4, 5].map((i) =>
      call('POST', '/api/redemptions', { productId: twoStock._id, idempotencyKey: `burst-${stamp}-${i}` }, runner)
    )
  );
  const wins = burst.filter((r) => r.status === 201).length;
  const losses = burst.filter((r) => r.status === 409).length;
  const other = burst.filter((r) => r.status !== 201 && r.status !== 409);

  check('exactly 2 of 5 concurrent redemptions succeed', wins === 2, `wins ${wins}, statuses ${burst.map((r) => r.status).join(',')}`);
  check('the rest are 409', losses === 3, `409s ${losses}${other.length ? ` other ${JSON.stringify(other.map((r) => r.body))}` : ''}`);
  check('stock drained exactly', (await Product.findById(twoStock._id)).stock === 0);
  check('balance dropped by exactly 2 x 10', (await balanceOf()) === before - 20, `${before} -> ${await balanceOf()}`);

  // --- concurrency: same key --------------------------------------------
  const fiveStock = await makeProduct('Stock Five Socks', 10, 5);
  const sharedKey = `shared-${stamp}`;
  const sameKey = await Promise.all(
    [1, 2, 3].map(() =>
      call('POST', '/api/redemptions', { productId: fiveStock._id, idempotencyKey: sharedKey }, runner)
    )
  );
  const created = sameKey.filter((r) => r.status === 201);
  const replayed = sameKey.filter((r) => r.status === 200);
  const ids = new Set(sameKey.map((r) => r.body?.redemption?._id));

  check('same key: exactly one 201', created.length === 1, `statuses ${sameKey.map((r) => r.status).join(',')}`);
  check('same key: others are 200 replays', replayed.length === 2, `200s ${replayed.length}`);
  check('same key: one redemption record', ids.size === 1, `${ids.size} ids`);
  check('same key: stock taken once', (await Product.findById(fiveStock._id)).stock === 4);
  check('same key: charged once', (await balanceOf()) === before - 30, `balance ${await balanceOf()}`);

  // --- consistency -------------------------------------------------------
  const user = await User.findOne({ email });
  const ledgerRows = await PointLedger.find({ userId: user._id }).sort({ createdAt: 1 });
  const ledgerSum = ledgerRows.reduce((sum, row) => sum + row.delta, 0);
  check('ledger sum equals reported balance', ledgerSum === (await balanceOf()), `${ledgerSum} vs ${await balanceOf()}`);

  const redemptions = await Redemption.find({ userId: user._id });
  const spent = redemptions.reduce((sum, r) => sum + r.pointsSpent, 0);
  check('welcome bonus minus spend equals balance', 250 - spent === (await balanceOf()), `spent ${spent}`);
  check('every redemption has a unique voucher', new Set(redemptions.map((r) => r.voucherCode)).size === redemptions.length);
  check('vouchers look like RDM-XXXXXXXX', redemptions.every((r) => /^RDM-[A-Z2-9]{8}$/.test(r.voucherCode)));

  const chain = await verifyLedgerChain(user._id);
  check('hash chain is intact after concurrent writes', chain.valid === true, JSON.stringify(chain));
  check(
    'chain covers every ledger entry',
    chain.entries === (await PointLedger.countDocuments({ userId: user._id })),
    `${chain.entries} entries`
  );

  // --- cleanup -----------------------------------------------------------
  const productIds = [single._id, twoStock._id, fiveStock._id, socks._id];
  await Redemption.deleteMany({ userId: user._id });
  await PointLedger.deleteMany({ userId: user._id });
  await User.deleteOne({ _id: user._id });
  await Product.deleteMany({ _id: { $in: productIds }, name: new RegExp(` ${stamp}$`) });

  console.log('\ncleaned up test user and products');
  await mongoose.disconnect();
};

main().catch(async (err) => {
  console.error('Test failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
