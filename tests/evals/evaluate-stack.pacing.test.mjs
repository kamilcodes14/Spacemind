import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runLiveEvaluation} from '../../scripts/evaluate-stack.mjs';
import {readEncryptedCheckpoint} from '../../scripts/evaluation-checkpoint.mjs';
import {completedCaseIds} from '../../scripts/evaluation-state.mjs';
import {KEY, cases, baseEnv, createBackend} from './helpers/eval-harness.mjs';

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'sm-pace-'));
  try {
    return await fn(join(dir, 'latest-report.json'));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
const load = path => readEncryptedCheckpoint(path, {checkpointKey: KEY});

test('pacing plus one 429 cooldown lets a batch finish when the provider limit resets', async () => {
  await withDir(async path => {
    const third = cases[2].id;
    const backend = createBackend({script: (id, attempt) => (id === third && attempt === 1 ? 'http429' : null)});
    const sleeps = [];
    const info = {};
    await runLiveEvaluation({
      env: baseEnv(path, {EVAL_MAX_QUESTIONS: '5', EVAL_PACE_MS: '70000', EVAL_QUOTA_COOLDOWN_MS: '75000'}),
      createClient: backend.createClient,
      fetchImpl: backend.fetchImpl,
      revisionHint: 'harness-sha',
      sleep: async ms => { sleeps.push(ms); },
      onRunInfo: value => Object.assign(info, value),
    });
    const report = await load(path);
    assert.equal(completedCaseIds(report).size, 5, 'all five questions captured in one run');
    assert.equal(info.captured, 5);
    assert.equal(info.failed, 0);
    assert.notEqual(info.stop_reason, 'quota_exhausted');
    assert.equal(sleeps.filter(ms => ms === 70000).length, 4, 'one pause between each pair of questions');
    assert.equal(sleeps.filter(ms => ms === 75000).length, 1, 'exactly one cooldown wait');
    assert.equal(report.results.find(r => r.id === third).failure_count, undefined);
  });
});

test('a limit that does not reset still stops the run after waiting, without losing progress', async () => {
  await withDir(async path => {
    const stuck = new Set([cases[2].id, cases[3].id]);
    const backend = createBackend({script: id => (stuck.has(id) ? 'http429' : null)});
    const sleeps = [];
    const info = {};
    await runLiveEvaluation({
      env: baseEnv(path, {EVAL_MAX_QUESTIONS: '5', EVAL_PACE_MS: '70000', EVAL_QUOTA_COOLDOWN_MS: '75000'}),
      createClient: backend.createClient,
      fetchImpl: backend.fetchImpl,
      revisionHint: 'harness-sha',
      sleep: async ms => { sleeps.push(ms); },
      onRunInfo: value => Object.assign(info, value),
    });
    const report = await load(path);
    assert.equal(completedCaseIds(report).size, 2, 'the two answers before the limit are kept');
    assert.equal(info.stop_reason, 'quota_exhausted');
    assert.equal(sleeps.filter(ms => ms === 75000).length, 2, 'one cooldown wait per limited question');
  });
});

test('with no pacing settings the behaviour is unchanged (no sleeps, stops after two 429s)', async () => {
  await withDir(async path => {
    const backend = createBackend({script: (id, attempt) => (cases.slice(2, 4).some(c => c.id === id) ? 'http429' : null)});
    const sleeps = [];
    const info = {};
    await runLiveEvaluation({
      env: baseEnv(path, {EVAL_MAX_QUESTIONS: '5'}),
      createClient: backend.createClient,
      fetchImpl: backend.fetchImpl,
      revisionHint: 'harness-sha',
      sleep: async ms => { sleeps.push(ms); },
      onRunInfo: value => Object.assign(info, value),
    });
    assert.equal(sleeps.length, 0);
    assert.equal(info.stop_reason, 'quota_exhausted');
    assert.equal(completedCaseIds(await load(path)).size, 2);
  });
});
