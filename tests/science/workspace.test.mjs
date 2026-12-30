import test from 'node:test';
import assert from 'node:assert/strict';
import { audit } from '../../frontend/science/sample-audit.js';
import {
  review,
  addToReview,
  verify,
  locate,
} from '../../frontend/evidence-review.js';
test('sample audit excludes missing cells and identifiers', () => {
  assert.deepEqual(
    audit([{ x: null, source_id: '123' }, { x: '4' }, { x: 0 }, { x: '' }]),
    [{ key: 'x', count: 2, excluded: 2, min: 0, median: 2, max: 4 }],
  );
});
test('review preserves sources and checks exact evidence only', async () => {
  const p = {
    title: 'An observation',
    doi: '10.1234/xyz',
    snippet: 'A dark sky. Bright stars.',
  };
  addToReview(p, 'arXiv');
  addToReview({ ...p, doi: 'https://doi.org/10.1234/XYZ' }, 'OpenAlex');
  assert.equal(review.length, 1);
  assert.equal(review[0].source, 'arXiv');
  assert.deepEqual(locate(p.snippet, 'DARK sky'), ['A dark sky.']);
  assert.deepEqual(locate(p.snippet, 'bright sky'), []);
  const result = await verify(p, async () =>
    Response.json({ message: { DOI: p.doi, title: ['Other title'] } }),
  );
  assert.match(result.status, /differs/);
  await assert.rejects(
    verify(p, async () => new Response('', { status: 429 })),
    /rate limit/,
  );
  await assert.rejects(verify({ doi: 'not a DOI' }), /valid DOI/);
});
import { calculate, profileCode } from '../../frontend/science/measure.js';
test('uncertainties and physical domains', () => {
  assert.equal(
    calculate('axis', [365.25, 1], [0, 0]).value.toFixed(6),
    '1.000000',
  );
  assert.equal(calculate('parallax', [10], [1]).sigma, 10);
  assert.equal(calculate('radius', [10000, 1], [0, 0]).value, 0.1);
  assert(
    Math.abs(calculate('luminosity', [1, 5772], [0, 0]).value - 1) < 1e-12,
  );
  assert.throws(() => calculate('radius', [1e6, 1], [0, 0]));
  assert.throws(() => calculate('parallax', [0], [0]));
  assert.throws(() => profileCode('../demo.csv'));
});
import { queryProvider } from '../../supabase/functions/space-data/providers.js';
test('TAP queries have no duplicate parameters and distinguish malformed results', async () => {
  for (const kind of ['gaia', 'simbad', 'exoplanets']) {
    const tool = {
      kind,
      params:
        kind === 'exoplanets'
          ? { query: 'Kepler-22' }
          : { ra: 56, dec: 24, radius: 0.1 },
    };
    const r = await queryProvider(tool, async (url) => {
      const names = [...new URL(url).searchParams.keys()].map((k) =>
        k.toLowerCase(),
      );
      assert.equal(new Set(names).size, names.length);
      return Response.json({ metadata: [{ name: 'ra' }], data: [[56]] });
    });
    assert.equal(r.rows[0].ra, 56);
    await assert.rejects(
      queryProvider(tool, async () => Response.json({ error: 'broken' })),
      /invalid catalogue/,
    );
    await assert.rejects(
      queryProvider(tool, async () => new Response('', { status: 429 })),
      /rate limit/,
    );
  }
});
import {
  propose,
  inspectAbstract,
  compareMeasures,
  restoreStudy,
  report,
  attachRun,
} from '../../frontend/study-desk.js';
test('study desk separates observations, plans and gaps', () => {
  const cues = inspectAbstract(
    'Using a survey, we sampled stars. We find two signals. Coverage remains limited.',
  );
  assert.match(cues.finding, /two/);
  assert.match(cues.limitation, /limited/);
  assert.equal(inspectAbstract('A flux measurement.').limitation, '');
  assert.match(
    propose('How does cadence affect transit recovery?', []).design,
    /cadence/i,
  );
  assert.equal(
    compareMeasures({ value: 10, error: 3 }, { value: 5, error: 4 }).sigma,
    1,
  );
  assert.equal(
    compareMeasures({ value: '', error: 3 }, { value: 5, error: 4 }),
    null,
  );
  const sample = {
    schema: 'spacemind.study.1',
    topic: 'Test',
    papers: [{ title: 'Study', doi: '10.12/abc' }],
    run: { code: 'unsafe' },
  };
  restoreStudy(sample);
  assert.equal(report().run, null);
  attachRun({
    code: 'print(1)',
    inputs: [{ name: 'data', base64: 'sensitive' }],
  });
  assert.equal(report().run.inputs[0].base64, undefined);
  assert.throws(() =>
    restoreStudy({ ...sample, papers: [...sample.papers, ...sample.papers] }),
  );
  assert.equal(report().topic, 'Test');
});
test('SIMBAD preserves the cone on a missing endpoint and labels its mirror', async () => {
  const tool = {kind: 'simbad', params: {ra: 83.633, dec: 22.0145, radius: 0.02}};
  const urls = [];
  const result = await queryProvider(tool, async url => {
    urls.push(new URL(url));
    if(urls.length===1)return new Response(null,{status:404});
    return Response.json({metadata:[{name:'main_id'}],data:[['M 1']]});
  });
  assert.equal(urls.length,2);
  assert.equal(urls[0].search,urls[1].search);
  assert.equal(urls[1].hostname,'simbad.idia.ac.za');
  assert.equal(result.source,urls[1].href);
  assert.match(result.provider,/IDIA/);
  assert.equal(result.rows[0].main_id,'M 1');
  for(const status of [400,401,403,429]){
    let calls=0;
    await assert.rejects(queryProvider(tool,async()=>{calls++;return new Response(null,{status})}));
    assert.equal(calls,1)
  }
});
import {parseVizier,catalogueQuery} from '../../supabase/functions/space-data/providers.js';
test('VizieR preserves source IDs, empty cells and signed coordinate queries',()=>{
 const header='#Name: I/355/gaiadr3\nSource\tRA_ICRS\tDE_ICRS\tPlx\tGmag\n \tdeg\tdeg\tmas\tmag\n---\t---\t---\t---\t---\n';
 const id='65212004581252736';
 assert.deepEqual(parseVizier(header+id+'\t056.69291470342\t+24.04227778167\t \t14.433508'),[{Source:id,RA_ICRS:56.69291470342,DE_ICRS:24.04227778167,Plx:null,Gmag:14.433508}]);
 assert.deepEqual(parseVizier(header),[]);
 for(const value of ['<html>',header+'error',header+'#INFO Error=bad',header+id+'\t1\t91\t0\t2'])assert.throws(()=>parseVizier(value));
 for(const dec of [-24,24]) {
 const url=new URL(catalogueQuery({kind:'vizier',params:{ra:56,dec,radius:.1}}).u);
 assert.equal(url.searchParams.get('-c'),dec>0?'56 +24':'56 -24');
 assert.equal(url.searchParams.get('-c.rd'),'0.1');
 }
});
import {comparisonScript} from '../../frontend/study-desk.js';
test('comparison exports use numeric data and exclude paper text from code',()=>{
 const r={comparisons:[{first:1,second:2}],papers:[{title:'EXTERNAL_TEXT',entry:{value:'25',error:'3'}},{entry:{value:'20',error:'4'}}]};
 const script=comparisonScript(r);
 assert.match(script,/\[1,2,25,3,20,4\]/);
 assert(!script.includes('EXTERNAL_TEXT'));
 r.papers[0].entry.value='malformed';
 assert.throws(()=>comparisonScript(r));
});
test('Gaia fallback keeps cone, applies cuts to bounded sample, and reports provenance',async()=>{
 const tool={kind:'gaia',params:{ra:56.75,dec:24.12,radius:.1}};
 const header='#Name: I/355/gaiadr3\nSource\tRA_ICRS\tDE_ICRS\tPlx\te_Plx\tGmag\tBP-RP\n \tdeg\tdeg\tmas\tmas\tmag\tmag\n---\t---\t---\t---\t---\t---\t---\n';
 const row='65212004581252736\t56.69\t24.05\t2.28\t';
 const urls=[];
 const data=await queryProvider(tool,async u=>{
  urls.push(new URL(u));
  return urls.length===1?new Response(null,{status:503}):new Response(header+row+'0.03\t14\t1.33\n'+row+'0.3\t14\t1\n'+row+'0.03\t14\t ');
 });
 assert.equal(urls[1].searchParams.get('-c'),'56.75 +24.12');
 assert.equal(urls[1].searchParams.get('-c.rd'),'0.1');
 assert.equal(data.fallback,true);
 assert.equal(data.rows.length,1);
 assert.equal(data.rows[0].source_id,'65212004581252736');
 assert.equal(data.rows[0].bp_rp,1.33);
 assert.match(data.note,/before cuts/);
 assert.throws(()=>parseVizier(header+'bad',true));
 for(const status of [400,401,403,429]){
  let calls=0;
  await assert.rejects(queryProvider(tool,async()=>{calls++;return new Response(null,{status})}));
  assert.equal(calls,1);
 }
});
