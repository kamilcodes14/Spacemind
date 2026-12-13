import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createCipheriv, randomBytes, scryptSync} from 'node:crypto';
import {encryptCheckpoint, V1_PREFIX} from '../../scripts/evaluation-checkpoint.mjs';

const KEY = 'e'.repeat(64);
const report = {status: 'captured', results: [{id: 'q1', answer: 'private answer'}]};

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'spacemind-eval-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

function run(input, output, env) {
  // Start from an empty secret environment so the host's real EVAL_* values never leak in.
  const base = {...process.env};
  delete base.EVAL_CHECKPOINT_KEY;
  delete base.EVAL_PASSWORD;
  return spawnSync(process.execPath, ['scripts/decrypt-evaluation-checkpoint.mjs', input, output], {
    cwd: process.cwd(),
    env: {...base, ...env},
    encoding: 'utf8',
  });
}

test('decrypt CLI reads the v2 key from the environment and writes a private report', async () => {
  await withDir(async dir => {
    const input = join(dir, 'checkpoint.enc');
    const output = join(dir, 'report.json');
    await writeFile(input, encryptCheckpoint(report, KEY));
    const child = run(input, output, {EVAL_CHECKPOINT_KEY: KEY});
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), report);
  });
});

test('decrypt CLI still opens legacy v1 password checkpoints', async () => {
  await withDir(async dir => {
    const password = 'long-test-password-for-decrypt-cli';
    const salt = 'spacemind-evaluation-checkpoint-v1:dedicated-eval-account';
    const key = scryptSync(password, salt, 32, {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(report))), cipher.final()]);
    const input = join(dir, 'legacy.enc');
    const output = join(dir, 'report.json');
    await writeFile(input, V1_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64'));
    const child = run(input, output, {EVAL_PASSWORD: password});
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), report);
  });
});

test('decrypt CLI refuses to run without a secret and never writes output for a wrong key', async () => {
  await withDir(async dir => {
    const input = join(dir, 'checkpoint.enc');
    const output = join(dir, 'report.json');
    await writeFile(input, encryptCheckpoint(report, KEY));
    const noSecret = run(input, output, {});
    assert.notEqual(noSecret.status, 0);
    assert.match(noSecret.stderr, /EVAL_CHECKPOINT_KEY/);
    const wrongKey = run(input, output, {EVAL_CHECKPOINT_KEY: 'f'.repeat(64)});
    assert.notEqual(wrongKey.status, 0);
    await assert.rejects(() => readFile(output, 'utf8'), {code: 'ENOENT'});
  });
});
