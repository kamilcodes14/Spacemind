import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  parseHorizons,
  queryProvider,
} from '../../supabase/functions/space-data/providers.js';
import {
  isGrounded,
  normalizeTool,
  parseCalculationRequest,
} from '../../supabase/functions/_shared/science-routing.js';
import { validateTool } from '../../supabase/functions/_shared/science-tools.js';
import { csv } from '../../frontend/science/notebook.js';
import { measurement, asteroidRows } from '../../frontend/science/nasa-data.js';

test('unitless, ambiguous and dimensionally invalid distances cannot become km through the router', () => {
  const orbit = {
    kind: 'orbital_period',
    params: { body: 'Earth', radius: 7000 },
  };
  for (const unit of ['', 'm', 'miles', 'km/s', 'km²', 'km^3']) {
    const question = 'Calculate Earth orbital period at radius 7000 ' + unit;
    assert.ok(!parseCalculationRequest(question)?.tool, unit);
    assert.equal(isGrounded(orbit, question), false, unit);
  }
  for (const q of [
    'Calculate Earth orbital period at radius −7000 km',
    'Calculate Earth orbital period at radius 7,00 km',
  ])
    assert.ok(!parseCalculationRequest(q)?.tool);
  assert.equal(
    isGrounded(orbit, 'Orbital period for Earth?', [
      { question: 'radius 7000 km' },
    ]),
    false,
  );
  assert.equal(
    isGrounded(orbit, 'Orbital speed for Earth at a 7000 km radius'),
    false,
  );
  assert.equal(
    isGrounded(
      normalizeTool({
        tool: {
          kind: 'orbital_period',
          parameters: { body: 'Earth', radius_km: '7,000' },
        },
      }),
      'Earth orbital period for radius 7,000 km',
    ),
    true,
  );
});

test('model cannot reverse conversion or transfer direction', () => {
  const conversion = {
    kind: 'unit_conversion',
    params: { value: 7, from: 'km', to: 'm' },
  };
  assert.ok(isGrounded(conversion, 'Convert 7 km to m'));
  assert.ok(!isGrounded(conversion, 'Convert 7 m to km'));
  assert.ok(!isGrounded(conversion, 'Convert 7 miles to m'));
  const transfer = {
    kind: 'hohmann',
    params: { body: 'Earth', start: 35786, end: 400 },
  };
  assert.ok(!isGrounded(transfer, 'Hohmann from 400 km to GEO'));
  assert.ok(isGrounded(transfer, 'Hohmann from GEO to 400 km'));
});

test('JPL rejects blank coordinates, incomplete blocks and normalized invalid calendar dates', () => {
  for (const result of [
    '$$SOE\n1,epoch,1,,3,4,5,6,\n$$EOE',
    '$$SOE\n1,epoch,1,2,3,4,5,6,',
    '$$SOE\n1,,1,2,3,4,5,6,\n$$EOE',
  ])
    assert.throws(() => parseHorizons({ result }));
  assert.throws(() =>
    validateTool({
      kind: 'horizons',
      params: { target: '301', observer: '399', epoch: '2026-02-30T00:00:00Z' },
    }),
  );
});

test('NASA rejects missing and cross-date records, preserves unknown hazard and measurements', async () => {
  const date = '2026-10-30';
  const query = (data) =>
    queryProvider(
      { kind: 'asteroids', params: { start_date: date, end_date: date } },
      async () => Response.json(data),
      { NASA_API_KEY: 'fixture' },
    );
  const asteroid = {
    id: '1',
    name: 'Example',
    close_approach_data: [{ close_approach_date: '2026-10-29' }],
  };
  const data = { near_earth_objects: { [date]: [asteroid] } };
  await assert.rejects(query({}), (e) => e.status === 503);
  await assert.rejects(query(data), (e) => e.status === 503);
  asteroid.close_approach_data[0].close_approach_date = date;
  const [row] = asteroidRows((await query(data)).rows);
  assert.equal(row['Potentially hazardous classification'], 'Unknown');
  assert.equal(row['Miss distance · km'], '—');
  for (const bad of [false, ' ', [], {}]) assert.equal(measurement(bad), '—');
});

test('NOAA freshness follows the latest valid measurement even after an empty row', async () => {
  const old = '2021-01-01T02:00:00Z';
  const weather = await queryProvider(
    { kind: 'weather', params: {} },
    async (url) =>
      Response.json(
        url.includes('rtsw_wind_1m')
          ? [
              ['time_tag', 'speed'],
              [old, '455'],
              ['2021-01-01T01:00:00Z', 400],
              [new Date().toISOString(), ' '],
            ]
          : [],
      ),
  );
  assert.equal(weather.latest.plasma.speed_km_s, 455);
  assert.equal(weather.observed_at.plasma, old);
  assert.equal(weather.freshness.plasma.stale, true);
  assert.equal(weather.latest.kp, null);
});

test('a failed package load does not leave a partially initialized Python runtime cached', async () => {
  const messages = [];
  let loads = 0;
  const sandbox = {
    postMessage: (m) => messages.push(m),
    importScripts: () => {},
    loadPyodide: async () => {
      loads++;
      return {
        _module: { memory: {} },
        loadPackage: async () => {
          throw Error('fixture failure');
        },
      };
    },
  };
  vm.runInNewContext(
    readFileSync('frontend/science/python-worker.js', 'utf8'),
    sandbox,
  );
  for (let i = 0; i < 2; i++) {
    await sandbox.onmessage({ data: { type: 'run', code: 'print(1)' } });
    assert.equal(messages.at(-1).type, 'error');
    assert.match(messages.at(-1).text, /startup error.*retry/i);
  }
  assert.equal(loads, 2);
});
test('CSV refuses malformed rows and excludes inherited values', () => {
  assert.throws(() => csv([null]), /named columns/);
  assert.equal(csv([{ constructor: 'a' }, {}]), '"constructor"\r\n"a"\r\n""');
});

test('conflicting model aliases and wrong unit annotations cannot overwrite the prompt', () => {
  const params = { body: 'Earth', radius: 7000 };
  const kind = 'orbital_period';
  assert.equal(
    normalizeTool({ tool: { kind, params: { ...params, radius_km: 8000 } } }),
    null,
  );
  assert.equal(
    isGrounded(
      { kind, params: { ...params, unit: 'm' } },
      'Earth orbital period at radius 7000 km',
    ),
    false,
  );
});
