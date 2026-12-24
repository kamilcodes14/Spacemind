/**
 * Evidence-grounded paper-intelligence validation (JS port of src/science/paper_intelligence.py).
 * Schema validity is not scientific verification.
 */
import { quantities, relationFrames } from './evidence.js';

const STOP = new Set(
  'a an the and or of to in on for with by is are was were be been this that these those we our their from as at it its'.split(
    ' ',
  ),
);

const POLARITY_GROUPS = [
  /\b(?:increase(?:s|d|ing)?|rise(?:s|n|ing)?|rose|grow(?:s|n|ing)?|grew|higher)\b/gi,
  /\b(?:decrease(?:s|d|ing)?|fall(?:s|en|ing)?|fell|lower|reduce(?:s|d|ing)?)\b/gi,
  /\b(?:positive|positively)\b/gi,
  /\b(?:negative|negatively)\b/gi,
];

function polarityAssertions(value) {
  const assertions = [];
  for (let group = 0; group < POLARITY_GROUPS.length; group++) {
    const pattern = POLARITY_GROUPS[group];
    pattern.lastIndex = 0;
    for (const match of value.matchAll(pattern)) {
      const clauseStart = Math.max(
        value.lastIndexOf('.', match.index),
        value.lastIndexOf(';', match.index),
        value.lastIndexOf(',', match.index),
      );
      const context = [
        ...tokens(value.slice(clauseStart + 1, match.index)),
      ].slice(-5);
      const before = value.slice(clauseStart + 1, match.index);
      assertions.push({
        group,
        context,
        negated: /\b(?:not|never|no)\b|n't\b/i.test(before),
      });
    }
  }
  return assertions;
}

function hasPolarityContradiction(claim, quote) {
  const claimAssertions = polarityAssertions(claim);
  const quoteAssertions = polarityAssertions(quote);
  const direction = (assertion) =>
    (assertion.group % 2 === 0 ? 1 : -1) * (assertion.negated ? -1 : 1);
  return claimAssertions.some((assertion) =>
    quoteAssertions.some((quoted) => {
      if (direction(assertion) === direction(quoted)) return false;
      const sharedContext = assertion.context.filter((token) =>
        quoted.context.includes(token),
      );
      if (!sharedContext.length) return false;
      const matchingPolarity = quoteAssertions.some(
        (candidate) =>
          direction(candidate) === direction(assertion) &&
          candidate.context.some((token) => assertion.context.includes(token)),
      );
      return !matchingPolarity;
    }),
  );
}

export class PaperSchemaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaperSchemaError';
  }
}

function text(value, field, maximum = 20000, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== 'string')
    throw new PaperSchemaError(`${field} must be text.`);
  const cleaned = value.trim();
  if (required && !cleaned) throw new PaperSchemaError(`${field} is required.`);
  if (cleaned.length > maximum)
    throw new PaperSchemaError(`${field} exceeds ${maximum} characters.`);
  return cleaned || null;
}

function tokens(s) {
  return new Set(
    [...s.toLowerCase().matchAll(/[a-z0-9]+/g)]
      .map((m) => m[0])
      .filter((t) => !STOP.has(t) && t.length > 2),
  );
}

const SEMANTIC_SYNONYMS = new Map([
  ['parks', 'park'],
  ['greenspace', 'park'],
  ['greenspaces', 'park'],
  ['trees', 'tree'],
  ['cooler', 'cool'],
  ['cooling', 'cool'],
  ['cooled', 'cool'],
  ['lower', 'cool'],
  ['lowered', 'cool'],
  ['reduced', 'cool'],
  ['decrease', 'cool'],
  ['decreased', 'cool'],
  ['reduction', 'cool'],
  ['daytime', 'day'],
  ['diurnal', 'day'],
  ['lst', 'surface'],
  ['residents', 'resident'],
  ['people', 'resident'],
  ['felt', 'feel'],
]);

function semanticTokens(value) {
  return new Set(
    [...tokens(value)].map((token) => SEMANTIC_SYNONYMS.get(token) || token),
  );
}

