import test from 'node:test';
import assert from 'node:assert/strict';
import {
  premiseCorrection,
  research,
} from '../../supabase/functions/_shared/research.js';

const now = new Date('2026-12-25T17:00:00Z');
test('distance cannot be converted directly to a duration', async () => {
  for (const question of [
    'Since a light-year measures time, how many seconds are in two light-years?',
    'Convert 3 light‑years to days',
    'How many minutes in a light year?',
  ]) {
    const result = await research({ question, useWeb: null }, [], { env: {} });
    assert.match(result.answer, /no direct conversion/);
    assert.equal(result.used_web, false);
    assert.deepEqual(result.citations, []);
  }
});
test('date-sensitive questions distinguish historical data from forecasts', () => {
  const question =
    'What did the 2031 Euclid final data release conclude about dark energy?';
  assert.match(premiseCorrection(question, now), /2031 is still in the future/);
  assert.equal(premiseCorrection(question, new Date('2032-01-01Z')), null);
  for (const q of [
    'How long does it take light to travel two light-years in seconds?',
    'How many light-years in a parsec?',
    'What did the 2021 survey predict for 2031?',
    'What was planned for the 2031 survey?',
    'What did the NGC 2031 observations show?',
    'What will the 2031 survey measure?',
    'What did the 2025 survey measure?',
    'What did the survey of 2100 stars measure?',
  ])
    assert.equal(premiseCorrection(q, now), null, q);
});
