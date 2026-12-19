import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptReviewExport, encryptReviewExport } from '../../scripts/review-export-crypto.mjs';

const PASS = 'a-long-test-passphrase-123';
const DATA = Buffer.from(JSON.stringify({ results: [{ id: 'q1', answer: 'Kepler' }] }));

test('review export round-trips with the right passphrase', () => {
  const enc = encryptReviewExport(DATA, PASS);
  assert.ok(enc.startsWith('spacemind-review-export-v1:'));
  assert.ok(!enc.includes('Kepler'));
  assert.deepEqual(decryptReviewExport(enc, PASS), DATA);
});

test('wrong passphrase and tampering are rejected', () => {
  const enc = encryptReviewExport(DATA, PASS);
  assert.throws(() => decryptReviewExport(enc, 'another-long-passphrase-456'), /Wrong passphrase/);
  const tampered = enc.slice(0, -4) + (enc.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  assert.throws(() => decryptReviewExport(tampered, PASS), /Wrong passphrase|truncated/);
});

test('short passphrases and foreign files are rejected', () => {
  assert.throws(() => encryptReviewExport(DATA, 'short'), /at least 20/);
  assert.throws(() => decryptReviewExport('hello', PASS), /Not a SpaceMind/);
});
