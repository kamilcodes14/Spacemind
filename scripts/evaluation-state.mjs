export function createReport({ target, revision, rubricVersion, datasetHash, backendRevision, representativeSample, createdAt = new Date().toISOString() }) {
  return {
    schema_version: 2,
    created_at: createdAt,
    target,
    revision,
    rubric_version: rubricVersion,
    dataset_sha256: datasetHash,
    backend_revision: backendRevision,
    representative_sample: representativeSample,
    status: 'capturing',
    results: [],
    resume_history: [],
  };
}

export function isSuccessfulResult(row) {
  return Boolean(row && !row.error && typeof row.answer === 'string' && row.answer.trim());
}

export function restoreReport(candidate, expected, cases) {
  if (!candidate) return { report: createReport(expected), resumed: false, reason: 'No previous checkpoint.' };
  const mismatches = [];
  for (const key of ['schema_version', 'target', 'rubric_version', 'dataset_sha256', 'backend_revision']) {
    const expectedValue = key === 'schema_version' ? 2
      : key === 'rubric_version' ? expected.rubricVersion
      : key === 'dataset_sha256' ? expected.datasetHash
      : key === 'backend_revision' ? expected.backendRevision
      : expected[key];
    if (candidate[key] !== expectedValue) mismatches.push(key);
  }
  if (mismatches.length) {
    return {
      report: createReport(expected),
      resumed: false,
      reason: `Checkpoint does not match current evaluation (${mismatches.join(', ')}); starting a clean baseline.`,
    };
  }
  if (!Array.isArray(candidate.results)) throw new Error('Checkpoint results must be an array.');
  const caseById = new Map(cases.map(item => [item.id, item]));
  const rows = new Map();
  for (const row of candidate.results) {
    if (!row || !caseById.has(row.id)) throw new Error('Checkpoint contains an unknown case ID.');
    if (rows.has(row.id)) throw new Error('Checkpoint contains duplicate case IDs.');
    const item = caseById.get(row.id);
    if (row.mode !== item.mode || (row.question && row.question !== item.question)) {
      throw new Error(`Checkpoint case identity/mode mismatch: ${row.id}`);
    }
    rows.set(row.id, row);
  }
  return {
    report: {
      ...candidate,
      results: cases.filter(item => rows.has(item.id)).map(item => rows.get(item.id)),
      resume_history: Array.isArray(candidate.resume_history) ? candidate.resume_history : [],
      status: 'capturing',
    },
    resumed: true,
    reason: `Restored ${[...rows.values()].filter(isSuccessfulResult).length}/${cases.length} successful responses.`,
  };
}

export function upsertResult(report, row, cases) {
  const rows = new Map(report.results.map(existing => [existing.id, existing]));
  rows.set(row.id, row);
  report.results = cases.filter(item => rows.has(item.id)).map(item => rows.get(item.id));
  return report;
}

export function completedCaseIds(report) {
  return new Set(report.results.filter(isSuccessfulResult).map(row => row.id));
}

export function isComplete(report, cases) {
  const completed = completedCaseIds(report);
  return completed.size === cases.length && cases.every(item => completed.has(item.id));
}

export const DEFAULT_MAX_FAILURES = 5;

/** Failed runs recorded against a question (legacy error rows without a counter count as one). */
export function failureCountOf(row) {
  if (Number.isInteger(row?.failure_count) && row.failure_count >= 0) return row.failure_count;
  return row && row.error ? 1 : 0;
}

/** A question that failed too many separate runs is parked so it cannot starve the rest. */
export function isBlockedResult(row, maxFailures = DEFAULT_MAX_FAILURES) {
  return Boolean(row) && !isSuccessfulResult(row) && failureCountOf(row) >= maxFailures;
}

export function blockedCaseIds(report, maxFailures = DEFAULT_MAX_FAILURES) {
  return new Set(report.results.filter(row => isBlockedResult(row, maxFailures)).map(row => row.id));
}

/**
 * Questions still to capture, least-failed first (dataset order breaks ties), excluding blocked ones.
 * Never-attempted questions therefore always run before questions that already failed.
 */
export function pendingCases(report, cases, maxFailures = DEFAULT_MAX_FAILURES) {
  const done = completedCaseIds(report);
  const byId = new Map(report.results.map(row => [row.id, row]));
  return cases
    .map((item, index) => ({item, index, failures: failureCountOf(byId.get(item.id))}))
    .filter(({item, failures}) => !done.has(item.id) && failures < maxFailures)
    .sort((a, b) => a.failures - b.failures || a.index - b.index)
    .map(({item}) => item);
}
