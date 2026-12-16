// Phase 2: source identity, de-duplication, paper-first ordering, evidence coverage and
// supporting-passage links. Pure functions: no network, no model calls.
// Honesty rules: "preprint" is only claimed for arXiv records; nothing is called "published"
// without metadata; page numbers exist only for uploaded PDFs (corpus chunks carry none).
const STOP = new Set(
  'about after again against also among because been before being between both cannot could does doing during each from have having here into more most other over same should since some such than that their them then there these they this those through under until very were what when where which while will with within without would your explain describe tell give what whose who whom how why'.split(
    ' ',
  ),
);
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\p{L}\p{N}.+\- ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/**
 * Strip an arXiv prefix/version and lowercase an identifier without validating it.
 * @param {unknown} id - Identifier to normalize.
 * @returns {string} Normalized identifier, or an empty string for non-strings.
 */
export const baseArxivId = (id) =>
  typeof id === 'string'
    ? id
        .trim()
        .replace(/^arxiv:/i, '')
        .replace(/v\d+$/i, '')
        .toLowerCase()
    : '';
/**
 * Build a heuristic document identity, preserving separate uploaded documents.
 * Falls back from arXiv/DOI to normalized title, then URL or source identity.
 * @param {Object} s - Source metadata; identifiers and titles may be absent.
 * @returns {string} Grouping key, not a verified bibliographic identity.
 */
export function canonicalKey(s) {
  if (s.origin === 'uploaded_pdf' && s.doc_id) return 'upload:' + s.doc_id;
  const ax = baseArxivId(
    s.arxiv_id || (/^arxiv:/i.test(s.doc_id || '') ? s.doc_id : ''),
  );
  if (ax) return 'arxiv:' + ax;
  if (s.doi) return 'doi:' + String(s.doi).toLowerCase();
  const t = norm(
    (s.title || s.source_file || '').replace(/\s*[·(]\s*p\.? ?\d+.*$/i, ''),
  );
  if (t.length >= 12) return 'title:' + t;
  return 'url:' + (s.url || s.doc_id || s.source_file || '');
}
/**
 * Label source provenance from its origin; arXiv/DOI do not prove publication.
 * @param {Object} s - Source with optional origin, page and DOI metadata.
 * @returns {{evidence_kind: string, publication_status: string, evidence_label: string}}
 *   Display metadata; unknown origins remain explicitly unknown.
 */
export function classifySource(s) {
  const o = s.origin || '';
  if (o === 'uploaded_pdf')
    return {
      evidence_kind: 'uploaded_pdf',
      publication_status: 'user_supplied',
      evidence_label: `Uploaded PDF${s.page ? `, page ${s.page}` : ''}`,
    };
  if (o === 'arxiv')
    return {
      evidence_kind: 'full_text',
      publication_status: 'unknown',
      evidence_label:
        'Full-text excerpt · arXiv version (publication status unverified)',
    };
  if (o === 'arxiv_abstract')
    return {
      evidence_kind: 'abstract',
      publication_status: 'unknown',
      evidence_label:
        'Abstract only · arXiv version (publication status unverified)',
    };
  if (o === 'ntrs')
    return {
      evidence_kind: 'full_text',
      publication_status: 'nasa_technical_report',
      evidence_label: 'Full text · NASA technical report',
    };
  if (o === 'ntrs_abstract')
    return {
      evidence_kind: 'abstract',
      publication_status: 'nasa_technical_report',
      evidence_label: 'Abstract only · NASA technical report',
    };
  if (o === 'semantic_scholar_abstract')
    return {
      evidence_kind: 'abstract',
      publication_status: 'unknown',
      evidence_label: `Abstract only · Semantic Scholar record${s.doi ? ' (DOI supplied; venue not checked)' : ' (publication status unknown)'}`,
    };
  if (o === 'web')
    return {
      evidence_kind: 'web',
      publication_status: 'web_page',
      evidence_label: 'Web source (publication status unverified)',
    };
  return {
    evidence_kind: 'unknown',
    publication_status: 'unknown',
    evidence_label: 'Source (publication status unknown)',
  };
}
export function dedupeSources(sources) {
  const seen = new Map();
  const kept = [];
  let removed = 0;
  for (const s of sources) {
    const key = canonicalKey(s);
    if (seen.has(key)) {
      removed++;
      continue;
    }
    seen.set(key, true);
    kept.push({ ...s, ...classifySource(s), canonical_key: key });
  }
  return { sources: kept, removed };
}
export function paperFirstOrder(sources) {
  const papers = [];
  const rest = [];
  for (const s of sources) {
    if (
      s.origin === 'arxiv' ||
      s.origin === 'arxiv_abstract' ||
      s.origin === 'ntrs' ||
      s.origin === 'ntrs_abstract' ||
      s.origin === 'semantic_scholar_abstract' ||
      s.origin === 'uploaded_pdf'
    )
      papers.push(s);
    else rest.push(s);
  }
  return [...papers, ...rest];
}
export function evidenceCoverage(query, sources) {
  const qTerms = [
    ...new Set(
      norm(query)
        .split(' ')
        .filter((t) => t.length > 2 && !STOP.has(t)),
    ),
  ];
  if (!qTerms.length || !sources.length)
    return { coverage: null, warnings: [] };
  const hits = qTerms.filter((t) =>
    sources.some((s) => norm(s.snippet || '').includes(t)),
  );
  const coverage = hits.length / qTerms.length;
  const warnings = [];
  if (coverage < 0.35)
    warnings.push(
      'Evidence coverage of the question terms is low; the answer may be incomplete.',
    );
  return { coverage, matched_terms: hits.length, query_terms: qTerms.length, warnings };
}
export function supportLink(source, quote) {
  const page = source.page;
  return {
    page: page || null,
    source_file: source.source_file,
    origin: source.origin,
    url: source.url || null,
  };
}

const numTokens = (s) =>
  [
    ...String(s)
      .replace(/\[\d+\]/g, ' ')
      .replace(/(\d),(?=\d{3}\b)/g, '$1')
      .replace(/\u2212/g, '-')
      .matchAll(
        /(?<![\w.])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?![\w.])/g,
      ),
  ].map((m) => Number(m[0]));

