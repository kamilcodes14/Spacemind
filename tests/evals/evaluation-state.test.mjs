import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createReport, restoreReport, upsertResult, completedCaseIds, isSuccessfulResult, isComplete,
} from '../../scripts/evaluation-state.mjs';

const cases = [
  { id: 'q1', question: 'First question', mode: 'auto' },
  { id: 'q2', question: 'Second question', mode: 'auto' },
  { id: 'q3', question: 'Third question', mode: 'web' },
];
const expected = {
  target: 'https://example.supabase.co',
  revision: 'runner-sha',
  rubricVersion: 'research-review-v2',
  datasetHash: 'dataset-sha',
  backendRevision: 'research v35; sha256=abc',
  representativeSample: ['q1'],
};
const success = id => ({
  id, question: cases.find(item => item.id === id).question, mode: cases.find(item => item.id === id).mode,
  answer: 'Captured answer', citations: [], review_valid: false,
});

test('fresh capture creates an empty checkpoint', () => {
  const result = restoreReport(null, expected, cases);
  assert.equal(result.resumed, false);
  assert.equal(result.report.results.length, 0);
  assert.equal(result.report.backend_revision, expected.backendRevision);
});

test('matching checkpoint resumes successful rows and preserves dataset order', () => {
  const report = createReport(expected);
  report.results = [success('q2'), success('q1')];
  const result = restoreReport(report, expected, cases);
  assert.equal(result.resumed, true);
  assert.deepEqual(result.report.results.map(row => row.id), ['q1', 'q2']);
  assert.deepEqual([...completedCaseIds(result.report)], ['q1', 'q2']);
  assert.equal(isComplete(result.report, cases), false);
});

test('checkpoint from another deployed backend starts a clean baseline', () => {
  const report = createReport(expected);
  report.results = [success('q1')];
  const result = restoreReport(report, { ...expected, backendRevision: 'research v36; sha256=def' }, cases);
  assert.equal(result.resumed, false);
  assert.match(result.reason, /backend_revision/);
  assert.equal(result.report.results.length, 0);
});

test('dataset hash mismatch starts a clean baseline', () => {
  const report = createReport(expected);
  report.results = [success('q1')];
  const result = restoreReport(report, { ...expected, datasetHash: 'other-hash' }, cases);
  assert.equal(result.resumed, false);
  assert.match(result.reason, /dataset_sha256/);
  assert.equal(result.report.results.length, 0);
});

test('rubric version mismatch starts a clean baseline', () => {
  const report = createReport(expected);
  report.results = [success('q1')];
  const result = restoreReport(report, { ...expected, rubricVersion: 'research-review-v1' }, cases);
  assert.equal(result.resumed, false);
  assert.match(result.reason, /rubric_version/);
});

test('target mismatch starts a clean baseline', () => {
  const report = createReport(expected);
  report.results = [success('q1')];
  const result = restoreReport(report, { ...expected, target: 'https://other.supabase.co' }, cases);
  assert.equal(result.resumed, false);
  assert.match(result.reason, /target/);
});

test('failed rows remain pending and can be replaced by successful captures', () => {
  const report = createReport(expected);
  report.results = [{ id: 'q1', mode: 'auto', error: 'Research HTTP 503' }];
  assert.equal(isSuccessfulResult(report.results[0]), false);
  upsertResult(report, success('q1'), cases);
  assert.equal(isSuccessfulResult(report.results[0]), true);
  assert.deepEqual([...completedCaseIds(report)], ['q1']);
});

test('checkpoint rejects duplicate and unknown question IDs', () => {
  const duplicate = createReport(expected);
  duplicate.results = [success('q1'), success('q1')];
  assert.throws(() => restoreReport(duplicate, expected, cases), /duplicate/);
  const unknown = createReport(expected);
  unknown.results = [{ ...success('q1'), id: 'not-a-case' }];
  assert.throws(() => restoreReport(unknown, expected, cases), /unknown/);
});

test('checkpoint rejects question text or mode mismatch', () => {
  const badMode = createReport(expected);
  badMode.results = [{ ...success('q1'), mode: 'web' }];
  assert.throws(() => restoreReport(badMode, expected, cases), /identity\/mode mismatch/);
  const badQuestion = createReport(expected);
  badQuestion.results = [{ ...success('q1'), question: 'Tampered question' }];
  assert.throws(() => restoreReport(badQuestion, expected, cases), /identity\/mode mismatch/);
});

test('complete means all 50 (or all supplied) cases have captured answers', () => {
  const report = createReport(expected);
  for (const item of cases) upsertResult(report, success(item.id), cases);
  assert.equal(isComplete(report, cases), true);
  assert.equal(completedCaseIds(report).size, 3);
});
