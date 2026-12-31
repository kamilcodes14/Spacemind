// Real-browser integration scenarios using the pinned Pyodide/WASM distribution (never a Python mock).
// Usage: build the app, then set MISSION_LAB_PYODIDE_DIR to the extracted Pyodide 314.0.7 full/ directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { startServers } from './server.mjs';
import {
  dossierPages,
  dossierClaims,
} from '../science/fixtures/evidence-intelligence-dossier.mjs';
import { recipe } from '../../frontend/science/recipes.js';
import { advancedDefaults } from '../../frontend/science/advanced-recipes.js';
import { research } from '../../supabase/functions/_shared/research.js';

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const dist = path.join(root, 'dist');
const only = process.env.ONLY?.toLowerCase();
const chatOnly = only?.includes('ai chat executes');
const pyodideDir =
  process.env.MISSION_LAB_PYODIDE_DIR ||
  path.join(root, 'node_modules/pyodide');
if (
  !chatOnly &&
  (!process.env.MISSION_LAB_PYODIDE_DIR ||
    !fs.existsSync(path.join(pyodideDir, 'pyodide.js')))
)
  throw Error(
    'Set MISSION_LAB_PYODIDE_DIR to the extracted Pyodide 314.0.7 full/pyodide directory.',
  );
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mission-lab-browser-'));
const fixtures = path.join(tmp, 'fixtures');
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
if (!chatOnly)
  execFileSync(
    process.env.PYTHON || 'python3',
    [path.join(root, 'tests/browser/make-fixtures.py'), fixtures, '--dossier'],
    {
      input: JSON.stringify(
        dossierPages.map((page) => {
          if (page.page_number !== 6) return page.text;
          const labels = ['C01', 'C02', 'C04', 'C07', 'C09'];
          return [
            ...dossierClaims.map(
              ({ claim }, i) => labels[i] + ' | ' + claim + ' | assess',
            ),
            page.text,
          ].join('\n');
        }),
      ),
      stdio: ['pipe', 'inherit', 'inherit'],
    },
  );
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    '/CN=cdn.jsdelivr.net',
    '-addext',
    'subjectAltName=DNS:cdn.jsdelivr.net',
    '-keyout',
    path.join(tmp, 'k.pem'),
    '-out',
    path.join(tmp, 'c.pem'),
  ],
  { stdio: 'ignore' },
);
await build({
  entryPoints: [path.join(root, 'tests/browser/pdf-extract.entry.mjs')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  outfile: path.join(dist, 'assets/pdf-extract.test.js'),
});
fs.writeFileSync(
  path.join(dist, 'test.html'),
  '<!doctype html><meta charset=utf-8><link rel=stylesheet href=/assets/science.css><body><main id=host></main><script src=/assets/science.js></script><script src=/assets/pdf-extract.test.js></script>',
);
const { app, cdn, appPort, cdnPort } = await startServers({
  dist,
  cert: path.join(tmp, 'c.pem'),
  key: path.join(tmp, 'k.pem'),
  pyodideDir,
});
// Local TLS fixture for environments where Chromium cannot remap a CDN hostname.
// Only the test bundle references loopback. No production assets are overwritten.
const localFixture = process.env.MISSION_LAB_LOOPBACK === '1';
const fixtureScript = path.join(dist, 'assets/science.local.js');
if (localFixture) {
  fs.writeFileSync(fixtureScript, fs.readFileSync(path.join(dist, 'assets/science.js'), 'utf8')
    .replaceAll('https://cdn.jsdelivr.net', 'https://127.0.0.1:' + cdnPort));
  const pagePath = path.join(dist, 'test.html');
  fs.writeFileSync(pagePath, fs.readFileSync(pagePath, 'utf8').replace('science.js','science.local.js'));
}
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: true,
  ignoreDefaultArgs: ['--disable-gpu'],
  args: [
    '--no-sandbox',
    '--ignore-certificate-errors',
    '--enable-webgl',
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    `--host-resolver-rules=MAP cdn.jsdelivr.net 127.0.0.1:${cdnPort}`,
  ],
});
const results = [];
const problems = [];
async function scenario(name, fn) {
  if (only && !name.toLowerCase().includes(only)) return;
  const t0 = Date.now();
  console.log('RUN ', name);
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('scenario timeout')), 200000),
      ),
    ]);
    results.push(['PASS', name, Date.now() - t0]);
  } catch (e) {
    results.push(['FAIL', name, Date.now() - t0, e.message]);
  }
}
async function fresh() {
  const page = await browser.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()))
      problems.push(m.type() + ': ' + m.text());
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloads,
  });
  await page.goto(`http://127.0.0.1:${appPort}/`);
  return page;
}
const text = (page, selector) =>
  page.$eval(selector, (element) => element.textContent);
