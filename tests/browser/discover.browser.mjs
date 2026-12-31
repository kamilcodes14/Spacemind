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
    await page.select(provider, 'ads');
    await page.$eval('form', f => f.requestSubmit());
    await page.evaluate(() => jobs[4].resolve({source:'ads',papers:[{title:'Example',doi:'10.1234/seed',authors:[]}]}));
    await page.evaluate(() => [...document.querySelectorAll('article button')].find(b=>b.textContent==='Citations / related').click());
    const select='[aria-label="Citation source"]';
    assert.equal(await page.$eval(select,e=>e.value),'ads');
    await page.select(select,'opencitations');
    await page.evaluate(() => jobs[6].resolve({source:'opencitations',warnings:[],groups:{References:[],'Cited by':[{title:'DOI 10.1234/test',doi:'10.1234/test',url:'https://doi.org/10.1234/test',identifier_only:true}]}}));
    await page.evaluate(() => jobs[5].reject(Error('Late ADS error')));
    const content=await page.$eval('dialog:last-of-type .research-body',e=>e.innerText);
    assert.match(content,/OpenCitations · Live/);
    assert.match(content,/DOI 10.1234\/test/);
    assert.doesNotMatch(content,/Late ADS error|Save paper/);
    await page.close();
    console.log(
      width,
      'source swap, out-of-order replies, query edits, metadata and zero results passed',
    );
  }
} finally {
  await browser.close();
}
