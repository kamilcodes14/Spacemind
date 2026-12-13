/**
 * Research-gap candidate validation (JS port of src/science/research_gaps.py).
 * Candidates are never scientifically verified by this pipeline alone.
 */
const STOP = new Set(
  'a an the and or of to in on for with by is are was were be been this that these those we our their from as at it its'.split(
    ' ',
  ),
);

export class ResearchGapValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ResearchGapValidationError';
  }
}

const GAP_TYPES = new Set([
  'explicit_author_gap',
  'limitation_derived',
  'literature_comparison',
  'emerging_opportunity',
]);
const STRENGTHS = new Set(['low', 'moderate', 'strong']);

function tokens(s) {
  return new Set(
    [...s.toLowerCase().matchAll(/[a-z0-9]+/g)]
      .map((m) => m[0])
      .filter((t) => !STOP.has(t) && t.length > 2),
  );
}

export function quoteSupportsDescription(description, quote) {
  const ct = tokens(description);
  const qt = tokens(quote);
  if (!ct.size || !qt.size) return false;
  const need = ct.size <= 3 ? 1 : Math.max(1, Math.floor(ct.size / 3));
  let n = 0;
  for (const t of ct) if (qt.has(t)) n++;
  return n >= need;
}

export function assessSearchCoverage({
  searched_sources = [],
  queries = [],
  inaccessible_sources = [],
  papers_considered = 0,
}) {
  if (!Array.isArray(searched_sources) || !searched_sources.length) {
    return {
      status: 'insufficient_search',
      reason: 'No literature sources were recorded as searched.',
    };
  }
  if (!Array.isArray(queries) || !queries.length) {
    return {
      status: 'insufficient_search',
      reason: 'No search queries were recorded.',
    };
  }
  if (papers_considered < 1 && inaccessible_sources.length) {
    return {
      status: 'limited_by_inaccessible_sources',
      reason: 'Sources were queried but papers were inaccessible or empty.',
    };
  }
  if (papers_considered < 1) {
    return {
      status: 'insufficient_search',
      reason: 'No papers were available for gap assessment.',
    };
  }
  return {
    status: 'documented_search',
    reason: 'Search sources, queries and at least one paper record are present.',
  };
}

