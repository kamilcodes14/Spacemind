// Real-browser scenarios for Mission Lab against the production build (dist/).
// Python is executed by CPython behind a Pyodide stand-in (see mock-pyodide.js); Pyodide/WASM is NOT exercised.
// Usage: npm i --no-save puppeteer-core && SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... npm run build
//        node tests/browser/mission-lab.browser.mjs   (needs Chrome, openssl, python3 with numpy/scipy/astropy/openpyxl)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { startServers } from './server.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const dist = path.join(root, 'dist');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mission-lab-browser-'));
const fixtures = path.join(tmp, 'fixtures'), downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
execFileSync('python3', [path.join(root, 'tests/browser/make-fixtures.py'), fixtures], { stdio: 'inherit' });
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=cdn.jsdelivr.net', '-addext', 'subjectAltName=DNS:cdn.jsdelivr.net', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem')], { stdio: 'ignore' });
fs.writeFileSync(path.join(dist, 'test.html'), '<!doctype html><meta charset=utf-8><link rel=stylesheet href=/assets/science.css><body><main id=host></main><script src=/assets/science.js></script>');
const { app, cdn, appPort, cdnPort } = await startServers({ dist, cert: path.join(tmp, 'c.pem'), key: path.join(tmp, 'k.pem'), workdir: process.env.MISSION_LAB_WORKDIR || '/work' });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--no-proxy-server', '--ignore-certificate-errors', `--host-resolver-rules=MAP cdn.jsdelivr.net 127.0.0.1:${cdnPort}`],
});
const results = [];
const problems = [];
async function scenario(name, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  const t0 = Date.now();
  console.log('RUN ', name);
  try { await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('scenario timeout')), 200000))]); results.push(['PASS', name, Date.now() - t0]); }
  catch (e) { results.push(['FAIL', name, Date.now() - t0, e.message]); }
}
async function fresh() {
  const page = await browser.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.type() + ': ' + m.text()); });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await page.goto(`http://127.0.0.1:${appPort}/`);
  return page;
}
const text = (page, sel) => page.$eval(sel, (n) => n.textContent);
async function openTool(page, kind, fields = {}) {
  await page.evaluate((k) => window.SpaceMindScience.open(k), kind);
  await page.waitForSelector('dialog[open] select[aria-label="Research tool"]');
  await page.select('dialog[open] select[aria-label="Research tool"]', kind);
  for (const [label, value] of Object.entries(fields)) {
    const ok = await page.evaluate((label, value) => {
      const l = [...document.querySelectorAll('dialog[open] .science-fields label')].find((n) => n.firstChild.textContent.startsWith(label));
      if (!l) return false; const i = l.querySelector('input,select'); i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); return true;
    }, label, String(value));
    assert(ok, 'no field ' + label);
  }
  await page.click('dialog[open] .science-open-tool');
  await page.waitForSelector('dialog[open] .python-card');
}
const status = (page) => text(page, 'dialog[open] .python-card .science-status');
async function upload(page, file) {
  const input = await page.$('dialog[open] .python-card input[type=file][aria-label="Upload science data or SPICE kernels"]');
  await input.uploadFile(path.join(fixtures, file));
}
async function waitStatus(page, re, ms = 40000) {
  try {
    await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('dialog[open] .python-card .science-status')?.textContent || ''), { timeout: ms }, re.source);
  } catch (e) {
    throw Error(`${e.message}; status was "${await status(page)}"; output was "${(await output(page)).slice(-300)}"`);
  }
  return status(page);
}
const click = (page, label) => page.evaluate((label) => { const b = [...document.querySelectorAll('dialog[open] .python-card button')].find((x) => x.textContent === label); if (!b) throw Error('no button ' + label); b.click(); }, label);
const enabled = (page, label) => page.evaluate((label) => { const b = [...document.querySelectorAll('dialog[open] .python-card button')].find((x) => x.textContent === label); return b && !b.disabled; }, label);
const output = (page) => text(page, 'dialog[open] .python-card .python-output');
async function runAnalysis(page, file) { await upload(page, file); await waitStatus(page, /Uploaded/); await click(page, 'Run Python'); return waitStatus(page, /^(Executed in|.*Error|.*error|Execution stopped)/s); }
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
async function download(page, label, name) {
  fs.rmSync(path.join(downloads, name), { force: true });
  await click(page, label);
  for (let i = 0; i < 50 && !fs.existsSync(path.join(downloads, name)); i++) await new Promise((r) => setTimeout(r, 100));
  assert(fs.existsSync(path.join(downloads, name)), name + ' was not downloaded');
  await new Promise((r) => setTimeout(r, 200));
  return fs.readFileSync(path.join(downloads, name));
}