async function openTool(page, kind, fields = {}) {
  await page.evaluate((name) => window.SpaceMindScience.open(name), kind);
  await page.waitForSelector('dialog[open] select[aria-label="Research tool"]');
  await page.select('dialog[open] select[aria-label="Research tool"]', kind);
  for (const [label, value] of Object.entries(fields)) {
    const found = await page.evaluate(
      (field, nextValue) => {
        const labelElement = [
          ...document.querySelectorAll('dialog[open] .science-fields label'),
        ].find((element) => element.firstChild.textContent.startsWith(field));
        if (!labelElement) return false;
        const input = labelElement.querySelector('input,select');
        input.value = nextValue;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      },
      label,
      String(value),
    );
    assert(found, 'no field ' + label);
  }
  await page.click('dialog[open] .science-open-tool');
  await page.waitForSelector('dialog[open] .python-card');
}
const status = (page) =>
  text(page, 'dialog[open] .python-card .science-status');
const output = (page) => text(page, 'dialog[open] .python-card .python-output');
async function upload(page, file) {
  const input = await page.$(
    'dialog[open] .python-card input[type=file][aria-label="Upload science data or SPICE kernels"]',
  );
  await input.uploadFile(path.join(fixtures, file));
}
async function waitStatus(page, re, ms = 120000) {
  try {
    await page.waitForFunction(
      (source, flags) =>
        new RegExp(source, flags).test(
          document.querySelector('dialog[open] .python-card .science-status')
            ?.textContent || '',
        ),
      { timeout: ms },
      re.source,
      re.flags,
    );
  } catch (e) {
    throw Error(
      `${e.message}; status was "${await status(page)}"; output was "${(await output(page)).slice(-300)}"`,
    );
  }
  return status(page);
}
async function run(page, code, timeout = 120000) {
  await page.$eval(
    'dialog[open] .python-card .python-code',
    (textarea, value) => {
      textarea.value = value;
    },
    code,
  );
  const previous = await status(page);
  await page.evaluate(() =>
    [...document.querySelectorAll('dialog[open] .python-card button')]
      .find((button) => button.textContent === 'Run Python')
      .click(),
  );
  await page.waitForFunction(
    (oldStatus) =>
      document.querySelector('dialog[open] .python-card .science-status')
        ?.textContent !== oldStatus,
    { timeout: 10000 },
    previous,
  );
  return waitStatus(
    page,
    /^(Executed in|.*Error|.*error|.*limit|Execution stopped)/s,
    timeout,
  );
}
async function runUploaded(page, file, code) {
  await page.$eval(
    'dialog[open] .python-card .python-code',
    (textarea, value) => {
      textarea.value = value;
    },
    code,
  );
  await upload(page, file);
  await waitStatus(page, /Uploaded/);
  return run(page, code);
}
const click = (page, label) =>
  page.evaluate((text) => {
    const button = [
      ...document.querySelectorAll('dialog[open] .python-card button'),
    ].find((element) => element.textContent === text);
    if (!button) throw Error('no button ' + text);
    button.click();
  }, label);
