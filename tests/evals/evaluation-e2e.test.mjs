/**
 * End-to-end tests for the evaluation capture pipeline.
 *
 * The real runLiveEvaluation() runs with the real @supabase/supabase-js client against a local backend
 * (tests/evals/helpers/local-supabase.mjs) that applies the repository's SQL migrations (RLS, the 30/hour
 * quota) and executes the real research handler. Only the external LLM/Wikipedia providers are stubbed.
 * Checkpoints are real AES-256-GCM files. Nothing here contacts a live service or uses a secret.
 */
import test, {mock, afterEach, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createClient} from '@supabase/supabase-js';
import {runLiveEvaluation} from '../../scripts/evaluate-stack.mjs';
import {readEncryptedCheckpoint, writeEncryptedCheckpoint, V2_PREFIX} from '../../scripts/evaluation-checkpoint.mjs';
import {startLocalSupabase, PUBLISHABLE_KEY} from './helpers/local-supabase.mjs';

const KEY = 'ab'.repeat(32);
const EMAIL = 'eval@example.com';
const PASSWORD = 'a-long-eval-password';
const cases = JSON.parse(await readFile('evals/space-questions.json', 'utf8'));

beforeEach(() => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'warn', () => {});
  mock.method(console, 'error', () => {});
});
afterEach(() => mock.restoreAll());

async function withBackend(fn, backendOptions) {
  const dir = await mkdtemp(join(tmpdir(), 'spacemind-e2e-'));
  const backend = await startLocalSupabase(backendOptions);
  await backend.addUser({email: EMAIL, password: PASSWORD});
  const path = join(dir, 'checkpoint', 'latest-report.json');
  const envFor = (max, env = {}) => ({
    SUPABASE_URL: backend.url,
    SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    EVAL_EMAIL: EMAIL,
    EVAL_PASSWORD: PASSWORD,
    EVAL_BACKEND_REVISION: 'research-fn e2e; bundle=local',
    EVAL_CHECKPOINT_KEY: KEY,
    EVAL_CHECKPOINT_PATH: path,
    EVAL_MAX_QUESTIONS: String(max),
    GITHUB_SHA: 'e2e-sha',
    ...env,
  });
  const ctx = {
    backend,
    dir,
    path,
    envFor,
    /** One restart of the real pipeline entry point. */
    async run(max, {env, ...rest} = {}) {
      const info = {};
      const report = await runLiveEvaluation({
        env: envFor(max, env),
        expectedBase: backend.url,
        maxQuestions: max,
        writeDiagnostic: async () => {},
        sleep: async () => {},
        maxAttemptsPerQuestion: 2, // production sets EVAL_MAX_ATTEMPTS_PER_QUESTION=2
        onRunInfo: value => Object.assign(info, value),
        ...rest,
      }).catch(error => {
        error.info = info;
        throw error;
      });
      return {report, info};
    },
    async checkpoint() {
      return readEncryptedCheckpoint(path, {checkpointKey: KEY});
    },
    async counts() {
      const report = await readEncryptedCheckpoint(path, {checkpointKey: KEY});
      const ok = report.results.filter(row => typeof row.answer === 'string' && row.answer && !row.error);
      return {ok: ok.length, failed: report.results.filter(row => row.error).length, ids: ok.map(row => row.id), report};
    },
    async dbCount(table) {
      return (await backend.query(`select count(*)::int as n from ${table}`)).rows[0].n;
    },
  };
  try {
    return await fn(ctx);
  } finally {
    await backend.close();
    await rm(dir, {recursive: true, force: true});
  }
}
const failFor = (indexes, response) => {
  const bad = new Set(indexes.map(index => cases[index].question));
  return async ({question}) => (bad.has(question) ? response : undefined);
};

