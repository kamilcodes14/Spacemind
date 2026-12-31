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

// Background explanations are editorial notes with reading links. They are
// separate from returned archive records and never counted as live evidence.
export function readingGuide(question, sources, warnings) {
  if (!sources.length) return null;
  let background = '',
    terms;
  if (
    gd.test(question) &&
    /dark matter|perturb|subhalo|substructure|gap|spur/i.test(question)
  ) {
    background =
      'The GD-1 gap and nearby spur can be modelled as the aftermath of a gravitational encounter. A compact dark matter subhalo is one possible perturber. The morphology alone does not uniquely identify it. Compare competing models against the stream track and velocities.\nBackground reading: https://arxiv.org/abs/1811.03631';
    terms = /perturb|spur|gaps?|subhalo|substructure/i;
  } else if (
    stream.test(question) &&
    gaia.test(question) &&
    /form|origin|explain|tidal|disrupt/i.test(question)
  ) {
    background =
      'Galactic tides strip stars from a cluster or dwarf galaxy. Small differences in orbital energy let stars drift ahead of or behind the parent, forming extended streams. Gaia positions and proper motions help trace coherent groups. Radial velocities are available for a smaller subset, so full six-dimensional motion cannot be assumed for every source.\nBackground reading: https://arxiv.org/abs/2405.19410 and https://arxiv.org/abs/2206.05902';
    terms = /tidal|stripp|disrupt|debris|progenitor/i;
  } else if (
    transit.test(question) &&
    rv.test(question) &&
    /compar|versus|\bvs\b|difference|distinguish|methods/i.test(question)
  ) {
    background =
      'Transits measure a dip in starlight. For a small planet crossing a uniform, undiluted star, the depth is approximately the squared planet-to-star radius ratio. The orbit must be aligned for a transit to occur.\nRadial velocities track the stellar Doppler shift. For a low-mass planet, the signal constrains the minimum mass (M sin i) given the stellar mass and orbital solution. Stellar activity can mimic a signal.\nTogether, transit geometry and velocities can constrain mass and radius, and hence mean density.\nBackground reading: https://arxiv.org/abs/1210.2471';
    terms = /mass|radius|density|Doppler|inclination/i;
  }
  const words = [
    ...new Set(question.toLowerCase().match(/[a-z]{4,}/g) || []),
  ].filter(
    (w) =>
      ![
        'what',
        'research',
        'about',
        'explain',
        'recent',
        'using',
        'compare',
        'with',
        'from',
        'which',
        'evidence',
        'studies',
        'paper',
        'these',
        'those',
        'does',
        'that',
        'have',
      ].includes(w),
  );
  const concepts = conceptTests(question);
  const candidates = sources
    .flatMap((s) =>
      (s.snippet || '')
        .split(/(?<=[.!?])\s+(?=[A-Z])/)
        .filter(
          (x) =>
            x.length >= 40 &&
            x.length < 410 &&
            /[.!?]$/.test(x) &&
            !/(?:https?:|\[\d+\]|\$|\\[a-z]|<\/?mml:|^This (?:assumption|value|result)|that degeneracy)/i.test(
              x,
            ),
        )
        .map((quote) => {
          const hits = concepts.filter(([, re]) => re.test(quote));
          const score =
            words.filter((w) => quote.toLowerCase().includes(w)).length +
            (terms?.test(quote) ? 4 : 0) +
            hits.length * 5 +
            (hits.length &&
            /detect|observ|found|show|suggest|evidence|constrain|identify|measure|explain|uncertain|remains?/i.test(
              quote,
            )
              ? 3
              : 0);
          return { s, quote, hits, score };
        }),
    )
    .filter(
      (x) => x.score >= (terms ? 4 : Math.min(2, Math.max(1, words.length))),
    )
    .sort((a, b) => b.score - a.score);
  const picks = [];
  function pick(label) {
    const available = candidates.filter(
      (x) =>
        (!label || x.hits.some(([k]) => k === label)) &&
        !picks.some((y) => y.quote === x.quote),
    );
    const item =
      available.find((x) => !picks.some((y) => y.s === x.s)) || available[0];
    if (item) picks.push({ ...item, label: label || 'Relevant passage' });
  }
  for (const [label] of concepts) pick(label);
  for (let i = picks.length; i < 3; i++) pick();
  if (!picks.length) return null;
  const selected = [...new Set(picks.map((x) => x.s))];
  const citations = selected.map((s) => ({
    ...s,
    supporting_quotes: picks.filter((x) => x.s === s).map((x) => x.quote),
  }));
  const answer = [
    'Evidence from the retrieved papers',
    ...picks.map(
      ({ quote, s, label }) =>
        label +
        ' [' +
        (selected.indexOf(s) + 1) +
        ']' +
        (s.year ? ' · ' + s.year : '') +
        '\n“' +
        quote +
        '”',
    ),
    background && 'Background overview · reference notes\n' + background,
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    answer,
    citations,
    claim_checks: [],
    verification_complete: false,
    confident: false,
    scientifically_verified: false,
    used_web: citations.some((s) => s.origin === 'web'),
    follow_up_questions: [],
    warnings: [
      ...warnings,
      'A checked synthesis was unavailable. Review the linked studies and their assumptions before drawing conclusions.',
    ],
  };
}

