import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { createWorker, FULL } from './helpers/worker-harness.mjs';

const find = (messages, type) => messages.find((m) => m.type === type);
const bytesOf = (text) => new TextEncoder().encode(text).buffer;
const CSV = 'time,flux,err\n0,1.0,0.01\n1,2.0,0.01\n2,3.0,0.01\n3,4.0,0.01\n';

async function ready(options) {
  const worker = await createWorker(options);
  await worker.loadScienceModules();
  return worker;
}

test('worker executes real Python and returns stdout, table rows and a done message', async () => {
  const w = await ready();
  const out = await w.send({
    type: 'run',
    code: 'import math\nprint(sum(range(10)), round(math.pi, 5))\nresult_rows = [{"n": i, "sq": i * i} for i in range(4)]',
  });
  assert.equal(out.at(-1).type, 'done', JSON.stringify(out.at(-1)));
  assert.match(out.filter((m) => m.type === 'stdout').map((m) => m.text).join(''), /45 3\.14159/);
  assert.deepEqual(JSON.parse(find(out, 'table').text), [
    { n: 0, sq: 0 }, { n: 1, sq: 1 }, { n: 2, sq: 4 }, { n: 3, sq: 9 },
  ]);
  const provenance = JSON.parse(find(out, 'provenance').text);
  assert.match(provenance.runtime, /Pyodide 314\.0\.7/);
});

test('uploaded bytes round-trip to Python unchanged and are hashed in provenance', async () => {
  const w = await ready();
  const payload = Uint8Array.from({ length: 4096 }, (_, i) => (i * 31 + 7) % 256);
  const up = await w.send({ type: 'upload', name: 'blob.bin', bytes: payload.buffer.slice(0) });
  assert.equal(up.at(-1).type, 'done');
  const out = await w.send({
    type: 'run',
    code: 'import hashlib\nd = open("/work/blob.bin","rb").read()\nprint(len(d), hashlib.sha256(d).hexdigest())',
  });
  const expected = createHash('sha256').update(payload).digest('hex');
  assert.match(out.filter((m) => m.type === 'stdout').map((m) => m.text).join(''), new RegExp(`4096 ${expected}`));
  const input = JSON.parse(find(out, 'provenance').text).inputs.find((i) => i.name === 'blob.bin');
  assert.equal(input.sha256, expected);
  assert.equal(input.size_bytes, 4096);
});

test('dataset inspection goes through the shared Python parser and analysis modules', async () => {
  const w = await ready();
  await w.send({ type: 'upload', name: 'curve.csv', bytes: bytesOf(CSV) });
  const out = await w.send({ type: 'inspect-dataset', name: 'curve.csv' });
  assert.equal(out.at(-1).type, 'done', JSON.stringify(out.at(-1)));
  const report = JSON.parse(find(out, 'dataset-inspection').text);
  assert.equal(report.dataset.format, 'csv');
  assert.equal(report.dataset.row_count, 4);
  assert.equal(report.dataset.column_count, 3);
  assert.equal(report.dataset.sha256, createHash('sha256').update(CSV).digest('hex'));
  assert.equal(report.analysis.variance_convention, 'population');
  const flux = report.analysis.columns.flux;
  assert.equal(flux.count, 4);
  assert.equal(flux.mean, 2.5);
  assert.equal(flux.median, 2.5);
  assert.ok(Math.abs(flux.population_variance - 1.25) < 1e-12);
});

test('inspection rejects bad requests with readable errors and the worker keeps working', async () => {
  const w = await ready();
  const cases = [
    [{ type: 'inspect-dataset', name: '../etc/passwd' }, /simple filename/],
    [{ type: 'inspect-dataset', name: 'missing.csv' }, /./],
    [{ type: 'run', code: 'x'.repeat(30001) }, /Invalid Python request/],
    [{ type: 'install', name: 'not-allowlisted' }, /Unsupported optional package/],
  ];
  for (const [message, pattern] of cases) {
    const out = await w.send(message);
    assert.equal(out.at(-1).type, 'error', JSON.stringify(message));
    assert.match(out.at(-1).text, pattern);
  }
  await w.send({ type: 'upload', name: 'bad.csv', bytes: bytesOf('a,b\n1,2,3\n') });
  const malformed = await w.send({ type: 'inspect-dataset', name: 'bad.csv' });
  assert.equal(malformed.at(-1).type, 'error');
  await w.send({ type: 'upload', name: 'empty.json', bytes: bytesOf('   ') });
  assert.equal((await w.send({ type: 'inspect-dataset', name: 'empty.json' })).at(-1).type, 'error');
  await w.send({ type: 'upload', name: 'nan.json', bytes: bytesOf('[{"x": NaN}, {"x": 1}]') });
  assert.equal((await w.send({ type: 'inspect-dataset', name: 'nan.json' })).at(-1).type, 'error');
  // still healthy afterwards
  const ok = await w.send({ type: 'run', code: 'print("alive")' });
  assert.equal(ok.at(-1).type, 'done');
});