test('20 -> restart -> 20 -> restart -> 10 captures exactly 50 unique genuine answers with no duplicate requests', () =>
  withBackend(async ctx => {
    const seen = [];
    for (const [batch, restored] of [[20, 0], [20, 20], [10, 40]]) {
      const {report, info} = await ctx.run(batch);
      seen.push((await ctx.counts()).ok);
      assert.equal(info.captured, batch);
      assert.equal(report.resume_history.at(-1).restored_successes, restored, 'each restart restores exactly what the last run saved');
      await ctx.backend.advanceHour(); // hourly schedule: the 30/hour quota window resets between runs
    }
    assert.deepEqual(seen, [20, 40, 50]);

    const {ids, report} = await ctx.counts();
    assert.equal(ids.length, 50);
    assert.equal(new Set(ids).size, 50);
    assert.deepEqual([...ids].sort(), cases.map(item => item.id).sort());
    assert.equal(report.capture_complete, true);
    assert.equal(report.status, 'awaiting_independent_review');
    for (const row of report.results) {
      assert.ok(row.answer.length > 20 && !row.error, row.id);
      assert.equal(row.review_valid, false, 'answers are never self-graded');
    }
    // Every question reached the research function exactly once, and its answer is the one stored server-side.
    assert.equal(ctx.backend.stats.functionCalls, 50);
    assert.ok([...ctx.backend.stats.perQuestion.values()].every(count => count === 1));
    assert.equal(await ctx.dbCount('messages'), 50);
    assert.equal(await ctx.dbCount('chats'), 50, 'no orphan or leftover chats');
    for (const row of report.results) {
      const stored = await ctx.backend.query('select answer from messages where chat_id=$1', [row.chat_id]);
      assert.equal(stored.rows[0].answer, row.answer, `${row.id} readback`);
    }
    // The checkpoint on disk is encrypted v2, never plaintext.
    const raw = await readFile(ctx.path, 'utf8');
    assert.ok(raw.startsWith(V2_PREFIX));
    assert.ok(!raw.includes(report.results[0].answer.slice(0, 20)) && !raw.includes('"results"'));
  }));

test('a hard process kill (SIGKILL) mid-run leaves a valid checkpoint and resumes to 50 unique answers', () =>
  withBackend(async ctx => {
    const child = spawn(process.execPath, ['tests/evals/helpers/run-live-child.mjs'], {
      cwd: process.cwd(),
      env: {...process.env, ...ctx.envFor(25)},
      stdio: 'ignore',
    });
    const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({code, signal})));
    const deadline = Date.now() + 90_000;
    while (ctx.backend.stats.perQuestion.size < 8 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
    assert.ok(ctx.backend.stats.perQuestion.size >= 8, 'child reached the 8th question before the deadline');
    child.kill('SIGKILL');
    assert.equal((await exited).signal, 'SIGKILL');

    // The file on disk is complete and decryptable, whatever instant the process died.
    const interrupted = await ctx.counts();
    assert.ok(interrupted.ok >= 6 && interrupted.ok <= 8, `captured before kill: ${interrupted.ok}`);
    assert.equal(new Set(interrupted.ids).size, interrupted.ok);

    // Restart (an hour later) until finished.
    for (let i = 0; i < 4 && (await ctx.counts()).ok < 50; i++) {
      await ctx.backend.advanceHour();
      await ctx.run(25);
    }
    const {ids, report} = await ctx.counts();
    assert.equal(ids.length, 50);
    assert.equal(new Set(ids).size, 50);
    assert.equal(report.capture_complete, true);
    // At most the single in-flight question at the instant of the kill was asked twice.
    const repeated = [...ctx.backend.stats.perQuestion.values()].filter(count => count > 1);
    assert.ok(repeated.length <= 1 && repeated.every(count => count === 2), `repeated requests: ${repeated}`);
    assert.equal((await readdir(join(ctx.dir, 'checkpoint'))).includes('latest-report.json'), true);
  }));