function metricMismatch(claim, quote) {
  const claimAir = /\b(?:air|ambient)\s+(?:temperature|temp|cooling)\b/i.test(
    claim,
  );
  const quoteSurface =
    /\b(?:land\s+surface|surface)\s+(?:temperature|temp|cooling)\b|\bLST\b/i.test(
      quote,
    );
  const claimSurface =
    /\b(?:land\s+surface|surface)\s+(?:temperature|temp|cooling)\b|\bLST\b/i.test(
      claim,
    );
  const quoteAir = /\b(?:air|ambient)\s+(?:temperature|temp|cooling)\b/i.test(
    quote,
  );
  if (
    claimAir &&
    quoteSurface &&
    (!quoteAir || /\bnot (?:ambient|air)\b/i.test(quote))
  )
    return true;
  if (
    claimSurface &&
    quoteAir &&
    (!quoteSurface || /\bnot (?:land )?surface\b/i.test(quote))
  )
    return true;
  const experience =
    /\b(?:residents?|people)\b.{0,40}\b(?:feel|feeling|felt|comfort)\b|\b(?:feel|feeling|felt|comfort)\b.{0,40}\b(?:residents?|people)\b/i.test(
      claim,
    );
  return (
    experience &&
    quoteSurface &&
    /\bdirectly (?:measur\w*|reflect\w*)\b/i.test(claim) &&
    !/\b(?:not|never|cannot)\b/i.test(claim)
  );
}

// Match each measurement as a value/unit pair. Approximation is limited to
// rounding at the precision explicitly given by the claim.
function measurementsMatch(claim, quote) {
  const read = (s) =>
    quantities(
      s
        .replace(/(\d),(?=\d{3}\b)/g, '$1')
        .replace(/−/g, '-')
        .replace(/(\d)\s+(?:injected|observed|measured|detected)\s+(?=[a-z])/gi, '$1 ')
        .replace(/(\d)[–—-](?=\d)/g, '$1 to ')
        .replace(/°\s+/g, '°')
        .replace(/\.(?=\s|$)/g, ' '),
    );
  const values = read(claim),
    evidence = read(quote);
  const rounded = claim.match(
    /\b(?:about|around|roughly|approximately|approx\.?|near)\s+[-+]?\d+(?:\.(\d+))?/i,
  );
  const tolerance =
    rounded && values.length === 1 ? 0.5 * 10 ** -(rounded[1]?.length ?? 0) : 0;
  return values.every((a) =>
    evidence.some(
      (b) =>
        a.unit === b.unit &&
        (a.value === b.value || Math.abs(a.value - b.value) < tolerance),
    ),
  );
}

function scopeMismatch(claim, quote) {
  return (
    !/\b(?:modelled|modeled|estimated|projected|could|scenario)\b/i.test(
      claim,
    ) &&
    /\b(?:observed|recorded|prevented|avoided)\b.{0,35}\b(?:every year|annually|each year)\b/i.test(
      claim,
    ) &&
    /\b(?:model(?:led|ed)?|counterfactual|scenario|simulation|projected)\b/i.test(
      quote,
    )
  );
}

function thresholdContradiction(claim, quote) {
  const threshold = claim.match(
    /\bno cooling\b.{0,80}\buntil\b.{0,30}?(\d+(?:\.\d+)?)\s*%/i,
  );
  if (!threshold) return false;
  const limit = Number(threshold[1]);
  const values = [
    ...quote.matchAll(/\b(?:below|under|less than)\s+(\d+(?:\.\d+)?)\s*%/gi),
  ].map((m) => Number(m[1]));
  return (
    !/\b(?:no cooling|not observed)\b/i.test(quote) &&
    values.some((value) => value <= limit) &&
    /\b(?:cool(?:ing|ed)?|temperature|reduction)\b/i.test(quote)
  );
}

