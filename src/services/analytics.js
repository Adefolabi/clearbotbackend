'use strict';

// Fire-and-forget event recording. A failure here must never affect a user's request
// or a running bot, so every error is swallowed (and logged at debug level).

const logger = require('../utils/logger');

// Events the browser may report. Anything else is rejected by POST /api/track.
const CLIENT_EVENTS = new Set([
  'page_view',
  'login_submitted',
  'payment_popup_opened',
  'payment_popup_closed',
  'payment_success',
  'start_clicked',
]);

// Events only the server records (so they cannot be forged from the browser).
const SERVER_EVENTS = new Set([
  'payment_initiated',
  'assessment_started',
  'assessment_completed',
  'assessment_failed',
]);

function track(type, fields = {}) {
  try {
    const { Event } = require('./db'); // lazy: keeps this module cheap to import
    if (!Event) return;
    const p = Event.create({ type, ...fields, at: new Date() });
    if (p && typeof p.catch === 'function') {
      p.catch(err => logger.debug('track failed', { type, error: err.message }));
    }
  } catch (err) {
    logger.debug('track failed', { type, error: err.message });
  }
}

module.exports = { track, CLIENT_EVENTS, SERVER_EVENTS };
