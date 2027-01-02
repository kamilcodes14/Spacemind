import test from 'node:test';
import assert from 'node:assert/strict';
import { studyProposal, combinePapers } from '../../frontend/gap-plans.js';
import { searchLiterature } from '../../supabase/functions/paper-discovery/literature.js';
import { planStudy } from '../../supabase/functions/paper-discovery/study.js';

test('distinct follow-ups include methods, controls and measurable outcomes even offline', () => {
  const plans = [
    'The study was limited by a single observing cadence.',
    'Future work should test recovery for orbital periods longer than ten days.',
    'It remains unclear how starspots affect the recovery of shallow transits.',
    'Further research should measure the effect of missing nights on false positives.',
  ].map((x) => studyProposal(x, 'Exoplanet transits'));
  assert.equal(new Set(plans.map((p) => p.question)).size, 4);
  assert.match(plans[0].question, /cadence/);
  assert.match(plans[1].question, /ten days/);
  assert.match(plans[2].design, /spot coverage/);
  assert.match(plans[3].question, /false-positive/);
  for (const p of plans) {
    assert.ok(p.question.endsWith('?'));
    for (const key of ['design', 'control', 'analysis', 'terms'])
      assert.ok(p[key].length > 10);
  }
  const unrelated = studyProposal(
    'Further research should compare nighttime cooling across neighborhoods.',
  );
  assert.match(unrelated.design, /repeated observations/);
  assert.doesNotMatch(unrelated.question, /transit/);
});
test('search is bounded, labels all three sources and combines duplicate records', async () => {
  const hosts = [];
  const fetcher = async (url, opts) => {
    const u = new URL(url);
    hosts.push(u.hostname);
    assert(
      !url.includes('PRIVATE') &&
        !JSON.stringify(opts.headers ?? {}).includes('PRIVATE'),
    );
    if (u.hostname === 'export.arxiv.org') {
      assert.match(
        u.searchParams.get('search_query'),
        /all:"transit" AND all:"survey"/,
      );
      return new Response(
        '<feed><entry><id>https://arxiv.org/abs/2601.12345v2</id><title>A transit survey</title><summary>A test abstract</summary><published>2026-01-01</published></entry></feed>',
      );
    }
    if (u.hostname === 'api.openalex.org')
      return Response.json({
        results: [
          {
            title: 'A transit survey',
            publication_year: 2026,
            id: 'https://openalex.org/W123',
            doi: 'https://doi.org/10.1/AB',
          },
        ],
      });
    return Response.json({
      data: [
        {
          paperId: 'f'.repeat(40),
          title: 'Survey of transits',
          externalIds: { DOI: '10.1/ab', ArXiv: '2601.12345' },
        },
      ],
    });
  };
  const res = await searchLiterature(
    { query: 'transit survey', private: 'PRIVATE' },
    { GROQ_API_KEY: 'PRIVATE' },
    null,
    fetcher,
  );
  assert.deepEqual(hosts.sort(), [
    'api.openalex.org',
    'api.semanticscholar.org',
    'export.arxiv.org',
  ]);
  assert.ok(res.sources.every((s) => s.status === 'ok' && s.retrieved));
  const papers = combinePapers(res.sources);
  assert.equal(papers.length, 1);
  assert.equal(papers[0].links.length, 3);
  assert.equal(papers[0].year, 2026);
});
test('zero matches, malformed feeds and throttled providers stay distinct', async () => {
  const res = await searchLiterature(
    { query: 'binary stars' },
    {},
    null,
    async (url) => {
      if (url.includes('arxiv'))
        return new Response(
          '<feed><entry><title>API error</title></entry></feed>',
        );
      if (url.includes('openalex')) return Response.json({ results: [] });
      return new Response('unavailable', { status: 429 });
    },
  );
  assert.deepEqual(
    res.sources.map((s) => s.status),
    ['unavailable', 'ok', 'busy'],
  );
  assert.equal(combinePapers(res.sources).length, 0);
  await assert.rejects(
    searchLiterature({ query: ' ' }, {}, null, () => assert.fail()),
    (e) => e.status === 422,
  );
});
test('only sends the requested passage for an AI plan and never exposes a key', async () => {
  const plan = {
    question: 'How does noise change recovery?',
    design: 'Inject test signals.',
    control: 'Keep cadence fixed.',
    analysis: 'Estimate recovery rates.',
  };
  const res = await planStudy(
    { focus: 'Transit depth', other: 'PRIVATE' },
    { GROQ_API_KEY: 'TEST_SECRET' },
    async (url, opts) => {
      assert.equal(new URL(url).hostname, 'api.groq.com');
      assert.match(opts.body, /Transit depth/);
      assert.doesNotMatch(opts.body, /PRIVATE|TEST_SECRET/);
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ ...plan, other: 'ignore' }) },
          },
        ],
      });
    },
  );
  assert.deepEqual(res, { plan });
  await assert.rejects(
    planStudy(
      { focus: 'Transit depth' },
      { GROQ_API_KEY: 'TEST_SECRET' },
      async () => Response.json({ choices: [] }),
    ),
    (e) => e.status === 503 && !e.message.includes('TEST_SECRET'),
  );
});

test('paper identity requires compatible identifiers, not a matching title', () => {
  const make = (id, doi = '', arxiv = '', title = 'Example Transit Study') => ({
    id,
    status: 'ok',
    papers: [{ title, doi, arxiv, url: 'https://example.org/' + id, authors: [], year: 2026 }],
  });
  const check = (sources, groups) => {
    // Verify both catalogue orders and provenance, not just the row count.
    for (const inputs of [sources, [...sources].reverse()]) {
      const rows = combinePapers(inputs);
      const links = rows.map((r) => r.links.map((l) => {
        assert.equal(l.url, 'https://example.org/' + l.id);
        return l.id;
      }).sort().join(',')).sort();
      assert.deepEqual(links, groups.slice().sort());
    }
  };
  check([make('a', '10.0000/MOCK-A'), make('b', 'https://doi.org/10.0000/mock-a')], ['a,b']);
  check([make('a', '10.0000/mock-a'), make('b', '10.0000/mock-b')], ['a', 'b']);
  check([make('a', '', 'arXiv:2601.12345v2'), make('b', '', 'https://arxiv.org/abs/2601.12345')], ['a,b']);
  check([make('a', '', '2601.12345'), make('b', '10.0000/mock-a'), make('c', '10.0000/mock-a', '2601.12345', 'Alternate title')], ['a,b,c']);
  check([make('a', '10.0000/mock-a', '2601.12345'), make('b', '10.0000/mock-b', '2601.12345'), make('c', '10.0000/mock-a')], ['a', 'b', 'c']);
  check([make('a'), make('b', '10.0000/mock-a'), make('c')], ['a', 'b', 'c']);
});
