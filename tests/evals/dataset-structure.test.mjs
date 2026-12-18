/**
 * Structural validation of the official 50-question evaluation dataset.
 * These checks guard the measurement system; they do not score model answers.
 *
 * Numerical reference values are computed with independent closed-form
 * two-body equations (Kepler period and Hohmann total Δv). Production
 * orbits.js functions are intentionally NOT imported.
 */
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {dimensions} from '../../scripts/eval-review.mjs';

const cases = JSON.parse(
  await readFile(new URL('../../evals/space-questions.json', import.meta.url), 'utf8'),
);

const ALLOWED_CATEGORIES = new Set(['numerical', 'concept', 'false_premise', 'future_date']);
const REQUIRED_TOP = ['id', 'question', 'gold_answer', 'category', 'mode', 'rubric'];

/** Earth gravitational parameter and radius used by the dataset (km, s). */
const MU_EARTH = 398600.4418;
const R_EARTH = 6378.137;

/** Expected units by numeric.kind (exact string match required). */
const EXPECTED_UNITS = {
  period: 'minutes',
  hohmann: 'km/s',
};

/**
 * Independent closed-form circular orbital period in minutes.
 * T = 2π √(a³/μ), a = R + h; result converted from seconds to minutes.
 */
function independentPeriodMinutes(altitudeKm) {
  const a = R_EARTH + altitudeKm;
  const T_sec = 2 * Math.PI * Math.sqrt((a * a * a) / MU_EARTH);
  return T_sec / 60;
}

/**
 * Independent closed-form ideal coplanar Hohmann total |Δv| in km/s.
 * Δv = |vt1 − v1| + |v2 − vt2| with circular velocities and transfer ellipse.
 */
function independentHohmannTotalKmS(startAltKm, endAltKm) {
  const r1 = R_EARTH + startAltKm;
  const r2 = R_EARTH + endAltKm;
  const a_t = (r1 + r2) / 2;
  const v1 = Math.sqrt(MU_EARTH / r1);
  const v2 = Math.sqrt(MU_EARTH / r2);
  const vt1 = Math.sqrt(MU_EARTH * (2 / r1 - 1 / a_t));
  const vt2 = Math.sqrt(MU_EARTH * (2 / r2 - 1 / a_t));
  return Math.abs(vt1 - v1) + Math.abs(v2 - vt2);
}

const rawDataset = await readFile(
  new URL('../../evals/space-questions.json', import.meta.url),
);
const DATASET_SHA256 = createHash('sha256').update(rawDataset).digest('hex');

console.log('dataset-structure: validating', cases.length, 'cases');
console.log('Dataset content SHA-256:', DATASET_SHA256);

// 1. Exactly 50 unique IDs
assert.equal(cases.length, 50, 'dataset must contain exactly 50 questions');
const ids = cases.map(c => c.id);
assert.equal(new Set(ids).size, 50, 'all question IDs must be unique');

// 2. Required fields and valid rubric structures
for (const c of cases) {
  for (const k of REQUIRED_TOP) {
    assert.ok(c[k] != null && c[k] !== '', `${c.id}: missing required field ${k}`);
  }
  assert.ok(ALLOWED_CATEGORIES.has(c.category), `${c.id}: unknown category ${c.category}`);
  assert.equal(typeof c.question, 'string');
  assert.ok(c.question.trim().length > 10, `${c.id}: question too short`);
  assert.equal(typeof c.gold_answer, 'string');
  assert.ok(c.gold_answer.trim().length > 5, `${c.id}: gold_answer too short`);
  assert.equal(typeof c.rubric, 'object');
  for (const d of dimensions) {
    assert.ok(
      typeof c.rubric[d] === 'string' && c.rubric[d].length > 0,
      `${c.id}: missing rubric dimension ${d}`,
    );
  }
}

// 3. No accidental duplicate question text
const questionTexts = cases.map(c => c.question.trim().toLowerCase());
assert.equal(new Set(questionTexts).size, 50, 'duplicate question text detected');

// 4. Numerical questions: exact units, inputs, independent closed-form check
let numericalCount = 0;
for (const c of cases) {
  if (!c.numeric) continue;
  numericalCount++;
  const n = c.numeric;
  assert.ok(['period', 'hohmann'].includes(n.kind), `${c.id}: unexpected numeric.kind`);
  assert.ok(Number.isFinite(n.value), `${c.id}: numeric.value must be finite`);
  assert.ok(Number.isFinite(n.tolerance) && n.tolerance > 0, `${c.id}: positive tolerance required`);

  // Exact expected unit string
  const expectedUnit = EXPECTED_UNITS[n.kind];
  assert.equal(
    n.unit,
    expectedUnit,
    `${c.id}: numeric.unit must be exactly "${expectedUnit}" (got "${n.unit}")`,
  );

  let actual;
  if (n.kind === 'period') {
    assert.ok(Number.isFinite(n.altitude), `${c.id}: period cases need altitude`);
    actual = independentPeriodMinutes(n.altitude);
  } else {
    assert.ok(
      Number.isFinite(n.start) && Number.isFinite(n.end),
      `${c.id}: hohmann cases need start and end altitudes`,
    );
    actual = independentHohmannTotalKmS(n.start, n.end);
  }
  assert.ok(
    Math.abs(actual - n.value) <= n.tolerance,
    `${c.id}: independent closed-form mismatch (got ${actual}, expected ${n.value} ± ${n.tolerance})`,
  );
}
assert.equal(numericalCount, 20, 'expected exactly 20 numerical cases');

// 5. Challenge categories present
assert.ok(
  cases.some(c => c.category === 'false_premise'),
  'at least one false_premise case required',
);
assert.ok(
  cases.some(c => c.category === 'future_date'),
  'at least one future_date case required',
);

// 6. Document known exact numerical duplicates (Hohmann symmetry)
const byValue = new Map();
for (const c of cases) {
  if (c.numeric?.kind === 'hohmann') {
    const key = c.numeric.value.toFixed(12);
    if (!byValue.has(key)) byValue.set(key, []);
    byValue.get(key).push(c.id);
  }
}
const symmetricPairs = [...byValue.values()].filter(list => list.length > 1);
console.log('Known Hohmann value collisions (symmetry):', symmetricPairs);
assert.ok(
  symmetricPairs.length >= 1,
  'expected documented Hohmann symmetry pairs (audit notes DUPLICATE status)',
);

// 7. Meaningful dataset digest: content SHA-256 of the checked-in file must be deterministic
assert.equal(DATASET_SHA256.length, 64);
const digest2 = createHash('sha256').update(rawDataset).digest('hex');
assert.equal(digest2, DATASET_SHA256, 'dataset digest must be deterministic');

// Pin the measured content hash so future accidental edits fail the test.
// This value was recorded from the official space-questions.json on the audit base.
const PINNED_CONTENT_SHA256 = '4effd17657c8acfcae9811f9742869882e2707c1565e4c55049142fb84ddf30e';
assert.equal(
  DATASET_SHA256,
  PINNED_CONTENT_SHA256,
  'dataset content SHA-256 changed; update PINNED_CONTENT_SHA256 only after intentional dataset revision and audit update',
);

console.log(
  `PASS: 50 unique IDs, required fields, 20 independent numerical closed-form checks, exact units, challenge categories present.`,
);
console.log(`Dataset content SHA-256: ${DATASET_SHA256}`);
