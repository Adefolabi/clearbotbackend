'use strict';

const { test, beforeEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let restoreEnv;
before(h.listen);
after(h.close);
beforeEach(() => {
  h.Run.reset();
  h.FreeTester.reset();
  h.bot.calls.length = 0;
  h.bot.hang = false;
  restoreEnv?.();
  restoreEnv = h.withEnv({
    PAYSTACK_SECRET_KEY: 'sk_test_x', NODE_ENV: 'test', PAYMENTS_PAUSED: undefined,
    FREE_MATRICS: 'BU22CSC2001,BU22CSC2002,BU22CSC2003',
  });
});

// A hanging run keeps its matric locked, so each test uses its own.
const start = matricNumber => h.request('POST', '/api/assessment/start', {
  matricNumber, password: 'secret1', campus: 'Iwo Campus', defaultRating: 3,
});
const status = id => h.request('GET', `/api/assessment/status/${id}`);

test('status reports a run in progress', async () => {
  h.bot.hang = true;
  const { body: { jobId } } = await start('BU22CSC2001');
  const r = await status(jobId);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'running');
  assert.ok(r.body.startedAt);
  assert.equal(r.body.summary, undefined);
});

test('status reports a finished run with its summary', async () => {
  const { body: { jobId } } = await start('BU22CSC2002');
  h.jobManager().emit(jobId, { type: 'complete', summary: { completed: 6, skipped: 1, failed: 0 } });
  const r = await status(jobId);
  assert.equal(r.body.status, 'done');
  assert.deepEqual(r.body.summary, { completed: 6, skipped: 1, failed: 0 });
});

test('status reports a run that ended without completing as error', async () => {
  const { body: { jobId } } = await start('BU22CSC2003'); // stub bot marks it done without a complete event
  const r = await status(jobId);
  assert.equal(r.body.status, 'error');
});

test('status returns 404 for unknown or malformed ids', async () => {
  assert.equal((await status('3f2b8c1e-aaaa-bbbb-cccc-1234567890ab')).status, 404);
  assert.equal((await status('not-a-uuid')).status, 404);
});
