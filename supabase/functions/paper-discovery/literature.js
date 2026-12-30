import { live } from './providers.js';
import { scholarPapers, scholarFetch } from '../_shared/scholar.js';
// Public bibliographic metadata only. Never send upload text or user identifiers.
import { HttpError, fetchJSON } from '../_shared/http.js';
import { cachedProvider } from '../_shared/provider-cache.js';
import { parseArxiv } from '../daily-digest/ingest.js';

const MAX = 6;
const tidy = (v, n = 480) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '';
const compact = (rows, convert) => {
  if (!Array.isArray(rows)) throw Error('Invalid results');
  const records = rows
    .slice(0, MAX)
    .filter(Boolean)
    .map(convert)
    .filter((r) => tidy(r.title) && r.url)
    .map((r) => ({
      title: tidy(r.title),
      url: r.url,
      doi: tidy(r.doi, 240)
        .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
        .toLowerCase(),
      arxiv: tidy(r.arxiv, 90).replace(/v\d+$/i, '').toLowerCase(),
      year: Number.isInteger(r.year) && r.year > 0 ? r.year : null,
      authors: Array.isArray(r.authors)
        ? r.authors
            .slice(0, 3)
            .map((a) => tidy(a, 90))
            .filter(Boolean)
        : [],
      excerpt: tidy(r.excerpt, 360),
    }));
  if (rows.length && !records.length) throw Error('Unusable records');
  return records;
};
const endpoints = {
  async arxiv(query, env, fetcher, admin) {
    // Coordinate outbound requests across instances without delaying other sources.
    if (admin) {
      const lease = await admin.rpc('lease_provider', {
        p_key: 'gap-arxiv',
        p_seconds: 4,
      });
      if (!lease.data || lease.error) throw new HttpError(429, 'Archive busy');
    }
    const terms = query
      .match(/[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu)
      .slice(0, 12);
    const search_query = terms.map((t) => 'all:"' + t + '"').join(' AND ');
    const url =
      'https://export.arxiv.org/api/query?' +
      new URLSearchParams({
        search_query,
        max_results: String(MAX),
        sortBy: 'relevance',
      });
    const res = await fetcher(url, {
      headers: {
        Accept: 'application/atom+xml',
        'User-Agent': 'SpaceMind/1.0 (literature search)',
      },
      signal: AbortSignal.timeout(12500),
    });
    if (!res.ok || !res.body)
      throw new HttpError(res.status, 'Archive unavailable');
    const reader = res.body.getReader(),
      decoder = new TextDecoder();
    let xml = '',
      size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 1500000) throw Error('Feed too large');
        xml += decoder.decode(value, { stream: true });
      }
      xml += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
    const papers = parseArxiv(xml);
    if (
      !/<\/feed>/.test(xml) ||
      (!papers.length &&
        !/<(?:opensearch:)?totalResults\b[^>]*>\s*0\s*</i.test(xml))
    )
      throw Error('Unusable feed');
    return compact(papers, (p) => ({
      ...p,
      arxiv: p.arxiv_id,
      excerpt: p.content,
    }));
  },
  async openalex(query, env, fetcher) {
    const args = new URLSearchParams({
      search: query,
      per_page: String(MAX),
      select: 'id,title,publication_year,authorships,doi',
    });
    if (env.OPENALEX_API_KEY) args.set('api_key', env.OPENALEX_API_KEY);
    const data = await fetchJSON(
      'https://api.openalex.org/works?' + args,
      {},
      fetcher,
      12500,
    );
    return compact(data.results, (p) => ({
      title: p.title,
      year: p.publication_year,
      doi: p.doi,
      authors: p.authorships?.map((a) => a?.author?.display_name),
      url: /^https:\/\/openalex\.org\/W\d+$/i.test(p.id) ? p.id : null,
    }));
  },
  async scholar(query, env, fetcher, admin) {
    const headers = env.SEMANTIC_SCHOLAR_API_KEY
      ? { 'x-api-key': env.SEMANTIC_SCHOLAR_API_KEY }
      : {};
    const args = new URLSearchParams({
      query,
      limit: String(MAX),
      fields: 'title,year,authors,externalIds,abstract',
    });
    const data =
      admin && env.SEMANTIC_SCHOLAR_API_KEY?.trim()
        ? { data: await scholarPapers(query, env, fetcher, admin, MAX) }
        : await fetchJSON(
            'https://api.semanticscholar.org/graph/v1/paper/search?' + args,
            { headers },
            scholarFetch(admin, fetcher),
            12500,
          );
    return compact(data.data ?? (data.total === 0 ? [] : null), (p) => ({
      title: p.title,
      year: p.year,
      doi: p.externalIds?.DOI,
      arxiv: p.externalIds?.ArXiv,
      authors: p.authors?.map((a) => a?.name),
      excerpt: p.abstract,
      url: /^[a-f0-9]{40}$/i.test(p.paperId)
        ? 'https://www.semanticscholar.org/paper/' + p.paperId
        : null,
    }));
  },
};

export async function searchLiterature(
  input,
  env,
  admin = null,
  fetcher = fetch,
) {
  const query =
    typeof input.query === 'string'
      ? input.query.trim().replace(/\s+/g, ' ')
      : '';
  if (query.length < 2 || query.length > 160 || !/[\p{L}\p{N}]/u.test(query))
    throw new HttpError(422, 'Enter 2 to 160 characters of search terms.');
  // Cache successes independently. Failed sources can be retried immediately.
  const sources = await Promise.all(
    Object.entries(endpoints).map(async ([id, search]) => {
      try {
        // Share Discover's public hits and in-flight work. Never include a fallback.
        if (
          id === 'scholar' &&
          admin &&
          env.SEMANTIC_SCHOLAR_API_KEY?.trim() &&
          query.length <= 100
        ) {
          const result = await live(
            { kind: 'scholar', query },
            env,
            fetcher,
            admin,
          );
          return {
            id,
            status: 'ok',
            retrieved: result.retrieved_at,
            cached: !!result.cached,
            papers: compact(result.papers, (p) => ({
              ...p,
              arxiv: p.arxiv_id,
              excerpt: p.snippet,
            })),
          };
        }
        const data = await cachedProvider(
          admin,
          'literature:v1:' + id + ':' + query,
          async () => ({
            papers: await search(query, env, fetcher, admin),
            retrieved: new Date().toISOString(),
          }),
          { ttl: 900 },
        );
        return { id, status: 'ok', ...data };
      } catch (e) {
        return {
          id,
          status: e.status === 429 ? 'busy' : 'unavailable',
          papers: [],
        };
      }
    }),
  );
  return { query, sources };
}