await scenario('Mission Lab lists the spectrum tool and opens it with its parameter fields', async () => {
  const page = await fresh();
  await page.evaluate(() => window.SpaceMindScience.open());
  const options = await page.$$eval('dialog[open] select[aria-label="Research tool"] option', (o) => o.map((x) => x.textContent));
  assert(options.includes('Spectrum line analysis') && options.includes('Transit search (BLS)'));
  await page.select('dialog[open] select[aria-label="Research tool"]', 'spectrum');
  const labels = await page.$$eval('dialog[open] .science-fields label', (l) => l.map((x) => x.firstChild.textContent));
  assert(labels.some((x) => x.startsWith('Line centre')) && labels.some((x) => x.startsWith('Wavelength unit')), labels.join('|'));
  assert.equal(await page.$eval('dialog[open] input[type=file]', () => true).catch(() => false), false, 'no python card before Open tool');
  await page.close();
});

for (const [file, label] of [['lc.csv', 'CSV'], ['lc.json', 'JSON'], ['lc.xlsx', 'XLSX'], ['lc.fits', 'FITS']])
  await scenario(`Transit search on an uploaded ${label} light curve recovers the injected 3.5 d period and shows plots`, async () => {
    const page = await fresh();
    await openTool(page, 'transit', { 'Uploaded data filename': file, 'Minimum period': 1, 'Maximum period': 10, 'Transit duration': 0.1 });
    const end = await runAnalysis(page, file);
    assert.match(end, /^Executed in/, end);
    const out = await output(page);
    const period = Number(out.match(/Candidate period \(days\): ([0-9.]+)/)[1]);
    assert(Math.abs(period - 3.5) < 0.005, 'period ' + period);
    assert.equal((await page.$$('dialog[open] .python-card img[alt="Python-generated plot"]')).length, 2);
    for (const b of ['Export CSV', 'Export notebook', 'Export reproducibility bundle', 'Save to project', 'Explain result']) assert(await enabled(page, b), b + ' should be enabled');
    await page.close();
  });