test('Python exceptions surface as error messages and do not poison later runs', async () => {
  const w = await ready();
  const failed = await w.send({ type: 'run', code: 'def f():\n    raise ValueError("bad flux column")\nf()' });
  assert.equal(failed.at(-1).type, 'error');
  assert.match(failed.at(-1).text, /ValueError: bad flux column/);
  const syntax = await w.send({ type: 'run', code: 'def (' });
  assert.equal(syntax.at(-1).type, 'error');
  assert.match(syntax.at(-1).text, /SyntaxError/);
  const ok = await w.send({ type: 'run', code: 'print(6*7)' });
  assert.equal(ok.at(-1).type, 'done');
  // namespace is fresh each run: a variable from an earlier run must not leak
  const leak = await w.send({ type: 'run', code: 'try:\n    leaked\nexcept NameError:\n    print("isolated")' });
  assert.match(leak.filter((m) => m.type === 'stdout').map((m) => m.text).join(''), /isolated/);
});

test('stdout beyond 50,000 characters is truncated and flagged', async () => {
  const w = await ready();
  const out = await w.send({ type: 'run', code: 'for i in range(20000):\n    print("x" * 20)' });
  assert.equal(out.at(-1).type, 'done');
  assert.equal(JSON.parse(find(out, 'execution-limits').text).stdout_truncated, true);
});

test('a failed package load is retried from scratch instead of leaving a half-built runtime', async () => {
  const w = await ready({ failPackageLoads: 1 });
  const first = await w.send({ type: 'run', code: 'print("never runs")' });
  assert.equal(first.at(-1).type, 'error');
  assert.match(first.at(-1).text, /simulated network failure/);
  const second = await w.send({ type: 'run', code: 'import spacemind_datasets, spacemind_analysis\nprint("recovered")' });
  assert.equal(second.at(-1).type, 'done', JSON.stringify(second.at(-1)));
  assert.match(second.filter((m) => m.type === 'stdout').map((m) => m.text).join(''), /recovered/);
  assert.equal(w.initCount, 2, 'runtime must be rebuilt after the failure');
});

test('terminating a worker stops runaway Python and a fresh worker runs correctly (frame timeout/recovery path)', async () => {
  const url = new URL('./helpers/runaway-worker.mjs', import.meta.url);
  const runaway = new Worker(url);
  await new Promise((resolve, reject) => {
    runaway.once('message', (m) => (m === 'started' ? resolve() : reject(new Error(String(m)))));
    runaway.once('error', reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const exited = new Promise((resolve) => runaway.once('exit', resolve));
  await runaway.terminate(); // what python-frame.js stop() does on timeout
  await exited;
  const fresh = await ready();
  const out = await fresh.send({ type: 'run', code: 'print("fresh runtime")' });
  assert.equal(out.at(-1).type, 'done');
});

test('frontend upload guard: dataset extension regex matches real file names (regression for double-escaped regex)', async () => {
  const source = await readFile(new URL('../../frontend/science/python-client.js', import.meta.url), 'utf8');
  const line = source.split('\n').find((l) => l.includes('const isDataset ='));
  assert.ok(line, 'isDataset guard must exist');
  const regex = eval(line.match(/= (\/.*\/[a-z]*)\.test/)[1]);
  for (const name of ['a.csv', 'b.JSON', 'c.xlsx', 'd.fits', 'e.fit']) assert.equal(regex.test(name), true, name);
  for (const name of ['a.txt', 'csv', 'x.csv.bak', 'back\\slash']) assert.equal(regex.test(name), false, name);
});

test('scientific wheels load in real Pyodide (only with PYODIDE_FULL=1 and network access)', { skip: !FULL && 'set PYODIDE_FULL=1 with access to cdn.jsdelivr.net' }, async () => {
  const w = await ready();
  const out = await w.send({
    type: 'run',
    code: 'import numpy as np, scipy, astropy, matplotlib\nfrom scipy import optimize\nprint(np.__version__, scipy.__version__, astropy.__version__, matplotlib.__version__)\nprint(optimize.brentq(lambda x: x*x-2, 0, 2))',
  });
  assert.equal(out.at(-1).type, 'done', JSON.stringify(out.at(-1)));
  assert.match(out.filter((m) => m.type === 'stdout').map((m) => m.text).join(''), /1\.41421356/);
});
