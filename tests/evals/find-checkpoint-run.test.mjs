import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const find = createRequire(import.meta.url)('../../scripts/find-checkpoint-run.cjs');

function fake({runs, artifacts}) {
  const calls = {listRuns: [], outputs: {}};
  return {
    calls,
    github: {rest: {actions: {
      listWorkflowRuns: async args => { calls.listRuns.push(args); return {data: {workflow_runs: runs}}; },
      listWorkflowRunArtifacts: async ({run_id}) => ({data: {artifacts: artifacts[run_id] || []}}),
    }}},
    context: {repo: {owner: 'o', repo: 'r'}, runId: 99},
    core: {setOutput: (k, v) => { calls.outputs[k] = v; }, info() {}},
  };
}
const cp = (expired = false) => ({name: 'evaluation-checkpoint', expired});

test('skips the current run, expired artifacts and runs without a checkpoint', async () => {
  const f = fake({runs: [{id: 99}, {id: 5}, {id: 4}, {id: 3}], artifacts: {99: [cp()], 5: [cp(true)], 4: [{name: 'other', expired: false}], 3: [cp()]}});
  assert.equal(await find({...f, branch: 'main'}), '3');
  assert.equal(f.calls.outputs.run_id, '3');
  assert.equal(f.calls.listRuns[0].branch, 'main');
  assert.equal(f.calls.listRuns[0].status, 'completed');
});

test('starts fresh when no usable artifact exists', async () => {
  const f = fake({runs: [{id: 5}], artifacts: {5: [cp(true)]}});
  assert.equal(await find({...f, branch: 'main'}), '');
  assert.equal(f.calls.outputs.run_id, '');
});

test('looks only at the current branch, never another', async () => {
  const f = fake({runs: [], artifacts: {}});
  await find({...f, branch: 'fix/eval-checkpoint-v2-pipeline'});
  assert.equal(f.calls.listRuns[0].branch, 'fix/eval-checkpoint-v2-pipeline');
  await assert.rejects(() => find({...f, branch: ''}), /branch/);
});
