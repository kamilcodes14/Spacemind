// Runs runLiveEvaluation in its own process against the fake backend so a test can SIGKILL it
// mid-request, exactly like a runner being cancelled or losing power.
// usage: node child-run.mjs <checkpointPath> <maxQuestions> <killOnLiveCall|0> <logPath>
import {appendFileSync} from 'node:fs';
import {runLiveEvaluation} from '../../../scripts/evaluate-stack.mjs';
import {baseEnv, createBackend} from './eval-harness.mjs';

const [checkpointPath, maxQuestions, killOn, logPath] = process.argv.slice(2);
const backend = createBackend();
let calls = 0;
const fetchImpl = async (url, init) => {
  calls += 1;
  const asked = JSON.parse(init.body).question;
  appendFileSync(logPath, `${calls} ${asked.replace(/\s+/g, " ")}\n`);
  if (Number(killOn) && calls === Number(killOn)) process.kill(process.pid, 'SIGKILL');
  return backend.fetchImpl(url, init);
};
await runLiveEvaluation({
  env: baseEnv(checkpointPath, {EVAL_MAX_QUESTIONS: maxQuestions}),
  createClient: backend.createClient,
  fetchImpl,
  revisionHint: 'child-sha',
  maxQuestions: Number(maxQuestions),
});