const enabled = (page, label) =>
  page.evaluate((text) => {
    const button = [
      ...document.querySelectorAll('dialog[open] .python-card button'),
    ].find((element) => element.textContent === text);
    return button && !button.disabled;
  }, label);
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
async function download(page, label, name) {
  fs.rmSync(path.join(downloads, name), { force: true });
  await click(page, label);
  for (let i = 0; i < 50 && !fs.existsSync(path.join(downloads, name)); i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert(
    fs.existsSync(path.join(downloads, name)),
    name + ' was not downloaded',
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  return fs.readFileSync(path.join(downloads, name));
}

await scenario('Dashboard navigation preserves research entry points on desktop and mobile', async () => {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setRequestInterception(true);
  // Mock only the existing backend entry point, never the actual frontend handlers.
  // This verifies navigation, not live-provider coverage or model output.
  let browserOnly = false;
  page.on('request', req => {
    if (req.url().endsWith('/assets/backend.js')) {
      return req.respond({ status: 200, contentType: 'text/javascript', body:
        `window.SpaceMindBackend = { provider: 'supabase', request: async path => {
          if(path === '/auth/me') return {id:'fixture',name:'Researcher',localOnly:${browserOnly},settings:{mode:'auto',depth:'technical',font_size:'medium'}};
          if(path === '/capabilities') return {web_search: true};
          if(['/chats','/papers','/collections','/projects','/learning-paths'].includes(path)) return [];
          throw Error('Unexpected fixture request: '+path);
        }};` });
    }
    return req.continue();
  });
  async function clickVisible(selector) {
    await page.waitForSelector(selector,{visible:true});
    try { await page.click(selector); } catch (e) {
      const bounds=await page.$eval(selector, el => {
        const r=el.getBoundingClientRect();
        return {x:r.x,y:r.y,w:r.width,h:r.height,display:getComputedStyle(el).display};
      });
      throw Error(selector+' cannot be clicked at viewport '+page.viewport().width+': '+JSON.stringify(bounds)+'; '+e.message);
    }
  }
  async function openMobileNav() {
    await page.waitForFunction(() => document.getElementById('sidebar').getBoundingClientRect().right <= 1 || getComputedStyle(document.getElementById('sidebar')).pointerEvents==='none');
    await clickVisible('#openSidebar');
    await page.waitForFunction(() => document.getElementById('sidebar').getBoundingClientRect().left >= -1 &&
      document.getElementById('sidebar').classList.contains('open'));
  }
  async function enter(width, local) {
    browserOnly = local;
    await page.setViewport({width,height:820});
    await page.goto(`http://127.0.0.1:${appPort}/index.html`);
    await page.waitForSelector('#workspace:not([hidden])');
    if (width <= 700) await openMobileNav();
  }
  async function closeDialog() {
    await page.evaluate(() => {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) dialog.close();
    });
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  }
  async function nav(id) {
    if (await page.$eval('#openSidebar', e=>getComputedStyle(e).display!=='none') &&
      !(await page.$eval('#sidebar', e=>e.classList.contains('open')))) await openMobileNav();
    await clickVisible('#'+id);
  }
  for(const width of [1366,390]) {
    await enter(width, false);
    assert.equal(await page.$$eval('.dashboard-tool:not([hidden])',e=>e.length),11);
    assert.equal(await page.$eval('#researchMode', e=>e.value),'auto');
    assert.equal(await page.$eval('#answerDepth', e=>e.value),'technical');
    await page.waitForSelector('#toolSearch',{visible:true});
    await page.type('#toolSearch','weather');
    assert.equal(await page.$$eval('.dashboard-tool:not(.dashboard-filtered):not([hidden])',e=>e.length),1);
    await page.$eval('#toolSearch',e=>{e.value='';e.dispatchEvent(new Event('input',{bubbles:true}));});
    await nav('dashboardGapBtn');
    await page.waitForSelector('dialog[open] .gap-finder');
    assert.match(await text(page,'dialog[open] h2'),/Research gap finder/i);
    await closeDialog();
    await nav('dashboardEvidenceBtn');
    await page.waitForFunction(()=>document.querySelector('dialog[open] .research-body')?.textContent.includes('Select one or more papers'));
    await closeDialog();
    await nav('dashboardProjectsBtn');
    await page.waitForSelector('dialog[open] input[aria-label="New project name"]');
    await closeDialog();
    for(const [id,kind] of [['dashboardDataBtn','gaia'],['nasaDataBtn','asteroids'],['spaceWeatherBtn','space-weather']]) {
      await nav(id);
      await page.waitForSelector('dialog[open] select[aria-label="Research tool"]');
      assert.equal(await page.$eval('dialog[open] select[aria-label="Research tool"]',e=>e.value),kind);
      await closeDialog();
    }
    await nav('pathsBtn');
    await page.waitForFunction(()=>document.querySelector('#resourceDialog[open] #resourceBody')?.textContent.includes('No learning paths'));
    await closeDialog();
    await nav('dashboardHistoryBtn');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'searchChats');
    await nav('researchHomeBtn');
    assert.equal(await page.$eval('#empty',e=>e.hidden),false);
    if(width<=700) await page.waitForFunction(()=>document.getElementById('sidebar').getBoundingClientRect().right<=1);
    await clickVisible('#dashboardAttachBtn');
    await page.waitForSelector('dialog[open] input[aria-label="Upload a paper PDF"]');
    await closeDialog();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  await enter(390,true);
  assert.equal(await page.$eval('#chatForm',e=>e.hidden),true);
  assert.equal(await page.$eval('#dashboardGapBtn',e=>e.hidden),true);
  assert.equal(await page.$eval('#libraryBtn',e=>e.hidden),true);
  assert.equal(await page.$eval('#dashboardTopLibrary',e=>e.hidden),true);
  assert.equal(await page.$eval('#scienceBtn',e=>e.hidden),false);
  assert.equal(await page.$eval('#pathsBtn',e=>e.hidden),false);
  await nav('scienceBtn');
  await page.waitForSelector('dialog[open] select[aria-label="Research tool"]');
  assert.equal(await page.$$eval('dialog[open] select[aria-label="Research tool"] option',e=>e.some(o=>o.value==='gaia')),false);
  await closeDialog();
  assert.deepEqual(errors,[]);
  await page.close();
});

await scenario(
  'AI chat executes and displays a deterministic orbital calculation',
  async () => {
    const result = await research(
      {
        question: 'What is the orbital period at 400 km altitude around Earth?',
        chatId: '33333333-3333-4333-8333-333333333333',
        depth: 'technical',
        useWeb: true,
      },
      [],
      {
        env: { GROQ_API_KEY: 'test' },
        lookupPapers: () => assert.fail('calculation must not query papers'),
        fetcher: async () =>
          Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: 'science',
                    answer: 'The result is 10 seconds.',
                    tool: {
                      kind: 'orbital_period',
                      params: { body: 'Earth', altitude: 400 },
                    },
                  }),
                },
              },
            ],
          }),
      },
    );
    const page = await fresh();
    await page.evaluate((envelope) => {
      const host = document.getElementById('host'),
        answer = document.createElement('div');
      answer.className = 'answer';
      answer.textContent = envelope.answer;
      host.append(answer);
      const citation = envelope.citations.find(
        (item) => item.origin === 'spacemind-tool-v1',
      );
      window.SpaceMindScience.mountTool(host, JSON.parse(citation.snippet));
    }, result);
    assert.match(await text(page, '#host .answer'), /92\.56040452 min/);
    assert.doesNotMatch(await text(page, '#host .answer'), /10 seconds/);
    assert.match(
      await text(page, '#host .science-card'),
      /Calculation inputs and results/,
    );
    const cardText = await text(page, '#host .science-card');
    assert.match(cardText, /T = 2π√\(r³\/μ\)/);
    assert.match(cardText, /Newtonian two-body model/);
    const calculation = JSON.parse(await text(page, '#host .science-card pre'));
    assert.equal(calculation.outputs.period_minutes, 92.56040452087046);
    assert.equal(await page.$('#host .python-card'), null);
    assert.equal(await page.$('#host canvas'), null);
    await page.close();
  },
);

