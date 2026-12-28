import { fetchJSON, HttpError, safeURL } from '../_shared/http.js';
const fields = 'paperId,title,abstract,url,year,authors,externalIds';
const normalize = (p) => ({
  paperId: p.paperId,
  title: p.title || 'Untitled paper',
  source_file: p.title,
  authors: (p.authors || []).map((a) => a.name),
  year: p.year,
  url: safeURL(p.url),
  arxiv_id: p.externalIds?.ArXiv || null,
  doi: p.externalIds?.DOI || null,
  origin: 'semantic_scholar_abstract',
  snippet: (p.abstract || '').slice(0, 12000),
});
export async function discover(input, env, fetcher = fetch) {
  const headers = env.SEMANTIC_SCHOLAR_API_KEY
    ? { 'x-api-key': env.SEMANTIC_SCHOLAR_API_KEY }
    : {};
  if (input?.kind === 'graph') {
    const id = input.paper_id;
    if (
      typeof id !== 'string' ||
      !/^(?:[a-f0-9]{40}|ARXIV:[a-z0-9.\/-]+|DOI:10\.[^\s]{1,180})$/i.test(id)
    )
      throw new HttpError(
        422,
        'Choose a paper with an arXiv, DOI or Semantic Scholar identifier.',
      );
    const base =
      'https://api.semanticscholar.org/graph/v1/paper/' +
      encodeURIComponent(id);
    const urls = [
      base + '/references?limit=20&fields=' + fields,
      base + '/citations?limit=20&fields=' + fields,
      'https://api.semanticscholar.org/recommendations/v1/papers/forpaper/' +
        encodeURIComponent(id) +
        '?limit=20&fields=' +
        fields,
    ];
    const result = await Promise.allSettled(
      urls.map((url) => fetchJSON(url, { headers }, fetcher)),
    );
    const groups = {},
      warnings = [];
    result.forEach((r, i) => {
      const label = ['References', 'Cited by', 'Related papers'][i];
      if (r.status === 'rejected') {
        groups[label] = [];
        warnings.push(label + ' could not be loaded.');
        return;
      }
      const rows = i === 2 ? r.value.recommendedPapers : r.value.data;
      groups[label] = (rows || []).map((p) =>
        normalize(p.citedPaper || p.citingPaper || p),
      );
    });
    return { groups, warnings };
  }
  return search(input, env, fetcher);
}
import { parseArxiv } from '../daily-digest/ingest.js';
import { cachedProvider } from '../_shared/provider-cache.js';
const labels = {
  arxiv: 'arXiv',
  scholar: 'Semantic Scholar',
  ads: 'NASA ADS',
  openalex: 'OpenAlex',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pending = new Map();
function validate(input) {
  if (!Object.hasOwn(labels, input?.kind) || typeof input.kind !== 'string')
    throw new HttpError(422, 'Choose a supported discovery source.');
  const q = input.query;
  if (
    typeof q !== 'string' ||
    q.trim().length < 2 ||
    q.length > 100 ||
    !/[\p{L}\p{N}]/u.test(q) ||
    /[\x00-\x1f]/.test(q)
  )
    throw new HttpError(422, 'Enter a search query of 2–100 characters.');
  return q.trim().replace(/\s+/g, ' ');
}
function failure(kind, reason, status = 503, anonymous = false) {
  const descriptions = {
    missing: 'API credential missing',
    invalid: 'API credential rejected',
    quota: 'provider rate or quota limit reached',
    busy: 'search slot busy',
    timeout: 'request timed out',
    malformed: 'invalid archive response',
    outage: 'provider request failed',
    denied: 'access denied',
  };
  return Object.assign(
    new HttpError(
      status,
      labels[kind] +
        ' is unavailable. ' +
        descriptions[reason] +
        (anonymous ? ' (public access without an API key)' : '') +
        '.',
    ),
    { reason },
  );
}
function config(kind, q, env) {
  const headers = { Accept: 'application/json' };
  if (kind === 'arxiv') {
    headers.Accept = 'application/atom+xml';
    headers['User-Agent'] = 'SpaceMind/1.0 (Research Library)';
    const terms = q.match(/[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu);
    const search_query = terms.map((t) => 'all:"' + t + '"').join(' AND ');
    return [
      'https://export.arxiv.org/api/query?' +
        new URLSearchParams({
          search_query,
          start: '0',
          max_results: '20',
          sortBy: 'relevance',
        }),
      headers,
    ];
  }
  if (kind === 'ads') {
    if (!env.ADS_API_TOKEN?.trim()) throw failure(kind, 'missing');
    headers.Authorization = 'Bearer ' + env.ADS_API_TOKEN.trim();
    return [
      'https://api.adsabs.harvard.edu/v1/search/query?' +
        new URLSearchParams({
          q,
          rows: '20',
          fl: 'bibcode,title,author,year,abstract,doi,identifier',
        }),
      headers,
    ];
  }
  if (kind === 'scholar') {
    if (env.SEMANTIC_SCHOLAR_API_KEY?.trim())
      headers['x-api-key'] = env.SEMANTIC_SCHOLAR_API_KEY.trim();
    return [
      'https://api.semanticscholar.org/graph/v1/paper/search?' +
        new URLSearchParams({ query: q, limit: '20', fields }),
      headers,
    ];
  }
  const args = new URLSearchParams({
    search: q,
    per_page: '20',
    select:
      'id,title,publication_year,authorships,doi,abstract_inverted_index,primary_location',
  });
  if (env.OPENALEX_API_KEY?.trim())
    args.set('api_key', env.OPENALEX_API_KEY.trim());
  return ['https://api.openalex.org/works?' + args, headers];
}
function abstract(index) {
  const words = [];
  for (const [word, positions] of Object.entries(index || {}))
    for (const i of positions)
      if (Number.isInteger(i) && i >= 0 && i < 6000) words[i] = word;
  return words.join(' ').trim().slice(0, 12000);
}
function unpack(kind, text) {
  if (kind === 'arxiv') {
    const papers = parseArxiv(text, { includeDoi: true });
    if (
      !/<\/feed>\s*$/.test(text) ||
      papers.length !== (text.match(/<entry\b/g) || []).length ||
      (!papers.length &&
        !/<(?:opensearch:)?totalResults\b[^>]*>\s*0\s*</i.test(text))
    )
      throw Error();
    return papers.map(({ content, ...p }) => ({
      ...p,
      source_file: p.title,
      snippet: content,
      year: p.year || null,
    }));
  }
  const d = JSON.parse(text);
  if (d.error || d.errors?.length) throw Error();
  const rows =
    kind === 'ads' ? d.response?.docs : kind === 'scholar' ? d.data : d.results;
  if (
    !Array.isArray(rows) ||
    (!rows.length && (d.total || d.response?.numFound || d.meta?.count) > 0)
  )
    throw Error();
  return rows.slice(0, 20).map((p) => {
    if (kind === 'scholar') {
      if (!p.title?.trim()) throw Error();
      const r = normalize(p);
      r.url ||= r.doi
        ? safeURL('https://doi.org/' + r.doi)
        : r.paperId
          ? 'https://www.semanticscholar.org/paper/' +
            encodeURIComponent(r.paperId)
          : null;
      return r;
    }
    const ads = kind === 'ads',
      title = ads ? p.title?.[0] : p.title;
    if (
      !title?.trim() ||
      (ads
        ? !Array.isArray(p.title) || !p.bibcode
        : !/^https:\/\/openalex\.org\/W\d+$/i.test(p.id))
    )
      throw Error();
    const doi =
      (ads ? p.doi?.[0] : p.doi)?.replace(/^https?:\/\/doi\.org\//i, '') ||
      null;
    return {
      title,
      source_file: title,
      authors: ads
        ? p.author || []
        : (p.authorships || [])
            .map((a) => a.author?.display_name)
            .filter(Boolean),
      year: Number(ads ? p.year : p.publication_year) || null,
      doi,
      arxiv_id: ads
        ? p.identifier?.find((i) => /^arxiv:/i.test(i))?.slice(6) || null
        : null,
      archive_url: ads ? null : p.id,
      origin: ads ? 'ads_abstract' : 'openalex_abstract',
      url: ads
        ? 'https://ui.adsabs.harvard.edu/abs/' +
          encodeURIComponent(p.bibcode) +
          '/abstract'
        : doi
          ? safeURL('https://doi.org/' + doi)
          : safeURL(p.primary_location?.landing_page_url) || p.id,
      snippet: ads
        ? (p.abstract || '').slice(0, 12000)
        : abstract(p.abstract_inverted_index),
    };
  });
}
async function read(response, kind) {
  const reader = response.body?.getReader(),
    decoder = new TextDecoder();
  let n = 0,
    text = '';
  if (!reader) throw failure(kind, 'malformed');
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > 2000000) throw failure(kind, 'malformed');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    return unpack(kind, text + decoder.decode());
  } catch {
    throw failure(kind, 'malformed');
  }
}
async function search(input, env, fetcher, admin) {
  const q = validate(input),
    kind = input.kind;
  const [url, headers] = config(kind, q, env);
  const anon =
    (kind === 'scholar' && !headers['x-api-key']) ||
    (kind === 'openalex' && !env.OPENALEX_API_KEY);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (admin && kind === 'arxiv') {
      const lease = await admin.rpc('lease_provider', {
        p_key: 'gap-arxiv',
        p_seconds: 4,
      });
      if (lease.error || !lease.data) throw failure(kind, 'busy', 429);
    }
    try {
      const res = await fetcher(url, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const papers = await read(res, kind);
        if (
          papers.some(
            (p) =>
              !Array.isArray(p.authors) ||
              p.authors.some((a) => typeof a !== 'string') ||
              typeof p.snippet !== 'string',
          )
        )
          throw failure(kind, 'malformed');
        return { papers };
      }
      await res.body?.cancel().catch(() => {});
      if (res.status === 429) throw failure(kind, 'quota', 429, anon);
      if ([401, 403].includes(res.status))
        throw failure(
          kind,
          anon ? 'missing' : res.status === 401 ? 'invalid' : 'denied',
        );
      if (res.status < 500 || res.headers.has('Retry-After') || attempt)
        throw failure(kind, 'outage');
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (attempt)
        throw failure(
          kind,
          ['AbortError', 'TimeoutError'].includes(e.name)
            ? 'timeout'
            : 'outage',
        );
    }
    await sleep(kind === 'arxiv' ? 4100 : 1100);
  }
}
// Share only public, validated archive results. Library lookups use the caller's JWT.
async function live(input, env, fetcher, admin) {
  const query = validate(input),
    kind = input.kind;
  const key = 'discover:v6:' + JSON.stringify([kind, query]);
  if (!admin) return search(input, env, fetcher);
  if (!pending.has(key))
    pending.set(
      key,
      cachedProvider(
        admin,
        key,
        async () => ({
          ...(await search(input, env, fetcher, admin)),
          source: kind,
          requested_source: kind,
          retrieved_at: new Date().toISOString(),
        }),
        { ttl: 900 },
      ).finally(() => pending.delete(key)),
    );
  return pending.get(key);
}
export async function discoverWithFallback(
  input,
  env,
  client,
  fetcher = fetch,
  admin = null,
) {
  if (input?.kind === 'graph')
    return cachedProvider(admin, 'discovery:v3:' + JSON.stringify(input), () =>
      discover(input, env, fetcher),
    );
  try {
    return await live(input, env, fetcher, admin);
  } catch (error) {
    if (!error.reason) throw error;
    const warnings = [error.message];
    if (admin && input.kind !== 'arxiv') {
      try {
        const alternate = await live(
          { ...input, kind: 'arxiv' },
          env,
          fetcher,
          admin,
        );
        if (alternate.papers.length)
          return {
            ...alternate,
            requested_source: input.kind,
            reason: error.reason,
            warnings: [...warnings, 'Showing arXiv matches instead.'],
          };
        warnings.push('No arXiv matches.');
      } catch (e) {
        warnings.push(e.reason ? e.message : 'arXiv fallback unavailable.');
      }
    }
    const query = input.query
      .replace(/\bblackholes\b/gi, 'black holes')
      .replace(/\bblackhole\b/gi, 'black hole');
    const result = await client.rpc('match_papers_hybrid', {
      query_embedding: null,
      query_text: query,
      match_count: 30,
    });
    if (result.error || !Array.isArray(result.data)) throw error;
    const seen = new Set(),
      papers = [];
    for (const p of result.data) {
      if (seen.has(p.doc_id)) continue;
      seen.add(p.doc_id);
      papers.push({
        title: p.title,
        source_file: p.title,
        authors: p.authors || [],
        year: p.year,
        url:
          safeURL(p.url) ||
          (p.arxiv_id ? safeURL('https://arxiv.org/abs/' + p.arxiv_id) : null),
        doi: p.doi,
        arxiv_id: p.arxiv_id,
        doc_id: p.doc_id,
        origin: p.origin,
        snippet: p.content || '',
      });
    }
    warnings[0] += ' Imported library only, not live results.';
    if (query !== input.query) warnings.push('Library query: ' + query);
    return {
      papers: papers.slice(0, 20),
      source: 'imported_corpus',
      requested_source: input.kind,
      reason: error.reason,
      warnings,
    };
  }
}
