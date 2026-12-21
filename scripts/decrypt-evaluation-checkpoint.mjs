import {readFile, writeFile} from 'node:fs/promises';
import {decryptCheckpoint} from './evaluation-checkpoint.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  throw new Error(
    'Usage: EVAL_CHECKPOINT_KEY=... node scripts/decrypt-evaluation-checkpoint.mjs <encrypted-checkpoint> <report.json>\n' +
      'Legacy v1: EVAL_PASSWORD=... (password ≥16 chars) for older checkpoints.',
  );
}
const secrets = {
  checkpointKey: process.env.EVAL_CHECKPOINT_KEY,
  password: process.env.EVAL_PASSWORD,
};
if (!secrets.checkpointKey && !secrets.password) {
  throw new Error('Set EVAL_CHECKPOINT_KEY (v2) or EVAL_PASSWORD (v1) in the environment; do not pass secrets on the command line.');
}
const encrypted = await readFile(input, 'utf8');
const report = decryptCheckpoint(encrypted, secrets);
await writeFile(output, JSON.stringify(report, null, 2), {mode: 0o600});
console.log(
  `Decrypted checkpoint to ${output}. Keep this report private; it contains research prompts, answers and source excerpts.`,
);