test('a transient HTTP 503 is retried within the run, with backoff, and recorded in the attempt history', () =>
  withBackend(async ctx => {
    const delays = [];
    const {question} = cases[0];
    ctx.backend.hooks.function = async ({question: asked, perQuestion}) =>
      asked === question && perQuestion === 1 ? {status: 503, body: {detail: 'cold start'}} : undefined;
    const {info} = await ctx.run(3, {sleep: async ms => void delays.push(ms)});
    const {report} = await ctx.counts();
    const row = report.results[0];
    assert.equal(info.captured, 3);
    assert.deepEqual(row.attempts.map(a => a.status), [503, 200]);
    assert.equal(row.attempts[0].detail, 'cold start');
    assert.equal(row.failure_count, undefined, 'a retried-and-recovered question is not a failure');
    assert.equal(row.attempt_history.length, 2);
    assert.equal(delays.length, 1);
    assert.ok(delays[0] >= 2000 && delays[0] < 2500, `backoff ${delays[0]}`);
    assert.equal(await ctx.dbCount('chats'), 3, 'the failed attempt left no orphan chat');
  }));

test('a request that hangs is aborted at the timeout and retried', () =>
  withBackend(async ctx => {
    const {question} = cases[0];
    ctx.backend.hooks.function = async ({question: asked, perQuestion}) => (asked === question && perQuestion === 1 ? 'hang' : undefined);
    await ctx.run(1, {requestTimeoutMs: 400});
    const row = (await ctx.counts()).report.results[0];
    assert.equal(row.attempts[0].error, 'Evaluation request failed or timed out.');
    assert.equal(row.attempts[0].detail, 'request timed out');
    assert.equal(row.attempts[1].status, 200);
    assert.ok(row.answer);
  }));

test('client errors are not retried and the server detail is kept for diagnosis', () =>
  withBackend(async ctx => {
    ctx.backend.hooks.function = failFor([0], {status: 400, body: {detail: 'Question is too long.'}});
    const {info} = await ctx.run(2);
    const {report} = await ctx.counts();
    assert.equal(info.failed, 1);
    assert.equal(ctx.backend.stats.perQuestion.get(cases[0].question), 1, 'HTTP 400 is not retried');
    assert.equal(report.results[0].error, 'Research HTTP 400');
    assert.equal(report.results[0].error_detail, 'Question is too long.');
    assert.equal(report.results[0].failure_count, 1);
  }));

test('persistently failing questions cannot starve the rest: healthy ones finish, failing ones are parked, and the run fails loudly', () =>
  withBackend(async ctx => {
    ctx.backend.hooks.function = failFor([0, 1, 2, 3, 4], {status: 500, body: {detail: 'boom'}});
    const progress = [];
    let finalError;
    for (let run = 1; run <= 20; run++) {
      try {
        await ctx.run(5);
      } catch (error) {
        finalError = error;
        break;
      } finally {
        progress.push((await ctx.counts()).ok);
        await ctx.backend.advanceHour();
      }
    }
    // The first run spends its five slots on the failing questions; every later run captures five new ones.
    assert.deepEqual(progress.slice(0, 10), [0, 5, 10, 15, 20, 25, 30, 35, 40, 45]);
    assert.ok(finalError, 'the run that can no longer progress must fail, not loop silently');
    assert.match(finalError.message, /cannot progress: 5 question\(s\)/);
    assert.deepEqual(finalError.info.blocked.sort(), cases.slice(0, 5).map(item => item.id).sort());
    const {report, ok} = await ctx.counts();
    assert.equal(ok, 45);
    for (const row of report.results.filter(row => row.error)) {
      assert.equal(row.failure_count, 5);
      assert.equal(row.error_detail, 'boom');
      assert.ok(row.attempt_history.length >= 5);
    }
  }));

