import {archiveText} from '../_shared/archive-text.js';
import {
  scholarPapers,
  scholarFetch,
  scholarJSON,
} from '../_shared/scholar.js';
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
  if (input?.kind === 'graph' && input.provider && input.provider !== 'scholar')
    return relationships(input, env, fetcher);
  const headers = env.SEMANTIC_SCHOLAR_API_KEY
    ? { 'x-api-key': env.SEMANTIC_SCHOLAR_API_KEY.trim() }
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
    // Each relationship starts its timeout only after the preceding one settles.
    const result = [];
    for (const url of urls) {
      try {
        result.push({
          status: 'fulfilled',
          value: await scholarJSON(fetcher, url, { headers }),
        });
      } catch (reason) {
        result.push({ status: 'rejected', reason });
      }
    }
    const groups = {},
      warnings = [];
    result.forEach((r, i) => {
      const label = ['References', 'Cited by', 'Related papers'][i];
      if (r.status === 'rejected') {
        warnings.push(
          label +
            (r.reason?.status === 429
              ? ' rate limited. Try later.'
              : [401, 403].includes(r.reason?.status)
                ? ' access denied.'
                : r.reason?.name === 'TimeoutError'
                  ? ' timed out.'
                  : ' could not be loaded.'),
        );
        return;
      }
      const rows = i === 2 ? r.value.recommendedPapers : r.value.data;
      if (!Array.isArray(rows)) {
        warnings.push(label + ' returned invalid data.');
        return;
      }
      const papers = rows
        .map((p) => p?.citedPaper || p?.citingPaper || p)
        .filter((p) => p?.title && Array.isArray(p.authors));
      if (rows.length && !papers.length) {
        warnings.push(label + ' has no usable metadata.');
        return;
      }
      groups[label] = papers.slice(0, 20).map(normalize);
    });
    return {
      groups,
      warnings,
      source: 'scholar',
      fallback: warnings.length > 0,
    };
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
          rows: q.startsWith('doi:') && q.includes(' OR doi:') ? '40' : '20',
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
function unpack(kind, text, limit = 20) {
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
  return rows.slice(0, limit).map((p) => {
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
      title = ads ? archiveText(p.title?.[0]) : p.title;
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
      ...(ads ? { bibcode: p.bibcode } : {}),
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
        ? archiveText(p.abstract).slice(0,12000)
        : abstract(p.abstract_inverted_index),
    };
  });
}
async function read(response, kind, limit) {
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
    return unpack(kind, text + decoder.decode(), limit);
  } catch {
    throw failure(kind, 'malformed');
  }
}
async function search(input, env, fetcher, admin, trustedQuery) {
  const q = trustedQuery ?? validate(input),
    kind = input.kind;
  if (kind === 'scholar' && admin && env.SEMANTIC_SCHOLAR_API_KEY?.trim()) {
    try {
      const records = await scholarPapers(q, env, fetcher, admin, 20);
      return {
        papers: unpack('scholar', JSON.stringify({ data: records })),
        ordering: 'relevance',
      };
    } catch (e) {
      const reason =
        { 429: 'quota', 401: 'invalid', 403: 'denied' }[e.status] ||
        (['TimeoutError', 'AbortError'].includes(e.name)
          ? 'timeout'
          : 'outage');
      const err = failure('scholar', reason, e.status === 429 ? 429 : 503);
      if (e.stage)
        err.message = err.message.replace(
          'Semantic Scholar is',
          'Semantic Scholar ' + e.stage + ' is',
        );
      throw err;
    }
  }
  if (kind === 'scholar') fetcher = scholarFetch(admin, fetcher);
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
        signal: AbortSignal.timeout(
          trustedQuery?.startsWith('similar(') ? 26000 : 10000,
        ),
      });
      if (res.ok) {
        const papers = await read(
          res,
          kind,
          trustedQuery?.includes(' OR doi:') ? 40 : 20,
        );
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
      if (attempt || trustedQuery?.startsWith('similar('))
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
export async function live(input, env, fetcher, admin) {
  const query = validate(input),
    kind = input.kind;
  const key = (kind==='scholar'?'discover:v9:':kind==='ads'?'discover:v8:':'discover:v7:') + JSON.stringify([kind, query]);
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
const validDOI = /^10\.\d{4,9}\/[a-z0-9._;()/:+~-]{1,175}$/i;
function seedIdentifier(id, provider) {
  if (typeof id === 'string' && id.length <= 190) {
    const doi = id.slice(4).toLowerCase();
    if (
      id.startsWith('DOI:') &&
      validDOI.test(doi) &&
      !doi.split('/').some((x) => !x || x === '.' || x === '..')
    )
      return { doi, query: 'doi:"' + doi + '"' };
    if (provider === 'ads') {
      if (/^BIBCODE:\d{4}[a-z0-9.&+_-]{15}$/i.test(id))
        return { query: 'bibcode:"' + id.slice(8) + '"' };
      if (/^ARXIV:(?:\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})(?:v\d+)?$/i.test(id))
        return {
          query: 'identifier:"arXiv:' + id.slice(6).replace(/v\d+$/i, '') + '"',
        };
    }
  }
  throw new HttpError(
    422,
    provider === 'ads'
      ? 'Select a valid ADS record, DOI or arXiv ID.'
      : 'OpenCitations needs a DOI.',
  );
}
function parseEdges(edges, doi, relation) {
  if (!Array.isArray(edges)) throw Error();
  const ids = new Set();
  const getDOI = (value) =>
    value
      .split(/\s+/)
      .find((s) => /^doi:/i.test(s))
      ?.slice(4)
      .toLowerCase();
  for (const edge of edges) {
    const incoming = relation === 'citations';
    if (getDOI(incoming ? edge.cited : edge.citing) !== doi) throw Error();
    const other = getDOI(incoming ? edge.citing : edge.cited);
    if (other && validDOI.test(other) && other !== doi) ids.add(other);
    if (ids.size === 20) break;
  }
  return [...ids].map((id) => ({
    title: 'DOI ' + id,
    doi: id,
    url: 'https://doi.org/' + id,
    authors: [],
    snippet: '',
    origin: 'opencitations',
    identifier_only: true,
  }));
}
async function openEdges(doi, relation, fetcher) {
  const url =
    'https://api.opencitations.net/index/v2/' +
    relation +
    '/doi:' +
    encodeURIComponent(doi).replaceAll('%2F', '/');
  try {
    const data = await fetchJSON(
      url,
      { headers: { Accept: 'application/json' }, redirect: 'error' },
      fetcher,
      18000,
    );
    return parseEdges(data, doi, relation);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(
      503,
      'OpenCitations returned an invalid relationship list.',
    );
  }
}
async function relationships(input, env, fetcher, admin) {
  const provider = input.provider;
  if (!['ads', 'opencitations'].includes(provider))
    throw new HttpError(422, 'Unknown citation provider.');
  const { doi, query } = seedIdentifier(input.paper_id, provider);
  const key = 'relations:v2:' + provider + ':' + query;
  if (admin && pending.has(key)) return pending.get(key);
  const load = async () => {
    const ads = provider === 'ads';
    const ops = [
      ['References', 'references'],
      ['Cited by', 'citations'],
    ];
    if (ads) ops.push(['Related papers', 'similar']);
    const lookup = async (q) =>
      (await search({ kind: 'ads' }, env, fetcher, null, q)).papers;
    let relatedMethod = 'ADS abstract similarity';
    const results = await Promise.allSettled(
      ops.map(async ([, op]) => {
        if (!ads) return openEdges(doi, op, fetcher);
        let papers;
        try {
          papers = await lookup(op + '(' + query + ')');
        } catch (e) {
          if (op !== 'similar' || !['timeout', 'outage'].includes(e.reason))
            throw e;
          const [seed] = await lookup(query);
          if (!seed) throw e;
          const terms = [
            ...new Set(seed.title.toLowerCase().match(/[a-z0-9]{3,}/g) || []),
          ]
            .filter(
              (t) =>
                ![
                  'the',
                  'with',
                  'from',
                  'and',
                  'for',
                  'into',
                  'using',
                  'based',
                  'results',
                  'are',
                  'their',
                  'this',
                  'its',
                  'how',
                  'new',
                  'first',
                  'era',
                  'study',
                ].includes(t),
            )
            .slice(0, 8);
          if (terms.length < 2) throw e;
          papers = (
            await lookup(
              '(' + terms.map((t) => 'title:"' + t + '"').join(' OR ') + ')',
            )
          ).filter(
            (p) =>
              p.bibcode !== seed.bibcode &&
              terms.filter((t) =>
                p.title
                  .toLowerCase()
                  .split(/[^a-z0-9]+/)
                  .includes(t),
              ).length >= 2,
          );
          relatedMethod =
            'ADS similarity unavailable. Related papers use shared title terms from NASA ADS.';
        }
        return papers.filter(
          (p) =>
            !(doi && p.doi?.toLowerCase() === doi) &&
            'BIBCODE:' + p.bibcode !== input.paper_id &&
            (!p.arxiv_id || 'ARXIV:' + p.arxiv_id !== input.paper_id),
        );
      }),
    );
    const groups = {},
      warnings = [];
    for (const [i, [label]] of ops.entries()) {
      const r = results[i];
      if (r.status === 'fulfilled') groups[label] = r.value;
      else
        warnings.push(
          label +
            ' — ' +
            (r.reason instanceof HttpError
              ? r.reason.message
              : 'Lookup unavailable.'),
        );
    }
    if (!Object.keys(groups).length)
      throw new HttpError(results[0].reason.status || 503, warnings.join(' '));
    // Fetch bibliographic metadata in one bounded ADS request. Never infer an edge from a title match.
    if (!ads && env.ADS_API_TOKEN?.trim()) {
      const ids = [
        ...new Set(
          Object.values(groups)
            .flat()
            .map((p) => p.doi),
        ),
      ];
      if (ids.length && ids.join('').length < 4000) {
        try {
          const papers = await lookup(
            ids.map((id) => 'doi:"' + id + '"').join(' OR '),
          );
          const byDOI = new Map(papers.map((p) => [p.doi?.toLowerCase(), p]));
          for (const list of Object.values(groups))
            for (const [i, p] of list.entries()) {
              const match = byDOI.get(p.doi);
              if (match)
                list[i] = {
                  ...match,
                  origin: 'opencitations',
                  metadata_source: 'NASA ADS',
                };
            }
        } catch {
          warnings.push(
            'ADS metadata unavailable. OpenCitations DOI links are still available.',
          );
        }
      }
    }
    return {
      source: provider,
      groups,
      warnings,
      retrieved_at: new Date().toISOString(),
      related_method: ads ? relatedMethod : null,
      fallback: warnings.length > 0 || relatedMethod.includes('unavailable'),
    };
  };
  if (!admin) return load();
  const result = cachedProvider(admin, key, load, { ttl: 900 }).finally(() =>
    pending.delete(key),
  );
  pending.set(key, result);
  return result;
}

export async function discoverWithFallback(
  input,
  env,
  client,
  fetcher = fetch,
  admin = null,
) {
  if (input?.kind === 'graph' && input.provider && input.provider !== 'scholar')
    return relationships(input, env, fetcher, admin);
  if (input?.kind === 'graph') {
    const key = 'discovery:v5:graph:' + JSON.stringify(input.paper_id);
    if (admin && pending.has(key)) return pending.get(key);
    const task = cachedProvider(admin, key, () =>
      discover(input, env, scholarFetch(admin, fetcher)),
    );
    if (!admin) return task;
    pending.set(
      key,
      task.finally(() => pending.delete(key)),
    );
    return pending.get(key);
  }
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
