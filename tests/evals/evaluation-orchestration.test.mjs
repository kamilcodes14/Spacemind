/**
 * Full 50-question orchestration with mocked capture responses.
 * Does not call the live research API.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFile as readRepo} from 'node:fs/promises';
import {
  createReport,
  restoreReport,
  upsertResult,
  completedCaseIds,
  isComplete,
  isSuccessfulResult,
} from '../../scripts/evaluation-state.mjs';
import {
  writeEncryptedCheckpoint,
  readEncryptedCheckpoint,
  resolveEncryptionConfig,
  V2_PREFIX,
} from '../../scripts/evaluation-checkpoint.mjs';

const KEY_HEX = 'c'.repeat(64);
const cases = JSON.parse(
  await readRepo(new URL('../../evals/space-questions.json', import.meta.url), 'utf8'),
);

const expected = {
  target: 'https://aqblctjucyxqjmylojgc.supabase.co',
  revision: 'test-runner-sha',
  rubricVersion: 'research-review-v2',
  datasetHash: 'test-dataset-hash',
  backendRevision: 'research-fn test-bundle; observed=ci',
  representativeSample: cases.slice(0, 2).map(c => c.id),
};

function mockSuccess(item, n) {
  return {
    id: item.id,
    question: item.question,
    category: item.category,
    mode: item.mode,
    answer: `Mock answer for ${item.id} #${n}`,
    citations: [],
    review_valid: false,
    captured_at: new Date().toISOString(),
  };
}

test('dataset has exactly 50 unique IDs', () => {
  assert.equal(cases.length, 50);
  assert.equal(new Set(cases.map(c => c.id)).size, 50);
});

test('mocked full 50-question capture resumes without duplicating successes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-orch-'));
  const path = join(dir, 'latest-report.json');
  try {
    let report = createReport(expected);
    for (const item of cases.slice(0, 5)) {
      upsertResult(report, mockSuccess(item, 1), cases);
    }
    await writeEncryptedCheckpoint(path, report, Buffer.from(KEY_HEX, 'hex'));
    assert.equal(completedCaseIds(report).size, 5);

    const loaded = await readEncryptedCheckpoint(path, {checkpointKey: KEY_HEX});
    const restored = restoreReport(loaded, expected, cases);
    assert.equal(restored.resumed, true);
    report = restored.report;
    assert.equal(completedCaseIds(report).size, 5);
    const pending = cases.filter(c => !completedCaseIds(report).has(c.id));
    assert.equal(pending.length, 45);
    assert.equal(pending[0].id, cases[5].id);
    for (const item of pending.slice(0, 10)) {
      upsertResult(report, mockSuccess(item, 2), cases);
    }
    await writeEncryptedCheckpoint(path, report, Buffer.from(KEY_HEX, 'hex'));
    assert.equal(completedCaseIds(report).size, 15);

    const loaded2 = await readEncryptedCheckpoint(path, {checkpointKey: KEY_HEX});
    report = restoreReport(loaded2, expected, cases).report;
    for (const item of cases.filter(c => !completedCaseIds(report).has(c.id))) {
      upsertResult(report, mockSuccess(item, 3), cases);
    }
    await writeEncryptedCheckpoint(path, report, Buffer.from(KEY_HEX, 'hex'));
    assert.equal(completedCaseIds(report).size, 50);
    assert.equal(isComplete(report, cases), true);
    assert.equal(report.results.length, 50);
    assert.equal(new Set(report.results.map(r => r.id)).size, 50);
    const raw = await readFile(path, 'utf8');
    assert.ok(raw.startsWith(V2_PREFIX));
    assert.ok(!raw.includes('Mock answer'));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('failed capture rows stay pending and are replaced on success', () => {
  const report = createReport(expected);
  const item = cases[0];
  upsertResult(
    report,
    {id: item.id, question: item.question, mode: item.mode, error: 'Research HTTP 503'},
    cases,
  );
  assert.equal(isSuccessfulResult(report.results[0]), false);
  assert.equal(completedCaseIds(report).size, 0);
  upsertResult(report, mockSuccess(item, 9), cases);
  assert.equal(isSuccessfulResult(report.results[0]), true);
  assert.deepEqual([...completedCaseIds(report)], [item.id]);
});

test('backend revision mismatch starts a clean baseline', () => {
  const report = createReport(expected);
  upsertResult(report, mockSuccess(cases[0], 1), cases);
  const result = restoreReport(report, {...expected, backendRevision: 'other-backend'}, cases);
  assert.equal(result.resumed, false);
  assert.equal(result.report.results.length, 0);
  assert.match(result.reason, /backend_revision/);
});

test('preflight rejects missing checkpoint key before any capture', () => {
  assert.throws(() => resolveEncryptionConfig({}), /EVAL_CHECKPOINT_KEY is required/);
});