test('quota exhaustion (two HTTP 429s in a row) stops the batch instead of burning it, then resumes next hour', () =>
  withBackend(async ctx => {
    const first = await ctx.run(25);
    assert.equal(first.info.captured, 25);
    const second = await ctx.run(25); // the real quota function allows 30 requests per hour in total
    assert.equal(second.info.stop_reason, 'quota_exhausted');
    assert.equal(second.info.captured, 5);
    const mid = await ctx.counts();
    assert.equal(mid.ok, 30);
    assert.equal(mid.failed, 1, 'only the first 429 is recorded against a question');
    assert.equal(mid.report.results.find(row => row.error).error, 'Research HTTP 429');
    assert.equal(ctx.backend.stats.functionCalls, 32, 'the run stopped on the second consecutive 429 instead of burning the rest of its batch');
    await ctx.backend.advanceHour();
    await ctx.run(25);
    const done = await ctx.counts();
    assert.equal(done.ok, 50);
    assert.equal(new Set(done.ids).size, 50);
  }));


test('the run stops starting questions when the time budget is spent so the checkpoint can still be uploaded', () =>
  withBackend(async ctx => {
    let clock = 0;
    ctx.backend.hooks.function = async () => void (clock += 300_000); // each request "takes" five minutes
    const {info} = await ctx.run(10, {nowMs: () => clock, timeBudgetMs: 15 * 60_000});
    assert.equal(info.stop_reason, 'time_budget');
    assert.ok(info.captured >= 2 && info.captured < 10, `captured ${info.captured}`);
    assert.equal((await ctx.counts()).ok, info.captured);
  }));

test('an already-complete evaluation makes no sign-in, no backend request and does not touch the checkpoint', () =>
  withBackend(async ctx => {
    await ctx.run(25);
    await ctx.backend.advanceHour();
    await ctx.run(25);
    const sha = async () => createHash('sha256').update(await readFile(ctx.path)).digest('hex');
    const before = {file: await sha(), signIns: ctx.backend.stats.tokenGrants, calls: ctx.backend.stats.functionCalls, rest: ctx.backend.stats.restCalls};
    const {info} = await ctx.run(5);
    assert.equal(info.stop_reason, 'already_complete');
    assert.equal(info.complete, true);
    assert.equal(info.changed, false);
    assert.deepEqual({file: await sha(), signIns: ctx.backend.stats.tokenGrants, calls: ctx.backend.stats.functionCalls, rest: ctx.backend.stats.restCalls}, before);
  }));

test('encryption configuration failures stop the run before any network call', () =>
  withBackend(async ctx => {
    for (const bad of [undefined, '', 'short', 'zz'.repeat(32), 'ab'.repeat(31)]) {
      const env = bad === undefined ? {EVAL_CHECKPOINT_KEY: ''} : {EVAL_CHECKPOINT_KEY: bad};
      await assert.rejects(ctx.run(5, {env}), /EVAL_CHECKPOINT_KEY/);
    }
    assert.equal(ctx.backend.stats.tokenGrants, 0);
    assert.equal(ctx.backend.stats.functionCalls, 0);
    await assert.rejects(readFile(ctx.path), {code: 'ENOENT'}, 'nothing was written');
  }));

test('a checkpoint write failure stops the run immediately, keeps the prior checkpoint valid, and the lost answer is re-captured without duplicates', () =>
  withBackend(async ctx => {
    let writes = 0;
    const flaky = async (path, report, key) => {
      if (++writes === 3) throw new Error('disk full');
      return writeEncryptedCheckpoint(path, report, key);
    };
    await assert.rejects(ctx.run(5, {writeCheckpoint: flaky}), /disk full/);
    assert.equal(ctx.backend.stats.functionCalls, 3, 'no further questions were asked after the failed write');
    const interrupted = await ctx.counts();
    assert.equal(interrupted.ok, 2, 'only the two durably saved answers count');
    assert.equal((await readdir(join(ctx.dir, 'checkpoint'))).filter(name => name.endsWith('.tmp')).length, 0, 'no temp file left behind');

    await ctx.backend.advanceHour();
    for (let i = 0; i < 3 && (await ctx.counts()).ok < 50; i++) {
      await ctx.run(25);
      await ctx.backend.advanceHour();
    }
    const done = await ctx.counts();
    assert.equal(done.ok, 50);
    assert.equal(new Set(done.ids).size, 50);
    const repeated = [...ctx.backend.stats.perQuestion.values()].filter(count => count > 1);
    assert.deepEqual(repeated, [2], 'only the question whose answer could not be saved was asked twice');
  }));