export function buildGapReport({
  topic,
  searched_sources,
  search_date,
  queries,
  papers,
  candidates,
  inaccessible_sources = [],
}) {
  if (typeof topic !== 'string' || !topic.trim()) {
    throw new ResearchGapValidationError('topic is required.');
  }
  if (!Array.isArray(papers) || !papers.length) {
    throw new ResearchGapValidationError('At least one paper record is required.');
  }
  if (!Array.isArray(candidates) || !candidates.length) {
    throw new ResearchGapValidationError('At least one gap candidate is required.');
  }

  const paperById = {};
  for (const paper of papers) {
    if (!paper?.id || !Array.isArray(paper.pages)) {
      throw new ResearchGapValidationError('Each paper needs id and pages[].');
    }
    paperById[paper.id] = paper;
  }

  const validated = candidates.map((raw, index) => {
    const description = raw?.description;
    if (typeof description !== 'string' || description.trim().length < 12) {
      throw new ResearchGapValidationError(`Candidate ${index + 1}: description is too short.`);
    }
    const gap_type = raw.type;
    if (!GAP_TYPES.has(gap_type)) {
      throw new ResearchGapValidationError(`Candidate ${index + 1}: invalid type.`);
    }
    const strength = raw.evidence_strength || 'low';
    if (!STRENGTHS.has(strength)) {
      throw new ResearchGapValidationError(`Candidate ${index + 1}: invalid evidence_strength.`);
    }
    const evidence = raw.evidence || [];
    if (!Array.isArray(evidence) || !evidence.length) {
      throw new ResearchGapValidationError(`Candidate ${index + 1}: evidence is required.`);
    }
    const checked = evidence.map((ev) => {
      const paper = paperById[ev.paper_id];
      if (!paper) throw new ResearchGapValidationError(`Candidate ${index + 1}: unknown paper_id.`);
      const page = paper.pages.find((p) => p.page_number === ev.page_number || p.page === ev.page_number);
      const body = page?.text;
      if (typeof body !== 'string') {
        throw new ResearchGapValidationError(`Candidate ${index + 1}: page not found.`);
      }
      const quote = typeof ev.quote === 'string' ? ev.quote.trim() : '';
      if (quote.length < 8) throw new ResearchGapValidationError(`Candidate ${index + 1}: quote too short.`);
      if (!body.includes(quote)) {
        throw new ResearchGapValidationError(`Candidate ${index + 1}: quote not on page.`);
      }
      if (!quoteSupportsDescription(description, quote)) {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: quote unrelated to description (token-overlap heuristic).`,
        );
      }
      return { paper_id: ev.paper_id, page_number: ev.page_number, quote };
    });

    let classification_basis = raw.classification_basis;
    if (gap_type === 'explicit_author_gap') {
      classification_basis = classification_basis || 'evidence_backed';
      if (classification_basis !== 'evidence_backed' && classification_basis !== 'tentative_inference') {
        throw new ResearchGapValidationError(`Candidate ${index + 1}: invalid classification_basis.`);
      }
    } else {
      if (classification_basis === 'evidence_backed') {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: only explicit_author_gap may be evidence_backed.`,
        );
      }
      classification_basis = 'tentative_inference';
    }

    return {
      description: description.trim(),
      type: gap_type,
      evidence_strength: strength,
      evidence: checked,
      contradictory_evidence: Array.isArray(raw.contradictory_evidence) ? raw.contradictory_evidence : [],
      suggested_questions: Array.isArray(raw.suggested_questions) ? raw.suggested_questions.slice(0, 5) : [],
      classification_basis,
      status: 'candidate_not_confirmed_novelty',
      scientifically_verified: false,
    };
  });

  const coverage = assessSearchCoverage({
    searched_sources,
    queries,
    inaccessible_sources,
    papers_considered: Object.keys(paperById).length,
  });
  for (const item of validated) {
    item.coverage_context =
      coverage.status === 'insufficient_search' ? 'insufficient_search' : 'evidence_supported_candidate';
  }

  return {
    schema: 'spacemind.research-gap-report.v1',
    topic: topic.trim(),
    search: {
      searched_sources: [...new Set(searched_sources || [])].sort(),
      search_date: search_date || new Date().toISOString().slice(0, 10),
      queries: queries || [],
      inaccessible_sources: inaccessible_sources || [],
      papers_considered: Object.keys(paperById).length,
    },
    coverage_assessment: coverage,
    candidates: validated,
    limitations: [
      'A candidate gap is not proof that no prior work exists.',
      'Passing validation does not mean scientifically verified.',
      'Only explicit_author_gap with related quotes may be evidence_backed; other types are tentative_inference.',
      'Token-overlap relatedness is a heuristic, not semantic entailment.',
    ],
  };
}

/** Seed explicit-author gap candidates from page text phrases (no novelty claim). */
export function seedAuthorGapCandidatesFromPages(papers) {
  const patterns =
    /\b(future work|further research|open question|limitation|not addressed|remains unclear|we do not)\b/i;
  const candidates = [];
  for (const paper of papers) {
    for (const page of paper.pages || []) {
      const text = page.text || '';
      const pageNumber = page.page_number ?? page.page;
      if (typeof text !== 'string' || typeof pageNumber !== 'number') continue;
      const sentences = text.split(/(?<=[.!?])\s+/);
      for (const sentence of sentences) {
        if (sentence.length < 40 || sentence.length > 500) continue;
        if (!patterns.test(sentence)) continue;
        candidates.push({
          description: sentence.trim().slice(0, 400),
          type: 'explicit_author_gap',
          evidence_strength: 'moderate',
          classification_basis: 'evidence_backed',
          evidence: [
            {
              paper_id: paper.id,
              page_number: pageNumber,
              quote: sentence.trim().slice(0, 400),
            },
          ],
        });
        if (candidates.length >= 8) return candidates;
      }
    }
  }
  return candidates;
}
