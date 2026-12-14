// Finds the newest completed run of this workflow, on the same branch as the current run,
// that still has an unexpired encrypted checkpoint artifact. Kept out of the workflow YAML so
// it can be tested. Branch isolation matters: a run dispatched from a feature branch must not
// feed, or be fed by, the scheduled baseline on the default branch.
module.exports = async function findCheckpointRun({
  github,
  context,
  core,
  branch = process.env.GITHUB_REF_NAME,
  workflowFile = 'model-evaluation.yml',
  artifactName = 'evaluation-checkpoint',
}) {
  if (!branch) throw new Error('Cannot determine the branch for checkpoint lookup.');
  const {owner, repo} = context.repo;
  const runs = await github.rest.actions.listWorkflowRuns({
    owner,
    repo,
    workflow_id: workflowFile,
    branch,
    status: 'completed',
    per_page: 30,
  });
  for (const run of runs.data.workflow_runs) {
    if (run.id === context.runId) continue;
    const artifacts = await github.rest.actions.listWorkflowRunArtifacts({
      owner,
      repo,
      run_id: run.id,
      per_page: 100,
    });
    if (artifacts.data.artifacts.some(a => a.name === artifactName && !a.expired)) {
      core.setOutput('run_id', String(run.id));
      core.info(`Using checkpoint from workflow run ${run.id} on ${branch}`);
      return String(run.id);
    }
  }
  core.setOutput('run_id', '');
  core.info(`No previous checkpoint artifact on ${branch}; starting a fresh baseline.`);
  return '';
};
