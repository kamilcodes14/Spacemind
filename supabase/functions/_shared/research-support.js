import { fetchJSON } from './http.js';
import { archiveText } from './archive-text.js';

const gd = /\bgd[‐‑–− -]?1\b/i,
  stream = /\b(streams?|tidal tails?)\b/i,
  gaia = /\bGaia\b/i;
const transit = /\btransit(?:ing|s)?\b/i,
  rv = /\b(radial[- ]velocit(?:y|ies)|RV)\b/i;
export function focusSearch(q) {
  const terms = [];
  if (gd.test(q)) terms.push(['GD-1', gd], ['stream', stream]);
  else if (stream.test(q) && gaia.test(q))
    terms.push(['Gaia', gaia], ['stellar streams', stream]);
  if (transit.test(q) && rv.test(q))
    terms.push(['transit', transit], ['radial velocity', rv]);
  if (!terms.length) return null;
  return {
    query: terms.map((x) => x[0]).join(' '),
    ads: terms.map((x) => 'abs:"' + x[0] + '"').join(' AND '),
    matches: (s) =>
      terms.every(([, test]) =>
        test.test([s.title, s.source_file, s.snippet].join(' ')),
      ),
  };
}
export async function adsResearch(focus, env, fetcher) {
  if (!focus || !env.ADS_API_TOKEN?.trim()) return [];
  const params = new URLSearchParams({
    q: focus.ads,
    fl: 'bibcode,title,abstract,author,year,doi',
    rows: '8',
    sort: 'score desc',
  });
  const data = await fetchJSON(
    'https://api.adsabs.harvard.edu/v1/search/query?' + params,
    {
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + env.ADS_API_TOKEN.trim() },
    },
    fetcher,
    10000,
  );
  if (!Array.isArray(data?.response?.docs)) throw Error('Invalid ADS response');
  return data.response.docs
    .filter((p) => p?.bibcode && p.title?.[0] && p.abstract)
    .map((p) => {
      const title = archiveText(p.title[0]);
      return {
        origin: 'ads_abstract',
        title,
        source_file: title,
        year: Number(p.year) || null,
        authors: p.author || [],
        doi: p.doi?.[0] || null,
        snippet: archiveText(p.abstract).slice(0, 3500),
        url:
          'https://ui.adsabs.harvard.edu/abs/' +
          encodeURIComponent(p.bibcode) +
          '/abstract',
      };
    })
    .filter(focus.matches);
}
export function cleanRefs(text, count) {
  return text.replace(/【(\d+)(?:†L\d+(?:-L?\d+)?)?】/g, (all, n) =>
    +n > 0 && +n <= count ? '[' + n + ']' : all,
  );
}
// Keep an unverified generated synthesis out of the result. Quote only complete
// passages from the actual selected documents and retain their page references.
export function excerptReport(sources, ids) {
  const checks = [],
    sections = [],
    citations = [];
  for (const id of ids) {
    const seen = new Set(),
      lines = [];
    for (const src of sources.filter((x) => x.doc_id === id)) {
      const quotes = [];
      for (const sentence of (src.snippet || '').split(
        /(?<=[.!?])\s+(?=[A-Z“])/u,
      )) {
        const quote = sentence.trim();
        if (
          quote.length < 24 ||
          quote.length > 630 ||
          !/[.!?]$/.test(quote) ||
          /\[\d+\]|https?:\/\//.test(quote) ||
          seen.has(quote) ||
          !/[a-z]{3}/i.test(quote)
        )
          continue;
        seen.add(quote);
        quotes.push(quote);
        const citation = citations.length + 1;
        checks.push({
          text: quote,
          citations: [citation],
          evidence: [{ citation, quote }],
          status: 'supported',
          reason: 'Exact quotation from the selected text.',
          support_basis: 'verbatim',
        });
        lines.push('“' + quote + '” [' + citation + ']');
        if (lines.length >= 8) break;
      }
      if (quotes.length)
        citations.push({
          ...src,
          supporting_quotes: quotes,
          claim_checks: checks.slice(-quotes.length),
        });
      if (lines.length >= 8) break;
    }
    if (!lines.length) return null;
    sections.push(
      (ids.length > 1 ? 'Paper ' + (sections.length + 1) + '\n' : '') +
        lines.join('\n'),
    );
  }
  if (!checks.length) return null;
  citations[0].claim_checks = checks;
  return {
    answer: 'Selected excerpts · verbatim\n\n' + sections.join('\n\n'),
    citations,
    claim_checks: checks,
    verification_complete: true,
    confident: true,
    scientifically_verified: false,
    used_web: false,
    follow_up_questions: [],
    warnings: [
      'Only quotation matches were checked. Excerpts may omit context. Scientific validity requires independent review.',
    ],
  };
}
