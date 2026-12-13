import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, rm, stat} from 'node:fs/promises';
import {createCipheriv, randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {encryptCheckpoint, keyFromPassword, V1_PREFIX} from '../../scripts/evaluation-checkpoint.mjs';

const report = {status: 'captured', results: [{id: 'q1', answer: 'private answer'}]};

/** A genuine legacy v1 file: scrypt(EVAL_PASSWORD) key, AES-256-GCM, same iv|tag|ciphertext layout. */
function legacyV1(value, password) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFromPassword(password), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return V1_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

async function runCli(env, setup) {
  const dir = await mkdtemp(join(tmpdir(), 'spacemind-eval-'));
  try {
    const input = join(dir, 'checkpoint.enc');
    const output = join(dir, 'report.json');
    await writeFile(input, await setup());
    const child = spawnSync(process.execPath, ['scripts/decrypt-evaluation-checkpoint.mjs', input, output], {
      cwd: process.cwd(),
      env: {PATH: process.env.PATH, ...env},
      encoding: 'utf8',
    });
    const written = await readFile(output, 'utf8').then(JSON.parse, () => null);
    const mode = written ? (await stat(output)).mode & 0o777 : null;
    return {child, written, mode};
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

test('decrypt CLI reads a legacy v1 checkpoint with EVAL_PASSWORD and writes a private (0600) report', async () => {
  const password = 'long-test-password-for-decrypt-cli';
  const {child, written, mode} = await runCli({EVAL_PASSWORD: password}, () => legacyV1(report, password));
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(written, report);
  if (process.platform !== 'win32') assert.equal(mode, 0o600);
});

test('decrypt CLI reads a v2 checkpoint with EVAL_CHECKPOINT_KEY', async () => {
  const key = 'ab'.repeat(32);
  const {child, written} = await runCli({EVAL_CHECKPOINT_KEY: key}, () => encryptCheckpoint(report, key));
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(written, report);
});

test('decrypt CLI refuses to run without a secret, and with the wrong one writes no report', async () => {
  const key = 'ab'.repeat(32);
  const none = await runCli({}, () => encryptCheckpoint(report, key));
  assert.notEqual(none.child.status, 0);
  assert.match(none.child.stderr, /EVAL_CHECKPOINT_KEY/);
  assert.equal(none.written, null);
  const wrong = await runCli({EVAL_CHECKPOINT_KEY: 'cd'.repeat(32)}, () => encryptCheckpoint(report, key));
  assert.notEqual(wrong.child.status, 0);
  assert.match(wrong.child.stderr, /authentication failed/);
  assert.equal(wrong.written, null);
});