test('corrupted, truncated, plaintext or wrongly keyed checkpoints stop the run with a clear error and are never overwritten', () =>
  withBackend(async ctx => {
    await ctx.run(5);
    const good = await readFile(ctx.path, 'utf8');
    const signIns = ctx.backend.stats.tokenGrants;
    const flipped = good.slice(0, -12) + (good.at(-12) === 'A' ? 'B' : 'A') + good.slice(-11);
    const cases2 = [
      ['one flipped byte', flipped, /could not be authenticated.*corrupted/s],
      ['truncated file', good.slice(0, V2_PREFIX.length + 20), /truncated/],
      ['plaintext JSON', JSON.stringify({schema_version: 2, results: []}), /invalid or unsupported/],
      ['empty file', '', /invalid or unsupported/],
    ];
    for (const [label, content, expected] of cases2) {
      await writeFile(ctx.path, content);
      await assert.rejects(ctx.run(5), error => expected.test(error.message) && /no new baseline was started/.test(error.message), label);
      assert.equal(await readFile(ctx.path, 'utf8'), content, `${label}: file untouched`);
    }
    await writeFile(ctx.path, good);
    await assert.rejects(ctx.run(5, {env: {EVAL_CHECKPOINT_KEY: 'cd'.repeat(32)}}), /could not be authenticated: wrong EVAL_CHECKPOINT_KEY/);
    assert.equal(ctx.backend.stats.tokenGrants, signIns, 'no sign-in happened for any unusable checkpoint');
    // The untouched good checkpoint still resumes.
    await ctx.run(5);
    assert.equal((await ctx.counts()).ok, 10);
  }));

test('sign-in failures name the cause without exposing credentials and write nothing', () =>
  withBackend(async ctx => {
    const secret = 'wrong-password-123456';
    await assert.rejects(ctx.run(5, {env: {EVAL_PASSWORD: secret}}), error => {
      assert.match(error.message, /sign-in failed \(400 invalid_credentials\)/);
      assert.ok(!error.message.includes(secret) && !error.message.includes(PASSWORD));
      return true;
    });
    await assert.rejects(readFile(ctx.path), {code: 'ENOENT'});
  }));

test('a changed backend revision starts a clean baseline instead of mixing answers from different deployments', () =>
  withBackend(async ctx => {
    await ctx.run(5);
    const {report} = await ctx.run(5, {env: {EVAL_BACKEND_REVISION: 'research-fn e2e; bundle=NEW'}});
    assert.match(report.resume_history.at(-1).reason, /does not match.*backend_revision/);
    assert.equal(report.backend_revision, 'research-fn e2e; bundle=NEW');
    assert.equal((await ctx.counts()).ok, 5, 'old answers were not carried over');
  }));

test('row-level security isolates the evaluation account: another user cannot read its saved answers', () =>
  withBackend(async ctx => {
    await ctx.run(3);
    await ctx.backend.addUser({email: 'other@example.com', password: 'another-long-password'});
    const other = createClient(ctx.backend.url, PUBLISHABLE_KEY, {auth: {persistSession: false, autoRefreshToken: false}});
    assert.equal((await other.auth.signInWithPassword({email: 'other@example.com', password: 'another-long-password'})).error, null);
    assert.deepEqual((await other.from('messages').select('id,answer')).data, []);
    assert.deepEqual((await other.from('chats').select('id')).data, []);
  }));