await scenario(
  'Mission Lab exposes spectrum controls and the orbit viewer',
  async () => {
    const page = await fresh();
    await page.evaluate(() => window.SpaceMindScience.open());
    const options = await page.$$eval(
      'dialog[open] select[aria-label="Research tool"] option',
      (elements) => elements.map((element) => element.textContent),
    );
    assert(options.includes('Spectrum line analysis'));
    assert(options.includes('Transit search (BLS)'));
    await page.select(
      'dialog[open] select[aria-label="Research tool"]',
      'spectrum',
    );
    const labels = await page.$$eval(
      'dialog[open] .science-fields label',
      (elements) => elements.map((element) => element.firstChild.textContent),
    );
    assert(labels.some((label) => label.startsWith('Line centre')));
    assert(labels.some((label) => label.startsWith('Wavelength unit')));
    assert.equal(await page.$('dialog[open] .python-card'), null);
    await page.$eval('dialog[open]', (dialog) => dialog.close());
    await page.evaluate(() =>
      window.SpaceMindScience.mountTool(document.getElementById('host'), {
        kind: 'orbit',
        params: {
          body: 'Earth',
          periapsis: 400,
          apoapsis: 1200,
          inclination: 51.6,
        },
      }),
    );
    await page.waitForSelector(
      '#host canvas[aria-label="Interactive orbit view"]',
    );
    await page.close();
  },
);

