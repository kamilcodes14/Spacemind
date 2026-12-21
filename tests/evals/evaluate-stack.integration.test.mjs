/**
 * Integration tests that execute the real runLiveEvaluation entry point with
 * mocked Supabase auth/DB and research HTTP. No live network calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runLiveEvaluation} from '../../scripts/evaluate-stack.mjs';
import {
  readEncryptedCheckpoint,
  decryptCheckpoint,
  V2_PREFIX,
} from '../../scripts/evaluation-checkpoint.mjs';
import {completedCaseIds} from '../../scripts/evaluation-state.mjs';

const KEY = 'd'.repeat(64);
const PROJECT = 'https://aqblctjucyxqjmylojgc.supabase.co';

function baseEnv(checkpointPath, extra = {}) {
  return {
    SUPABASE_URL: PROJECT,
    SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
    EVAL_EMAIL: 'eval@example.com',
    EVAL_PASSWORD: 'not-used-for-v2-encryption-but-required',
    EVAL_BACKEND_REVISION: 'research-fn test; bundle=deadbeef',
    EVAL_CHECKPOINT_KEY: KEY,
    EVAL_CHECKPOINT_PATH: checkpointPath,
    EVAL_MAX_QUESTIONS: '50',
    GITHUB_SHA: 'integration-test-sha',
    ...extra,
  };
}

function createMockSupabaseWithAnswers(answersByMsg, {signOutImpl} = {}) {
  let chatSeq = 0;
  return function createClient() {
    return {
      auth: {
        async signInWithPassword() {
          return {data: {user: {id: 'user-eval-1'}}, error: null};
        },
        async refreshSession() {
          return {data: {session: {access_token: 'tok'}}, error: null};
        },
        async signOut() {
          if (signOutImpl) return signOutImpl();
          return {error: null};
        },
      },
      from(table) {
        const state = {filters: {}, payload: null, op: null};
        const api = {
          insert(payload) {
            state.op = 'insert';
            state.payload = payload;
            return api;
          },
          select() {
            return api;
          },
          async single() {
            if (table === 'chats' && state.op === 'insert') {
              return {data: {id: `chat-${++chatSeq}`}, error: null};
            }
            if (table === 'messages') {
              const id = state.filters.id;
              const answer = answersByMsg.get(id) || `Mock answer for message ${id}`;
              return {data: {id, answer}, error: null};
            }
            return {data: null, error: {message: 'unexpected'}};
          },
          eq(col, val) {
            state.filters[col] = val;
            return api;
          },
          delete() {
            return {
              eq() {
                return {
                  async eq() {
                    return {error: null};
                  },
                };
              },
            };
          },
        };
        return api;
      },
    };
  };
}

function mockFetchRecording(answersByMsg) {
  let n = 0;
  return async (url, init) => {
    n += 1;
    const message_id = `msg-${n}`;
    const answer = `Captured answer #${n} for ${JSON.parse(init.body).question.slice(0, 40)}`;
    answersByMsg.set(message_id, answer);
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          answer,
          message_id,
          citations: [{url: 'https://example.test', snippet: 'evidence'}],
          warnings: [],
          claims: [],
          verification_complete: false,
          confident: false,
        };
      },
    };
  };
}

test('runLiveEvaluation captures all 50 cases across interrupt and resume without duplicates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-int-'));
  const checkpointPath = join(dir, 'latest-report.json');
  const answersByMsg = new Map();
  try {
    const common = {
      createClient: createMockSupabaseWithAnswers(answersByMsg),
      fetchImpl: mockFetchRecording(answersByMsg),
      revisionHint: 'integration-test-sha',
      maxQuestions: 50,
    };
    await runLiveEvaluation({
      ...common,
      env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '20'}),
    });
    let report = await readEncryptedCheckpoint(checkpointPath, {checkpointKey: KEY});
    assert.equal(completedCaseIds(report).size, 20);
    assert.ok(report.resume_history.length >= 1);

    await runLiveEvaluation({
      ...common,
      env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '20'}),
    });
    report = await readEncryptedCheckpoint(checkpointPath, {checkpointKey: KEY});
    assert.equal(completedCaseIds(report).size, 40);

    await runLiveEvaluation({
      ...common,
      env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '20'}),
    });
    report = await readEncryptedCheckpoint(checkpointPath, {checkpointKey: KEY});
    assert.equal(completedCaseIds(report).size, 50);
    assert.equal(report.results.every(r => !r.error && r.answer), true);
    assert.equal(report.results.length, 50);
    assert.equal(new Set(report.results.map(r => r.id)).size, 50);
    assert.equal(report.status, 'awaiting_independent_review');
    const raw = await readFile(checkpointPath, 'utf8');
    assert.ok(raw.startsWith(V2_PREFIX));
    assert.ok(!raw.includes('Captured answer'));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('atomic write failure leaves previous valid checkpoint intact and stops evaluation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-atom-'));
  const checkpointPath = join(dir, 'latest-report.json');
  const answersByMsg = new Map();
  try {
    await runLiveEvaluation({
      env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '3'}),
      createClient: createMockSupabaseWithAnswers(answersByMsg),
      fetchImpl: mockFetchRecording(answersByMsg),
      revisionHint: 'integration-test-sha',
    });
    const before = await readFile(checkpointPath, 'utf8');
    const beforeReport = decryptCheckpoint(before, {checkpointKey: KEY});
    assert.equal(completedCaseIds(beforeReport).size, 3);

    let writes = 0;
    await assert.rejects(
      () =>
        runLiveEvaluation({
          env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '2'}),
          createClient: createMockSupabaseWithAnswers(answersByMsg),
          fetchImpl: mockFetchRecording(answersByMsg),
          revisionHint: 'integration-test-sha',
          writeCheckpoint: async () => {
            writes += 1;
            throw Object.assign(new Error('simulated atomic rename failure'), {code: 'EIO'});
          },
        }),
      /simulated atomic rename failure/,
    );
    assert.ok(writes >= 1);
    const after = await readFile(checkpointPath, 'utf8');
    assert.equal(after, before);
    const afterReport = decryptCheckpoint(after, {checkpointKey: KEY});
    assert.equal(completedCaseIds(afterReport).size, 3);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('sign-out cleanup failure preserves fatal persistence error as primary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-clean2-'));
  const checkpointPath = join(dir, 'latest-report.json');
  const answersByMsg = new Map();
  try {
    await runLiveEvaluation({
      env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '1'}),
      createClient: createMockSupabaseWithAnswers(answersByMsg),
      fetchImpl: mockFetchRecording(answersByMsg),
      revisionHint: 'integration-test-sha',
    });

    let caught;
    try {
      await runLiveEvaluation({
        env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '1'}),
        createClient: createMockSupabaseWithAnswers(answersByMsg, {
          signOutImpl: async () => {
            throw new Error('signOut failed');
          },
        }),
        fetchImpl: mockFetchRecording(answersByMsg),
        revisionHint: 'integration-test-sha',
        writeCheckpoint: async () => {
          throw new Error('encrypted checkpoint write failed');
        },
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught);
    assert.match(caught.message, /encrypted checkpoint write failed/);
    assert.ok(caught.cleanupError);
    assert.match(caught.cleanupError.message, /signOut failed/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('diagnostic report write failure after encrypted success does not fail the run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-diag-'));
  const checkpointPath = join(dir, 'latest-report.json');
  const answersByMsg = new Map();
  try {
    const report = await runLiveEvaluation({
      env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: '2'}),
      createClient: createMockSupabaseWithAnswers(answersByMsg),
      fetchImpl: mockFetchRecording(answersByMsg),
      revisionHint: 'integration-test-sha',
      writeDiagnostic: async () => {
        throw new Error('disk full writing diagnostic');
      },
    });
    assert.equal(completedCaseIds(report).size, 2);
    const loaded = await readEncryptedCheckpoint(checkpointPath, {checkpointKey: KEY});
    assert.equal(completedCaseIds(loaded).size, 2);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