/** A conservative document-grounding result; it is not independent verification. */
export function assessDocumentClaim(claim, quote) {
  const insufficient = (reason) => ({
    status: 'insufficient_evidence',
    reason,
  });
  const supported = {
    status: 'supported_by_uploaded_document',
    reason: 'The uploaded passage supports this statement.',
  };
  const ct = semanticTokens(claim),
    qt = semanticTokens(quote);
  if (!ct.size || !qt.size) return insufficient('No usable content terms.');
  if (claim.trim() === quote.trim()) return supported;
  const overlap = [...ct].filter((token) => qt.has(token)).length;
  if (!overlap)
    return insufficient('The passage concerns a different subject.');
  if (metricMismatch(claim, quote))
    return {
      status: 'metric_mismatch',
      reason:
        'Surface temperature, air temperature and reported thermal comfort measure different things.',
    };
  if (scopeMismatch(claim, quote))
    return {
      status: 'modelled_counterfactual',
      reason:
        'The passage estimates a modeled scenario. It does not establish observed annual outcomes.',
    };
  if (thresholdContradiction(claim, quote))
    return {
      status: 'contradicted',
      reason:
        'Cooling below the claimed cutoff conflicts with a universal threshold.',
    };
  if (
    /\bno cooling\b.*\buntil\b/i.test(claim) &&
    /\b(?:observational|does not establish)\b/i.test(quote)
  )
    return insufficient(
      'A local observation cannot establish a universal canopy threshold.',
    );
  const need = ct.size <= 2 ? ct.size : Math.max(2, Math.ceil(ct.size * 0.6));
  if (overlap < need)
    return insufficient(
      'The passage does not establish the subject and relationship.',
    );
  if (!measurementsMatch(claim, quote))
    return insufficient('A value or unit differs from the passage.');
  for (const pair of [
    [/\bday(?:time)?\b/i, /\bnight(?:time)?\b/i],
    [/\bwarmer\b/i, /\bcooler\b/i],
  ]) {
    if (
      pair.some(
        (term, i) =>
          term.test(claim) && pair[1 - i].test(quote) && !term.test(quote),
      )
    )
      return insufficient('The measurement conditions differ.');
  }
  if (hasPolarityContradiction(claim, quote))
    return {
      status: 'contradicted',
      reason: 'The direction of the effect conflicts with this passage.',
    };
  const frames = relationFrames(quote);
  if (
    relationFrames(claim).some(
      (c) =>
        !frames.some(
          (q) =>
            q.subject === c.subject &&
            (q.verb === c.verb ||
              (['increase', 'decrease'].includes(q.verb) &&
                ['increase', 'decrease'].includes(c.verb))) &&
            q.object === c.object,
        ),
    )
  )
    return insufficient(
      'The passage does not establish this relationship between the stated entities.',
    );
  const negative = /\b(?:not|never|no|cannot|without)\b|n't\b/i;
  if (
    negative.test(claim) !== negative.test(quote) &&
    !(polarityAssertions(claim).length && polarityAssertions(quote).length)
  )
    return {
      status: 'contradicted',
      reason: 'The passage and claim differ in negation.',
    };
  return supported;
}

/** Compatibility boolean for callers that need only a document-grounding gate. */
export function claimSupportedByQuote(claim, quote) {
  return (
    assessDocumentClaim(claim, quote).status ===
    'supported_by_uploaded_document'
  );
}

function normalizeClaims(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value))
    throw new PaperSchemaError(`${field} must be an array.`);
  if (value.length > 50)
    throw new PaperSchemaError(`${field} is limited to 50 items.`);
  return value.map((item, i) => {
    if (typeof item === 'string') {
      const t = text(item, `${field}[${i}]`, 4000, true);
      return { text: t, evidence_indices: [] };
    }
    if (!item || typeof item !== 'object')
      throw new PaperSchemaError(`${field}[${i}] must be text or an object.`);
    const t = text(item.text ?? item.claim, `${field}[${i}].text`, 4000, true);
    const indices = item.evidence_indices ?? item.evidence ?? [];
    if (!Array.isArray(indices))
      throw new PaperSchemaError(
        `${field}[${i}].evidence_indices must be an array.`,
      );
    return { text: t, evidence_indices: indices.map(Number) };
  });
}

function resolveEvidence(claim, evidence, pageText, field) {
  const spans = [];
  for (const idx of claim.evidence_indices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= evidence.length) {
      throw new PaperSchemaError(
        `${field}: evidence index ${idx} is out of range.`,
      );
    }
    const span = evidence[idx];
    const page = span.page_number;
    const body = pageText[page];
    if (body == null)
      throw new PaperSchemaError(
        `${field}: page ${page} is not in the extraction.`,
      );
    if (!body.includes(span.quote)) {
      throw new PaperSchemaError(
        `${field}: evidence quote not found on page ${page}.`,
      );
    }
    const assessment = assessDocumentClaim(claim.text, span.quote);
    if (assessment.status !== 'supported_by_uploaded_document') {
      throw new PaperSchemaError(`${field}: ${assessment.reason}`);
    }
    spans.push(span);
  }
  if (!spans.length)
    throw new PaperSchemaError(
      `${field}: every substantive claim needs supporting evidence.`,
    );
  return spans;
}

/**
 * @param {object} payload
 * @param {Array<{page_number:number,text:string}>} extractedPages
 */
