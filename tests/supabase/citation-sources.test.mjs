import test from 'node:test';
import assert from 'node:assert/strict';
import {
  discover,
  discoverWithFallback,
} from '../../supabase/functions/paper-discovery/providers.js';
const env = { ADS_API_TOKEN: 'test-only' };
const doi = '10.1016/j.newar.2024.101713';
const ads = {
  kind: 'graph',
  provider: 'ads',
  paper_id: 'BIBCODE:2025NewAR.10001713B',
};
const oc = { kind: 'graph', provider: 'opencitations', paper_id: 'DOI:' + doi };
const doc = {
  title: ['Example'],
  author: ['A'],
  year: '2024',
  bibcode: '2024ApJ...123....1X',
  doi: ['10.1000/source'],
  abstract: 'abstract',
};
const reply = (docs = [doc]) =>
  Response.json({ response: { docs, numFound: docs.length } });
test('ADS uses three distinct relationships with exact controlled identifiers', async () => {
  for (const [paper_id, query] of [
    [ads.paper_id, 'bibcode:"2025NewAR.10001713B"'],
    [oc.paper_id, 'doi:"' + doi + '"'],
    ['ARXIV:2405.12345v2', 'identifier:"arXiv:2405.12345"'],
  ]) {
    const calls = [];
    const r = await discover({ ...ads, paper_id }, env, async (url, o) => {
      assert.equal(o.headers.Authorization, 'Bearer test-only');
      calls.push(new URL(url).searchParams.get('q'));
      return reply([
        doc,
        {
          ...doc,
          bibcode: ads.paper_id.slice(8),
          doi: [doi],
          identifier: ['arXiv:2405.12345v2'],
        },
      ]);
    });
    assert.deepEqual(
      calls,
      ['references', 'citations', 'similar'].map(
        (op) => op + '(' + query + ')',
      ),
    );
    assert.deepEqual(Object.keys(r.groups), [
      'References',
      'Cited by',
      'Related papers',
    ]);
    assert.equal(r.groups.References.length, 1);
    assert.equal(r.groups['Cited by'][0].snippet, 'abstract');
  }
});
test('OpenCitations keeps directions, deduplicates and attaches exact DOI metadata only', async () => {
  const calls = [];
  const r = await discover(oc, env, async (url, opts) => {
    calls.push(url);
    if (url.includes('adsabs')) return reply();
    assert.equal(opts.headers.Authorization, undefined);
    const seed = 'omid:br/01 doi:' + doi;
    const e = url.includes('/references/')
      ? { citing: seed, cited: 'doi:10.1000/SOURCE' }
      : { cited: seed, citing: 'doi:10.1000/new' };
    return Response.json([e, e]);
  });
  assert.equal(calls.length, 3);
  assert.equal(r.groups.References.length, 1);
  assert.equal(r.groups.References[0].title, 'Example');
  assert.equal(r.groups['Cited by'][0].url, 'https://doi.org/10.1000/new');
  assert.equal(r.groups['Cited by'][0].identifier_only, true);
  assert.equal(r.groups['Related papers'], undefined);
});
test('invalid inputs, missing keys, throttling and malformed records stay distinct from zero', async () => {
  for (const paper_id of [
    'DOI:10.1234/../path',
    'DOI:10.1234/" OR *',
    'ARXIV:123',
    'BIBCODE:hello',
    'https://example.org',
  ]) {
    await assert.rejects(discover({ ...ads, paper_id }, env), { status: 422 });
  }
  await assert.rejects(discover(ads, {}), /credential missing/);
  await assert.rejects(
    discover(ads, env, async () => new Response(null, { status: 401 })),
    /credential rejected/,
  );
  await assert.rejects(
    discover(oc, {}, async () => new Response(null, { status: 429 })),
    { status: 429 },
  );
  await assert.rejects(
    discover(oc, {}, async () =>
      Response.json([
        { cited: 'doi:10.1234/unrelated', citing: 'doi:10.1234/x' },
      ]),
    ),
    /invalid relationship/,
  );
  const empty = await discover(oc, {}, async () => Response.json([]));
  assert.deepEqual(empty.groups, { 'References': [], 'Cited by': [] });
});
test('concurrent lookups share work and partial failures never enter the provider cache', async () => {
  let writes = 0,
    calls = 0;
  const db = {
    from() {
      return this;
    },
    select() {
      return this;
    },
    eq() {
      return this;
    },
    gt() {
      return this;
    },
    maybeSingle() {
      return {};
    },
    upsert() {
      writes++;
      return {};
    },
  };
  const lookup = () =>
    discoverWithFallback(
      ads,
      env,
      null,
      async (url) => {
        calls++;
        return url.includes('similar')
          ? new Response(null, { status: 429 })
          : reply();
      },
      db,
    );
  const [a, b] = await Promise.all([lookup(), lookup()]);
  assert.equal(calls, 3);
  assert.equal(writes, 0);
  assert.deepEqual(a, b);
  assert.equal(a.groups.References.length, 1);
  assert.equal(a.groups['Related papers'], undefined);
  assert.match(a.warnings[0], /quota/);
});
test('ADS timeout backup uses seed title overlap, labels its provenance and excludes the seed', async () => {
  const seed = {
    ...doc,
    title: ['Stellar streams in the Gaia era'],
    bibcode: ads.paper_id.slice(8),
  };
  const r = await discover(ads, env, async (url) => {
    const q = new URL(url).searchParams.get('q');
    if (q.startsWith('similar('))
      throw new DOMException('timeout', 'TimeoutError');
    if (q.startsWith('bibcode:')) return reply([seed]);
    if (q.includes('title:'))
      return reply([
        seed,
        { ...doc, title: ['Gaia streams'] },
        { ...doc, title: ['Gaia'] },
      ]);
    return reply([]);
  });
  assert.equal(r.fallback, true);
  assert.match(r.related_method, /shared title terms/);
  assert.deepEqual(
    r.groups['Related papers'].map((p) => p.title),
    ['Gaia streams'],
  );
});