await scenario(
  'Text-based PDFs preserve extracted text and page provenance',
  async () => {
    const page = await fresh();
    const bytes = fs.readFileSync(path.join(fixtures, 'text.pdf'));
    const result = await page.evaluate(
      async (data) => {
        const pdf = await window.SpaceMindPDFExtract(
          new File([new Uint8Array(data)], 'text.pdf', {
            type: 'application/pdf',
          }),
        );
        return { pages: pdf.pages, metadata: pdf.metadata };
      },
      [...bytes],
    );
    assert.equal(result.metadata.page_count, 1);
    assert.equal(result.pages[0].page, 1);
    assert.match(
      result.pages[0].text,
      /Orbital period: 92\.56 minutes from a measured repeated transit signal\./,
    );
    assert.deepEqual(result.metadata.ocr.pages, []);
    await page.close();
  },
);

await scenario(
  'Seven-page dossier preserves claim evidence and gap provenance on mobile and desktop',
  async () => {
    const page = await fresh();
    await page.addStyleTag({ url: '/assets/styles.css' });
    const bytes = fs.readFileSync(path.join(fixtures, 'dossier.pdf'));
    for (const width of [390, 1366]) {
      await page.setViewport({ width, height: 820 });
      const result = await page.evaluate(
        async (data) => {
          const file = new File([new Uint8Array(data)], 'dossier.pdf', {
            type: 'application/pdf',
          });
          const pdf = await window.SpaceMindPDFExtract(file);
          const paper = { id: 'dossier', ...pdf, title: 'Urban cooling study' };
          // Exercise the fallback with a malformed verifier response and no external calls.
          window.SpaceMindBackend = {
            request: async (path) => {
              if (path === '/papers/dossier') return paper;
              if (path === '/chats') return { id: 'fixture' };
              if (path === '/ask')
                return {
                  claim_checks: [null],
                  citations: 'bad',
                  confident: false,
                };
              throw Error('Unexpected request');
            },
          };
          const overflow = (dialog) => dialog.scrollWidth - dialog.clientWidth;
          await window.testPaperWorkflows.runIntelligenceOnSelection([
            paper.id,
          ]);
          document
            .querySelector('dialog[open] .explanation-style-choices button')
            .click();
          const dialog = document.querySelector('dialog[open]');
          // Wait for the asynchronous workflow to render its assessment list.
          for (let i = 0; i < 100 && !dialog.innerText.includes('C09'); i++)
            await new Promise((resolve) => setTimeout(resolve, 20));
          const cards = [...dialog.querySelectorAll('article')].map(
            (e) => e.innerText,
          );
          const width = overflow(dialog);
          dialog.close();
          await window.testPaperWorkflows.runGapFinderOnSelection([paper.id]);
          const gaps = document.querySelector('dialog[open]');
          gaps.querySelector('.research-body button').click();
          const gapCards = [...gaps.querySelectorAll('article')].map(
            (e) => e.innerText,
          );
          const maxOverflow = Math.max(width, overflow(gaps));
          gaps.close();
          return { pages: pdf.pages.length, cards, gapCards, maxOverflow };
        },
        [...bytes],
      );
      assert.equal(result.pages, 7);
      for (const [label, status, number] of [
        ['C01', 'supported by uploaded document', 1],
        ['C02', 'insufficient evidence', 2],
        ['C04', 'contradicted', 2],
        ['C07', 'insufficient evidence', 4],
        ['C09', 'insufficient evidence', 5],
      ]) {
        const card = result.cards.find((text) =>
          text.startsWith(label + ' ' + status),
        );
        assert.ok(card?.includes('p.' + number + ':'), label);
      }
      assert.equal(result.gapCards.length, 7);
      for (const card of result.gapCards) {
        assert.match(card, /Urban cooling study · p\.[67]/);
        assert.match(card, /Method/i);
        assert.match(card, /Comparison/i);
        assert.match(card, /Analysis/i);
        assert.doesNotMatch(card, /dossier|verified=false|classification_basis/);
      }
      assert.ok(result.maxOverflow <= 1);
    }
    await page.close();
  },
);

