const mongoose = require('mongoose');
const PointLedger = require('../models/PointLedger');
const { addLedgerEntry } = require('./hashChain');

const toObjectId = (userId) =>
  userId instanceof mongoose.Types.ObjectId
    ? userId
    : new mongoose.Types.ObjectId(String(userId));

/** Current balance for a user, summed straight from the ledger. */
async function getBalance(userId, session) {
  const pipeline = [
    { $match: { userId: toObjectId(userId) } },
    { $group: { _id: null, total: { $sum: '$delta' } } }
  ];

  const aggregation = PointLedger.aggregate(pipeline);
  if (session) aggregation.session(session);

  const [result] = await aggregation;

  return result?.total ?? 0;
}

/** Balances for many users at once (avoids N queries in list endpoints). */
async function getBalances(userIds) {
  if (!userIds.length) return new Map();

  const rows = await PointLedger.aggregate([
    { $match: { userId: { $in: userIds.map(toObjectId) } } },
    { $group: { _id: '$userId', total: { $sum: '$delta' } } }
  ]);

  return new Map(rows.map((row) => [String(row._id), row.total]));
}

module.exports = { getBalance, getBalances, addLedgerEntry };
