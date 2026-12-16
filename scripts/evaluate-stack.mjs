// Capture live research answers with encrypted, resumable checkpoints.
// Never self-grade: every captured answer requires independent sentence-level review.
import {readFile, writeFile, mkdir, appendFile, copyFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createClient as defaultCreateClient} from '@supabase/supabase-js';
import {RUBRIC_VERSION, digest, reviewTemplate, summarize, representativeSample} from './eval-review.mjs';
import {
  restoreReport,
  upsertResult,
  completedCaseIds,
  isComplete,
  pendingCases,
  blockedCaseIds,
  failureCountOf,
  DEFAULT_MAX_FAILURES,
} from './evaluation-state.mjs';
import {resolveEncryptionConfig, readEncryptedCheckpoint, writeEncryptedCheckpoint} from './evaluation-checkpoint.mjs';
import {QUOTA_PER_HOUR_DEFAULT, msUntilNextWindow, parseRetryAfter, computeBackoffMs, countRequestsInWindow} from './evaluation-quota.mjs';

export const PRODUCTION_SUPABASE_URL = 'https://aqblctjucyxqjmylojgc.supabase.co';

const REQUIRED = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'EVAL_EMAIL',
  'EVAL_PASSWORD',
  'EVAL_BACKEND_REVISION',
  'EVAL_CHECKPOINT_KEY',
];

// The research function allows 30 requests per account per hour (consume_research_quota). Retries
// consume quota too, so a single run never makes more than this many research requests.
export const REQUEST_CEILING_PER_RUN = 25;
const DEFAULTS = {
  requestTimeoutMs: 180_000,
  maxAttemptsPerQuestion: 1, // opt in to in-run retries with EVAL_MAX_ATTEMPTS_PER_QUESTION (the workflow sets 2)
  timeBudgetMs: 15 * 60_000, // leaves headroom under the workflow's 20 minute job timeout
  backoffBaseMs: 2_000,
  backoffCapMs: 60_000,
  maxQuotaWaits: 1, // bounded: wait for a quota window to reset at most this often per run
  windowResetSlackMs: 3_000, // land safely after the server's hour boundary
};
const RETRYABLE_STATUS = new Set([408, 425, 500, 502, 503, 504]);

class CaptureFailure extends Error {
  constructor(message, {status = null, retryable = false, quota = false, detail = null, latencyMs = null, retryAfterMs = null} = {}) {
    super(message);
    this.name = 'CaptureFailure';
    this.status = status;
    this.retryable = retryable;
    this.quota = quota;
    this.detail = detail;
    this.latencyMs = latencyMs;
    this.retryAfterMs = retryAfterMs;
  }
}

const clip = (value, n = 200) => (typeof value === 'string' && value ? value.replace(/\s+/g, ' ').slice(0, n) : null);
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Run one live evaluation capture batch. Dependencies and limits are injectable for tests.
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {typeof defaultCreateClient} [options.createClient]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {typeof writeEncryptedCheckpoint} [options.writeCheckpoint]
 * @param {typeof readEncryptedCheckpoint} [options.readCheckpoint]
 * @param {(path: string, data: string) => Promise<void>} [options.writeDiagnostic]
 * @param {() => string} [options.nowIso]
 * @param {number} [options.maxQuestions] questions per run (also capped by EVAL_MAX_QUESTIONS and the quota ceiling)
 * @param {string} [options.revisionHint]
 * @param {string} [options.expectedBase] Supabase URL this run may target (defaults to the production project)
 * @param {number} [options.requestTimeoutMs]
 * @param {number} [options.maxAttemptsPerQuestion]
 * @param {number} [options.maxFailuresPerQuestion] failed runs before a question is parked as blocked
 * @param {number} [options.timeBudgetMs]
 * @param {number} [options.quotaPerHour] research requests the account may spend per clock hour (default 30, or EVAL_QUOTA_PER_HOUR)
 * @param {number} [options.maxQuotaWaits] times a run may wait for the quota window to reset (default 1)
 * @param {() => number} [options.random] jitter source in [0, 1)
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {() => number} [options.nowMs]
 * @param {(info: object) => void} [options.onRunInfo] receives a machine-readable summary of the run
 */
