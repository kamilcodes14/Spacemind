import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encryptCheckpoint, V2_PREFIX} from '../../scripts/evaluation-checkpoint.mjs';
import {restoreFromCandidates} from '../../scripts/restore-evaluation-checkpoint.mjs';
import {describeCheckpoint} from '../../scripts/evaluation-status.mjs';

const KEY = 'ab'.repeat(32);
const secrets = {checkpointKey: KEY};
const report = n => ({
  schema_version: 2,
  backend_revision: 'rev',
  status: 'capturing',
  capture_complete: false,
  results: Array.from({length: n}, (_, i) => ({id: `q${i + 1}`, question: `secret question ${i}`, answer: `secret answer ${i}`})),
  resume_history: [{at: 't1', resumed: false, restored_successes: 0}],
});
async function setup(files) {
  const dir = await mkdtemp(join(tmpdir(), 'spacemind-restore-'));
  const paths = [];
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    if (content !== null) await writeFile(path, content);
    paths.push(path);
  }
  return {dir, paths, out: join(dir, 'restored', 'latest-report.json')};
}
const bytes = n => encryptCheckpoint(report(n), KEY);

test('the newest valid checkpoint is restored byte-for-byte with private permissions', async () => {
  const newest = bytes(30);
  const {dir, paths, out} = await setup({newest, older: bytes(10)});
  try {
    const result = await restoreFromCandidates({out, candidates: paths, secrets});
    assert.equal(result.restored, true);
    assert.equal(result.successes, 30);
    assert.equal(await readFile(out, 'utf8'), newest);
    if (process.platform !== 'win32') assert.equal((await stat(out)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('a corrupted newest artifact is skipped in favour of the next valid one and is never copied to the output', async () => {
  const good = bytes(20);
  const flipped = good.slice(0, -10) + (good.at(-10) === 'A' ? 'B' : 'A') + good.slice(-9);
  const {dir, paths, out} = await setup({corrupt: flipped, truncated: good.slice(0, V2_PREFIX.length + 12), plaintext: JSON.stringify(report(40)), missing: null, valid: good});
  try {
    const result = await restoreFromCandidates({out, candidates: paths, secrets});
    assert.equal(result.restored, true);
    assert.equal(result.used, paths[4]);
    assert.equal(await readFile(out, 'utf8'), good);
    assert.deepEqual(result.outcomes.slice(0, 4).map(o => o.valid), [false, false, false, false]);
    assert.match(result.outcomes[0].reason, /could not be authenticated/);
    assert.match(result.outcomes[1].reason, /truncated/);
    assert.match(result.outcomes[2].reason, /invalid or unsupported/);
    assert.match(result.outcomes[3].reason, /not downloaded/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('a wrong key (for example a rotated secret) fails loudly instead of restarting the baseline', async () => {
  const {dir, paths, out} = await setup({a: bytes(20), b: bytes(10)});
  try {
    await assert.rejects(restoreFromCandidates({out, candidates: paths, secrets: {checkpointKey: 'cd'.repeat(32)}}), error => {
      assert.match(error.message, /none could be used, so no new baseline was started/);
      assert.match(error.message, /EVAL_ALLOW_FRESH_BASELINE=1/);
      return true;
    });
    assert.deepEqual(await readdir(dir).then(names => names.filter(n => n === 'restored')), [], 'nothing was written');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('with no earlier artifact the first run starts fresh; an explicit opt-in allows discarding unusable ones', async () => {
  const first = await restoreFromCandidates({out: '/nonexistent/x', candidates: [], secrets});
  assert.equal(first.fresh, true);
  const {dir, paths, out} = await setup({bad: 'not a checkpoint'});
  try {
    const forced = await restoreFromCandidates({out, candidates: paths, secrets, allowFresh: true});
    assert.equal(forced.fresh, true);
    assert.match(forced.reason, /EVAL_ALLOW_FRESH_BASELINE=1/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('a structurally invalid but correctly encrypted checkpoint is rejected (duplicate ids, wrong schema)', async () => {
  const dup = report(3); dup.results[2].id = 'q1';
  const wrongSchema = {...report(3), schema_version: 1};
  const {dir, paths, out} = await setup({dup: encryptCheckpoint(dup, KEY), schema: encryptCheckpoint(wrongSchema, KEY)});
  try {
    await assert.rejects(restoreFromCandidates({out, candidates: paths, secrets}), error => {
      assert.match(error.message, /duplicate case id q1/);
      assert.match(error.message, /schema_version 1/);
      return true;
    });
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('the CLI restores, reports each candidate without leaking secrets, and uses distinct exit codes', async () => {
  const {dir, paths, out} = await setup({bad: 'garbage', good: bytes(7)});
  try {
    const run = (extra = {}, args = [out, ...paths]) =>
      spawnSync(process.execPath, ['scripts/restore-evaluation-checkpoint.mjs', ...args], {cwd: process.cwd(), env: {PATH: process.env.PATH, EVAL_CHECKPOINT_KEY: KEY, ...extra}, encoding: 'utf8'});
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /REJECTED .*bad/);
    assert.match(ok.stdout, /Restored checkpoint from .*good \(7\/50 answers\)/);
    assert.ok(!ok.stdout.includes('secret answer') && !ok.stdout.includes(KEY));
    const wrong = run({EVAL_CHECKPOINT_KEY: 'cd'.repeat(32)}, [join(dir, 'out2'), paths[1]]);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /no new baseline was started/);
    assert.equal(run({}, []).status, 2);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('the status summary exposes counts and ids but never questions, answers or sources', () => {
  const r = report(12);
  r.results[0].error = 'Research HTTP 500'; delete r.results[0].answer; r.results[0].failure_count = 5;
  r.resume_history.push({at: 't2', resumed: true, restored_successes: 11, captured_this_run: 0, failed_this_run: 1, stop_reason: 'queue_exhausted'});
  const status = describeCheckpoint(r);
  assert.equal(status.successful_answers, 11);
  assert.deepEqual(status.blocked_question_ids, ['q1']);
  assert.deepEqual(status.failing_questions, [{id: 'q1', failures: 5}]);
  assert.equal(status.recent_runs.at(-1).stop_reason, 'queue_exhausted');
  assert.ok(!JSON.stringify(status).includes('secret'));
});
