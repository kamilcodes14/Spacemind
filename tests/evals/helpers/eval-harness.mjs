/**
 * Shared harness for runLiveEvaluation tests. Everything here is local: a fake
 * Supabase client and a fake research endpoint with scriptable failures.
 */
import {readFile} from 'node:fs/promises';

export const KEY = 'd'.repeat(64);
export const PROJECT = 'https://aqblctjucyxqjmylojgc.supabase.co';
export const cases = JSON.parse(
  await readFile(new URL('../../../evals/space-questions.json', import.meta.url), 'utf8'),
);
const idByQuestion = new Map(cases.map(item => [item.question, item.id]));

export function baseEnv(checkpointPath, extra = {}) {
  return {
    SUPABASE_URL: PROJECT,
    SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
    EVAL_EMAIL: 'eval@example.com',
    EVAL_PASSWORD: 'not-used-for-v2-encryption-but-required',
    EVAL_BACKEND_REVISION: 'research-fn test; bundle=deadbeef',
    EVAL_CHECKPOINT_KEY: KEY,
    EVAL_CHECKPOINT_PATH: checkpointPath,
    EVAL_MAX_QUESTIONS: '5',
    GITHUB_SHA: 'harness-sha',
    ...extra,
  };
}

/**
 * Fake backend. `script(id, attempt)` may return 'http500' | 'http429' | 'timeout' |
 * 'quota429' | 'empty' | 'mismatch' | null for a question's Nth live attempt (1-based).
 */
export function createBackend({script = () => null} = {}) {
  const attemptsById = new Map();
  const answers = new Map();
  const state = {
    attemptsById,
    liveCalls: 0,
    chatsCreated: [],
    chatsDeleted: [],
    answeredIds: [],
    signOuts: 0,
  };
  let chatSeq = 0;
  let msgSeq = 0;

  function createClient() {
    return {
      auth: {
        async signInWithPassword() {
          return {data: {user: {id: 'user-eval-1'}}, error: null};
        },
        async refreshSession() {
          return {data: {session: {access_token: 'tok'}}, error: null};
        },
        async signOut() {
          state.signOuts += 1;
          return {error: null};
        },
      },
      from(table) {
        const q = {op: null, payload: null, filters: {}};
        const api = {
          insert(payload) {
            q.op = 'insert';
            q.payload = payload;
            return api;
          },
          select() {
            return api;
          },
          delete() {
            q.op = 'delete';
            return api;
          },
          eq(col, val) {
            q.filters[col] = val;
            if (q.op === 'delete') {
              // Terminal after the second eq(): chats.delete().eq('id').eq('user_id')
              if (Object.keys(q.filters).length >= 2) {
                state.chatsDeleted.push(q.filters.id);
                return Promise.resolve({error: null});
              }
            }
            return api;
          },
          async single() {
            if (table === 'chats' && q.op === 'insert') {
              const id = `chat-${++chatSeq}`;
              state.chatsCreated.push(id);
              return {data: {id}, error: null};
            }
            if (table === 'messages') {
              const id = q.filters.id;
              if (answers.get(id) === undefined) return {data: null, error: {message: 'not found'}};
              return {data: {id, answer: answers.get(id)}, error: null};
            }
            return {data: null, error: {message: 'unexpected'}};
          },
        };
        return api;
      },
    };
  }

  async function fetchImpl(_url, init) {
    state.liveCalls += 1;
    const body = JSON.parse(init.body);
    const id = idByQuestion.get(body.question);
    if (!id) throw new Error(`Unknown question sent to fake backend: ${body.question}`);
    const attempt = (attemptsById.get(id) || 0) + 1;
    attemptsById.set(id, attempt);
    const fault = script(id, attempt);
    if (fault === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'});
    if (fault === 'http500') return {ok: false, status: 500, async json() { return {}; }};
    if (fault === 'http429') return {ok: false, status: 429, headers: {get: name => name.toLowerCase() === 'retry-after' ? '2' : null}, async json() { return {detail: 'A research provider is unavailable or rate limited. Please try again.'}; }};
    if (fault === 'quota429') return {ok: false, status: 429, headers: {get: () => null}, async json() { return {detail: 'You have reached 30 research requests this hour. Please try again later.'}; }};
    const answer = fault === 'empty' ? '   ' : `Answer to ${id} (attempt ${attempt})`;
    const message_id = `msg-${++msgSeq}`;
    answers.set(message_id, fault === 'mismatch' ? 'something else was saved' : answer);
    state.answeredIds.push(id);
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          answer,
          message_id,
          citations: [{url: 'https://example.test/paper', snippet: 'evidence'}],
          warnings: [],
          claims: [],
          verification_complete: false,
          confident: false,
        };
      },
    };
  }

  return {state, createClient, fetchImpl};
}
