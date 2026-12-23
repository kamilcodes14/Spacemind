import test from 'node:test';
import assert from 'node:assert/strict';
import { research } from '../../supabase/functions/_shared/research.js';
import { CLARIFY } from '../../supabase/functions/_shared/science-routing.js';
import {
  BODIES, circularPeriodFromAltitude, circularVelocityFromAltitude,
  escapeVelocityFromAltitude, hohmann,
} from '../../supabase/functions/_shared/orbital-calculations.js';

const env = { GROQ_API_KEY: 'test' };
const model = (route) => {
  const fetcher = async () => {
    fetcher.calls++;
    return new Response(JSON.stringify({
      choices: [{ message: { content: typeof route === 'string' ? route : JSON.stringify(route) }, finish_reason: 'stop' }],
    }), { headers: { 'Content-Type': 'application/json' } });
  };
  fetcher.calls = 0;
  return fetcher;
};
const ask = async (question, { route = 'not json', history = [] } = {}) => {
  const fetcher = model(route);
  const result = await research({ question, useWeb: null }, history, {
    env, fetcher, lookupPapers: async () => assert.fail('retrieval must not run'),
  });
  return { ...result, modelCalls: fetcher.calls };
};
const calculation = (result) => JSON.parse(result.citations[0].snippet).calculation;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${a} != ${b}`);
const ISSUE = "Calculate the orbital period of a circular Earth orbit at a radius of 7,000 km from Earth's centre. Show the formula, values substituted, calculation, and final answer with units.";

test('issue #49: the exact prompt is calculated without the model', async () => {
  const result = await ask(ISSUE, { route: { mode: 'science', tool: { kind: 'orbital_period' } } });
  close(calculation(result).outputs.period_seconds, 2 * Math.PI * Math.sqrt(7000 ** 3 / 398600.4418));
  assert.equal(calculation(result).outputs.period_minutes.toFixed(1), '97.1');
  assert.match(result.answer, /T = 2π√\(7000³ \/ 398600\.4418\)/);
  assert.equal(result.modelCalls, 0);
});

test('period, velocity and escape speed accept radius or altitude', async () => {
  const period = await ask('Calculate the orbital period around Earth at an altitude of 400 km.');
  close(calculation(period).outputs.period_seconds, circularPeriodFromAltitude(400, 'Earth').periodSeconds);
  const speed = await ask('Calculate the orbital velocity around Mars at a radius of 4000 km.');
  close(calculation(speed).outputs.velocity_km_s, circularVelocityFromAltitude(4000 - BODIES.Mars.radius, 'Mars').speedKmS);
  const escape = await ask('What is the escape velocity from the surface of the Moon?');
  close(calculation(escape).outputs.escape_velocity_km_s, escapeVelocityFromAltitude(0, 'Moon').speedKmS);
});

test('Hohmann transfer keeps the stated direction', async () => {
  const result = await ask('Compute a Hohmann transfer around Earth from 300 km altitude to 35,786 km altitude.');
  const expected = hohmann(BODIES.Earth.mu, BODIES.Earth.radius + 300, BODIES.Earth.radius + 35786);
  close(calculation(result).outputs.total_delta_v_km_s, expected.total);
  close(calculation(result).inputs.final_altitude_km, 35786);
});

test('unit conversions', async () => {
  close(calculation(await ask('Convert 1 AU to km.')).outputs.value, 149597870.7);
  close(calculation(await ask('Convert 7.5 km/s into m/s')).outputs.value, 7500);
  close(calculation(await ask('Convert 2 day to h')).outputs.value, 48);
});

test('missing or ambiguous inputs get one clarification', async () => {
  for (const [question, expected] of [
    ['Calculate the orbital period at a radius of 7000 km.', CLARIFY.body],
    ['Calculate the orbital period of an Earth orbit.', CLARIFY.location],
    ['Calculate the orbital period of an Earth orbit at 7000 km.', CLARIFY.which],
    ['Calculate a Hohmann transfer around Earth from 300 km altitude.', CLARIFY.hohmann],
    ['Convert 5 AU', CLARIFY.conversion],
  ]) assert.equal((await ask(question)).answer, expected, question);
});

test('a short reply completes the pending calculation', async () => {
  const question = 'Calculate the orbital period at a radius of 7000 km.';
  const result = await ask('Earth', { history: [{ question, answer: CLARIFY.body }] });
  assert.equal(calculation(result).outputs.period_minutes.toFixed(1), '97.1');
});

test('common model envelope shapes are normalized', async () => {
  // Spelled-out units are left to the model.
  const question = 'For Earth, I need the orbital period, radius 7000 kilometres.';
  const params = { body: 'Earth', radius: 7000 };
  for (const route of [
    { mode: 'science', tool: { kind: 'orbital_period', params } },
    { mode: 'science', tool: { kind: 'orbital_period', ...params } },
    { mode: 'science', tool: { kind: 'orbital_period', parameters: params } },
    { mode: 'science', kind: 'orbital_period', params },
    { mode: 'science', tool: 'orbital_period', params },
    { mode: 'science', tool: { kind: 'orbital_period', params: { body: 'Earth', radius_km: '7,000' } } },
  ]) {
    const result = await ask(question, { route });
    assert.equal(calculation(result)?.outputs.period_minutes.toFixed(1), '97.1', JSON.stringify(route));
  }
});

test('unstated model inputs and bad envelopes never calculate or leak errors', async () => {
  const question = 'I need the orbital period for my satellite.';
  for (const route of [
    { mode: 'science', tool: { kind: 'orbital_period', params: { body: 'Earth', radius: 7000 } } },
    { mode: 'science', tool: { kind: 'nonsense', params: {} } },
    { mode: 'science' },
    'not json',
  ]) {
    const result = await ask(question, { route });
    assert.deepEqual(result.citations, []);
    assert.doesNotMatch(result.answer, /invalid|unsupported|validat/i);
    assert.equal((result.answer.match(/\?/g) || []).length, 1, result.answer);
  }
});

test('a radius inside the body is explained, not echoed as a validator error', async () => {
  const result = await ask('Calculate the orbital period around Earth at a radius of 100 km.');
  assert.match(result.answer, /inside Earth/);
  assert.deepEqual(result.citations, []);
});

test('short distances are altitudes; named orbits are left to the model', async () => {
  const low = await ask('What is the orbital period at 400 km around Earth?');
  close(calculation(low).outputs.period_seconds, circularPeriodFromAltitude(400, 'Earth').periodSeconds);
  const geo = await ask('Calculate a 400 km to GEO Hohmann transfer', {
    route: { mode: 'science', tool: { kind: 'hohmann', params: { body: 'Earth', start: 400, end: 35786 } } },
  });
  close(calculation(geo).inputs.final_altitude_km, 35786);
});
