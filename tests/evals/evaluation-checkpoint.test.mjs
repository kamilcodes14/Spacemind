import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCipheriv, randomBytes, scryptSync} from 'node:crypto';
import {
  encryptCheckpoint,
  decryptCheckpoint,
  parseCheckpointKey,
  resolveEncryptionConfig,
  keyFromPassword,
  writeEncryptedCheckpoint,
  readEncryptedCheckpoint,
  V1_PREFIX,
  V2_PREFIX,
} from '../../scripts/evaluation-checkpoint.mjs';

const V2_KEY_HEX = 'a'.repeat(64);
const V2_KEY = Buffer.from(V2_KEY_HEX, 'hex');
const V1_PASSWORD = 'test-only-long-password-for-evaluation';

test('v2 encryption round-trips without exposing report text', () => {
  const report = {
    results: [{id: 'q1', answer: 'private captured answer', citations: [{snippet: 'private source'}]}],
  };
  const encrypted = encryptCheckpoint(report, V2_KEY);
  assert.ok(encrypted.startsWith(V2_PREFIX));
  assert.ok(!encrypted.includes('private captured answer'));
  assert.deepEqual(decryptCheckpoint(encrypted, {checkpointKey: V2_KEY_HEX}), report);
});

test('v2 accepts 64-char hex string as key argument', () => {
  const encrypted = encryptCheckpoint({ok: true}, V2_KEY_HEX);
  assert.deepEqual(decryptCheckpoint(encrypted, {checkpointKey: V2_KEY_HEX}), {ok: true});
});

test('parseCheckpointKey rejects missing, short, and non-hex keys', () => {
  assert.throws(() => parseCheckpointKey(''), /64 hexadecimal/);
  assert.throws(() => parseCheckpointKey('short'), /64 hexadecimal/);
  assert.throws(() => parseCheckpointKey('g'.repeat(64)), /64 hexadecimal/);
  assert.throws(() => parseCheckpointKey('a'.repeat(63)), /64 hexadecimal/);
});

test('resolveEncryptionConfig requires EVAL_CHECKPOINT_KEY', () => {
  assert.throws(() => resolveEncryptionConfig({}), /EVAL_CHECKPOINT_KEY is required/);
  assert.throws(() => resolveEncryptionConfig({EVAL_CHECKPOINT_KEY: 'short'}), /64 hexadecimal/);
  const cfg = resolveEncryptionConfig({EVAL_CHECKPOINT_KEY: V2_KEY_HEX});
  assert.equal(cfg.version, 'v2');
  assert.equal(cfg.key.length, 32);
});

test('v2 rejects wrong key and tampering', () => {
  const encrypted = encryptCheckpoint({secret: 'test'}, V2_KEY);
  const otherKey = 'b'.repeat(64);
  assert.throws(() => decryptCheckpoint(encrypted, {checkpointKey: otherKey}));
  const tampered = encrypted.slice(0, -4) + 'AAAA';
  assert.throws(() => decryptCheckpoint(tampered, {checkpointKey: V2_KEY_HEX}));
});

test('v1 password-derived checkpoints still decrypt (backward compatibility)', () => {
  const salt = 'spacemind-evaluation-checkpoint-v1:dedicated-eval-account';
  const key = scryptSync(V1_PASSWORD, salt, 32, {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify({legacy: true, answer: 'old'}), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const encoded = V1_PREFIX + Buffer.concat([iv, tag, encrypted]).toString('base64');
  assert.deepEqual(decryptCheckpoint(encoded, {password: V1_PASSWORD}), {legacy: true, answer: 'old'});
});

test('v1 decryption rejects short passwords', () => {
  assert.throws(() => keyFromPassword('short'), /at least 16 characters/);
});

test('unsupported prefix is rejected', () => {
  assert.throws(() => decryptCheckpoint('not-a-checkpoint', {checkpointKey: V2_KEY_HEX}), /invalid or unsupported/);
});

test('atomic write creates only encrypted file contents', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-ckpt-'));
  const path = join(dir, 'latest-report.json');
  try {
    await writeEncryptedCheckpoint(path, {n: 1}, V2_KEY);
    const raw = await readFile(path, 'utf8');
    assert.ok(raw.startsWith(V2_PREFIX));
    assert.ok(!raw.includes('"n":1'));
    const loaded = await readEncryptedCheckpoint(path, {checkpointKey: V2_KEY_HEX});
    assert.deepEqual(loaded, {n: 1});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('readEncryptedCheckpoint returns null for missing file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-ckpt-'));
  try {
    const loaded = await readEncryptedCheckpoint(join(dir, 'missing.json'), {
      checkpointKey: V2_KEY_HEX,
    });
    assert.equal(loaded, null);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('readEncryptedCheckpoint does not silently discard corrupt files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-ckpt-'));
  const path = join(dir, 'latest-report.json');
  try {
    await writeFile(path, 'not-valid-ciphertext');
    await assert.rejects(
      () => readEncryptedCheckpoint(path, {checkpointKey: V2_KEY_HEX}),
      /invalid or unsupported/,
    );
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('failed atomic write does not replace an existing valid checkpoint', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-ckpt-atom-'));
  const path = join(dir, 'latest-report.json');
  try {
    await writeEncryptedCheckpoint(path, {n: 1}, V2_KEY);
    const before = await readFile(path, 'utf8');
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'not-a-directory');
    await assert.rejects(
      () => writeEncryptedCheckpoint(join(blocker, 'child.json'), {n: 2}, V2_KEY),
      /ENOTDIR|EEXIST|ENOENT/,
    );
    assert.equal(await readFile(path, 'utf8'), before);
    assert.deepEqual(await readEncryptedCheckpoint(path, {checkpointKey: V2_KEY_HEX}), {n: 1});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
