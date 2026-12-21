import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {readEncryptedCheckpoint} from '../../scripts/evaluation-checkpoint.mjs';
import {completedCaseIds} from '../../scripts/evaluation-state.mjs';
import {KEY, cases} from './helpers/eval-harness.mjs';

const child = (checkpoint, max, killOn, log) =>
  spawnSync(process.execPath, ['tests/evals/helpers/child-run.mjs', checkpoint, String(max), String(killOn), log], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });

test('SIGKILL mid-request twice, then finish: 20 → kill → 20 → kill → 10 = exactly 50 unique answers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-kill-'));
  const path = join(dir, 'latest-report.json');
  const log = join(dir, 'asked.log');
  const load = () => readEncryptedCheckpoint(path, {checkpointKey: KEY});
  try {
    // Process 1: answers and checkpoints 20, dies during the 21st request.
    let r = child(path, 50, 21, log);
    assert.equal(r.signal, 'SIGKILL', r.stderr);
    let report = await load();
    assert.equal(completedCaseIds(report).size, 20);
    assert.equal(report.results.length, 20);

    // Process 2: the unanswered 21st is asked again first; 20 more checkpointed, dies on the 21st again.
    r = child(path, 50, 21, log);
    assert.equal(r.signal, 'SIGKILL', r.stderr);
    report = await load();
    assert.equal(completedCaseIds(report).size, 40);

    // Process 3: finishes the remaining 10 and exits cleanly.
    r = child(path, 50, 0, log);
    assert.equal(r.status, 0, r.stderr);
    report = await load();
    assert.equal(completedCaseIds(report).size, 50);
    assert.equal(report.results.length, 50);
    assert.deepEqual(new Set(report.results.map(x => x.id)), new Set(cases.map(c => c.id)));
    assert.equal(report.results.every(x => !x.error && x.answer.trim()), true);
    assert.equal(report.capture_complete, true);
    assert.equal(report.status, 'awaiting_independent_review');
    assert.deepEqual(report.resume_history.map(h => h.resumed), [false, true, true]);

    // Only the two killed requests were ever repeated: 50 answers + 2 re-asked = 52 asks... minus
    // the killed asks being the same questions, so every other question was asked exactly once.
    const asked = (await readFile(log, 'utf8')).trim().split('\n').map(l => l.split(' ').slice(1).join(' '));
    const counts = new Map();
    for (const q of asked) counts.set(q, (counts.get(q) || 0) + 1);
    assert.equal(asked.length, 52);
    assert.equal([...counts.values()].filter(n => n === 2).length, 2);
    assert.equal([...counts.values()].filter(n => n > 2).length, 0);

    // No plaintext and no stray temp files were left in the checkpoint directory.
    const files = await readdir(dir);
    assert.equal(files.filter(f => f.endsWith('.tmp')).length, 0, files.join(','));
    assert.equal((await readFile(path, 'utf8')).includes('Answer to'), false);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