await scenario(
  'Scanned PDFs run the real local OCR worker and preserve page provenance',
  async () => {
    const page = await fresh();
    const bytes = fs.readFileSync(path.join(fixtures, 'scanned.pdf'));
    const result = await page.evaluate(
      async (data) => {
        const progress = [];
        const pdf = await window.SpaceMindPDFExtract(
          new File([new Uint8Array(data)], 'scanned.pdf', {
            type: 'application/pdf',
          }),
          { onProgress: (item) => progress.push(item) },
        );
        return { pages: pdf.pages, metadata: pdf.metadata, progress };
      },
      [...bytes],
    );
    assert.equal(result.metadata.page_count, 1);
    assert.equal(result.pages[0].page, 1);
    assert.match(result.pages[0].text, /Orbital period:\s*92\.56 minutes/i);
    assert.deepEqual(result.metadata.ocr.pages, [1]);
    assert.equal(result.metadata.ocr.processed_locally, true);
    assert(
      result.progress.some((item) => item.stage === 'ocr' && item.page === 1),
    );
    await page.close();
  },
);

const page = await fresh();
await openTool(page, 'python');
await scenario(
  'Real Pyodide/WASM loads scientific packages, creates a plot, and isolates run globals',
  async () => {
    const code = `import numpy as np
import pandas as pd
from scipy import stats
from astropy import units as u
import matplotlib.pyplot as plt
from js import globalThis
first_run_marker = "only this execution"
print("NumPy", np.__version__)
print("pandas", pd.__version__)
print("SciPy mean", stats.tmean([1, 2, 3]))
print("Astropy unit", (2 * u.km).to(u.m))
print("document accessible:", hasattr(globalThis, "document"))
print("localStorage accessible:", hasattr(globalThis, "localStorage"))
plt.figure(); plt.plot([1, 2, 3], [1, 4, 9]); plt.title("Real Pyodide plot")
result_rows = [{"mean": float(np.mean([1, 2, 3]))}]
`;
    assert.match(await run(page, code), /^Executed in/);
    const out = await output(page);
    assert.match(out, /NumPy 2\./);
    assert.match(out, /pandas 3\./);
    assert.match(out, /SciPy mean 2/);
    assert.match(out, /Astropy unit 2000\.0 m/);
    assert.match(out, /document accessible: False/);
    assert.match(out, /localStorage accessible: False/);
    assert.equal(
      await page
        .$$('dialog[open] .python-card img[alt="Python-generated plot"]')
        .then((images) => images.length),
      1,
    );
    assert.match(
      await run(
        page,
        'print("fresh namespace:", "first_run_marker" not in globals())',
      ),
      /^Executed in/,
    );
    assert.match(await output(page), /fresh namespace: True/);
  },
);

const transitFiles = ['lc.csv', 'lc.json', 'lc.xlsx', 'lc.fits'];
for (const file of transitFiles) {
  await scenario(
    `Real transit analysis reads ${file} and recovers the injected 3.5-day period`,
    async () => {
      const params = {
        ...advancedDefaults.transit,
        filename: file,
        minimum: 1,
        maximum: 10,
        duration: 0.1,
      };
      const result = await runUploaded(page, file, recipe('transit', params));
      assert.match(result, /^Executed in/, result);
      const out = await output(page);
      const match = out.match(/Candidate period \(days\): ([0-9.]+)/);
      assert(match, out);
      assert(Math.abs(Number(match[1]) - 3.5) < 0.005, match[1]);
      assert.equal(
        await page
          .$$('dialog[open] .python-card img[alt="Python-generated plot"]')
          .then((images) => images.length),
        2,
      );
    },
  );
}