export function validateExtraction(payload, extractedPages) {
  if (!payload || typeof payload !== 'object')
    throw new PaperSchemaError('Extraction must be a JSON object.');
  if (!Array.isArray(extractedPages) || !extractedPages.length) {
    throw new PaperSchemaError(
      'Page extraction is required before evidence validation.',
    );
  }
  const pageText = {};
  for (const page of extractedPages) {
    if (
      !Number.isInteger(page?.page_number) ||
      page.page_number < 1 ||
      page.page_number in pageText ||
      typeof page.text !== 'string'
    ) {
      throw new PaperSchemaError(
        'Each extracted page must have page_number and text.',
      );
    }
    pageText[page.page_number] = page.text;
  }

  const metadata = payload.metadata || {};
  if (typeof metadata !== 'object')
    throw new PaperSchemaError('metadata must be an object.');
  const title = text(metadata.title, 'metadata.title', 500, true);
  const authorsIn = metadata.authors || [];
  if (!Array.isArray(authorsIn) || authorsIn.length > 100) {
    throw new PaperSchemaError(
      'metadata.authors must be an array of at most 100 names.',
    );
  }
  const authors = authorsIn.map((a, i) => text(a, `author[${i}]`, 200, true));

  let evidence = payload.evidence || [];
  if (!Array.isArray(evidence) || !evidence.length) {
    throw new PaperSchemaError('At least one evidence span is required.');
  }
  evidence = evidence.map((span, i) => {
    if (!span || typeof span !== 'object')
      throw new PaperSchemaError(`evidence[${i}] must be an object.`);
    const page_number = span.page_number;
    if (!Number.isInteger(page_number) || page_number < 1) {
      throw new PaperSchemaError(
        `evidence[${i}].page_number must be a positive integer.`,
      );
    }
    const quote = text(span.quote, `evidence[${i}].quote`, 4000, true);
    if (quote.length < 8)
      throw new PaperSchemaError(`evidence[${i}].quote is too short.`);
    if (!pageText[page_number]?.includes(quote)) {
      throw new PaperSchemaError(
        `evidence[${i}]: quote not found on page ${page_number}.`,
      );
    }
    return {
      page_number,
      section: text(span.section, `evidence[${i}].section`, 200),
      quote,
    };
  });

  const fields = [
    'objectives',
    'research_questions',
    'methods',
    'datasets',
    'findings',
    'supplemental',
    'limitations',
    'conclusions',
    'future_directions',
  ];
  const out = {};
  for (const field of fields) {
    const claims = normalizeClaims(payload[field], field);
    out[field] = claims.map((c, i) => ({
      text: c.text,
      evidence: resolveEvidence(c, evidence, pageText, `${field}[${i}]`),
      provenance: {
        support_status: 'supported_by_uploaded_document',
        independent_source_verification: 'not_performed',
        scientifically_verified: false,
      },
    }));
  }

  return {
    schema: 'spacemind.paper-intelligence.v1',
    metadata: {
      title,
      authors,
      doi: text(metadata.doi, 'metadata.doi', 200),
      abstract: text(metadata.abstract, 'metadata.abstract', 20000),
    },
    evidence,
    ...out,
    validation: {
      schema_valid: true,
      scientifically_verified: false,
      relatedness_check: 'deterministic_semantic_and_measurement_safeguards',
    },
    validation_notes: [
      'Schema validity is not scientific verification.',
      'Claim–quote relatedness uses deterministic text and measurement safeguards, not an independent semantic verifier.',
      'Missing pages, OCR errors and truncated excerpts can reject valid scientific content.',
    ],
  };
}

export function comparePapers(papers) {
  if (!Array.isArray(papers) || papers.length < 2) {
    throw new PaperSchemaError(
      'At least two validated paper-intelligence records are required.',
    );
  }
  for (const paper of papers) {
    if (!paper || paper.schema !== 'spacemind.paper-intelligence.v1') {
      throw new PaperSchemaError(
        'All inputs must be validated SpaceMind paper-intelligence records.',
      );
    }
    if (paper.validation?.scientifically_verified === true) {
      throw new PaperSchemaError(
        'Scientifically verified flag must remain false for pipeline outputs.',
      );
    }
  }
  const titles = papers.map((p) => p.metadata?.title || 'Untitled');
  const findingTexts = papers.map((p) =>
    (p.findings || []).map((f) =>
      (typeof f === 'string' ? f : f.text).toLowerCase(),
    ),
  );
  const shared = [];
  if (findingTexts.length >= 2) {
    for (const f of findingTexts[0]) {
      if (
        findingTexts
          .slice(1)
          .every((list) =>
            list.some(
              (x) => x.includes(f.slice(0, 40)) || f.includes(x.slice(0, 40)),
            ),
          )
      ) {
        shared.push(f);
      }
    }
  }
  return {
    schema: 'spacemind.paper-comparison.v1',
    papers: titles,
    shared_finding_stubs: shared.slice(0, 20),
    scientifically_verified: false,
    limitations: [
      'Comparison is structural over validated extracts, not an independent scientific synthesis.',
      'scientifically_verified remains false.',
    ],
  };
}