// Keep independently supported statements from a mixed draft. Never present a
// partial result as a fully checked answer or detach a claim from its quotes.
export function checkedFindings(claims, sources, warnings) {
  const kept = claims.filter(
    (c) =>
      c.status === 'supported' &&
      c.text?.trim() &&
      !/^(?:therefore|thus|this|these|it|they|also|hence|however)\b/i.test(
        c.text.trim(),
      ) &&
      c.citations?.length &&
      c.citations.every(
        (n) =>
          Number.isInteger(n) &&
          n > 0 &&
          c.evidence?.some(
            (e) =>
              e.citation === n &&
              e.quote?.trim() &&
              sources[n - 1]?.snippet?.includes(e.quote),
          ),
      ),
  );
  if (!kept.length) return null;
  const citations = sources.map((s, i) => ({
    ...s,
    supporting_quotes: [
      ...new Set(
        kept.flatMap((c) =>
          c.evidence.filter((e) => e.citation === i + 1).map((e) => e.quote),
        ),
      ),
    ],
    claim_checks: kept.filter((c) => c.citations.includes(i + 1)),
  }));
  const answer = kept
    .map(
      (c) =>
        c.text.replace(/\[\d+\]/g, '').trim() +
        ' ' +
        c.citations.map((n) => '[' + n + ']').join(' '),
    )
    .join('\n\n');
  return {
    answer: 'Findings with supporting passages\n\n' + answer,
    citations,
    claim_checks: kept,
    confident: false,
    verification_complete: false,
    scientifically_verified: false,
    used_web: kept.some((c) =>
      c.citations.some((n) => sources[n - 1].origin === 'web'),
    ),
    follow_up_questions: [],
    warnings: [
      ...warnings,
      'Partial answer. Statements that failed evidence checks were omitted.',
    ],
  };
}

function conceptTests(question) {
  // Match concepts to complete sentences, never infer a result from a title.
  return gd.test(question)
    ? [
        [
          'Stream structure',
          /\b(spurs?|gaps?|underdensit\w*|density variations?)\b/i,
        ],
        [
          'Possible perturbers',
          /\b(subhalos?|perturbers?|encounters?|baryonic|subhaloes)\b/i,
        ],
        ['Stream kinematics', /velocity dispersion|dynamical heating/i],
      ]
    : gaia.test(question) && stream.test(question)
      ? [
          [
            'Origin of the debris',
            /stripp|disrupt|tidal debris|tidal tails|dissolv/i,
          ],
          ['Astrometry', /proper motions?|astrometr|parallax/i],
          [
            'Evolution of the stream',
            /phase.mix|remain.*coherent|orbital energ/i,
          ],
        ]
      : transit.test(question) && rv.test(question)
        ? [
            [
              'Transit measurements',
              /(?=.*\btransit\w*)(?=.*\b(radius|radii|depth|dimming|light curve|photometr\w*)\b)/i,
            ],
            [
              'Velocity measurements',
              /\b(radial.velocity|radial.velocities|RVs?|doppler)\b/i,
            ],
            [
              'Joint constraints',
              /(?=.*\btransit\w*)(?=.*\b(radial.velocit\w+|RVs?|doppler)\b)(?=.*\b(combin\w+|joint\w*|together|simultaneous\w*)\b)/i,
            ],
          ]
        : [];
}

// Rank already topic-filtered sources without another model round trip.
// Keep contiguous text (including nearby limitations) and retain source IDs.
export function focusedEvidence(question, sources) {
  const tests = conceptTests(question);
  const words = [...new Set(question.toLowerCase().match(/[a-z]{5,}/g) || [])];
  const rank = (text) =>
    tests.filter(([, test]) => test.test(text)).length * 5 +
    words.filter((w) => text.toLowerCase().includes(w)).length;
  const docs = sources
    .map((s) => {
      const text = s.snippet || '';
      const parts = [
        ...text.matchAll(
          /(?:^|(?<=[.!?])\s+)[A-Z][\s\S]*?[.!?](?=\s+[A-Z]|$)/g,
        ),
      ];
      const best = parts
        .filter((m) => m[0].length <= 800)
        .sort((a, b) => rank(b[0]) - rank(a[0]))[0];
      let snippet = text;
      if (text.length > 1100 && best) {
        let first = best.index,
          last = first + best[0].length;
        for (const m of parts.slice().reverse())
          if (m.index < first && last - m.index <= 650) first = m.index;
        for (const m of parts)
          if (m.index >= last && m.index + m[0].length - first <= 1100)
            last = m.index + m[0].length;
        snippet = text.slice(first, last).trim();
      }
      const title = s.title || s.source_file || '';
      return {
        source: {
          ...s,
          snippet,
          excerpt_truncated:
            s.excerpt_truncated || text.length > snippet.length,
        },
        score: rank(snippet) + rank(title) + (s.origin === 'web' ? 0 : 2),
      };
    })
    .sort((a, b) => b.score - a.score);
  return {
    sources: docs.slice(0, 5).map((x) => x.source),
    method: 'topic_and_passage',
    degraded: false,
  };
}
