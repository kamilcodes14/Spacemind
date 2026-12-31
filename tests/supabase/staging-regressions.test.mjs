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
import { missingNumbersInEvidence } from '../../supabase/functions/_shared/evidence-quality.js';
test('terminal punctuation preserves catalogue numbers and decimal precision', () => {
  assert.deepEqual(
    missingNumbersInEvidence('NGC 7089 (M2)', 'The cluster NGC 7089.'),
    [],
  );
  assert.deepEqual(
    missingNumbersInEvidence('Measured 4000.', 'Measured 400.'),
    [4000],
  );
  assert.deepEqual(
    missingNumbersInEvidence('Measured 3.', 'Measured 3.14.'),
    [3],
  );
});
import { checkedFindings } from '../../supabase/functions/_shared/research-support.js';
test('mixed drafts retain only independently grounded findings and their citations', () => {
  const quote = 'The faint leading tail remains uncertain.';
  const sources = [{ snippet: quote }];
  const good = {
    status: 'supported',
    text: quote,
    citations: [1],
    evidence: [{ citation: 1, quote }],
  };
  const r = checkedFindings(
    [good, { ...good, status: 'partial', text: 'Proof of dark matter.' }],
    sources,
    [],
  );
  assert.equal(r.confident, false);
  assert.equal(r.claim_checks.length, 1);
  assert(!r.answer.includes('Proof'));
  assert.equal(
    checkedFindings([good], [{ snippet: 'A different paper.' }], []),
    null,
  );
});
test('VizieR checks the official mirror before switching catalogues', async () => {
  const urls = [];
  const r = await queryProvider(
    { kind: 'vizier', params: { ra: 56.75, dec: -24.12, radius: 0.1 } },
    async (u) => {
      urls.push(new URL(u));
      if (urls.length === 1) return new Response('', { status: 503 });
      return new Response(
        '#Name: I/355/gaiadr3\nSource\tRA_ICRS\tDE_ICRS\tPlx\tGmag\n \tdeg\tdeg\tmas\tmag\n---\t---\t---\t---\t---\n',
      );
    },
  );
  assert.equal(urls[0].search, urls[1].search);
  assert.equal(urls[1].hostname, 'vizier.cds.unistra.fr');
  assert.equal(r.rows.length, 0);
  assert.match(r.provider, /Strasbourg/);
});
test('offline Gaia snapshot is dated and only supplied for its original field', async () => {
  const params = { ra: 56.75, dec: 24.12, radius: 0.1 };
  const outage = async () => new Response('', { status: 503 });
  const r = await queryProvider({ kind: 'vizier', params }, outage);
  assert(r.snapshot && r.fallback);
  assert.equal(r.rows.length, 100);
  assert.equal(new Set(r.rows.map((x) => x.Source)).size, 100);
  assert.match(r.retrieved_at, /^2026-12-31/);
  for (const row of r.rows) {
    assert.equal(typeof row.Source, 'string');
    assert(
      Math.hypot(
        (row.RA_ICRS - params.ra) * Math.cos((params.dec * Math.PI) / 180),
        row.DE_ICRS - params.dec,
      ) < 0.1001,
    );
  }
  await assert.rejects(
    queryProvider({ kind: 'vizier', params: { ...params, ra: 55 } }, outage),
  );
});
test('a recovered ESA response wins over a snapshot', async () => {
  let n = 0;
  const r = await queryProvider(
    { kind: 'vizier', params: { ra: 56.75, dec: 24.12, radius: 0.1 } },
    async (url) => {
      if (url.includes('vizier') || !n++)
        return new Response('', { status: 503 });
      return Response.json({
        metadata: 'source_id ra dec parallax phot_g_mean_mag'
          .split(' ')
          .map((name) => ({ name })),
        data: [],
      });
    },
  );
  assert.equal(n, 2);
  assert(!r.snapshot);
  assert.deepEqual(r.rows, []);
});
test('evidence comparison retrieves distinct cited method constraints', () => {
  const a =
    'The transit depth constrains the planet radius relative to its host star.';
  const b = 'Radial velocities constrain the minimum mass of the planet.';
  const r = readingGuide(
    'Compare transit and radial velocity methods.',
    [{ snippet: a }, { snippet: b }],
    [],
  );
  assert(r.answer.includes(a) && r.answer.includes(b));
  assert.match(r.answer, /Transit measurements \[1\]/);
  assert.match(r.answer, /Velocity measurements \[2\]/);
});
import { focusedEvidence } from '../../supabase/functions/_shared/research-support.js';
test('focused ranking retains contiguous source text and excludes a false method label', () => {
  const q = 'Compare transit and radial velocity methods.';
  const original =
    'A generic project description. '.repeat(90) +
    'Radial velocities constrain minimum masses. Orbital inclination remains uncertain.';
  const r = focusedEvidence(q, [{ snippet: original }]);
  const part = r.sources[0].snippet;
  assert(original.includes(part));
  assert(part.includes('Orbital inclination'));
  assert(part.length <= 1100);
  const evidence = readingGuide(
    q,
    [
      {
        snippet: 'We investigated a range of potential mass-radius relations.',
      },
    ],
    [],
  );
  assert(!evidence?.answer.includes('Velocity measurements'));
});
