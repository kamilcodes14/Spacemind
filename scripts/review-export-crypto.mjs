// Passphrase-based encryption for the private review export (AES-256-GCM, scrypt).
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

export const EXPORT_PREFIX = 'spacemind-review-export-v1:';
const MIN_PASSPHRASE = 20;

function derive(passphrase, salt) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE} characters.`);
  }
  return scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
}

export function encryptReviewExport(plaintext, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return EXPORT_PREFIX + Buffer.concat([salt, iv, tag, body]).toString('base64');
}

export function decryptReviewExport(text, passphrase) {
  const trimmed = String(text).trim();
  if (!trimmed.startsWith(EXPORT_PREFIX)) throw new Error('Not a SpaceMind review export.');
  const raw = Buffer.from(trimmed.slice(EXPORT_PREFIX.length), 'base64');
  if (raw.length < 16 + 12 + 16 + 1) throw new Error('Review export is truncated.');
  const salt = raw.subarray(0, 16);
  const iv = raw.subarray(16, 28);
  const tag = raw.subarray(28, 44);
  const body = raw.subarray(44);
  const decipher = createDecipheriv('aes-256-gcm', derive(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new Error('Wrong passphrase or corrupted review export.');
  }
}
