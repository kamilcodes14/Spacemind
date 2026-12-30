// Run after npm run build. Control completion order without calling external APIs.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
});
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 820 });
    await page.addScriptTag({ path: 'dist/assets/papers.js' });
    await page.evaluate(async () => {
      window.jobs = [];
      window.SpaceMindBackend = {
        request: async (path) =>
          path === '/discovery'
            ? new Promise((resolve, reject) => jobs.push({ resolve, reject }))
            : [],
      };
      await window.SpaceMindPapers.open();
      [...document.querySelectorAll('button')]
        .find((b) => b.textContent === 'Discover')
        .click();
    });
    const input = '[aria-label="Paper search"]',
      provider = '[aria-label="Paper archive"]';
    const result = () => page.$eval('[role=status]', (e) => e.textContent);
    await page.type(input, 'black hole');
    await page.keyboard.press('Enter');
    await page.select(provider, 'ads');
    assert.equal(await result(), '');
    await page.$eval('form', (f) => f.requestSubmit());
    await page.evaluate(() =>
      jobs[1].resolve({
        source: 'arxiv',
        requested_source: 'ads',
        cached: true,
        warnings: ['ADS unavailable'],
        papers: [
          {
            title: 'New match',
            url: 'https://arxiv.org/abs/2405.19410',
            arxiv_id: '2405.19410',
            authors: ['Researcher'],
            year: 2024,
            snippet: 'Body',
          },
        ],
      }),
    );
    const visible = await result();
    assert.equal(await page.$eval('[role=status] a', e=>e.href),'https://ui.adsabs.harvard.edu/search/q=black%20hole');
    assert.match(
      visible,
      /arXiv · Cached.*Fallback for NASA ADS.*New match.*2024.*Researcher.*2405.19410.*Body/s,
    );
    await page.evaluate(() =>
      jobs[0].resolve({ papers: [], warnings: ['Stale warning'] }),
    );
    assert.equal(await result(), visible);
    await page.select(provider, 'scholar');
    await page.$eval('form', (f) => f.requestSubmit());
    await page.type(input, 's');
    await page.evaluate(() => jobs[2].reject(Error('Stale error')));
    assert.equal(await result(), '');
    await page.$eval('form', (f) => f.requestSubmit());
    await page.evaluate(() =>
      jobs[3].resolve({ source: 'scholar', papers: [] }),
    );
    assert.match(await result(), /No matches in Semantic Scholar/);
    await page.close();
    console.log(
      width,
      'source swap, out-of-order replies, query edits, metadata and zero results passed',
    );
  }
} finally {
  await browser.close();
}
