import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from './helpers/worker-harness.mjs';

// The astronomy module is pure standard library, so these run the REAL module in REAL
// Pyodide core (CPython on WebAssembly) through the REAL Mission Lab worker message path.
const stdout = (messages) => messages.filter((m) => m.type === 'stdout').map((m) => m.text).join('\n');
async function ready() {
  const worker = await createWorker();
  await worker.loadScienceModules();
  return worker;
}

const SYNTH = `
import json, math, random
from spacemind_astronomy import analyze_transit, search_transit_period, analyze_variability, analyze_spectrum
P, T, E0, D, S = 3.0, 0.12, 1.05, 0.01, 0.0008
rng = random.Random(11)
t = [i / 48 for i in range(int(30 * 48))]
def box(x):
    dt = ((x - E0 + P / 2) % P) - P / 2
    return 1 - D if abs(dt) <= T / 2 else 1.0
f = [box(x) + rng.gauss(0, S) for x in t]
e = [S] * len(t)
`;

test('transit measurement runs in real Pyodide and recovers the injected depth', async () => {
  const w = await ready();
  const out = await w.send({
    type: 'run',
    code: SYNTH + `r = analyze_transit(t, f, e, period=P, epoch=E0, duration=T)
print(json.dumps({k: r[k] for k in ('depth', 'depth_uncertainty', 'detection', 'radius_ratio', 'transits_covered')}))`,
  });
  assert.equal(out.at(-1).type, 'done', JSON.stringify(out.at(-1)));
  const r = JSON.parse(stdout(out));
  assert.equal(r.detection, 'transit_signal_detected');
  assert.ok(Math.abs(r.depth - 0.01) < 3 * r.depth_uncertainty, JSON.stringify(r));
  assert.ok(Math.abs(r.radius_ratio - 0.1) / 0.1 < 0.05);
  assert.equal(r.transits_covered, 10);
});

test('BLS period search completes in real Pyodide within the 120 s Mission Lab limit and recovers the period', async () => {
  const w = await ready();
  const started = performance.now();
  const out = await w.send({
    type: 'run',
    code: SYNTH + `s = search_transit_period(t, f, e, min_period=1.5, max_period=6.0, durations=[0.08, 0.12, 0.16])
print(json.dumps({k: s[k] for k in ('best_period_days', 'best_duration_days', 'sde', 'periods_searched')}))`,
  });
  const seconds = (performance.now() - started) / 1000;
  assert.equal(out.at(-1).type, 'done', JSON.stringify(out.at(-1)));
  const s = JSON.parse(stdout(out));
  assert.ok(Math.abs(s.best_period_days - 3.0) / 3.0 < 0.005, JSON.stringify(s));
  assert.equal(s.best_duration_days, 0.12);
  assert.ok(seconds < 120, `search took ${seconds.toFixed(1)} s`);
  console.log(`# BLS (${s.periods_searched} periods) in real Pyodide core: ${seconds.toFixed(1)} s`);
});

test('variability and spectrum analysis run in real Pyodide and validation errors reach the UI', async () => {
  const w = await ready();
  const ok = await w.send({
    type: 'run',
    code: `import json, math, random
from spacemind_astronomy import analyze_variability, analyze_spectrum
rng = random.Random(7)
t = sorted(rng.uniform(0, 40) for _ in range(250))
f = [1 + 0.02 * math.sin(2 * math.pi * x / 2.5 + 0.7) + rng.gauss(0, 0.005) for x in t]
v = analyze_variability(t, f, [0.005] * len(t))
wl = [500 + 0.1 * i for i in range(1000)]
sp = [1 + 0.3 * math.exp(-0.5 * ((x - 550) / 0.3) ** 2) + rng.gauss(0, 0.02) for x in wl]
s = analyze_spectrum(wl, sp, wavelength_unit='nm')
best = max(s['feature_candidates'], key=lambda c: c['significance_sigma'])
print(json.dumps({'period': v['best_period_days'], 'amp': v['semi_amplitude'], 'fap': v['false_alarm_probability'], 'line': best['wavelength'], 'sig': best['significance_sigma']}))`,
  });
  assert.equal(ok.at(-1).type, 'done', JSON.stringify(ok.at(-1)));
  const r = JSON.parse(stdout(ok));
  assert.ok(Math.abs(r.period - 2.5) / 2.5 < 0.02 && Math.abs(r.amp - 0.02) / 0.02 < 0.08 && r.fap < 1e-10, JSON.stringify(r));
  assert.ok(Math.abs(r.line - 550) <= 0.1 + 1e-9 && r.sig > 10, JSON.stringify(r));

  const bad = await w.send({
    type: 'run',
    code: "from spacemind_astronomy import analyze_light_curve\nanalyze_light_curve([0, 1, 1], [1, 2, 3])",
  });
  assert.equal(bad.at(-1).type, 'error');
  assert.match(bad.at(-1).text, /AstronomyValidationError: time values must be strictly increasing/);
  const unit = await w.send({
    type: 'run',
    code: "from spacemind_astronomy import analyze_spectrum\nanalyze_spectrum([1,2,3],[1,2,1], wavelength_unit='keV')",
  });
  assert.match(unit.at(-1).text, /Unsupported wavelength unit/);
});
