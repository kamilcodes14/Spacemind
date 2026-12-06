import {readFile,writeFile} from 'node:fs/promises';
import {decryptCheckpoint} from './evaluation-checkpoint.mjs';

const [input,output]=process.argv.slice(2);
if(!input||!output){
  throw new Error('Usage: EVAL_PASSWORD=... node scripts/decrypt-evaluation-checkpoint.mjs <encrypted-checkpoint> <report.json>');
}
if(!process.env.EVAL_PASSWORD)throw new Error('Set EVAL_PASSWORD in your local environment; do not pass it as a command-line argument.');
const encrypted=await readFile(input,'utf8');
const report=decryptCheckpoint(encrypted,process.env.EVAL_PASSWORD);
await writeFile(output,JSON.stringify(report,null,2),{mode:0o600});
console.log(`Decrypted checkpoint to ${output}. Keep this report private; it contains research prompts, answers and source excerpts.`);
