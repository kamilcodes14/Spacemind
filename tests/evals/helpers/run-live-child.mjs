// Runs the real runLiveEvaluation in its own process so a test can SIGKILL it mid-run.
import {runLiveEvaluation} from '../../../scripts/evaluate-stack.mjs';
await runLiveEvaluation({
  maxQuestions: 25,
  expectedBase: process.env.SUPABASE_URL,
  writeDiagnostic: async () => {},
  sleep: async () => {},
});
