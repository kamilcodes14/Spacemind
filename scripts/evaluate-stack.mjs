// Capture live research answers with encrypted, resumable checkpoints.
// Never self-grade: every captured answer requires independent sentence-level review.
import {readFile, writeFile, mkdir, copyFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createClient as defaultCreateClient} from '@supabase/supabase-js';
import {RUBRIC_VERSION, digest, reviewTemplate, summarize, representativeSample} from './eval-review.mjs';
import {restoreReport, upsertResult, completedCaseIds, isComplete} from './evaluation-state.mjs';
import {
  resolveEncryptionConfig,
  readEncryptedCheckpoint,
  writeEncryptedCheckpoint,
} from './evaluation-checkpoint.mjs';

const CAPTURE_ERROR =
  /^(Research HTTP \d{3}|Test session refresh failed\.|Authenticated chat insert failed; stop and check RLS\.|Authenticated saved-answer readback mismatch\.|Empty research answer\.)$/;

const REQUIRED = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'EVAL_EMAIL',
  'EVAL_PASSWORD',
  'EVAL_BACKEND_REVISION',
  'EVAL_CHECKPOINT_KEY',
];

/**
 * Run one live evaluation capture batch with optional dependency injection for tests.
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {typeof defaultCreateClient} [options.createClient]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {typeof writeEncryptedCheckpoint} [options.writeCheckpoint]
 * @param {typeof readEncryptedCheckpoint} [options.readCheckpoint]
 * @param {(path: string, data: string) => Promise<void>} [options.writeDiagnostic]
 * @param {() => string} [options.nowIso]
 * @param {number} [options.maxQuestions]
 * @param {string} [options.revisionHint]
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

  if (REQUIRED.some(k => !env[k])) {
    throw Error(
      'Deployed evaluation requires Supabase URL/public key, a dedicated confirmed test account, EVAL_BACKEND_REVISION, and EVAL_CHECKPOINT_KEY. No evaluation ran.',
    );
  }

  const encryption = resolveEncryptionConfig(env);

  const base = env.SUPABASE_URL.replace(/\/$/, '');
  if (base !== 'https://aqblctjucyxqjmylojgc.supabase.co') {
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
    env.GITHUB_SHA ||
    (options.revisionHint ??
      execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim());
  const expected = {
    target: base,
    revision,
    rubricVersion: RUBRIC_VERSION,
    datasetHash: digest(cases),
    backendRevision,
    representativeSample: representativeSample(cases),
  };

  const checkpointPath = env.EVAL_CHECKPOINT_PATH || 'evals/checkpoint/latest-report.json';
  const secrets = {
    checkpointKey: env.EVAL_CHECKPOINT_KEY,
    password: env.EVAL_PASSWORD,
  };

  let previous = null;
  try {
    previous = await readCheckpoint(checkpointPath, secrets);
  } catch (error) {
    if (!(error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  const restored = restoreReport(previous, expected, cases);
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
  const report = restored.report;
  report.resume_history.push({
    at: nowIso(),
    runner_revision: revision,
    resumed: restored.resumed,
    reason: restored.reason,
    restored_successes: completedCaseIds(report).size,
  });
  console.log(restored.reason);

  const stamp = nowIso().replace(/[:.]/g, '-');
  await mkdir('evals/reports', {recursive: true});

  async function persistCheckpoint() {
    report.summary = summarize(report);
    report.capture_complete = isComplete(report, cases);
    report.status = report.capture_complete ? 'awaiting_independent_review' : 'capturing';
    const serialized = JSON.stringify(report, null, 2);
    await writeCheckpoint(checkpointPath, report, encryption.key);
    for (const file of ['evals/latest-report.json', `evals/reports/${stamp}.json`]) {
      try {
        await writeDiagnostic(file, serialized);
      } catch (diagError) {
        console.warn(
          `Diagnostic report write failed for ${file} after successful encrypted checkpoint: ${diagError.message}`,
        );
      }
    }
  }

  const client = createClient(base, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: {persistSession: false, autoRefreshToken: false},
  });
  const auth = await client.auth.signInWithPassword({
    email: env.EVAL_EMAIL,
    password: env.EVAL_PASSWORD,
  });
  if (auth.error) throw Error('Test account sign-in failed. Verify protected CI credentials.');

  let runError = null;
  try {
    const completed = completedCaseIds(report);
    // Never-attempted questions run before ones that already failed, and the least-failed first.
    // Otherwise a few persistently failing questions at the front would consume every batch
    // slot forever and starve the rest of the baseline.
    const failuresOf = id => report.results.find(row => row.id === id)?.failure_count || 0;
    const pending = cases
      .map((item, index) => ({item, index, failures: failuresOf(item.id)}))
      .filter(entry => !completed.has(entry.item.id))
      .sort((a, b) => a.failures - b.failures || a.index - b.index)
      .map(entry => entry.item);
    const configured = Number.parseInt(env.EVAL_MAX_QUESTIONS || '1', 10) || 1;
    const maxQuestions = Math.max(
      1,
      Math.min(options.maxQuestions ?? 5, configured),
    );

    for (const item of pending.slice(0, maxQuestions)) {
      const started = Date.now();
      const attempts = [];
      const priorFailures = failuresOf(item.id);
      let chatId = null;
      try {
        const chat = await client
          .from('chats')
          .insert({user_id: auth.data.user.id, title: `Evaluation ${stamp} ${item.id}`})
          .select('id')
          .single();
        if (chat.error) throw Error('Authenticated chat insert failed; stop and check RLS.');
        chatId = chat.data.id;
        const refreshed = await client.auth.refreshSession();
        if (refreshed.error) throw Error('Test session refresh failed.');
        const requestStarted = Date.now();
        const response = await fetchImpl(base + '/functions/v1/research', {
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
          signal: AbortSignal.timeout(180000),
        });
        attempts.push({status: response.status, latency_ms: Date.now() - requestStarted});
        if (!response.ok) throw Error(`Research HTTP ${response.status}`);
        const result = await response.json();
        if (typeof result.answer !== 'string' || !result.answer.trim()) {
          throw Error('Empty research answer.');
        }
        const latency = Date.now() - requestStarted;
        const saved = await client
          .from('messages')
          .select('id,answer')
          .eq('chat_id', chatId)
          .eq('id', result.message_id)
          .single();
        if (saved.error || saved.data.answer !== result.answer) {
          throw Error('Authenticated saved-answer readback mismatch.');
        }
        const row = {
          id: item.id,
          question: item.question,
          category: item.category,
          mode: item.mode,
          chat_id: chatId,
          captured_at: nowIso(),
          latency_ms: latency,
          total_elapsed_ms: Date.now() - started,
          attempts,
          source_count: result.citations?.length || 0,
          answer: result.answer,
          citations: result.citations || [],
          warnings: result.warnings || [],
          application_verification: {
            claims: result.claims,
            complete: result.verification_complete,
            confident: result.confident,
          },
          review_valid: false,
        };
        row.review = reviewTemplate(row, item);
        upsertResult(report, row, cases);
        await persistCheckpoint();
        console.log(
          `Captured and checkpointed ${item.id}: ${completedCaseIds(report).size}/50. Independent review pending.`,
        );
      } catch (error) {
        if (chatId) {
          try {
            await client.from('chats').delete().eq('id', chatId).eq('user_id', auth.data.user.id);
          } catch {
            /* best-effort chat cleanup */
          }
        }
        if (!CAPTURE_ERROR.test(String(error?.message || '')) && completedCaseIds(report).has(item.id)) {
          runError = error;
          console.error(
            `Checkpoint persistence failed after capturing ${item.id}. Stopping; answer is not treated as safely saved for resume until a later successful checkpoint.`,
          );
          upsertResult(
            report,
            {
              id: item.id,
              question: item.question,
              category: item.category,
              mode: item.mode,
              total_elapsed_ms: Date.now() - started,
              attempts,
              failure_count: priorFailures + 1,
              error: 'Checkpoint persistence failed after capture; will retry on a later run.',
            },
            cases,
          );
          throw error;
        }
        const row = {
          id: item.id,
          question: item.question,
          category: item.category,
          mode: item.mode,
          total_elapsed_ms: Date.now() - started,
          attempts,
          failure_count: priorFailures + 1,
          error: CAPTURE_ERROR.test(error.message)
            ? error.message
            : 'Evaluation request failed or timed out.',
        };
        upsertResult(report, row, cases);
        await persistCheckpoint();
        console.log(`Question ${item.id} not captured (${row.error}); it will be retried on a later run.`);
      }
    }

    await persistCheckpoint();
    if (report.capture_complete) {
      console.log(
        'All 50 real answers captured and persisted. Independent review is still required; no quality score is assigned.',
      );
    } else {
      console.log(
        `Checkpoint saved: ${completedCaseIds(report).size}/50 successful answers. Remaining questions will be resumed on a later run.`,
      );
    }
    return report;
  } catch (error) {
    runError = error;
    throw error;
  } finally {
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

const invokedDirectly =
  Boolean(process.argv[1] && process.argv[1].endsWith('evaluate-stack.mjs')) ||
  process.env.EVAL_STACK_CLI === '1';
if (invokedDirectly) {
  await runLiveEvaluation();
}
