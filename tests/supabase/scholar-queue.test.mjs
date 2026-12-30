import test from 'node:test';
import assert from 'node:assert/strict';
import {
  retryDelay,
  scholarFetch,
  scholarPapers,
} from '../../supabase/functions/_shared/scholar.js';
const base = 'https://api.semanticscholar.org/graph/v1/paper/';
const env = { SEMANTIC_SCHOLAR_API_KEY: ' example ' };
function client(db = {}) {
  return {
    rpc: async (name, args) => {
      assert.equal(name, 'lease_provider');
      assert.deepEqual(args, { p_key: 'scholar-v1', p_seconds: 2 });
      return { data: true };
    },
    from(table) {
      assert.equal(table, 'provider_slots');
      return {
        select() {
          return this;
        },
        eq(_, key) {
          assert.equal(key, 'scholar-pause');
          return this;
        },
        gt() {
          return this;
        },
        maybeSingle: async () => ({
          data:
            db.pause && Date.parse(db.pause.leased_until) > Date.now()
              ? db.pause
              : null,
        }),
        upsert: async (row) => {
          db.pause = row;
          return {};
        },
      };
    },
  };
}
test('FIFO is shared by distinct callers and drains in order after a failed request', async () => {
  const admin = client(),
    calls = [];
  const a = scholarFetch(admin, async () => {
    calls.push('start');
    await new Promise((r) => setTimeout(r, 20));
    calls.push('end');
    throw Error('network');
  });
  const b = scholarFetch(admin, async () => {
    calls.push('next');
    return Response.json({});
  });
  await Promise.all([assert.rejects(a(base)), b(base)]);
  assert.deepEqual(calls, ['start', 'end', 'next']);
});
test('429 imposes Retry-After across workers and does not leak the key', async () => {
  const db = {};
  let n = 0;
  const request = async () => {
    n++;
    return new Response('', { status: 429, headers: { 'Retry-After': '65' } });
  };
  const start = Date.now();
  await assert.rejects(scholarPapers('Gaia', env, request, client(db), 20), {
    status: 429,
  });
  await assert.rejects(
    scholarPapers('black hole', env, request, client(db), 20),
    { status: 429 },
  );
  assert.equal(n, 1);
  assert.ok(Date.parse(db.pause.leased_until) >= start + 65000);
  assert.equal(retryDelay('Thu, 01 Jan 1970 00:01:00 GMT', 1000), 59000);
  assert.equal(retryDelay(null), 30000);
  assert.equal(retryDelay('0'), 2000);
});
test('rejects unsafe hosts, aborted jobs and DB failures before contacting provider', async () => {
  const admin = client();
  let calls = 0;
  const f = scholarFetch(admin, async () => {
    calls++;
  });
  await assert.rejects(f('https://example.org'));
  await assert.rejects(f(base, { signal: AbortSignal.abort() }));
  admin.rpc = async () => ({ error: {} });
  await assert.rejects(f(base));
  assert.equal(calls, 0);
});
test('bulk results keep order and fetch only the requested record count', async () => {
  const ids = ['a', 'b', 'c'].map((c) => c.repeat(40));
  const rows = await scholarPapers(
    'Gaia & streams',
    env,
    async (url, o) => {
      assert.equal(o.headers['x-api-key'], 'example');
      if (o.method === 'POST') {
        assert.deepEqual(JSON.parse(o.body).ids, ids.slice(0, 2));
        return Response.json(
          ids
            .slice(0, 2)
            .reverse()
            .map((paperId) => ({ paperId, authors: [], title: 'Record' })),
        );
      }
      assert.equal(new URL(url).searchParams.get('query'), 'Gaia & streams');
      return Response.json({ data: ids.map((paperId) => ({ paperId })) });
    },
    client(),
    2,
  );
  assert.deepEqual(
    rows.map((p) => p.paperId),
    ids.slice(0, 2),
  );
  await assert.rejects(
    scholarPapers(
      'test',
      env,
      async () => Response.json({ data: [{}] }),
      client(),
      2,
    ),
  );
  assert.deepEqual(
    await scholarPapers(
      'test',
      env,
      async () => Response.json({ total: 0 }),
      client(),
      2,
    ),
    [],
  );
});
test('a short throttle gets exactly one delayed retry through a fresh lease', async () => {
  let attempts = 0;
  const db = client();
  const start = Date.now();
  const run = scholarFetch(db, async () => {
    attempts++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '2' } });
  });
  const response = await run(base);
  assert.equal(response.status, 429);
  assert.equal(attempts, 2);
  assert.ok(Date.now() - start >= 2000);
});
