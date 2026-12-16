import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runLiveEvaluation} from '../../scripts/evaluate-stack.mjs';
import {readEncryptedCheckpoint} from '../../scripts/evaluation-checkpoint.mjs';
import {completedCaseIds} from '../../scripts/evaluation-state.mjs';
import {HOUR_MS, windowStartMs, msUntilNextWindow, parseRetryAfter, computeBackoffMs, countRequestsInWindow} from '../../scripts/evaluation-quota.mjs';
import {KEY, cases, baseEnv, createBackend} from './helpers/eval-harness.mjs';

const T0 = Date.parse('2026-12-16T18:10:00.000Z'); // 18:10 UTC: 50 minutes left in the quota window

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'sm-quota-'));
  try {
    return await fn(join(dir, 'latest-report.json'));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
const load = path => readEncryptedCheckpoint(path, {checkpointKey: KEY});
function runner(backend, path, extra = {}, opts = {}) {
  const sleeps = [];
  let clock = T0;
  const promise = () =>
    runLiveEvaluation({
      env: baseEnv(path, {EVAL_QUOTA_PER_HOUR: '30', ...extra}),
      createClient: backend.createClient,
      fetchImpl: backend.fetchImpl,
      revisionHint: 'harness-sha',
      nowIso: () => new Date(clock).toISOString(),
      nowMs: () => clock,
      sleep: async ms => {
        sleeps.push(ms);
        clock += ms;
      },
      random: () => 0.5,
      ...opts,
    });
  return {sleeps, run: promise, setClock: value => (clock = value)};
}

test('window maths: hour boundaries, Retry-After seconds / HTTP date / garbage', () => {
  assert.equal(windowStartMs(T0), Date.parse('2026-12-16T18:00:00.000Z'));
  assert.equal(msUntilNextWindow(T0), 50 * 60_000);
  assert.equal(msUntilNextWindow(Date.parse('2026-12-16T19:00:00.000Z')), HOUR_MS);
  assert.equal(parseRetryAfter('120'), 120_000);
  assert.equal(parseRetryAfter(' 1.5 '), 1500);
  assert.equal(parseRetryAfter('Wed, 16 Dec 2026 18:11:00 GMT', T0), 60_000);
  assert.equal(parseRetryAfter('Wed, 16 Dec 2026 18:00:00 GMT', T0), 0, 'a date in the past is a zero wait');
  assert.equal(parseRetryAfter('soon'), null);
  assert.equal(parseRetryAfter(null), null);
  assert.equal(parseRetryAfter(''), null);
});

test('backoff is exponential, jittered, capped and deterministic under an injected random', () => {
  const lo = n => computeBackoffMs(n, {random: () => 0});
  const hi = n => computeBackoffMs(n, {random: () => 0.999999});
  assert.deepEqual([1, 2, 3, 4].map(lo), [1000, 2000, 4000, 8000]);
  assert.ok([1, 2, 3, 4].every(n => hi(n) >= lo(n) && hi(n) <= lo(n) * 2));
  assert.equal(lo(20), 30_000, 'capped at 60s, jitter keeps at least half');
  assert.ok(hi(20) <= 60_000);
});

test('ledger counts only requests that reached the server in this window and were not 429s', () => {
  const at = offset => new Date(T0 + offset).toISOString();
  const report = {
    results: [
      {id: 'a', attempt_history: [
        {at: at(-5 * 60_000), latency_ms: 800, status: 200},                  // counts
        {at: at(-70 * 60_000), latency_ms: 800, status: 200},                 // previous window
        {at: at(-1_000), latency_ms: 50, status: 429},                        // rejected by the quota: free
        {at: at(-2_000), latency_ms: null, status: null},                     // chat insert failed before the request
        {at: at(-3_000), latency_ms: 180_000, status: null},                  // timeout: the server may have spent quota
        {at: at(-4_000), latency_ms: 10, status: 503},                        // counts
      ]},
      {id: 'b', attempts: [{at: at(-6 * 60_000), latency_ms: 9, status: 200}]}, // legacy row without attempt_history
      {id: 'c'},
    ],
  };
  assert.equal(countRequestsInWindow(report, T0), 4);
  assert.equal(countRequestsInWindow(report, T0 + HOUR_MS), 0, 'a new window starts empty');
  assert.equal(countRequestsInWindow(null, T0), 0);
});

test('a spent window stops before any request or sign-in and leaves the checkpoint byte-identical', async () => {
  await withDir(async path => {
    const backend = createBackend();
    const r = runner(backend, path);
    await r.run(); // writes a checkpoint with 5 captured (EVAL_MAX_QUESTIONS 5)
    const before = (await import('node:fs/promises')).readFile(path);
    const calls = backend.state.liveCalls;
    const info = {};
    const tight = runner(backend, path, {EVAL_QUOTA_PER_HOUR: '5'}, {onRunInfo: v => Object.assign(info, v), timeBudgetMs: 60_000});
    await tight.run();
    assert.equal(info.stop_reason, 'quota_window_full');
    assert.equal(info.changed, false);
    assert.equal(backend.state.liveCalls, calls, 'no research request');
    assert.equal(Buffer.compare(await before, await (await import('node:fs/promises')).readFile(path)), 0, 'checkpoint untouched');
    assert.equal(completedCaseIds(await load(path)).size, 5, 'existing answers preserved');
  });
});

test('a spent window that resets inside the time budget is waited out once, then the run continues', async () => {
  await withDir(async path => {
    const backend = createBackend();
    const first = runner(backend, path);
    await first.run();
    const second = runner(backend, path, {EVAL_QUOTA_PER_HOUR: '5'}, {timeBudgetMs: 2 * HOUR_MS});
    await second.run();
    assert.equal(second.sleeps.length, 1);
    assert.ok(second.sleeps[0] >= 50 * 60_000 && second.sleeps[0] <= 50 * 60_000 + 6_000, `waited to the hour boundary: ${second.sleeps[0]}`);
    assert.equal(completedCaseIds(await load(path)).size, 10);
    assert.ok([...new Set(backend.state.answeredIds)].length === backend.state.answeredIds.length, 'no question answered twice');
  });
});

test('HTTP 429 is never charged to a question, the run stops, and the next window finishes the work without duplicates', async () => {
  await withDir(async path => {
    const target = cases[2].id;
    const backend = createBackend({script: (id, attempt) => (id === target && attempt === 1 ? 'http429' : null)});
    const info = {};
    await runner(backend, path, {}, {maxQuotaWaits: 0, onRunInfo: v => Object.assign(info, v)}).run();
    assert.equal(info.stop_reason, 'quota_exhausted');
    let report = await load(path);
    assert.equal(completedCaseIds(report).size, 2, 'the two questions before the 429 are saved');
    const row = report.results.find(item => item.id === target);
    assert.equal(row.error, undefined, 'no error row');
    assert.equal(row.failure_count, undefined, 'no failure charged');
    assert.equal(row.attempt_history[0].status, 429);
    assert.equal(backend.state.liveCalls, 3, 'one probe, no second 429 provoked');

    const next = runner(backend, path, {}, {maxQuotaWaits: 0});
    for (let i = 1; i <= 12; i += 1) {
      next.setClock(T0 + i * HOUR_MS); // one hourly run per quota window
      await next.run();
    }
    report = await load(path);
    assert.equal(completedCaseIds(report).size, 50);
    assert.equal(new Set(backend.state.answeredIds).size, backend.state.answeredIds.length, 'no duplicate answered requests');
  });
});

test('a 429 with Retry-After waits that long (bounded, once) and retries the same question without losing an attempt', async () => {
  await withDir(async path => {
    const target = cases[0].id;
    const backend = createBackend({script: (id, attempt) => (id === target && attempt === 1 ? 'http429-retry-after' : null)});
    const r = runner(backend, path, {EVAL_MAX_QUESTIONS: '3'}, {timeBudgetMs: 15 * 60_000});
    await r.run();
    assert.equal(r.sleeps.length, 1);
    assert.ok(r.sleeps[0] >= 120_000 && r.sleeps[0] < 123_000, `slept for Retry-After plus jitter: ${r.sleeps[0]}`);
    const report = await load(path);
    assert.equal(completedCaseIds(report).size, 3);
    assert.equal(report.results[0].failure_count, undefined);
    assert.deepEqual(report.results[0].attempt_history.map(a => a.status), [429, 200]);
  });
});

test('a Retry-After longer than the remaining time budget stops the run cleanly instead of sleeping', async () => {
  await withDir(async path => {
    const target = cases[1].id;
    const backend = createBackend({script: id => (id === target ? 'http429-retry-after' : null)});
    const info = {};
    const r = runner(backend, path, {}, {timeBudgetMs: 200_000, onRunInfo: v => Object.assign(info, v)});
    await r.run();
    assert.equal(info.stop_reason, 'quota_exhausted');
    assert.equal(r.sleeps.length, 0);
    assert.equal(completedCaseIds(await load(path)).size, 1);
  });
});

test('5xx Retry-After is honoured over a shorter backoff, and retries stay bounded by max attempts', async () => {
  await withDir(async path => {
    const target = cases[0].id;
    const backend = createBackend({script: (id, attempt) => (id === target && attempt <= 2 ? 'http503-retry-after' : null)});
    const r = runner(backend, path, {EVAL_MAX_QUESTIONS: '2', EVAL_MAX_ATTEMPTS_PER_QUESTION: '3'});
    await r.run();
    assert.equal(r.sleeps.length, 2);
    assert.ok(r.sleeps.every(ms => ms >= 9_000), `waited at least the server's 9s: ${r.sleeps}`);
    const report = await load(path);
    assert.deepEqual(report.results[0].attempt_history.map(a => a.status), [503, 503, 200]);
    assert.equal(backend.state.liveCalls, 4, '3 attempts for the first question + 1 for the second');
  });
});