await scenario('Downloads are valid: CSV table, notebook, reproducibility bundle (checksums recomputed), plot PNG, script, output', async () => {
  const page = await fresh();
  await openTool(page, 'transit', { 'Uploaded data filename': 'lc.fits' });
  assert.match(await runAnalysis(page, 'lc.fits'), /^Executed in/);
  const csv = (await download(page, 'Export CSV', 'spacemind-results.csv')).toString();
  assert.equal(csv.split('\r\n').length, 2001); assert.match(csv.split('\r\n')[0], /"period_days","bls_power"/);
  const nb = JSON.parse(await download(page, 'Export notebook', 'spacemind-notebook.ipynb'));
  assert.equal(nb.nbformat, 4); assert(nb.metadata.spacemind.inputs.some((i) => i.name === 'lc.fits' && /^[0-9a-f]{64}$/.test(i.sha256)));
  const fitsSha = sha(fs.readFileSync(path.join(fixtures, 'lc.fits')));
  assert.equal(nb.metadata.spacemind.inputs.find((i) => i.name === 'lc.fits').sha256, fitsSha, 'recorded input hash must match the uploaded bytes');
  const bundle = JSON.parse(await download(page, 'Export reproducibility bundle', 'spacemind-research-bundle.json'));
  assert.equal(bundle.schema, 'spacemind.reproducibility.v1');
  for (const [name, content] of Object.entries(bundle.files)) assert.equal(sha(content), bundle.checksums[name], 'checksum ' + name);
  const png = await download(page, 'Download PNG', 'spacemind-plot-1.png');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.match((await download(page, 'Download script', 'spacemind-calculation.py')).toString(), /load_table\(/);
  assert.match((await download(page, 'Download output', 'spacemind-output.txt')).toString(), /Candidate period/);
  await page.close();
});

await scenario('Changing parameters changes the analysis (period grid follows min/max)', async () => {
  const page = await fresh();
  await openTool(page, 'transit', { 'Uploaded data filename': 'lc.csv', 'Minimum period': 2, 'Maximum period': 6, 'Transit duration': 0.1 });
  assert.match(await runAnalysis(page, 'lc.csv'), /^Executed in/);
  const step = Number((await output(page)).match(/Period grid step \(days\), NOT a confidence interval: ([0-9.e-]+)/)[1]);
  assert(Math.abs(step - 4 / 1999) < 1e-9, 'grid step ' + step);
  await page.close();
});

for (const file of ['spectrum.csv', 'spectrum.xlsx', 'spectrum.fits'])
  await scenario(`Spectrum line fit from ${file} recovers H-alpha at z = 0.03`, async () => {
    const page = await fresh();
    await openTool(page, 'spectrum', { 'Uploaded data filename': file, 'Line centre': 6760, 'Fit half-window': 40, 'Rest wavelength': 6562.8 });
    assert.match(await runAnalysis(page, file), /^Executed in/);
    const out = await output(page);
    const mu = Number(out.match(/Centre: ([0-9.]+) \+\/- ([0-9.]+)/)[1]), err = Number(out.match(/Centre: ([0-9.]+) \+\/- ([0-9.]+)/)[2]);
    assert(Math.abs(mu - 6562.8 * 1.03) < 4 * err && err < 0.3, `centre ${mu} +/- ${err}`);
    assert(Math.abs(Number(out.match(/Redshift z = centre\/rest - 1 = ([0-9.]+)/)[1]) - 0.03) < 5e-5);
    assert.equal((await page.$$('dialog[open] .python-card img')).length, 2);
    await page.close();
  });

await scenario('Invalid and unsafe files fail safely with clear messages; retrying with valid data then succeeds', async () => {
  const page = await fresh();
  await openTool(page, 'lightcurve', { 'Uploaded data filename': 'lc.csv' });
  await upload(page, 'malware.exe');
  assert.match(await waitStatus(page, /Unsupported file type/), /CSV, JSON, XLSX, FITS/);
  await upload(page, 'empty.csv');
  assert.match(await waitStatus(page, /is empty/), /empty\.csv/);
  await click(page, 'Run Python'); // nothing usable uploaded yet
  assert.match(await waitStatus(page, /Upload lc\.csv first/), /Upload lc\.csv first/);
  assert(await enabled(page, 'Run Python'), 'run is available again after a failure');
  await upload(page, 'bad/lc.csv'); await waitStatus(page, /Uploaded lc\.csv/); await click(page, 'Run Python');
  assert.match(await waitStatus(page, /header row and at least one data row/), /header row/);
  for (const b of ['Export CSV', 'Export notebook', 'Export reproducibility bundle', 'Save to project', 'Explain result']) assert.equal(await enabled(page, b), false, 'a failed run must not enable ' + b);
  await upload(page, 'lc.csv'); await waitStatus(page, /Uploaded lc\.csv/); await click(page, 'Run Python'); // retry, same card, same name
  assert.match(await waitStatus(page, /^Executed in/), /Executed in/);
  assert(await enabled(page, 'Export reproducibility bundle'));
  await page.close();
  const p2 = await fresh();
  await openTool(p2, 'lightcurve', { 'Uploaded data filename': 'lc.xlsx' });
  await upload(p2, 'bad/lc.xlsx'); await waitStatus(p2, /Uploaded lc\.xlsx/); await click(p2, 'Run Python');
  assert.match(await waitStatus(p2, /Could not read lc\.xlsx as XLSX/), /as XLSX/);
  await p2.close();
});

await scenario('Calculation tools run in the lab with the 3D viewer mounted: Hohmann, rocket, budget, decay, orbit', async () => {
  const expected = {
    hohmann: [/Total delta-v: 3\.853959 km\/s/, /Transfer time: 5\.291267 hours/],
    rocket: [/Ideal delta-v: 2\.875438 km\/s/],
    budget: [/'required_m_s': 2585\.0/, /Feasible under these assumptions: True/],
    decay: [/Final model altitude \(km\): 394\.29/],
    orbit: [/Period: 100\.8736 minutes/, /Check passed/],
  };
  for (const [kind, patterns] of Object.entries(expected)) {
    const page = await fresh();
    await openTool(page, kind);
    if (['hohmann', 'orbit'].includes(kind)) assert(await page.$('dialog[open] canvas'), kind + ' viewer canvas missing');
    if (kind === 'orbit') await page.evaluate(() => document.querySelector('dialog[open] details').open = true);
    await click(page, 'Run Python');
    assert.match(await waitStatus(page, /^Executed in/), /Executed in/);
    const out = await output(page);
    for (const re of patterns) assert.match(out, re, kind);
    await page.close();
  }
});

await scenario('Gaia archive rows flow into the HR-diagram Python recipe (module connection)', async () => {
  const page = await fresh();
  await page.evaluate(() => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ source_id: String(1000 + i), ra: 56.7, dec: 24.1, parallax: 2 + i * 0.1, parallax_over_error: 20 + i, phot_g_mean_mag: 9 + i * 0.1, bp_rp: i === 7 ? null : 0.3 + i * 0.03 }));
    window.SpaceMindBackend = { request: async () => ({ kind: 'gaia', provider: 'ESA Gaia DR3 (fixture)', source: 'https://example.org/gaia', retrieved_at: '2026-12-17T00:00:00Z', note: 'fixture', rows }) };
    const host = document.getElementById('host');
    window.SpaceMindScience.mountTool(host, { kind: 'gaia', params: { ra: 56.75, dec: 24.12, radius: 1 } }, { live: true });
  });
  await page.waitForFunction(() => [...document.querySelectorAll('#host button')].some((b) => b.textContent === 'Plot HR diagram'), { timeout: 10000 });
  await page.evaluate(() => [...document.querySelectorAll('#host button')].find((b) => b.textContent === 'Plot HR diagram').click());
  await page.waitForSelector('#host .python-card');
  await page.evaluate(() => [...document.querySelectorAll('#host .python-card button')].find((b) => b.textContent === 'Run Python').click());
  await page.waitForFunction(() => /^Executed in|rror/.test(document.querySelector('#host .python-card .science-status').textContent), { timeout: 30000 });
  const out = await page.$eval('#host .python-card .python-output', (n) => n.textContent);
  assert.match(out, /Input stars: 60 accepted: 59/, out);
  assert.equal((await page.$$('#host .python-card img')).length, 1);
  await page.close();
});

