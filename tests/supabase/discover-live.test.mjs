import {searchLiterature} from '../../supabase/functions/paper-discovery/literature.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  discover,
  discoverWithFallback,
} from '../../supabase/functions/paper-discovery/providers.js';
const query = 'Gaia stellar streams',
  env = {
    OPENALEX_API_KEY: 'fixture',
    ADS_API_TOKEN: 'fixture',
    SEMANTIC_SCHOLAR_API_KEY: 'fixture',
  };
const xml =
  '<feed><entry><id>http://arxiv.org/abs/2401.12345v2</id><title>Gaia &amp; streams</title><published>2024-01-01</published><author><name>Smith</name></author><summary>Evidence</summary><arxiv:doi>10.1234/demo</arxiv:doi></entry></feed>';
const records = {
  arxiv: () => new Response(xml),
  scholar: () =>
    Response.json({
      data: [
        {
          title: 'Gaia',
          year: 2024,
          authors: [{ name: 'Smith' }],
          externalIds: { DOI: '10.1234/demo' },
          abstract: 'Evidence',
        },
      ],
    }),
  ads: () =>
    Response.json({
      response: {
        docs: [
          {
            title: ['Gaia'],
            bibcode: '2024A',
            year: '2024',
            author: ['Smith'],
            abstract: 'Evidence',
            doi: ['10.1234/demo'],
          },
        ],
      },
    }),
  openalex: () =>
    Response.json({
      results: [
        {
          id: 'https://openalex.org/W123',
          title: 'Gaia',
          publication_year: 2024,
          authorships: [{ author: { display_name: 'Smith' } }],
          doi: 'https://doi.org/10.1234/demo',
          abstract_inverted_index: { Evidence: [0] },
        },
      ],
    }),
};
for (const [kind, response] of Object.entries(records)) {
  const input = { kind, query };
  test(kind + ' normalizes metadata and encodes the query', async () => {
    const {
      papers: [p],
    } = await discover(input, env, async (url, { headers }) => {
      const a = new URL(url).searchParams;
      if (kind === 'arxiv')
        assert.equal(
          a.get('search_query'),
          'all:"Gaia" AND all:"stellar" AND all:"streams"',
        );
      else
        assert.equal(
          a.get(kind === 'ads' ? 'q' : kind === 'scholar' ? 'query' : 'search'),
          query,
        );
      assert.equal(
        headers.Authorization,
        kind === 'ads' ? 'Bearer fixture' : undefined,
      );
      assert.equal(
        headers['x-api-key'],
        kind === 'scholar' ? 'fixture' : undefined,
      );
      return response();
    });
    assert.equal(p.year, 2024);
    assert.deepEqual(p.authors, ['Smith']);
    assert.equal(p.doi, '10.1234/demo');
    assert.equal(p.snippet, 'Evidence');
    assert.match(p.url, /^https:/);
  });
  test(
    kind + ' rejects malformed payloads, nonqueries and quota errors',
    async () => {
      for (const q of [' ', 'a', '*?', 'x'.repeat(101), null, {}])
        await assert.rejects(
          discover({ ...input, query: q }, env),
          (e) => e.status === 422,
        );
      for (const status of [429, 401, 403, 200])
        await assert.rejects(
          discover(input, env, async () => new Response('{}', { status })),
          (e) =>
            e.reason ===
              { 429: 'quota', 401: 'invalid', 403: 'denied', 200: 'malformed' }[
                status
              ] && !e.message.includes('fixture'),
        );
    },
  );
}
test('unknown provider, missing credential, timeout and successful retry', async () => {
  await assert.rejects(
    discover({ kind: 'other', query }, env),
    (e) => e.status === 422,
  );
  await assert.rejects(
    discover({ kind: 'ads', query }, {}),
    (e) => e.reason === 'missing',
  );
  await assert.rejects(
    discover({ kind: 'ads', query }, env, async () => {
      throw new DOMException('', 'TimeoutError');
    }),
    (e) => e.reason === 'timeout',
  );
  let calls = 0;
  await discover({ kind: 'scholar', query }, env, async () =>
    ++calls === 1 ? new Response('', { status: 502 }) : records.scholar(),
  );
  assert.equal(calls, 2);
});
function cache() {
  const rows = new Map();
  return {
    rows,
    rpc: async () => ({ data: true }),
    from: () => ({
      select() {
        return this;
      },
      eq(_, key) {
        this.key = key;
        return this;
      },
      gt() {
        return this;
      },
      async maybeSingle() {
        return { data: rows.get(this.key) };
      },
      async upsert(row) {
        rows.set(row.key, row);
        return {};
      },
    }),
  };
}
test('coalesces concurrent requests, caches live data only and isolates fallbacks', async () => {
  const admin = cache(),
    input = { query, kind: 'scholar' };
  let n = 0;
  const find = () =>
    discoverWithFallback(
      input,
      env,
      null,
      async (url) => {
        n++;
        const paperId = 'a'.repeat(40);
        if (url.includes('/search/bulk?'))
          return Response.json({ data: [{ paperId }] });
        assert.match(url, /paper\/batch/);
        return Response.json([
          { ...(await records.scholar().json()).data[0], paperId },
        ]);
      },
      admin,
    );
  await Promise.all([find(), find()]);
  assert.equal(n, 2); // one ID lookup and one metadata batch for both callers
  assert.equal((await find()).cached, true);
  const gap=await searchLiterature({query},env,admin,async url=>{
    if(url.includes('semanticscholar'))n++;
    return new Response('',{status:503});
  });
  const shared=gap.sources.find(s=>s.id==='scholar');
  assert.equal(shared.cached,true);
  assert.equal(shared.papers[0].excerpt,'Evidence');
  assert.equal(n, 2);
  const ads = await discoverWithFallback(
    { kind: 'ads', query },
    {},
    null,
    records.arxiv,
    admin,
  );
  assert.equal(ads.source, 'arxiv');
  assert.equal(ads.requested_source, 'ads');
  assert.equal(ads.reason, 'missing');
  const recovered = await discoverWithFallback(
    { kind: 'ads', query },
    env,
    null,
    records.ads,
    admin,
  );
  assert.equal(recovered.source, 'ads');
  assert.equal(recovered.cached, undefined);
  const empty = cache();
  const results = await Promise.all(
    ['a', 'b'].map((doc_id) =>
      discoverWithFallback(
        { kind: 'arxiv', query },
        {},
        { rpc: async () => ({ data: [{ doc_id, title: 'Private' }] }) },
        async () => new Response('', { status: 429 }),
        empty,
      ),
    ),
  );
  assert.deepEqual(
    results.map((x) => x.papers[0].doc_id),
    ['a', 'b'],
  );
  assert.equal(empty.rows.size, 0);
});
test('zero matches stay distinct from malformed and oversized Atom', async () => {
  const input = { kind: 'arxiv', query };
  assert.deepEqual(
    (
      await discoverWithFallback(
        input,
        {},
        null,
        async () =>
          new Response(
            '<feed><opensearch:totalResults>0</opensearch:totalResults></feed>',
          ),
        cache(),
      )
    ).papers,
    [],
  );
  for (const s of ['<feed></feed>', xml.slice(0, -7), ' '.repeat(2000001)])
    await assert.rejects(
      discover(input, {}, async () => new Response(s)),
      (e) => e.reason === 'malformed',
    );
});
