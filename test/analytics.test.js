'use strict';

const { test, beforeEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { computeStats } = require('../src/services/stats');

const ADMIN = 'admin-secret-value';
const auth  = { 'X-Admin-Secret': ADMIN };
const SID   = 'abc12345-def6';

let restoreEnv;
before(h.listen);
after(h.close);
beforeEach(() => {
  h.Run.reset();
  h.Event.reset();
  h.FreeTester.reset();
  h.bot.hang = false;
  restoreEnv?.();
  restoreEnv = h.withEnv({ ADMIN_SECRET: ADMIN, PAYSTACK_SECRET_KEY: 'sk_test_x', NODE_ENV: 'test', FREE_MATRICS: undefined });
});

const flush = () => new Promise(r => setImmediate(r));

// ─── POST /api/track ──────────────────────────────────────────────────────────

test('track records a whitelisted page view', async () => {
  const res = await h.request('POST', '/api/track', { type: 'page_view', sid: SID, path: '/pay' });
  assert.equal(res.status, 204);
  await flush();
  assert.equal(h.Event.docs.length, 1);
  assert.deepEqual(h.Event.docs[0].meta, { path: '/pay' });
  assert.equal(h.Event.docs[0].sid, SID);
});

test('track rejects unknown types, server-only types, bad sids and bad paths', async () => {
  assert.equal((await h.request('POST', '/api/track', { type: 'nope', sid: SID })).status, 400);
  assert.equal((await h.request('POST', '/api/track', { type: 'assessment_completed', sid: SID })).status, 400);
  assert.equal((await h.request('POST', '/api/track', { type: 'payment_success', sid: 'x' })).status, 400);
  assert.equal((await h.request('POST', '/api/track', { type: 'page_view', sid: SID, path: 'http://evil' })).status, 400);
  assert.equal(h.Event.docs.length, 0);
});

test('track keeps a valid matric and drops an invalid one; never stores extra fields', async () => {
  await h.request('POST', '/api/track', { type: 'payment_popup_opened', sid: SID, matric: 'bu22csc1081', password: 'secret' });
  await h.request('POST', '/api/track', { type: 'payment_popup_closed', sid: SID, matric: 'not-a-matric' });
  await flush();
  assert.equal(h.Event.docs[0].matric, 'BU22CSC1081');
  assert.equal(h.Event.docs[1].matric, undefined);
  assert.ok(!JSON.stringify(h.Event.docs).includes('secret'));
});

test('a failing event store never breaks the request', async () => {
  h.Event.fail = true;
  const res = await h.request('POST', '/api/track', { type: 'page_view', sid: SID, path: '/' });
  assert.equal(res.status, 204);
});

// ─── Server-side events ───────────────────────────────────────────────────────

test('starting a free-tester run records assessment_started', async () => {
  const restore = h.withEnv({ FREE_MATRICS: 'BU22CSC1081' });
  const res = await h.request('POST', '/api/assessment/start', {
    matricNumber: 'BU22CSC1081', password: 'secret1', campus: 'Iwo Campus', defaultRating: 4,
  });
  restore();
  assert.equal(res.status, 200);
  await flush();
  const ev = h.Event.docs.find(e => e.type === 'assessment_started');
  assert.ok(ev);
  assert.equal(ev.jobId, res.body.jobId);
  assert.equal(ev.meta.free, true);
  assert.ok(!JSON.stringify(h.Event.docs).includes('secret1'));
});

// ─── /api/admin/stats ─────────────────────────────────────────────────────────

test('stats requires the admin secret', async () => {
  assert.equal((await h.request('GET', '/api/admin/stats')).status, 401);
  assert.equal((await h.request('GET', '/api/admin/stats', undefined, { 'X-Admin-Secret': 'bad' })).status, 401);
});

test('stats returns the funnel, payments and drop-offs', async () => {
  const now = new Date();
  const ev = (type, extra = {}) => h.Event.docs.push({ type, at: now, ...extra });
  const pv = (sid, path) => ev('page_view', { sid, meta: { path } });

  // 3 browsers visit; 2 reach /pay; 1 opens the popup and pays; 1 opens and closes.
  pv('s1-aaaaaaaa', '/'); pv('s2-aaaaaaaa', '/'); pv('s3-aaaaaaaa', '/');
  pv('s1-aaaaaaaa', '/login'); pv('s2-aaaaaaaa', '/login');
  pv('s1-aaaaaaaa', '/pay'); pv('s2-aaaaaaaa', '/pay');
  ev('payment_popup_opened', { sid: 's1-aaaaaaaa', matric: 'BU22CSC1001' });
  ev('payment_success',      { sid: 's1-aaaaaaaa' });
  ev('payment_popup_opened', { sid: 's2-aaaaaaaa', matric: 'BU22CSC1002' });
  ev('payment_popup_closed', { sid: 's2-aaaaaaaa', matric: 'BU22CSC1002' });

  h.Run.docs.push(
    new h.Run({ matricNumber: 'BU22CSC1001', semester: h.SEMESTER, paid: true, paidAt: now }),
    new h.Run({ matricNumber: 'BU22CSC1002', semester: h.SEMESTER, paid: false }),
  );

  ev('assessment_started',   { jobId: 'j1', meta: { free: false, dryRun: false } });
  ev('assessment_completed', { jobId: 'j1', meta: { completed: 7, skipped: 1, failed: 0, dryRun: false } });
  ev('assessment_started',   { jobId: 'j2', meta: { free: true, dryRun: false } });
  ev('assessment_failed',    { jobId: 'j2', meta: { reason: 'Wrong matric number or password' } });
  ev('assessment_started',   { jobId: 'j3', meta: { free: true, dryRun: true } }); // dry run: ignored

  const res = await h.request('GET', '/api/admin/stats?days=7', undefined, auth);
  assert.equal(res.status, 200);
  const s = res.body;

  const f = Object.fromEntries(s.funnel.map(x => [x.key, x.count]));
  assert.equal(f.visitors, 3);
  assert.equal(f.loginView, 2);
  assert.equal(f.payScreen, 2);
  assert.equal(f.popupOpened, 2);
  assert.equal(f.paymentSuccess, 1);

  assert.equal(s.payments.initiated, 2);
  assert.equal(s.payments.paid, 1);
  assert.equal(s.payments.incomplete, 1);
  assert.equal(s.payments.revenueKobo, 150000);
  assert.equal(s.payments.popupClosedWithoutPaying, 1);

  assert.equal(s.assessments.started, 2);
  assert.equal(s.assessments.completed, 1);
  assert.equal(s.assessments.failed, 1);
  assert.equal(s.assessments.inProgress, 0);
  assert.equal(s.assessments.free, 1);
  assert.equal(s.assessments.coursesAssessed, 7);
  assert.deepEqual(s.topFailures, [{ reason: 'Wrong matric number or password', count: 1 }]);

  assert.equal(s.stoppedAtPayment.length, 1);
  assert.equal(s.stoppedAtPayment[0].matricNumber, 'BU22CSC1002');
  assert.equal(s.stoppedAtPayment[0].closedPopup, true);

  assert.equal(s.series.length, 7);
  const today = s.series[s.series.length - 1];
  assert.equal(today.visitors, 3);
  assert.equal(today.paid, 1);
  assert.equal(today.completed, 1);
});

test('computeStats copes with no data at all', () => {
  const s = computeStats([], [], { days: 3 });
  assert.equal(s.series.length, 3);
  assert.equal(s.payments.revenueKobo, 0);
  assert.equal(s.funnel[0].count, 0);
});