await scenario(
  'Exports contain valid real-run CSV, notebook, checksums, plot, script, and output',
  async () => {
    const csv = (
      await download(page, 'Export CSV', 'spacemind-results.csv')
    ).toString();
    assert.equal(csv.split('\r\n').length, 2001);
    assert.match(csv.split('\r\n')[0], /"period_days","bls_power"/);
    const notebook = JSON.parse(
      await download(page, 'Export notebook', 'spacemind-notebook.ipynb'),
    );
    assert.equal(notebook.nbformat, 4);
    assert(
      notebook.metadata.spacemind.inputs.some(
        (input) => input.name === 'lc.fits',
      ),
    );
    const fitsSha = sha(fs.readFileSync(path.join(fixtures, 'lc.fits')));
    assert.equal(
      notebook.metadata.spacemind.inputs.find(
        (input) => input.name === 'lc.fits',
      ).sha256,
      fitsSha,
    );
    const bundle = JSON.parse(
      await download(
        page,
        'Export reproducibility bundle',
        'spacemind-research-bundle.json',
      ),
    );
    assert.equal(bundle.schema, 'spacemind.reproducibility.v1');
    for (const [name, content] of Object.entries(bundle.files))
      assert.equal(sha(content), bundle.checksums[name], 'checksum ' + name);
    const png = await download(page, 'Download PNG', 'spacemind-plot-1.png');
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.match(
      (
        await download(page, 'Download script', 'spacemind-calculation.py')
      ).toString(),
      /load_table\(/,
    );
    assert.match(
      (
        await download(page, 'Download output', 'spacemind-output.txt')
      ).toString(),
      /Candidate period/,
    );
  },
);

for (const file of [
  'spectrum.csv',
  'spectrum.json',
  'spectrum.xlsx',
  'spectrum.fits',
]) {
  await scenario(
    `Real spectrum analysis reads ${file} and recovers H-alpha at redshift 0.03`,
    async () => {
      const params = {
        ...advancedDefaults.spectrum,
        filename: file,
        line_center: 6760,
        window: 40,
        rest_wavelength: 6562.8,
      };
      const result = await runUploaded(page, file, recipe('spectrum', params));
      assert.match(result, /^Executed in/, result);
      const out = await output(page);
      const centre = out.match(/Centre: ([0-9.]+) \+\/- ([0-9.]+)/);
      assert(centre, out);
      assert(
        Math.abs(Number(centre[1]) - 6562.8 * 1.03) < 4 * Number(centre[2]),
      );
      assert(Number(centre[2]) < 0.3);
      const redshift = out.match(/Redshift z = centre\/rest - 1 = ([0-9.]+)/);
      assert(redshift, out);
      assert(Math.abs(Number(redshift[1]) - 0.03) < 5e-5);
      assert.equal(
        await page
          .$$('dialog[open] .python-card img[alt="Python-generated plot"]')
          .then((images) => images.length),
        2,
      );
    },
  );
}

await scenario(
  'Data and Python errors are explicit, do not export stale results, and allow retry',
  async () => {
    await click(page, 'Stop / reset');
    const lightcurve = recipe('lightcurve', { filename: 'lc.csv' });
    await page.$eval(
      'dialog[open] .python-code',
      (textarea, value) => {
        textarea.value = value;
      },
      lightcurve,
    );
    await upload(page, 'malware.exe');
    assert.match(
      await waitStatus(page, /Unsupported file type/),
      /CSV, JSON, XLSX, FITS/,
    );
    await upload(page, 'empty.csv');
    assert.match(await waitStatus(page, /is empty/), /empty\.csv/);
    assert.match(await run(page, lightcurve), /Upload lc\.csv first/);
    assert(await enabled(page, 'Run Python'));
    const corrupt = await runUploaded(
      page,
      'bad/lc.xlsx',
      recipe('lightcurve', { filename: 'lc.xlsx' }),
    );
    assert.match(corrupt, /Could not read lc\.xlsx as XLSX/);
    for (const button of [
      'Export CSV',
      'Export notebook',
      'Export reproducibility bundle',
    ])
      assert.equal(await enabled(page, button), false);
    assert.match(
      await runUploaded(
        page,
        'lc.xlsx',
        recipe('lightcurve', { filename: 'lc.xlsx' }),
      ),
      /^Executed in/,
    );
    assert.match(
      await run(page, 'raise ValueError("fixture Python error")'),
      /ValueError/,
    );
    assert.match(await status(page), /fixture Python error/);
    assert.equal(await enabled(page, 'Export reproducibility bundle'), false);
  },
);

await scenario(
  'Scientific recipes run against the same real Pyodide session',
  async () => {
    const examples = [
      [
        'hohmann',
        { body: 'Earth', start: 400, end: 35786 },
        [/Total delta-v: 3\.853959 km\/s/, /Transfer time: 5\.291267 hours/],
      ],
      [
        'rocket',
        { isp: 320, wet: 10000, dry: 4000 },
        [/Ideal delta-v: 2\.875438 km\/s/],
      ],
      [
        'budget',
        { ...advancedDefaults.budget },
        [/'required_m_s': 2585\.0/, /Feasible under these assumptions: True/],
      ],
      [
        'decay',
        { ...advancedDefaults.decay },
        [/Final model altitude \(km\): 394\.29/],
      ],
      [
        'orbit',
        { body: 'Earth', periapsis: 400, apoapsis: 1200, inclination: 51.6 },
        [/Period: 100\.8736 minutes/, /Check passed/],
      ],
    ];
    for (const [kind, params, expected] of examples) {
      assert.match(await run(page, recipe(kind, params)), /^Executed in/, kind);
      for (const pattern of expected)
        assert.match(await output(page), pattern, kind);
    }
    const gaia = await runUploaded(
      page,
      'gaia.csv',
      recipe('hrdiagram', { filename: 'gaia.csv' }),
    );
    assert.match(gaia, /^Executed in/);
    assert.match(await output(page), /Input stars: 60 accepted: 59/);
    assert.equal(
      await page
        .$$('dialog[open] .python-card img[alt="Python-generated plot"]')
        .then((images) => images.length),
      1,
    );
  },
);

await scenario(
  'The 1 GiB WASM memory cap reports failure and reset frees the runtime',
  async () => {
    const result = await run(
      page,
      'print("attempting bounded allocation")\nlarge = bytearray(1536 * 1024 * 1024)',
    );
    assert.match(result, /1 GiB Python memory limit/);
    assert(await enabled(page, 'Run Python'));
    await click(page, 'Stop / reset');
    assert.match(await status(page), /Runtime reset/);
    assert.match(await run(page, 'print(21 * 2)'), /^Executed in/);
    assert.match((await output(page)).trim(), /(?:^|\n)42$/);
  },
);

await scenario(
  'The real worker timeout terminates a long run and the runtime recovers',
  async () => {
    assert.match(await run(page, 'print("warm runtime")'), /^Executed in/);
    await run(page, 'import time\ntime.sleep(150)', 140000);
    assert.match(
      await waitStatus(page, /Execution stopped after 120 seconds/, 140000),
      /120 seconds/,
    );
    assert(await enabled(page, 'Run Python'));
    assert.match(
      await run(page, 'print("recovered after timeout")'),
      /^Executed in/,
    );
    assert.match((await output(page)).trim(), /recovered after timeout$/);
  },
);

await page.close();
await browser.close();
await Promise.all([
  new Promise((resolve) => app.close(resolve)),
  new Promise((resolve) => cdn.close(resolve)),
]);
if(localFixture)fs.rmSync(fixtureScript,{force:true});
fs.rmSync(path.join(dist, 'test.html'), { force: true });
fs.rmSync(path.join(dist, 'assets/pdf-extract.test.js'), { force: true });
fs.rmSync(tmp, { recursive: true, force: true });

let failed = 0;
for (const [result, name, ms, message] of results) {
  console.log(
    `${result}  ${name}  (${(ms / 1000).toFixed(1)}s)${message ? '\n      ' + message : ''}`,
  );
  if (result === 'FAIL') failed++;
}
const unexpected = problems.filter(
  (problem) =>
    !/favicon|Failed to load resource: the server responded with a status of 404/.test(
      problem,
    ),
);
console.log(
  `\n${results.length - failed}/${results.length} scenarios passed; console/CSP problems: ${unexpected.length}`,
);
unexpected.slice(0, 20).forEach((problem) => console.log('  ' + problem));
process.exit(failed || unexpected.length ? 1 : 0);
