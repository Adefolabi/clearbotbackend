'use strict';

const { test, beforeEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

const ADMIN = 'admin-secret-value';
const auth  = { 'X-Admin-Secret': ADMIN };

let restoreEnv;
before(h.listen);
after(h.close);
beforeEach(() => {
  h.Run.reset();
  h.FreeTester.reset();
  h.PromoSetting.reset();
  h.FreeClaim.reset();
  h.bot.calls.length = 0;
  h.bot.hang = false;
  restoreEnv?.();
  restoreEnv = h.withEnv({
    ADMIN_SECRET: ADMIN, PAYSTACK_SECRET_KEY: 'sk_test_x', NODE_ENV: 'test',
    FREE_MATRICS: undefined, PAYMENTS_PAUSED: undefined,
  });
});

const setPromo = body => h.request('PUT', '/api/admin/promo', body, auth);
const start = matric => h.request('POST', '/api/assessment/start', {
  matricNumber: matric, password: 'secret1', campus: 'Iwo Campus', defaultRating: 3,
});
const initiate = matric => h.request('POST', '/api/payment/initiate', { matricNumber: matric });

test('admin promo endpoints need the secret and validate input', async () => {
  assert.equal((await h.request('GET', '/api/admin/promo')).status, 401);
  assert.equal((await h.request('PUT', '/api/admin/promo', { delta: 1 })).status, 401);
  assert.equal((await setPromo({})).status, 400);
  assert.equal((await setPromo({ freeLimit: 'ten' })).status, 400);
  assert.equal((await setPromo({ freeLimit: -1 })).status, 400);
  assert.equal((await setPromo({ active: 'yes' })).status, 400);
});

test('public promo endpoint shows remaining spots', async () => {
  await setPromo({ active: true, freeLimit: 3 });
  const r = await h.request('GET', '/api/promo');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { open: true, limit: 3, claimed: 0, remaining: 3, allFree: false });
});

test('first N students run free, then the paywall returns', async () => {
  await setPromo({ active: true, freeLimit: 2 });

  // While spots remain, payment is skipped.
  assert.equal((await initiate('BU22CSC1001')).body.alreadyPaid, true);

  assert.equal((await start('BU22CSC1001')).status, 200);
  assert.equal((await start('BU22CSC1002')).status, 200);
  assert.equal((await h.request('GET', '/api/promo')).body.remaining, 0);

  // Third student: no spot left, payment required.
  assert.equal((await start('BU22CSC1003')).status, 402);
  h.paystack.initialize = { status: true };
  const init = await initiate('BU22CSC1003');
  assert.notEqual(init.body.alreadyPaid, true);
  assert.equal((await h.request('GET', '/api/promo')).body.open, false);
});

test('a student who already holds a spot is not charged again or double-counted', async () => {
  await setPromo({ active: true, freeLimit: 1 });
  assert.equal((await start('BU22CSC1001')).status, 200);
  // Retry later with the same matric after the spots are gone.
  h.bot.hang = false;
  assert.equal((await start('BU22CSC1001')).status, 200);
  assert.equal((await h.request('GET', '/api/promo')).body.claimed, 1);
  assert.equal((await initiate('BU22CSC1001')).body.alreadyPaid, true);
});

test('someone who already paid does not consume a free spot', async () => {
  await setPromo({ active: true, freeLimit: 5 });
  h.Run.docs.push(new h.Run({ matricNumber: 'BU22CSC1001', semester: h.SEMESTER, paid: true }));
  assert.equal((await start('BU22CSC1001')).status, 200);
  assert.equal((await h.request('GET', '/api/promo')).body.claimed, 0);
});

test('admin can raise and lower the count, and delta cannot go below zero', async () => {
  await setPromo({ active: true, freeLimit: 20 });
  assert.equal((await setPromo({ delta: 5 })).body.limit, 25);
  assert.equal((await setPromo({ delta: -10 })).body.limit, 15);
  assert.equal((await setPromo({ delta: -100 })).body.limit, 0);
  assert.equal((await setPromo({ freeLimit: 7 })).body.limit, 7);
});

test('ending the offer from the dashboard starts charging immediately', async () => {
  await setPromo({ active: true, freeLimit: 10 });
  assert.equal((await initiate('BU22CSC1001')).body.alreadyPaid, true);

  const off = await setPromo({ active: false });
  assert.equal(off.body.active, false);
  assert.equal((await start('BU22CSC1002')).status, 402);
  assert.equal((await h.request('GET', '/api/promo')).body.open, false);
});

test('promo fails closed on a database error', async () => {
  await setPromo({ active: true, freeLimit: 10 });
  h.PromoSetting.fail = true;
  assert.equal((await start('BU22CSC1001')).status, 402);
  const r = await h.request('GET', '/api/promo');
  assert.equal(r.body.open, false);
});

test('PAYMENTS_PAUSED still opens everything and is flagged to the dashboard', async () => {
  restoreEnv(); restoreEnv = h.withEnv({ PAYMENTS_PAUSED: 'true', ADMIN_SECRET: ADMIN, PAYSTACK_SECRET_KEY: 'sk_test_x', NODE_ENV: 'test' });
  assert.equal((await h.request('GET', '/api/promo')).body.allFree, true);
  assert.equal((await h.request('GET', '/api/admin/promo', undefined, auth)).body.paymentsPausedEnv, true);
});

test('admin promo view lists who holds a spot', async () => {
  await setPromo({ active: true, freeLimit: 5 });
  await start('BU22CSC1001');
  const r = await h.request('GET', '/api/admin/promo', undefined, auth);
  assert.equal(r.body.claimed, 1);
  assert.equal(r.body.claims[0].matricNumber, 'BU22CSC1001');
});
