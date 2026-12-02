'use strict';

// "First N students are free" promotion. Everything fails closed: a DB error means
// "not free", never a free run.

const logger = require('../utils/logger');

const KEY = 'promo';
const MAX_LIMIT = 10000;

function models() {
  // Required lazily so tests can stub services/db before this runs.
  return require('./db');
}

async function getSetting() {
  const { PromoSetting } = models();
  return PromoSetting.findOneAndUpdate(
    { key: KEY },
    { $setOnInsert: { key: KEY } },
    { upsert: true, new: true },
  );
}

function view(s) {
  const limit     = s.freeLimit;
  const claimed   = s.claimed;
  const remaining = Math.max(0, limit - claimed);
  return { active: !!s.active, limit, claimed, remaining, open: !!s.active && remaining > 0 };
}

/** Current promo numbers. Throws on DB error (callers decide how to fail). */
async function getPromo() {
  return view(await getSetting());
}

/** Has this matric already been given a free spot? */
async function hasClaim(matric) {
  try {
    const { FreeClaim } = models();
    return Boolean(await FreeClaim.exists({ matricNumber: matric }));
  } catch (err) {
    logger.error('Free-claim lookup failed — treating as not claimed', { error: err.message });
    return false;
  }
}

/** True when a new student could still get a free spot (does not consume one). */
async function isOpen() {
  try {
    return (await getPromo()).open;
  } catch (err) {
    logger.error('Promo lookup failed — treating as closed', { error: err.message });
    return false;
  }
}

/**
 * Atomically takes one free spot for this matric. Returns true if the matric now holds
 * a spot (including one it already held), false if the promo is off or full.
 */
async function tryClaim(matric) {
  try {
    const { PromoSetting, FreeClaim } = models();
    if (await FreeClaim.exists({ matricNumber: matric })) return true;

    await getSetting(); // make sure the document exists
    const taken = await PromoSetting.findOneAndUpdate(
      { key: KEY, active: true, $expr: { $lt: ['$claimed', '$freeLimit'] } },
      { $inc: { claimed: 1 } },
      { new: true },
    );
    if (!taken) return false;

    try {
      await new FreeClaim({ matricNumber: matric }).save();
    } catch (err) {
      // Roll the counter back; a duplicate means a concurrent request already holds it.
      await PromoSetting.findOneAndUpdate({ key: KEY }, { $inc: { claimed: -1 } });
      if (err && err.code === 11000) return true;
      throw err;
    }
    logger.info('Promo: free spot claimed', { remaining: Math.max(0, taken.freeLimit - taken.claimed) });
    return true;
  } catch (err) {
    logger.error('Promo claim failed — treating as not free', { error: err.message });
    return false;
  }
}

/** Admin: change the limit (absolute or by delta) and/or switch the promo on or off. */
async function updatePromo({ freeLimit, delta, active }) {
  const current = await getSetting();
  let limit = current.freeLimit;
  if (Number.isInteger(freeLimit)) limit = freeLimit;
  if (Number.isInteger(delta)) limit = current.freeLimit + delta;
  limit = Math.min(MAX_LIMIT, Math.max(0, limit));

  const set = { freeLimit: limit };
  if (typeof active === 'boolean') set.active = active;
  const { PromoSetting } = models();
  const updated = await PromoSetting.findOneAndUpdate({ key: KEY }, { $set: set }, { new: true });
  return view(updated);
}

async function recentClaims(limit = 50) {
  const { FreeClaim } = models();
  return FreeClaim.find({}, { _id: 0, matricNumber: 1, claimedAt: 1 })
    .sort({ claimedAt: -1 }).limit(limit).lean();
}

module.exports = { getPromo, hasClaim, isOpen, tryClaim, updatePromo, recentClaims, MAX_LIMIT };
