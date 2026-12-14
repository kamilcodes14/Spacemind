import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runLiveEvaluation} from '../../scripts/evaluate-stack.mjs';
import {readEncryptedCheckpoint} from '../../scripts/evaluation-checkpoint.mjs';
import {completedCaseIds} from '../../scripts/evaluation-state.mjs';
import {KEY, PROJECT, cases, baseEnv, createBackend} from './helpers/eval-harness.mjs';

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'sm-res-'));
  try {
    return await fn(join(dir, 'latest-report.json'));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
const load = path => readEncryptedCheckpoint(path, {checkpointKey: KEY});
const run = (backend, path, extra = {}, opts = {}) =>
  runLiveEvaluation({
    env: baseEnv(path, extra),
    createClient: backend.createClient,
    fetchImpl: backend.fetchImpl,
    revisionHint: 'harness-sha',
    ...opts,
  });

test('persistently failing questions cannot starve the rest of the 50-question baseline', async () => {
  await withDir(async path => {
    const stuck = new Set(cases.slice(0, 5).map(item => item.id));
    const backend = createBackend({script: id => (stuck.has(id) ? 'http500' : null)});
    for (let i = 0; i < 12; i += 1) await run(backend, path);
    const report = await load(path);
    assert.equal(completedCaseIds(report).size, 45, 'all 45 healthy questions must complete');
    for (const id of stuck) {
      const row = report.results.find(r => r.id === id);
      assert.match(row.error, /Research HTTP 500/);
    }
    assert.equal(report.capture_complete, false);
  });
});

test('20 → restart → 20 → restart → 10 yields exactly 50 unique answers with no repeated live calls', async () => {
  await withDir(async path => {
    const backend = createBackend();
    const sizes = [];
    for (const batch of [20, 20, 10]) {
      // A brand-new client and runner per "restart"; only the encrypted checkpoint survives.
      await run(backend, path, {EVAL_MAX_QUESTIONS: String(batch)}, {maxQuestions: batch});
      sizes.push(completedCaseIds(await load(path)).size);
    }
    assert.deepEqual(sizes, [20, 40, 50]);
    const report = await load(path);
    assert.equal(report.results.length, 50);
    assert.deepEqual(new Set(report.results.map(r => r.id)), new Set(cases.map(c => c.id)));
    assert.equal(report.results.every(r => !r.error && r.answer.trim()), true);
    assert.equal(new Set(report.results.map(r => r.answer)).size, 50, 'answers are distinct per question');
    assert.equal(report.capture_complete, true);
    assert.equal(report.status, 'awaiting_independent_review');
    assert.equal(backend.state.liveCalls, 50, 'no question was asked twice');
    assert.equal(report.resume_history.length, 3);
    assert.deepEqual(report.resume_history.map(h => h.resumed), [false, true, true]);
    // A further run on a finished baseline must not spend any more research quota.
    await run(backend, path, {EVAL_MAX_QUESTIONS: '5'});
    assert.equal(backend.state.liveCalls, 50);
  });
});

test('failed requests are recorded, cleaned up, and retried until they succeed', async () => {
  await withDir(async path => {
    const [a, b, c, d, e] = cases.slice(0, 5).map(item => item.id);
    const faults = {
      [a]: ['http500', 'http500'],
      [b]: ['http429'],
      [c]: ['timeout'],
      [d]: ['empty'],
      [e]: ['mismatch'],
    };
    const backend = createBackend({script: (id, attempt) => faults[id]?.[attempt - 1] ?? null});
    await run(backend, path);
    let report = await load(path);
    const err = id => report.results.find(r => r.id === id);
    assert.match(err(a).error, /^Research HTTP 500$/);
    assert.match(err(b).error, /^Research HTTP 429$/);
    assert.equal(err(c).error, 'Evaluation request failed or timed out.');
    assert.match(err(d).error, /Empty research answer/);
    assert.match(err(e).error, /readback mismatch/);
    assert.equal(completedCaseIds(report).size, 0);
    assert.equal(report.results.every(r => r.answer === undefined), true, 'no answer is stored for a failure');
    assert.equal(backend.state.chatsDeleted.length, 5, 'every failed attempt deletes its chat');
    assert.deepEqual([...backend.state.chatsDeleted].sort(), [...backend.state.chatsCreated].sort());

    // Untried questions run first: nine more runs finish the other 45 while the five failures wait.
    for (let i = 0; i < 9; i += 1) await run(backend, path);
    report = await load(path);
    assert.equal(completedCaseIds(report).size, 45);
    assert.equal(report.results.filter(r => r.error).length, 5);

    // Retry pass: a fails a second time, b..e recover.
    await run(backend, path);
    report = await load(path);
    assert.equal(err(a).error, 'Research HTTP 500');
    assert.equal(err(a).failure_count, 2);
    for (const id of [b, c, d, e]) assert.equal(completedCaseIds(report).has(id), true, `${id} recovered`);
    await run(backend, path);
    report = await load(path);
    assert.equal(completedCaseIds(report).has(a), true, 'recovers on its third attempt');
    assert.equal(err(a).failure_count, undefined);
    assert.match(err(a).answer, /attempt 3/);
    assert.equal(report.capture_complete, true);
  });
});

test('a failing question never produces a duplicate or partial row', async () => {
  await withDir(async path => {
    const target = cases[2].id;
    const backend = createBackend({script: (id, attempt) => (id === target && attempt <= 3 ? 'http500' : null)});
    const done = async () => (await load(path).catch(() => null))?.capture_complete === true;
    let runs = 0;
    while (!(await done()) && runs < 20) {
      await run(backend, path, {EVAL_MAX_QUESTIONS: '10'});
      runs += 1;
    }
    // The per-run cap is 5 unless a caller raises it: 10 runs finish the 49 healthy questions,
    // then the flaky one needs its fourth attempt (runs 11, 12 fail; run 13 succeeds).
    assert.equal(runs, 13);
    const report = await load(path);
    assert.equal(report.results.length, cases.length);
    assert.equal(new Set(report.results.map(r => r.id)).size, cases.length);
    assert.equal(report.capture_complete, true);
  });
});

// ---- Encryption failures and corrupted checkpoints: fail closed, spend nothing, destroy nothing ----
import {readFile, writeFile, copyFile} from 'node:fs/promises';

async function seeded(path, count = 5) {
  const backend = createBackend();
  await run(backend, path, {EVAL_MAX_QUESTIONS: String(count)});
  return readFile(path, 'utf8');
}

test('missing or malformed EVAL_CHECKPOINT_KEY stops before any network call', async () => {
  await withDir(async path => {
    for (const bad of [undefined, '', 'short', 'z'.repeat(64), 'a'.repeat(63)]) {
      const backend = createBackend();
      const env = baseEnv(path);
      if (bad === undefined) delete env.EVAL_CHECKPOINT_KEY;
      else env.EVAL_CHECKPOINT_KEY = bad;
      await assert.rejects(
        () => runLiveEvaluation({env, createClient: backend.createClient, fetchImpl: backend.fetchImpl, revisionHint: 'x'}),
        /EVAL_CHECKPOINT_KEY/,
      );
      assert.equal(backend.state.liveCalls, 0);
      assert.equal(backend.state.chatsCreated.length, 0);
    }
    await assert.rejects(() => readFile(path), {code: 'ENOENT'}, 'nothing was written');
  });
});

test('a checkpoint encrypted under a different key is never overwritten or restarted', async () => {
  await withDir(async path => {
    const before = await seeded(path);
    const backend = createBackend();
    await assert.rejects(
      () =>
        runLiveEvaluation({
          env: baseEnv(path, {EVAL_CHECKPOINT_KEY: 'b'.repeat(64)}),
          createClient: backend.createClient,
          fetchImpl: backend.fetchImpl,
          revisionHint: 'x',
        }),
      /authenticate|unsupported state|Unsupported state/i,
    );
    assert.equal(backend.state.liveCalls, 0, 'no research quota spent');
    assert.equal(await readFile(path, 'utf8'), before, 'original checkpoint untouched');
  });
});

test('truncated, tampered, empty and non-checkpoint files are rejected without data loss', async () => {
  await withDir(async path => {
    const good = await seeded(path);
    const variants = {
      truncated: good.slice(0, Math.floor(good.length / 2)),
      tampered: good.slice(0, -8) + 'AAAAAAAA',
      garbage: 'definitely not a checkpoint',
      empty: '',
      v1_prefix_wrong_secret: 'spacemind-evaluation-checkpoint-v1:' + Buffer.alloc(64, 1).toString('base64'),
    };
    for (const [name, content] of Object.entries(variants)) {
      await writeFile(path, content);
      const backend = createBackend();
      await assert.rejects(
        () =>
          runLiveEvaluation({
            env: baseEnv(path),
            createClient: backend.createClient,
            fetchImpl: backend.fetchImpl,
            revisionHint: 'x',
          }),
        undefined,
        `${name} must fail closed`,
      );
      assert.equal(backend.state.liveCalls, 0, `${name}: no live calls`);
      assert.equal(await readFile(path, 'utf8'), content, `${name}: file left for forensics`);
    }
    // Restoring the good file resumes normally from 5 answers.
    await writeFile(path, good);
    const backend = createBackend();
    await run(backend, path);
    assert.equal(completedCaseIds(await load(path)).size, 10);
  });
});

test('valid ciphertext with matching metadata but a corrupt results field is rejected', async () => {
  await withDir(async path => {
    await seeded(path, 2);
    const {encryptCheckpoint} = await import('../../scripts/evaluation-checkpoint.mjs');
    const {RUBRIC_VERSION, digest} = await import('../../scripts/eval-review.mjs');
    const bad = {
      schema_version: 2,
      target: PROJECT,
      rubric_version: RUBRIC_VERSION,
      dataset_sha256: digest(cases),
      backend_revision: baseEnv(path).EVAL_BACKEND_REVISION,
      results: 'not-an-array',
    };
    const content = encryptCheckpoint(bad, KEY);
    await writeFile(path, content);
    const backend = createBackend();
    await assert.rejects(() => run(backend, path), /results must be an array/);
    assert.equal(backend.state.liveCalls, 0);
    assert.equal(await readFile(path, 'utf8'), content);
  });
});

test('duplicate, unknown or mismatched rows inside a checkpoint are rejected', async () => {
  await withDir(async path => {
    const {encryptCheckpoint} = await import('../../scripts/evaluation-checkpoint.mjs');
    const {RUBRIC_VERSION, digest} = await import('../../scripts/eval-review.mjs');
    const meta = {
      schema_version: 2,
      target: PROJECT,
      rubric_version: RUBRIC_VERSION,
      dataset_sha256: digest(cases),
      backend_revision: baseEnv(path).EVAL_BACKEND_REVISION,
    };
    const first = cases[0];
    const row = {id: first.id, mode: first.mode, question: first.question, answer: 'a'};
    const bad = {
      duplicate: [row, row],
      unknown: [{...row, id: 'not-a-real-case'}],
      wrongQuestion: [{...row, question: 'a different question'}],
    };
    for (const [name, results] of Object.entries(bad)) {
      await writeFile(path, encryptCheckpoint({...meta, results}, KEY));
      const backend = createBackend();
      await assert.rejects(() => run(backend, path), /duplicate|unknown|mismatch/i, name);
      assert.equal(backend.state.liveCalls, 0, name);
    }
  });
});

test('a checkpoint from a different backend revision is archived, not destroyed, before a clean baseline', async () => {
  await withDir(async path => {
    const original = await seeded(path, 5);
    const backend = createBackend();
    await run(backend, path, {EVAL_BACKEND_REVISION: 'research-fn v2; bundle=cafebabe'});
    const fresh = await load(path);
    assert.equal(fresh.backend_revision, 'research-fn v2; bundle=cafebabe');
    assert.equal(completedCaseIds(fresh).size, 5, 'a clean baseline, not a merge with the old backend');
    assert.equal(fresh.resume_history[0].resumed, false);
    assert.match(fresh.resume_history[0].reason, /backend_revision/);
    assert.equal(await readFile(`${path}.superseded`, 'utf8'), original, 'the original answers survive');
    const old = await load(`${path}.superseded`);
    assert.equal(old.backend_revision, 'research-fn test; bundle=deadbeef');
    assert.equal(completedCaseIds(old).size, 5);
  });
});

test('refuses to replace a non-matching checkpoint if it cannot be archived', async () => {
  await withDir(async path => {
    await seeded(path, 2);
    const {mkdir} = await import('node:fs/promises');
    await mkdir(`${path}.superseded`); // a directory in the way makes copyFile fail
    const backend = createBackend();
    await assert.rejects(() => run(backend, path, {EVAL_BACKEND_REVISION: 'other; bundle=1'}), /could not be archived/);
    assert.equal(backend.state.liveCalls, 0);
    assert.equal(completedCaseIds(await load(path)).size, 2);
  });
});