/** Extract numeric tokens from text for document grounding. */
export function extractNumericTokens(text) {
  return numTokens(text);
}

/**
 * Numbers present in claimText that do not appear in evidenceText.
 * Commas in thousands are normalized; citation markers [n] are ignored.
 */
export function missingNumbersInEvidence(claimText, evidenceText) {
  const available = new Set(numTokens(evidenceText));
  return [...new Set(numTokens(claimText).filter((n) => !available.has(n)))];
}

/**
 * True only when every numeric token in the claim appears in the evidence text.
 */
export function numbersSupportedByEvidence(claimText, evidenceText) {
  return missingNumbersInEvidence(claimText, evidenceText).length === 0;
}

/**
 * Document-only number grounding for a full answer against source snippets.
 * Returns numeric tokens that appear in the answer but in no source snippet/quote.
 * Used to force confident=false and surface integrity warnings — does not rewrite prose.
 */
export function ungroundedAnswerNumbers(answer, sources) {
  const corpus = (Array.isArray(sources) ? sources : [])
    .map((s) => {
      const quotes = Array.isArray(s.supporting_quotes)
        ? s.supporting_quotes.join(' ')
        : '';
      return `${s.snippet || ''} ${quotes}`;
    })
    .join(' ');
  return missingNumbersInEvidence(answer || '', corpus);
}

/**
 * Downgrade claims when a numeric token is absent from cited snippets.
 * For document-grounded answers, missing numbers are "unsupported", not merely partial:
 * inventing sample sizes (e.g. 4000 vs 50) must never remain "supported".
 * Exact numeric presence does not check units, meaning or catalogue agreement.
 */
export function guardClaimNumbers(claims, sources, { strictDocument = false } = {}) {
  return claims.map((c) => {
    const evidence = String(
      c.citations
        .filter((n) => sources[n - 1])
        .map((n) => sources[n - 1].snippet || '')
        .join(' '),
    ).replace(/(\d),(?=\d{3}\b)/g, '$1');
    const missing = missingNumbersInEvidence(c.text, evidence);
    if (
      missing.length &&
      (c.status === 'supported' || c.status === 'partial')
    ) {
      return {
        ...c,
        status: strictDocument ? 'unsupported' : 'partial',
        support_basis: 'numeric_guard',
        reason: `Number(s) not found in the cited excerpt: ${missing.slice(0, 6).join(', ')}. Document-derived values must match the source text.`,
      };
    }
    return {
      ...c,
      support_basis:
        c.status === 'unverified'
          ? 'not_checked'
          : 'model_verifier_with_exact_quote',
    };
  });
}