await scenario('Stop / reset aborts a running calculation, clears files, and the runtime restarts for a retry', async () => {
  const page = await fresh();
  await openTool(page, 'python');
  await page.$eval('dialog[open] .python-code', (t) => { t.value = 'import time\nprint("start")\ntime.sleep(60)\nprint("never")'; });
  await click(page, 'Run Python');
  await waitStatus(page, /Executing Python/);
  await click(page, 'Stop / reset');
  assert.match(await status(page), /Runtime reset/); assert(await enabled(page, 'Run Python'));
  await page.$eval('dialog[open] .python-code', (t) => { t.value = 'print(21*2)'; });
  await click(page, 'Run Python');
  assert.match(await waitStatus(page, /^Executed in/), /Executed in/);
  assert.equal((await output(page)).trim(), '42');
  await page.close();
});

if (!process.env.SKIP_LONG)
  await scenario('A calculation exceeding 120 s is terminated with a clear message and the lab recovers', async () => {
    const page = await fresh();
    await openTool(page, 'python');
    await page.$eval('dialog[open] .python-code', (t) => { t.value = 'import time\ntime.sleep(150)'; });
    await click(page, 'Run Python');
    assert.match(await waitStatus(page, /Execution stopped after 120 seconds/, 140000), /120 seconds/);
    assert(await enabled(page, 'Run Python'));
    await page.$eval('dialog[open] .python-code', (t) => { t.value = 'print("recovered")'; });
    await click(page, 'Run Python');
    await waitStatus(page, /^Executed in/);
    assert.equal((await output(page)).trim(), 'recovered');
    await page.close();
  });

await browser.close(); app.close(); cdn.close();
let failed = 0;
for (const [s, n, ms, msg] of results) { console.log(`${s}  ${n}  (${(ms / 1000).toFixed(1)}s)${msg ? '\n      ' + msg : ''}`); if (s === 'FAIL') failed++; }
const unexpected = problems.filter((p) => !/favicon|ERR_CERT|Failed to load resource: the server responded with a status of 404/.test(p));
console.log(`\n${results.length - failed}/${results.length} scenarios passed; console/CSP problems: ${unexpected.length}`);
unexpected.slice(0, 20).forEach((p) => console.log('  ' + p));
process.exit(failed || unexpected.length ? 1 : 0);
