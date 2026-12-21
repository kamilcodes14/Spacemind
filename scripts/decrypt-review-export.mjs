import { readFile, writeFile } from 'node:fs/promises';
import { decryptReviewExport } from './review-export-crypto.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: REVIEW_EXPORT_PASSPHRASE=... node scripts/decrypt-review-export.mjs <export.enc> <report.json>');
const passphrase = process.env.REVIEW_EXPORT_PASSPHRASE;
if (!passphrase) throw new Error('Set REVIEW_EXPORT_PASSPHRASE in the environment; do not pass it on the command line.');
await writeFile(output, decryptReviewExport(await readFile(input, 'utf8'), passphrase), { mode: 0o600 });
console.log(`Decrypted review export to ${output}. Keep it private; do not commit it.`);
