'use strict';

// ─── GET /api/promo ───────────────────────────────────────────────────────────
// Public: powers the "first N students are free" banner on the landing page.
//   → { open, limit, claimed, remaining, allFree }
// `open` is true while free spots remain (or while PAYMENTS_PAUSED makes everything free).

const express   = require('express');
const rateLimit = require('express-rate-limit');
const promo     = require('../services/promo');
const { paymentsPaused } = require('../utils/freeAccess');
const logger    = require('../utils/logger');

const router = express.Router();

router.use(rateLimit({
  windowMs:        60 * 1000,
  max:             60,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many requests' },
}));

router.get('/', async (req, res) => {
  const allFree = paymentsPaused();
  try {
    const p = await promo.getPromo();
    res.set('Cache-Control', 'no-store');
    return res.json({ open: allFree || p.open, limit: p.limit, claimed: p.claimed, remaining: p.remaining, allFree });
  } catch (err) {
    logger.error('Promo status failed', { error: err.message });
    // Don't advertise free spots we can't confirm.
    return res.json({ open: allFree, limit: 0, claimed: 0, remaining: 0, allFree });
  }
});

module.exports = router;
