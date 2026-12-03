const crypto = require('crypto');
const PointLedger = require('../models/PointLedger');

/** `prevHash` of a user's very first entry. */
const GENESIS_HASH = '0'.repeat(64);

const HASH_ALGORITHM = 'sha256';

// Per-user write queues: two entries for the same user must never read the same
// head hash, or the chain forks. Writes are serialised in process, which is
// enough for this single-instance API; a multi-instance deployment would need a
// shared lock (or a compare-and-set on a chain-head document).
const userQueues = new Map();

/**
 * Run `task` after every earlier ledger write for this user has settled.
 * The queue keeps moving even when a task rejects.
 */
function withUserLedgerLock(userId, task) {
  const key = String(userId);
  const previous = userQueues.get(key) ?? Promise.resolve();

  const result = previous.then(task, task);
  const tail = result.then(
    () => undefined,
    () => undefined
  );

  userQueues.set(key, tail);
  tail.then(() => {
    if (userQueues.get(key) === tail) {
      userQueues.delete(key);
    }
  });

  return result;
}

/** Deterministic JSON so the same block data always hashes to the same digest. */
function canonicalize(data) {
  if (data === null || typeof data !== 'object') {
    return JSON.stringify(data) ?? 'null';
  }

  if (Array.isArray(data)) {
    return `[${data.map(canonicalize).join(',')}]`;
  }

  const keys = Object.keys(data).sort();

  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalize(data[key])}`)
    .join(',')}}`;
}

function generateHash(data) {
  return crypto.createHash(HASH_ALGORITHM).update(canonicalize(data)).digest('hex');
}

/** The exact payload that goes into the hash, built from primitive values only. */
function buildBlockData({ userId, delta, reason, prevHash, timestamp }) {
  return {
    userId: String(userId),
    delta,
    reason,
    prevHash,
    timestamp
  };
}

/** Most recent entry for a user, `undefined` when the chain is empty. */
async function getLatestLedgerEntry(userId, session) {
  const query = PointLedger.findOne({ userId }).sort({ createdAt: -1, _id: -1 });

  if (session) query.session(session);

  return query;
}

/**
 * Append an entry chained to the current head. Callers that already hold the
 * user lock (e.g. the redemption transaction) use this directly.
 */
async function appendLedgerEntry(userId, delta, reason, options = {}) {
  const { session, timestamp, nonce = 0 } = options;

  const latest = await getLatestLedgerEntry(userId, session);
  const prevHash = latest?.currentHash ?? GENESIS_HASH;
  const createdAt = timestamp ? new Date(timestamp) : new Date();

  const currentHash = generateHash(
    buildBlockData({ userId, delta, reason, prevHash, timestamp: createdAt.getTime() })
  );

  const [entry] = await PointLedger.create(
    [{ userId, delta, reason, prevHash, currentHash, nonce, createdAt, updatedAt: createdAt }],
    session ? { session } : {}
  );

  return entry;
}

/** Append a ledger entry, hashed onto the user's previous entry. */
function addLedgerEntry(userId, delta, reason, options = {}) {
  return withUserLedgerLock(userId, () => appendLedgerEntry(userId, delta, reason, options));
}

/**
 * Walk a user's chain oldest-first and re-derive every hash from the stored
 * data. Any edit to `delta`, `reason`, `createdAt` or a hash link shows up as a
 * mismatch at that entry.
 */
async function verifyLedgerChain(userId) {
  const entries = await PointLedger.find({ userId }).sort({ createdAt: 1, _id: 1 });

  let expectedPrevHash = GENESIS_HASH;

  for (const entry of entries) {
    if (entry.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        brokenAt: entry._id,
        reason: 'prevHash does not link to the previous entry',
        checked: entries.length
      };
    }

    const recomputed = generateHash(
      buildBlockData({
        userId: entry.userId,
        delta: entry.delta,
        reason: entry.reason,
        prevHash: entry.prevHash,
        timestamp: new Date(entry.createdAt).getTime()
      })
    );

    if (recomputed !== entry.currentHash) {
      return {
        valid: false,
        brokenAt: entry._id,
        reason: 'currentHash does not match the entry data',
        checked: entries.length
      };
    }

    expectedPrevHash = entry.currentHash;
  }

  return {
    valid: true,
    message: 'Ledger is intact',
    entries: entries.length,
    head: expectedPrevHash
  };
}

module.exports = {
  GENESIS_HASH,
  generateHash,
  buildBlockData,
  getLatestLedgerEntry,
  appendLedgerEntry,
  addLedgerEntry,
  verifyLedgerChain,
  withUserLedgerLock
};
