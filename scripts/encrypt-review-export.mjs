import { readFile, writeFile } from 'node:fs/promises';
import { encryptReviewExport } from './review-export-crypto.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node scripts/encrypt-review-export.mjs <plain-report.json> <export.enc>');
const passphrase = process.env.REVIEW_EXPORT_PASSPHRASE;
if (!passphrase) throw new Error('Set REVIEW_EXPORT_PASSPHRASE in the environment.');
await writeFile(output, encryptReviewExport(await readFile(input), passphrase), { mode: 0o600 });
console.log('Wrote passphrase-encrypted review export. No plaintext or key was uploaded.');
