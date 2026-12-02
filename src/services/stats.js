'use strict';

// Pure aggregation for the admin dashboard: raw events + Run records in, summary out.
// Kept free of DB access so it can be unit-tested directly.

const { AMOUNT_KOBO } = require('../utils/pricing');

const DAY_MS = 24 * 60 * 60 * 1000;
const WAT_OFFSET_MS = 60 * 60 * 1000; // Nigeria is UTC+1, no DST

// "YYYY-MM-DD" in West Africa Time.
function dayKey(date) {
  return new Date(new Date(date).getTime() + WAT_OFFSET_MS).toISOString().slice(0, 10);
}

function computeStats(events, runs, { days = 30, now = new Date() } = {}) {
  const nowMs = new Date(now).getTime();

  // ── Funnel: distinct anonymous browsers (sid) reaching each step ───────────
  const sets = {
    visitors: new Set(), loginView: new Set(), login: new Set(), payScreen: new Set(), popupOpened: new Set(),
    popupClosed: new Set(), paymentSuccess: new Set(), configure: new Set(),
    startClicked: new Set(), running: new Set(), done: new Set(),
  };
  const pathToSet = {
    '/login': 'loginView', '/pay': 'payScreen', '/configure': 'configure',
    '/running': 'running', '/done': 'done',
  };

  const startedJobs   = new Map(); // jobId -> { free, dryRun }
  const completedJobs = new Map(); // jobId -> { completed, skipped, failed }
  const failedJobs    = new Map(); // jobId -> reason
  const failReasons   = new Map();
  const popupOpenedMatrics = new Set();
  const popupClosedMatrics = new Set();

  const dailyVisitors = new Map(); // day -> Set(sid)
  const dailyDone     = new Map(); // day -> completed assessments (non-dry)

  for (const e of events) {
    const sid = e.sid;
    switch (e.type) {
      case 'page_view': {
        if (!sid) break;
        sets.visitors.add(sid);
        const day = dayKey(e.at);
        if (!dailyVisitors.has(day)) dailyVisitors.set(day, new Set());
        dailyVisitors.get(day).add(sid);
        const key = pathToSet[e.meta?.path];
        if (key) sets[key].add(sid);
        break;
      }
      case 'login_submitted':       if (sid) sets.login.add(sid); break;
      case 'payment_popup_opened':
        if (sid) sets.popupOpened.add(sid);
        if (e.matric) popupOpenedMatrics.add(e.matric);
        break;
      case 'payment_popup_closed':
        if (sid) sets.popupClosed.add(sid);
        if (e.matric) popupClosedMatrics.add(e.matric);
        break;
      case 'payment_success':       if (sid) sets.paymentSuccess.add(sid); break;
      case 'start_clicked':         if (sid) sets.startClicked.add(sid); break;
      case 'assessment_started':
        if (e.jobId) startedJobs.set(e.jobId, { free: !!e.meta?.free, dryRun: !!e.meta?.dryRun });
        break;
      case 'assessment_completed':
        if (e.jobId) completedJobs.set(e.jobId, e.meta || {});
        break;
      case 'assessment_failed':
        if (e.jobId && !failedJobs.has(e.jobId)) {
          const reason = e.meta?.reason || 'Unknown';
          failedJobs.set(e.jobId, reason);
          failReasons.set(reason, (failReasons.get(reason) || 0) + 1);
        }
        break;
      default: break;
    }
  }

  // ── Assessments (server truth, dry runs excluded) ──────────────────────────
  const realStarted = [...startedJobs.entries()].filter(([, v]) => !v.dryRun);
  const realIds     = new Set(realStarted.map(([id]) => id));
  const completedIds = [...completedJobs.keys()].filter(id => realIds.has(id));
  const failedIds    = [...failedJobs.keys()].filter(id => realIds.has(id) && !completedJobs.has(id));
  let coursesAssessed = 0;
  for (const id of completedIds) coursesAssessed += Number(completedJobs.get(id).completed) || 0;

  for (const id of completedIds) {
    const ev = events.find(e => e.type === 'assessment_completed' && e.jobId === id);
    if (ev) {
      const day = dayKey(ev.at);
      dailyDone.set(day, (dailyDone.get(day) || 0) + 1);
    }
  }

  // ── Payments (server truth from Run records) ───────────────────────────────
  const paidRuns   = runs.filter(r => r.paid);
  const unpaidRuns = runs.filter(r => !r.paid);
  const dailyPaid  = new Map();
  for (const r of paidRuns) {
    const day = dayKey(r.paidAt || r.createdAt);
    dailyPaid.set(day, (dailyPaid.get(day) || 0) + 1);
  }

  const stoppedAtPayment = unpaidRuns
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 25)
    .map(r => ({
      matricNumber: r.matricNumber,
      at:           r.createdAt,
      openedPopup:  popupOpenedMatrics.has(r.matricNumber),
      closedPopup:  popupClosedMatrics.has(r.matricNumber),
    }));

  // ── Daily series, oldest → newest ──────────────────────────────────────────
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = dayKey(nowMs - i * DAY_MS);
    series.push({
      day,
      visitors:  dailyVisitors.get(day)?.size || 0,
      paid:      dailyPaid.get(day) || 0,
      completed: dailyDone.get(day) || 0,
    });
  }

  // ── Recent activity (everything except page views) ─────────────────────────
  const recent = events
    .filter(e => e.type !== 'page_view')
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 30)
    .map(e => ({ type: e.type, matric: e.matric || null, at: e.at, meta: e.meta || null }));

  return {
    days,
    generatedAt: new Date(nowMs).toISOString(),
    funnel: [
      { key: 'visitors',       label: 'Visited the site',         count: sets.visitors.size },
      { key: 'loginView',      label: 'Reached login',            count: sets.loginView.size },
      { key: 'login',          label: 'Submitted login',          count: sets.login.size },
      { key: 'payScreen',      label: 'Reached payment page',     count: sets.payScreen.size },
      { key: 'popupOpened',    label: 'Opened payment popup',     count: sets.popupOpened.size },
      { key: 'paymentSuccess', label: 'Completed payment',        count: sets.paymentSuccess.size },
      { key: 'startClicked',   label: 'Started the bot',          count: sets.startClicked.size },
      { key: 'done',           label: 'Reached finish screen',    count: sets.done.size },
    ],
    payments: {
      initiated:    runs.length,
      paid:         paidRuns.length,
      incomplete:   unpaidRuns.length,
      revenueKobo:  paidRuns.length * AMOUNT_KOBO,
      popupOpened:  sets.popupOpened.size,
      popupClosedWithoutPaying: [...sets.popupClosed].filter(s => !sets.paymentSuccess.has(s)).length,
    },
    assessments: {
      started:        realStarted.length,
      completed:      completedIds.length,
      failed:         failedIds.length,
      inProgress:     Math.max(0, realStarted.length - completedIds.length - failedIds.length),
      free:           realStarted.filter(([, v]) => v.free).length,
      coursesAssessed,
    },
    topFailures: [...failReasons.entries()]
      .sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([reason, count]) => ({ reason, count })),
    stoppedAtPayment,
    series,
    recent,
  };
}

module.exports = { computeStats, dayKey };
