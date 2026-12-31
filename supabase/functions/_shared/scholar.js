import { HttpError, fetchJSON } from './http.js';
const root = 'https://api.semanticscholar.org/graph/v1/paper';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const busy = () =>
  new HttpError(429, 'Semantic Scholar is busy. Try again later.');
const down = () => new HttpError(503, 'Semantic Scholar queue unavailable.');
const invalid = () => new HttpError(503, 'Invalid Semantic Scholar response.');
const tail = new WeakMap();
export function retryDelay(header, now = Date.now()) {
  const value = header?.trim();
  const ms = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(2000, ms) : 10000;
}
// FIFO within a worker. All workers and functions compete for the same atomic
// database lease. Expiry, never early release, controls the next start.
export function scholarFetch(admin, fetcher = fetch) {
  if (!admin) return fetcher;
  return (url, options = {}) => {
    const expires = Date.now() + 40000;
    const run = async () => {
      if (new URL(url).origin !== 'https://api.semanticscholar.org')
        throw down();
      let retries = 0;
      for (;;) {
        if (Date.now() > expires || options.signal?.aborted) throw busy();
        const pause = await admin
          .from('provider_slots')
          .select('leased_until')
          .eq('key', 'scholar-pause')
          .gt('leased_until', new Date().toISOString())
          .maybeSingle();
        if (pause.error) throw down();
        if (pause.data) {
          const resume = Date.parse(pause.data.leased_until);
          if (!Number.isFinite(resume) || resume > expires) throw busy();
          await wait(Math.max(500, resume - Date.now() + 150));
          continue;
        }
        const slot = await admin.rpc('lease_provider', {
          p_key: 'scholar-v1',
          p_seconds: 2,
        });
        if (slot.error) throw down();
        if (slot.data !== true) {
          await wait(900 + Math.random() * 300);
          continue;
        }
        if (options.signal?.aborted) throw busy();
        const response = await fetcher(url, {
          ...options,
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        });
        if (response.status !== 429) return response;
        const delay =
          retryDelay(response.headers.get('retry-after')) * 2 ** retries;
        const until = new Date(Date.now() + delay);
        const written = await admin
          .from('provider_slots')
          .upsert({ key: 'scholar-pause', leased_until: until.toISOString() });
        if (written.error) throw down();
        if (retries >= 1 || until.getTime() >= expires) return response;
        retries++;
        await response.body?.cancel().catch(() => {});
        await wait(delay + 150 + Math.random() * 300);
      }
    };
    const task = (tail.get(admin) || Promise.resolve()).then(run);
    tail.set(
      admin,
      task.then(
        () => {},
        () => {},
      ),
    );
    return task;
  };
}
const fields = 'paperId,title,abstract,url,year,authors,externalIds';
// Keep broad queries bounded. Only paper IDs are requested on the first page.
// A single metadata batch preserves the citation ordering and avoids N+1 calls.
export async function scholarPapers(query, env, fetcher, admin, limit) {
  const key = env.SEMANTIC_SCHOLAR_API_KEY?.trim();
  const headers = key ? { 'x-api-key': key } : {};
  const queued = scholarFetch(admin, fetcher);
  const read = (url, opts) => scholarJSON(queued, url, opts);
  const params = new URLSearchParams({
    query,
    fields: 'paperId',
    sort: 'citationCount:desc',
  });
  const data = await read(root + '/search/bulk?' + params, { headers });
  if (data.total === 0 && !data.data?.length) return [];
  if (!Array.isArray(data.data) || (!data.data.length && data.total !== 0))
    throw invalid();
  const ids = [...new Set(data.data.map((p) => p?.paperId))].slice(0, limit);
  if (ids.some((id) => !/^[a-f0-9]{40}$/i.test(id))) throw invalid();
  const papers = await read(root + '/batch?fields=' + fields, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!Array.isArray(papers)) throw invalid();
  const index = new Map(papers.filter(Boolean).map((p) => [p.paperId, p]));
  const rows = ids.map((id) => index.get(id)).filter(Boolean);
  if (
    !rows.length ||
    rows.some(
      (p) =>
        typeof p.title !== 'string' ||
        !p.title.trim() ||
        !Array.isArray(p.authors) ||
        p.authors.some((a) => typeof a?.name !== 'string') ||
        (p.abstract != null && typeof p.abstract !== 'string'),
    )
  )
    throw invalid();
  return rows;
}

export async function scholarJSON(queued, url, opts) {
  let cause;
  try {
    return await fetchJSON(
      url,
      opts,
      async (u, o) => {
        try {
          const r = await queued(u, o);
          if (!r.ok) {
            await r.body?.cancel().catch(() => {});
            throw Object.assign(
              new HttpError(r.status, 'Scholar request failed.'),
              {
                stage: u.includes('/batch?')
                  ? 'metadata batch'
                  : 'paper search',
              },
            );
          }
          return r;
        } catch (e) {
          cause = e;
          throw e;
        }
      },
      45000,
    );
  } catch (e) {
    throw cause || e;
  }
}
