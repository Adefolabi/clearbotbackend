'use strict';

// ─── POST /api/track ──────────────────────────────────────────────────────────
// Public, anonymous funnel analytics from the browser. Body:
//   { type, sid, matric?, path? }
// Only whitelisted event types are accepted and nothing but a short path string is
// kept, so this can never be used to store credentials or arbitrary payloads.

const express   = require('express');
const rateLimit = require('express-rate-limit');
const { track, CLIENT_EVENTS } = require('../services/analytics');

const MATRIC_PATTERN = /^[A-Za-z]{2}\d{2}[A-Za-z]{3}\d{4}$/;
const SID_PATTERN    = /^[A-Za-z0-9-]{8,64}$/;
const PATH_PATTERN   = /^\/[A-Za-z0-9/_-]{0,40}$/;

const router = express.Router();

router.use(rateLimit({
  windowMs:        60 * 1000,
  max:             120,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many requests' },
}));

router.post('/', (req, res) => {
  const { type, sid, matric, path } = req.body || {};

  if (typeof type !== 'string' || !CLIENT_EVENTS.has(type)) {
    return res.status(400).json({ error: 'Unknown event type' });
  }
  if (typeof sid !== 'string' || !SID_PATTERN.test(sid)) {
    return res.status(400).json({ error: 'Invalid sid' });
  }

  const fields = { sid };
  if (typeof matric === 'string' && MATRIC_PATTERN.test(matric.trim())) {
    fields.matric = matric.trim().toUpperCase();
  }
  if (type === 'page_view') {
    if (typeof path !== 'string' || !PATH_PATTERN.test(path)) {
      return res.status(400).json({ error: 'Invalid path' });
    }
    fields.meta = { path };
  }

  track(type, fields);
  return res.status(204).end();
});

module.exports = router;
