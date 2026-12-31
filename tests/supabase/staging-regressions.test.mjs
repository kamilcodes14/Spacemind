import test from 'node:test';
import assert from 'node:assert/strict';
import {
  focusSearch,
  adsResearch,
  cleanRefs,
  excerptReport,
} from '../../supabase/functions/_shared/research-support.js';
import { archiveText } from '../../supabase/functions/_shared/archive-text.js';
import { queryProvider } from '../../supabase/functions/space-data/providers.js';
test('target constraints exclude irrelevant results', async () => {
  const f = focusSearch(
    'What evidence supports dark matter substructure in GD-1?',
  );
  assert(!f.matches({ title: 'Caffeine' }));
  assert(!f.matches({ title: 'GD-10 stream' }));
  assert(f.matches({ title: 'The GD‑1 stellar stream' }));
  assert(
    !focusSearch('stellar streams Gaia').matches({
      title: 'Gaia Solar System',
    }),
  );
  assert(
    focusSearch('transit vs radial velocity').matches({
      title: 'RV and transiting planets',
    }),
  );
  const data = await adsResearch(
    f,
    { ADS_API_TOKEN: 'test' },
    async (url, opt) => {
      assert.equal(new URL(url).hostname, 'api.adsabs.harvard.edu');
      assert.equal(opt.redirect, 'error');
      return Response.json({
        response: {
          docs: [
            {
              title: ['GD-1 stream'],
              abstract: '10<sup>6</sup> stars',
              bibcode: 'test',
            },
          ],
        },
      });
    },
  );
  assert.equal(data[0].snippet, '10^6 stars');
  assert.equal(cleanRefs('【1†L1-L4】 【9†L1】', 2), '[1] 【9†L1】');
});
test('math exponents and solar units survive', () => {
  assert.equal(archiveText('10<SUP>11</SUP> M<SUB>☉</SUB>'), '10^11 M_☉');
  assert.equal(
    archiveText(
      '<mml:math><mml:mn>1</mml:mn><mml:msup><mml:mn>0</mml:mn><mml:mn>6</mml:mn></mml:msup></mml:math>',
    ),
    '10^6',
  );
});
test('exact selections preserve negation, decimals, provenance and require all documents', () => {
  const sources = [
    {
      doc_id: 'A',
      snippet:
        'We did not observe any planets. The measured recovery fell from 92.5% to 61%.',
    },
  ];
  assert.equal(excerptReport(sources, ['A', 'B']), null);
  const r = excerptReport(sources, ['A']);
  assert.equal(r.scientifically_verified, false);
  assert.equal(r.claim_checks.length, 2);
  for (const c of r.claim_checks) assert(sources[0].snippet.includes(c.text));
});
test('VizieR unavailable uses same cone without HR cuts and retains Gaia identifiers', async () => {
  const input = {
    kind: 'vizier',
    params: { ra: 56.75, dec: 24.12, radius: 0.1 },
  };
  const r = await queryProvider(input, async (u) => {
    if (u.includes('vizier')) return new Response('', { status: 301 });
    assert.match(new URL(u).searchParams.get('QUERY'), /56.75,24.12,0.1\)\)$/);
    return Response.json({
      metadata: 'source_id ra dec parallax phot_g_mean_mag'
        .split(' ')
        .map((name) => ({ name })),
      data: [['1234567890123456789', 56.75, 24.12, -1, null]],
    });
  });
  assert(r.fallback);
  assert.equal(r.rows[0].Plx, -1);
  assert.equal(r.rows[0].Source, '1234567890123456789');
  for (const status of [400, 401, 403, 429]) {
    let calls = 0;
    await assert.rejects(
      queryProvider(input, async () => {
        calls++;
        return new Response('', { status });
      }),
    );
    assert.equal(calls, 1);
  }
});
import { readingGuide } from '../../supabase/functions/_shared/research-support.js';
test('guide keeps archive excerpts distinct from background and never invents a live record', () => {
  const question = 'Explain how Gaia stellar streams form';
  assert.equal(readingGuide(question, [], []), null);
  const snippet = 'Stellar streams trace tidal debris in the Milky Way halo.';
  const report = readingGuide(
    question,
    [{ snippet, origin: 'ads_abstract' }],
    [],
  );
  assert.equal(report.confident, false);
  assert.equal(report.verification_complete, false);
  assert.match(report.answer, /smaller subset/);
  assert.equal(report.citations[0].supporting_quotes[0], snippet);
  assert(report.answer.includes(snippet));
});
import {missingNumbersInEvidence} from '../../supabase/functions/_shared/evidence-quality.js';
test('terminal punctuation preserves catalogue numbers and decimal precision',()=>{
 assert.deepEqual(missingNumbersInEvidence('NGC 7089 (M2)','The cluster NGC 7089.'),[]);
 assert.deepEqual(missingNumbersInEvidence('Measured 4000.','Measured 400.'),[4000]);
 assert.deepEqual(missingNumbersInEvidence('Measured 3.','Measured 3.14.'),[3]);
});