export async function runLiveEvaluation(options = {}) {
  const env = options.env || process.env;
  const createClient = options.createClient || defaultCreateClient;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const writeCheckpoint = options.writeCheckpoint || writeEncryptedCheckpoint;
  const readCheckpoint = options.readCheckpoint || readEncryptedCheckpoint;
  const writeDiagnostic =
    options.writeDiagnostic ||
    (async (path, data) => {
      await writeFile(path, data);
    });
  const nowIso = options.nowIso || (() => new Date().toISOString());
  const nowMs = options.nowMs || Date.now;
  const wallMs = () => Date.parse(nowIso()); // wall clock for quota-window maths (same source as attempt timestamps)
  const sleep = options.sleep || defaultSleep;
  const random = options.random || Math.random;
  const quotaPerHour = Math.max(1, options.quotaPerHour ?? (Number.parseInt(env.EVAL_QUOTA_PER_HOUR || '', 10) || QUOTA_PER_HOUR_DEFAULT));
  const maxQuotaWaits = Math.max(0, options.maxQuotaWaits ?? (Number.parseInt(env.EVAL_MAX_QUOTA_WAITS || '', 10) || DEFAULTS.maxQuotaWaits));
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULTS.requestTimeoutMs;
  const maxAttempts = Math.max(1, options.maxAttemptsPerQuestion ?? (Number.parseInt(env.EVAL_MAX_ATTEMPTS_PER_QUESTION || '', 10) || DEFAULTS.maxAttemptsPerQuestion));
  const maxFailures = Math.max(1, options.maxFailuresPerQuestion ?? (Number.parseInt(env.EVAL_MAX_FAILURES_PER_QUESTION || '', 10) || DEFAULT_MAX_FAILURES));
  const timeBudgetMs = options.timeBudgetMs ?? DEFAULTS.timeBudgetMs;
  const info = {changed: false, complete: false, captured: 0, failed: 0, requests: 0, stop_reason: 'not_started', blocked: []};
  const finish = () => options.onRunInfo?.({...info});

  if (REQUIRED.some(k => !env[k])) {
    throw Error(
      'Deployed evaluation requires Supabase URL/public key, a dedicated confirmed test account, EVAL_BACKEND_REVISION, and EVAL_CHECKPOINT_KEY. No evaluation ran.',
    );
  }

  const encryption = resolveEncryptionConfig(env);

  const base = env.SUPABASE_URL.replace(/\/$/, '');
  if (base !== (options.expectedBase ?? PRODUCTION_SUPABASE_URL)) {
    throw Error('Unexpected evaluation project.');
  }
  const backendRevision = env.EVAL_BACKEND_REVISION.trim();
  if (!backendRevision || backendRevision === 'unrecorded') {
    throw Error(
      'EVAL_BACKEND_REVISION must identify the currently deployed research function (version and/or bundle hash), not an arbitrary git commit.',
    );
  }

  const cases = JSON.parse(await readFile('evals/space-questions.json', 'utf8'));
  if (cases.length !== 50 || new Set(cases.map(item => item.id)).size !== 50) {
    throw Error('The deployed evaluation dataset must contain exactly 50 unique cases.');
  }

  const revision =
    env.GITHUB_SHA || (options.revisionHint ?? execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim());
  const expected = {
    target: base,
    revision,
    rubricVersion: RUBRIC_VERSION,
    datasetHash: digest(cases),
    backendRevision,
    representativeSample: representativeSample(cases),
  };

  const checkpointPath = env.EVAL_CHECKPOINT_PATH || 'evals/checkpoint/latest-report.json';
  const secrets = {checkpointKey: env.EVAL_CHECKPOINT_KEY, password: env.EVAL_PASSWORD};

  // A checkpoint that exists but cannot be read must stop the run: silently starting a new baseline
  // would hide a wrong key or corruption and could overwrite recoverable progress.
  let previous = null;
  try {
    previous = await readCheckpoint(checkpointPath, secrets);
  } catch (error) {
    if (!(error && error.code === 'ENOENT')) {
      throw new Error(`Existing evaluation checkpoint ${checkpointPath} could not be used: ${error.message} Nothing was changed and no new baseline was started.`, {cause: error});
    }
  }

  const restored = restoreReport(previous, expected, cases);
  const report = restored.report;
  console.log(restored.reason);

  if (previous && !restored.resumed) {
    // A decryptable checkpoint that belongs to a different dataset, rubric, target or backend
    // revision is never merged (that would invalidate the study), but it also must not be
    // destroyed by the clean baseline that replaces it: keep the encrypted original beside it.
    const archivePath = `${checkpointPath}.superseded`;
    try {
      await copyFile(checkpointPath, archivePath);
    } catch (archiveError) {
      throw Error(
        `Refusing to replace a non-matching checkpoint because it could not be archived (${archiveError.message}).`,
      );
    }
    console.warn(`Archived the non-matching checkpoint to ${archivePath} before starting a clean baseline.`);
  }

  // A finished capture needs no further requests: do not sign in, call the backend or rewrite the file.
  if (restored.resumed && isComplete(report, cases)) {
    report.capture_complete = true;
    report.status = 'awaiting_independent_review';
    console.log('All 50 answers are already captured and checkpointed; nothing to do. Independent review is still required.');
    Object.assign(info, {complete: true, stop_reason: 'already_complete'});
    finish();
    return report;
  }

  // Quota-aware scheduling: rebuild this hour's research usage from the checkpoint before signing in.
  // If the account has no quota left, wait for the window to reset when that fits the time budget,
  // otherwise stop without a single request. Nothing is written, so no progress can be lost.
  const runStartedMs = nowMs();
  let usedInWindow = countRequestsInWindow(report, wallMs());
  if (usedInWindow >= quotaPerHour) {
    const waitMs = msUntilNextWindow(wallMs()) + DEFAULTS.windowResetSlackMs + Math.floor(random() * 2_000);
    if (maxQuotaWaits > 0 && waitMs + requestTimeoutMs <= timeBudgetMs) {
      console.log(`Quota window already spent (${usedInWindow}/${quotaPerHour} this hour); waiting ${Math.round(waitMs / 1000)}s for it to reset.`);
      await sleep(waitMs);
      usedInWindow = countRequestsInWindow(report, wallMs());
    } else {
      console.log(`Quota window already spent (${usedInWindow}/${quotaPerHour} this hour) and it resets in ${Math.round(waitMs / 60000)} min. No request was made; the checkpoint is untouched and the next hourly run resumes.`);
      Object.assign(info, {stop_reason: 'quota_window_full', quota_used_in_window: usedInWindow});
      finish();
      return report;
    }
  }
  const requestCapAtStart = Math.min(REQUEST_CEILING_PER_RUN, quotaPerHour - usedInWindow);

  const historyEntry = {
    at: nowIso(),
    runner_revision: revision,
    resumed: restored.resumed,
    reason: restored.reason,
    restored_successes: completedCaseIds(report).size,
    quota_used_in_window: usedInWindow,
  };
  report.resume_history.push(historyEntry);

  const stamp = nowIso().replace(/[:.]/g, '-');
  await mkdir('evals/reports', {recursive: true});

  async function persistCheckpoint() {
    report.summary = summarize(report);
    report.capture_complete = isComplete(report, cases);
    report.status = report.capture_complete ? 'awaiting_independent_review' : 'capturing';
    const serialized = JSON.stringify(report, null, 2);
    await writeCheckpoint(checkpointPath, report, encryption.key);
    info.changed = true;
    for (const file of ['evals/latest-report.json', `evals/reports/${stamp}.json`]) {
      try {
        await writeDiagnostic(file, serialized);
      } catch (diagError) {
        console.warn(`Diagnostic report write failed for ${file} after successful encrypted checkpoint: ${diagError.message}`);
      }
    }
  }

  const client = createClient(base, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: {persistSession: false, autoRefreshToken: false},
  });
  const auth = await client.auth.signInWithPassword({email: env.EVAL_EMAIL, password: env.EVAL_PASSWORD});
  if (auth.error) {
    // Status/code identify the cause (invalid_credentials, email_not_confirmed, rate limits, a disabled
    // email provider) without exposing credentials.
    const why = [auth.error.status, auth.error.code || auth.error.name].filter(Boolean).join(' ');
    throw Error(`Test account sign-in failed${why ? ` (${why})` : ''}. Verify the protected CI credentials and that email sign-in is enabled for the project.`);
  }

  let runError = null;
  const startedAt = runStartedMs;
  try {
    const configured = Number.parseInt(env.EVAL_MAX_QUESTIONS || '1', 10) || 1;
    const maxQuestions = Math.max(1, Math.min(options.maxQuestions ?? 5, configured, REQUEST_CEILING_PER_RUN));

    async function attemptOnce(item) {
      let chatId = null;
      const record = {at: nowIso(), status: null, latency_ms: null, outcome: 'error'};
      try {
        const chat = await client
          .from('chats')
          .insert({user_id: auth.data.user.id, title: `Evaluation ${stamp} ${item.id}`})
          .select('id')
          .single();
        if (chat.error) {
          throw new CaptureFailure('Authenticated chat insert failed; stop and check RLS.', {
            status: chat.status ?? null,
            retryable: (chat.status ?? 0) >= 500,
            detail: clip(chat.error.message),
          });
        }
        chatId = chat.data.id;
        const refreshed = await client.auth.refreshSession();
        if (refreshed.error) {
          throw new CaptureFailure('Test session refresh failed.', {detail: clip(`${refreshed.error.status ?? ''} ${refreshed.error.code ?? refreshed.error.name ?? ''}`.trim())});
        }
        info.requests++;
        const requestStarted = nowMs();
        let response;
        try {
          response = await fetchImpl(base + '/functions/v1/research', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: env.SUPABASE_PUBLISHABLE_KEY,
              Authorization: 'Bearer ' + refreshed.data.session.access_token,
            },
            body: JSON.stringify({
              chat_id: chatId,
              question: item.question,
              use_web: item.mode === 'auto' ? null : item.mode === 'web',
              depth: 'technical',
            }),
            signal: AbortSignal.timeout(requestTimeoutMs),
          });
        } catch (networkError) {
          const timedOut = networkError?.name === 'TimeoutError' || networkError?.name === 'AbortError';
          throw new CaptureFailure('Evaluation request failed or timed out.', {
            retryable: true,
            detail: timedOut ? 'request timed out' : 'network error',
            latencyMs: nowMs() - requestStarted,
          });
        }
        record.status = response.status;
        record.latency_ms = nowMs() - requestStarted;
        if (!response.ok) {
          const quota = response.status === 429;
          // Prefer the server's Retry-After. The research function's own 429 has none; its quota is a fixed
          // clock-hour window, so the honest fallback is "until the next hour boundary".
          const headerWait = parseRetryAfter(response.headers?.get?.('retry-after'), wallMs());
          const retryAfterMs = headerWait ?? (quota ? msUntilNextWindow(wallMs()) + DEFAULTS.windowResetSlackMs : null);
          let detail = null;
          try {
            const body = await response.json();
            detail = clip(body?.detail ?? body?.message ?? body?.error ?? body?.msg);
          } catch {
            /* body is not JSON */
          }
          throw new CaptureFailure(`Research HTTP ${response.status}`, {
            status: response.status,
            quota,
            retryable: RETRYABLE_STATUS.has(response.status),
            detail,
            retryAfterMs,
          });
        }
        const result = await response.json().catch(() => null);
        if (!result || typeof result.answer !== 'string' || !result.answer.trim()) {
          throw new CaptureFailure('Empty research answer.', {status: response.status, retryable: true});
        }
        const saved = await client
          .from('messages')
          .select('id,answer')
          .eq('chat_id', chatId)
          .eq('id', result.message_id)
          .single();
        if (saved.error || saved.data.answer !== result.answer) {
          throw new CaptureFailure('Authenticated saved-answer readback mismatch.', {status: response.status, detail: clip(saved.error?.message)});
        }
        record.outcome = 'ok';
        return {chatId, result, record};
      } catch (error) {
        if (chatId) {
          try {
            await client.from('chats').delete().eq('id', chatId).eq('user_id', auth.data.user.id);
          } catch {
            /* best-effort chat cleanup */
          }
        }
        if (error instanceof CaptureFailure) {
          record.error = error.message;
          if (error.detail) record.detail = error.detail;
          if (record.status === null && error.status !== null) record.status = error.status;
          if (record.latency_ms === null && error.latencyMs !== null) record.latency_ms = error.latencyMs;
          if (error.quota) record.outcome = 'quota_exhausted';
          if (error.retryAfterMs !== null && error.retryAfterMs !== undefined) record.retry_after_ms = error.retryAfterMs;
          error.record = record;
        } else {
          record.error = 'Evaluation request failed or timed out.';
          const wrapped = new CaptureFailure(record.error, {});
          wrapped.record = record;
          wrapped.cause = error;
          throw wrapped;
        }
        throw error;
      }
    }

    let quotaWaits = 0;
    let requestCap = requestCapAtStart;
    const priorRows = new Map(report.results.map(row => [row.id, row]));
    const historyOf = id => (Array.isArray(priorRows.get(id)?.attempt_history) ? priorRows.get(id).attempt_history : []);
    const baseRow = (item, extra) => ({id: item.id, question: item.question, category: item.category, mode: item.mode, ...extra});

    let processed = 0;
    for (const item of pendingCases(report, cases, maxFailures)) {
      if (processed >= maxQuestions) {
        info.stop_reason = 'batch_complete';
        break;
      }
      if (info.requests >= requestCap) {
        // Either the per-run ceiling or the quota this hour has left, whichever is lower.
        info.stop_reason = requestCap < REQUEST_CEILING_PER_RUN ? 'quota_window_full' : 'request_ceiling';
        break;
      }
      if (nowMs() - startedAt + requestTimeoutMs > timeBudgetMs) {
        info.stop_reason = 'time_budget';
        console.log('Time budget reached; stopping so the checkpoint can be saved and uploaded. Remaining questions resume next run.');
        break;
      }
      processed++;
      const started = nowMs();
      const attempts = [];
      let outcome = null;
      let quotaHit = false;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          outcome = await attemptOnce(item);
          attempts.push(outcome.record);
          break;
        } catch (error) {
          const record = error.record || {at: nowIso(), outcome: 'error', error: 'Evaluation request failed or timed out.'};
          attempts.push(record);
          if (error.quota) {
            // HTTP 429 is the account's hourly quota, not a defect of this question: never charge it to the
            // question. Wait for the window to reset if that fits (bounded), otherwise stop the whole run.
            const waitMs = error.retryAfterMs ?? msUntilNextWindow(wallMs()) + DEFAULTS.windowResetSlackMs;
            const wait = waitMs + Math.floor(random() * 2_000);
            const fits = nowMs() - startedAt + wait + requestTimeoutMs <= timeBudgetMs;
            if (quotaWaits < maxQuotaWaits && fits) {
              quotaWaits++;
              console.log(`Question ${item.id}: research quota reached (HTTP 429); waiting ${Math.round(wait / 1000)}s for the window to reset, then retrying once.`);
              await sleep(wait);
              requestCap = info.requests + Math.min(REQUEST_CEILING_PER_RUN, quotaPerHour);
              attempt--; // a quota wait is not a failed attempt
              continue;
            }
            quotaHit = true;
            break;
          }
          const delay = Math.max(computeBackoffMs(attempt, {baseMs: DEFAULTS.backoffBaseMs, capMs: DEFAULTS.backoffCapMs, random}), error.retryAfterMs ?? 0);
          const canRetry =
            error.retryable &&
            attempt < maxAttempts &&
            info.requests < requestCap &&
            nowMs() - startedAt + delay + requestTimeoutMs <= timeBudgetMs;
          if (!canRetry) {
            outcome = {failure: error, record};
            break;
          }
          console.log(`Question ${item.id}: ${record.error}; retrying in ${Math.round(delay / 1000)}s (attempt ${attempt + 1}/${maxAttempts}).`);
          await sleep(delay);
        }
      }

      if (quotaHit) {
        // The quota is spent for this hour. Keep the question exactly as it was (no failure charged), record
        // the attempt for the ledger, and stop; everything not yet captured resumes in a later hourly run.
        info.stop_reason = 'quota_exhausted';
        upsertResult(
          report,
          {...(priorRows.get(item.id) || baseRow(item, {})), attempt_history: [...historyOf(item.id), ...attempts.map(a => ({...a, run_at: historyEntry.at}))].slice(-20)},
          cases,
        );
        console.log(`Research quota exhausted at ${item.id} (HTTP 429). Stopping this run without charging the question; the remaining questions resume in a later run.`);
        break;
      }

      const history = [...historyOf(item.id), ...attempts.map(a => ({...a, run_at: historyEntry.at}))].slice(-20);
      if (outcome && !outcome.failure) {
        const {chatId, result} = outcome;
        const row = baseRow(item, {
          chat_id: chatId,
          captured_at: nowIso(),
          latency_ms: outcome.record.latency_ms,
          total_elapsed_ms: nowMs() - started,
          attempts,
          attempt_history: history,
          source_count: result.citations?.length || 0,
          answer: result.answer,
          citations: result.citations || [],
          warnings: result.warnings || [],
          application_verification: {claims: result.claims, complete: result.verification_complete, confident: result.confident},
          review_valid: false,
        });
        row.review = reviewTemplate(row, item);
        const before = priorRows.get(item.id);
        upsertResult(report, row, cases);
        try {
          await persistCheckpoint();
        } catch (persistError) {
          // The answer is only trusted once the encrypted checkpoint is on disk. Roll the in-memory row
          // back so nothing downstream treats it as saved, then stop; the question is re-asked next run.
          runError = persistError;
          info.stop_reason = 'checkpoint_error';
          console.error(`Checkpoint persistence failed after capturing ${item.id}. Stopping; the answer is not treated as saved and will be re-captured on a later run.`);
          if (before) upsertResult(report, before, cases);
          else report.results = report.results.filter(existing => existing.id !== item.id);
          throw persistError;
        }
        info.captured++;
        console.log(`Captured and checkpointed ${item.id}: ${completedCaseIds(report).size}/50. Independent review pending.`);
      } else {
        const failure = outcome?.failure;
        const row = baseRow(item, {
          total_elapsed_ms: nowMs() - started,
          attempts,
          attempt_history: history,
          failure_count: failureCountOf(priorRows.get(item.id)) + 1,
          error: failure?.message || 'Evaluation request failed or timed out.',
          ...(failure?.detail ? {error_detail: failure.detail} : {}),
        });
        upsertResult(report, row, cases);
        await persistCheckpoint();
        info.failed++;
        console.log(`Question ${item.id} not captured (${row.error}${row.error_detail ? `: ${row.error_detail}` : ''}); failure ${row.failure_count}/${maxFailures}. It will be retried after untried questions.`);
      }
    }
    if (info.stop_reason === 'not_started') info.stop_reason = 'queue_exhausted';

    const blocked = [...blockedCaseIds(report, maxFailures)];
    info.blocked = blocked;
    Object.assign(historyEntry, {
      finished_at: nowIso(),
      captured_this_run: info.captured,
      failed_this_run: info.failed,
      research_requests: info.requests,
      stop_reason: info.stop_reason,
    });
    await persistCheckpoint();
    info.complete = report.capture_complete;

    if (report.capture_complete) {
      console.log('All 50 real answers captured and persisted. Independent review is still required; no quality score is assigned.');
    } else {
      console.log(`Checkpoint saved: ${completedCaseIds(report).size}/50 successful answers (stopped: ${info.stop_reason}). Remaining questions will be resumed on a later run.`);
    }
    if (!report.capture_complete && pendingCases(report, cases, maxFailures).length === 0 && blocked.length) {
      throw Error(`Evaluation cannot progress: ${blocked.length} question(s) failed ${maxFailures} separate runs and are blocked (${blocked.join(', ')}). The checkpoint is saved. Fix the cause (see error_detail and attempt_history in the decrypted report), then rerun with EVAL_MAX_FAILURES_PER_QUESTION raised.`);
    }
    return report;
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    finish();
    try {
      await client.auth.signOut();
    } catch (cleanupError) {
      if (runError) {
        runError.cleanupError = cleanupError;
        throw runError;
      }
      throw cleanupError;
    }
  }
}

/** Expose run results to later GitHub Actions steps (no-op outside Actions). */
export async function writeActionOutputs(info, env = process.env) {
  if (!env.GITHUB_OUTPUT || !info || info.stop_reason === undefined) return;
  const lines = [
    `changed=${info.changed ? 'true' : 'false'}`,
    `complete=${info.complete ? 'true' : 'false'}`,
    `captured=${info.captured ?? 0}`,
    `stop_reason=${info.stop_reason}`,
  ];
  await appendFile(env.GITHUB_OUTPUT, lines.join('\n') + '\n');
}

const invokedDirectly =
  Boolean(process.argv[1] && process.argv[1].endsWith('evaluate-stack.mjs')) || process.env.EVAL_STACK_CLI === '1';
if (invokedDirectly) {
  const info = {};
  try {
    await runLiveEvaluation({onRunInfo: value => Object.assign(info, value)});
  } finally {
    await writeActionOutputs(info);
  }
}
