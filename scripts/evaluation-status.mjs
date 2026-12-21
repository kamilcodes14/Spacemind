// Print a non-sensitive status summary of an encrypted evaluation checkpoint (counts and ids only;
// never questions, answers or sources).   EVAL_CHECKPOINT_KEY=... node scripts/evaluation-status.mjs <checkpoint>
import {readEncryptedCheckpoint} from './evaluation-checkpoint.mjs';
import {completedCaseIds, blockedCaseIds, failureCountOf, DEFAULT_MAX_FAILURES} from './evaluation-state.mjs';

export function describeCheckpoint(report, maxFailures = DEFAULT_MAX_FAILURES) {
  const done = completedCaseIds(report);
  const failing = report.results.filter(row => row.error && !done.has(row.id));
  return {
    schema_version: report.schema_version,
    backend_revision: report.backend_revision,
    successful_answers: done.size,
    remaining: 50 - done.size,
    failing_questions: failing.map(row => ({id: row.id, failures: failureCountOf(row)})),
    blocked_question_ids: [...blockedCaseIds(report, maxFailures)],
    capture_complete: Boolean(report.capture_complete),
    status: report.status,
    recent_runs: (report.resume_history || []).slice(-3).map(entry => ({
      at: entry.at,
      resumed: entry.resumed,
      restored_successes: entry.restored_successes,
      captured: entry.captured_this_run ?? null,
      failed: entry.failed_this_run ?? null,
      stop_reason: entry.stop_reason ?? null,
    })),
  };
}

const invokedDirectly = Boolean(process.argv[1] && process.argv[1].endsWith('evaluation-status.mjs'));
if (invokedDirectly) {
  const [path] = process.argv.slice(2);
  if (!path) {
    console.error('Usage: EVAL_CHECKPOINT_KEY=... node scripts/evaluation-status.mjs <checkpoint>');
    process.exit(2);
  }
  try {
    const report = await readEncryptedCheckpoint(path, {checkpointKey: process.env.EVAL_CHECKPOINT_KEY, password: process.env.EVAL_PASSWORD});
    if (!report) {
      console.log(JSON.stringify({checkpoint: 'absent', note: 'No checkpoint file; the next live run starts a fresh baseline.'}, null, 2));
    } else {
      console.log(JSON.stringify(describeCheckpoint(report), null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
