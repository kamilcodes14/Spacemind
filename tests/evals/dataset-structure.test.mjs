/**
 * Structural validation of the official 50-question evaluation dataset.
 * These checks guard the measurement system; they do not score model answers.
 */
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {elements, hohmann, BODIES} from '../../frontend/science/orbits.js';
import {dimensions} from '../../scripts/eval-review.mjs';

const cases = JSON.parse(await readFile(new URL('../../evals/space-questions.json', import.meta.url), 'utf8'));

const ALLOWED_CATEGORIES = new Set(['numerical', 'concept', 'false_premise', 'future_date']);
const REQUIRED_TOP = ['id', 'question', 'gold_answer', 'category', 'mode', 'rubric'];

console.log('dataset-structure: validating', cases.length, 'cases');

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
    assert.ok(typeof c.rubric[d] === 'string' && c.rubric[d].length > 0, `${c.id}: missing rubric dimension ${d}`);
  }
}

// 3. No accidental duplicate question text
const questionTexts = cases.map(c => c.question.trim().toLowerCase());
assert.equal(new Set(questionTexts).size, 50, 'duplicate question text detected');

// 4. Numerical questions have sufficient inputs, units and tolerances
let numericalCount = 0;
for (const c of cases) {
  if (!c.numeric) continue;
  numericalCount++;
  const n = c.numeric;
  assert.ok(['period', 'hohmann'].includes(n.kind), `${c.id}: unexpected numeric.kind`);
  assert.ok(Number.isFinite(n.value), `${c.id}: numeric.value must be finite`);
  assert.ok(typeof n.unit === 'string' && n.unit.length > 0, `${c.id}: numeric.unit required`);
  assert.ok(Number.isFinite(n.tolerance) && n.tolerance > 0, `${c.id}: positive tolerance required`);

  const body = BODIES.Earth;
  let actual;
  if (n.kind === 'period') {
    assert.ok(Number.isFinite(n.altitude), `${c.id}: period cases need altitude`);
    actual = elements({body: 'Earth', periapsis: n.altitude, apoapsis: n.altitude, inclination: 0}).period / 60;
  } else {
    assert.ok(Number.isFinite(n.start) && Number.isFinite(n.end), `${c.id}: hohmann cases need start and end altitudes`);
    actual = hohmann(body.mu, body.radius + n.start, body.radius + n.end).total;
  }
  assert.ok(Math.abs(actual - n.value) <= n.tolerance, `${c.id}: numerical regression failed (got ${actual}, expected ${n.value} ± ${n.tolerance})`);
}
assert.equal(numericalCount, 20, 'expected exactly 20 numerical cases');

// 5. Challenge categories present
assert.ok(cases.some(c => c.category === 'false_premise'), 'at least one false_premise case required');
assert.ok(cases.some(c => c.category === 'future_date'), 'at least one future_date case required');

// 6. Document known exact numerical duplicates (Hohmann symmetry) so they are not accidental
const byValue = new Map();
for (const c of cases) {
  if (c.numeric?.kind === 'hohmann') {
    const key = c.numeric.value.toFixed(12);
    if (!byValue.has(key)) byValue.set(key, []);
    byValue.get(key).push(c.id);
  }
}
const symmetricPairs = [...byValue.values()].filter(list => list.length > 1);
// We record them; the audit treats them as DUPLICATE / intentional-symmetry candidates.
console.log('Known Hohmann value collisions (symmetry):', symmetricPairs);

// 7. Dataset digest stability helper (used by review scripts)
const digest = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
assert.equal(digest.length, 64);

console.log(`PASS: 50 unique IDs, required fields, 20 numerical regressions, challenge categories present.`);
console.log(`Dataset SHA-256: ${digest}`);
