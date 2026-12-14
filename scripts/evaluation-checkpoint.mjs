/**
 * Versioned evaluation checkpoint encryption.
 *
 * v1: AES-256-GCM key derived from EVAL_PASSWORD via scrypt (legacy decrypt for resume).
 * v2: AES-256-GCM with a dedicated 32-byte key from EVAL_CHECKPOINT_KEY (64 hex chars).
 *
 * New checkpoints are always written as v2. Plaintext checkpoints are never written.
 */
import {createCipheriv, createDecipheriv, randomBytes, scryptSync} from 'node:crypto';
import {mkdir, open, readFile, rename, unlink} from 'node:fs/promises';
import {dirname} from 'node:path';

export const V1_PREFIX = 'spacemind-evaluation-checkpoint-v1:';
export const V2_PREFIX = 'spacemind-evaluation-checkpoint-v2:';
const V1_SALT = 'spacemind-evaluation-checkpoint-v1:dedicated-eval-account';

/**
 * Validate and parse EVAL_CHECKPOINT_KEY: exactly 64 hexadecimal characters (32 bytes).
 * @param {string} keyHex
 * @returns {Buffer}
 */
export function parseCheckpointKey(keyHex) {
  if (typeof keyHex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error(
      'EVAL_CHECKPOINT_KEY must be exactly 64 hexadecimal characters (32 random bytes). Generate with: openssl rand -hex 32',
    );
  }
  return Buffer.from(keyHex, 'hex');
}

/**
 * Derive v1 key from account password (legacy).
 * @param {string} password
 * @returns {Buffer}
 */
export function keyFromPassword(password) {
  if (typeof password !== 'string' || password.length < 16) {
    throw new Error(
      'A dedicated evaluation account password of at least 16 characters is required for v1 checkpoint decryption.',
    );
  }
  return scryptSync(password, V1_SALT, 32, {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
}

/**
 * Resolve encryption material for *new* (v2) checkpoints.
 * Requires EVAL_CHECKPOINT_KEY. Does not fall back to password for new writes.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{version: 'v2', key: Buffer}}
 */
export function resolveEncryptionConfig(env = process.env) {
  const keyHex = env.EVAL_CHECKPOINT_KEY;
  if (!keyHex || typeof keyHex !== 'string' || !keyHex.trim()) {
    throw new Error(
      'EVAL_CHECKPOINT_KEY is required for checkpoint encryption. Generate with: openssl rand -hex 32',
    );
  }
  return {version: 'v2', key: parseCheckpointKey(keyHex.trim())};
}

/**
 * Encrypt a report as a v2 checkpoint (dedicated key only).
 * @param {unknown} value
 * @param {Buffer|string} keyOrHex - 32-byte Buffer or 64-char hex string
 */
export function encryptCheckpoint(value, keyOrHex) {
  const key = Buffer.isBuffer(keyOrHex) ? keyOrHex : parseCheckpointKey(keyOrHex);
  if (key.length !== 32) {
    throw new Error('v2 checkpoint key must be 32 bytes.');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return V2_PREFIX + Buffer.concat([iv, tag, encrypted]).toString('base64');
}

/**
 * Decrypt v1 (password) or v2 (dedicated key) checkpoints.
 * Corrupt or wrong-key material throws; never returns partial plaintext.
 *
 * @param {string} encoded
 * @param {{checkpointKey?: string, password?: string}} [secrets]
 */
export function decryptCheckpoint(encoded, secrets = {}) {
  if (typeof encoded !== 'string') {
    throw new Error('Evaluation checkpoint format is invalid or unsupported.');
  }

  if (encoded.startsWith(V2_PREFIX)) {
    const keyHex = secrets.checkpointKey ?? process.env.EVAL_CHECKPOINT_KEY;
    const key = parseCheckpointKey(typeof keyHex === 'string' ? keyHex.trim() : '');
    return decryptPayload(encoded.slice(V2_PREFIX.length), key);
  }

  if (encoded.startsWith(V1_PREFIX)) {
    const password = secrets.password ?? process.env.EVAL_PASSWORD;
    const key = keyFromPassword(password);
    return decryptPayload(encoded.slice(V1_PREFIX.length), key);
  }

  throw new Error('Evaluation checkpoint format is invalid or unsupported.');
}

function decryptPayload(b64, key) {
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length < 29) throw new Error('Evaluation checkpoint is truncated.');
  const iv = bytes.subarray(0, 12);
  const tag = bytes.subarray(12, 28);
  const encrypted = bytes.subarray(28);
  let plaintext;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch {
    // AES-GCM cannot tell a wrong key from corrupted or tampered data, so say both.
    throw new Error(
      'Evaluation checkpoint could not be authenticated: wrong EVAL_CHECKPOINT_KEY (or EVAL_PASSWORD for v1), or the file is corrupted or was modified.',
    );
  }
  try {
    return JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new Error('Evaluation checkpoint decrypted but is not valid JSON.');
  }
}

/**
 * Structural sanity check for a decrypted checkpoint (independent of the current dataset).
 * Throws with a specific reason; returns the report when valid.
 * @param {unknown} report
 */
export function validateCheckpointStructure(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('Checkpoint is not an object.');
  if (report.schema_version !== 2) throw new Error(`Unsupported checkpoint schema_version ${String(report.schema_version)}.`);
  if (!Array.isArray(report.results)) throw new Error('Checkpoint results must be an array.');
  const seen = new Set();
  for (const row of report.results) {
    if (!row || typeof row.id !== 'string' || !row.id) throw new Error('Checkpoint contains a result without a case id.');
    if (seen.has(row.id)) throw new Error(`Checkpoint contains duplicate case id ${row.id}.`);
    seen.add(row.id);
  }
  return report;
}

/**
 * Atomically write an encrypted checkpoint to path (temp file + rename).
 * Never writes plaintext to the checkpoint path.
 * @param {string} path
 * @param {unknown} report
 * @param {Buffer} key
 */
export async function writeEncryptedCheckpoint(path, report, key) {
  const payload = encryptCheckpoint(report, key);
  await mkdir(dirname(path), {recursive: true});
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    // Flush file contents to disk before the rename so a crash or power loss can never
    // leave a renamed-but-empty checkpoint in place of the previous valid one.
    const handle = await open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(payload, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (error) {
    try {
      await unlink(tmp);
    } catch {
      /* ignore cleanup failure of temp */
    }
    throw error;
  }
  try {
    const directory = await open(dirname(path), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    /* directory fsync is unsupported on some platforms; the file itself is already durable */
  }
}

/**
 * Load and decrypt a checkpoint file if present.
 * ENOENT → null. Corrupt / wrong key → throw (do not discard silently).
 * @param {string} path
 * @param {{checkpointKey?: string, password?: string}} [secrets]
 */
export async function readEncryptedCheckpoint(path, secrets = {}) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  return decryptCheckpoint(raw, secrets);
}
