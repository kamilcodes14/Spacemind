// Choose the newest usable evaluation checkpoint from downloaded workflow artifacts.
//
//   EVAL_CHECKPOINT_KEY=... node scripts/restore-evaluation-checkpoint.mjs <out-path> <candidate>...
//
// Candidates are listed newest first. Each is decrypted and structurally validated; the first valid one is
// copied (atomically, mode 0600) to <out-path>. An unusable candidate is NEVER copied to <out-path>, so it can
// never be uploaded again as the newest artifact. If candidates exist but none is usable the script fails
// (a wrong key or corruption must not silently restart the baseline) unless EVAL_ALLOW_FRESH_BASELINE=1.
import {readFile, rename, unlink, open, mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {decryptCheckpoint, validateCheckpointStructure} from './evaluation-checkpoint.mjs';
import {completedCaseIds} from './evaluation-state.mjs';

/**
 * @param {{out: string, candidates: string[], secrets: {checkpointKey?: string, password?: string}, allowFresh?: boolean}} args
 */
export async function restoreFromCandidates({out, candidates, secrets, allowFresh = false}) {
  const outcomes = [];
  for (const candidate of candidates) {
    let raw;
    try {
      raw = await readFile(candidate, 'utf8');
    } catch (error) {
      outcomes.push({candidate, valid: false, reason: error.code === 'ENOENT' ? 'artifact was not downloaded' : `unreadable (${error.code || error.message})`});
      continue;
    }
    try {
      const report = validateCheckpointStructure(decryptCheckpoint(raw.trim(), secrets));
      const successes = completedCaseIds(report).size;
      outcomes.push({candidate, valid: true, successes});
      await mkdir(dirname(out), {recursive: true});
      const tmp = `${out}.${process.pid}.tmp`;
      const handle = await open(tmp, 'wx', 0o600);
      try {
        await handle.writeFile(raw, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await rename(tmp, out);
      } catch (error) {
        await unlink(tmp).catch(() => {});
        throw error;
      }
      return {restored: true, used: candidate, successes, outcomes};
    } catch (error) {
      if (outcomes.at(-1)?.candidate === candidate && outcomes.at(-1).valid) throw error; // failure while copying, not validation
      outcomes.push({candidate, valid: false, reason: error.message});
    }
  }
  if (candidates.length === 0) return {restored: false, fresh: true, reason: 'No earlier checkpoint artifact exists; this is the first run.', outcomes};
  if (allowFresh) {
    return {restored: false, fresh: true, reason: 'No usable checkpoint; starting a fresh baseline because EVAL_ALLOW_FRESH_BASELINE=1.', outcomes};
  }
  const error = new Error(
    `${candidates.length} checkpoint artifact(s) exist but none could be used, so no new baseline was started:\n` +
      outcomes.map(o => `  - ${o.candidate}: ${o.reason}`).join('\n') +
      '\nCheck EVAL_CHECKPOINT_KEY (was it rotated?). To deliberately discard old progress, rerun with EVAL_ALLOW_FRESH_BASELINE=1.',
  );
  error.outcomes = outcomes;
  throw error;
}

const invokedDirectly = Boolean(process.argv[1] && process.argv[1].endsWith('restore-evaluation-checkpoint.mjs'));
if (invokedDirectly) {
  const [out, ...candidates] = process.argv.slice(2);
  if (!out) {
    console.error('Usage: EVAL_CHECKPOINT_KEY=... node scripts/restore-evaluation-checkpoint.mjs <out-path> <candidate>...');
    process.exit(2);
  }
  try {
    const result = await restoreFromCandidates({
      out,
      candidates,
      secrets: {checkpointKey: process.env.EVAL_CHECKPOINT_KEY, password: process.env.EVAL_PASSWORD},
      allowFresh: process.env.EVAL_ALLOW_FRESH_BASELINE === '1',
    });
    for (const o of result.outcomes) console.log(`${o.valid ? 'valid  ' : 'REJECTED'} ${o.candidate}${o.valid ? ` (${o.successes}/50 answers)` : `: ${o.reason}`}`);
    console.log(result.restored ? `Restored checkpoint from ${result.used} (${result.successes}/50 answers).` : result.reason);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
