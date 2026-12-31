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

/** Align with Python: need = 1 if len(dt)<=4 else max(1, floor(len/4)). */
export function quoteSupportsDescription(description, quote) {
  const ct = tokens(description);
  const qt = tokens(quote);
  if (!ct.size || !qt.size) return false;
  const need = ct.size <= 4 ? 1 : Math.max(1, Math.floor(ct.size / 4));
  let n = 0;
  for (const t of ct) if (qt.has(t)) n++;
  return n >= need;
}

/**
 * Align with Python assess_search_coverage (min_sources=2, min_queries=1).
 */
export function assessSearchCoverage({
  searched_sources = [],
  queries = [],
  inaccessible_sources = [],
  papers_considered = 0,
  min_sources = 2,
  min_queries = 1,
}) {
  if (!Array.isArray(searched_sources)) {
    throw new ResearchGapValidationError('searched_sources must be a list.');
  }
  if (!Array.isArray(queries)) {
    throw new ResearchGapValidationError('queries must be a list.');
  }
  const sources = [
    ...new Set(
      searched_sources.filter((s) => typeof s === 'string' && s.trim()),
    ),
  ].sort();
  const qs = queries.filter((q) => typeof q === 'string' && q.trim());
  const inaccessible = inaccessible_sources || [];
  if (!Array.isArray(inaccessible)) {
    throw new ResearchGapValidationError('inaccessible_sources must be a list.');
  }
  const reasons = [];
  if (sources.length < min_sources) {
    reasons.push(
      `Fewer than ${min_sources} distinct searched sources were recorded.`,
    );
  }
  if (qs.length < min_queries) {
    reasons.push(`Fewer than ${min_queries} search queries were recorded.`);
  }
  if (papers_considered < 1) {
    reasons.push('No accessible papers were considered.');
  }
  let status;
  if (reasons.length) status = 'insufficient_search';
  else if (inaccessible.length) status = 'limited_by_inaccessible_sources';
  else status = 'documented_search';
  return {
    status,
    searched_source_count: sources.length,
    query_count: qs.length,
    inaccessible_source_count: inaccessible.length,
    papers_considered,
    reasons,
    note: 'Coverage assessment describes search documentation only; it does not confirm scientific novelty. Selected-paper analysis cannot establish that a gap is novel across the wider literature.',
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
      throw new ResearchGapValidationError(
        `Candidate ${index + 1}: description is too short.`,
      );
    }
    const gap_type = raw.type;
    if (!GAP_TYPES.has(gap_type)) {
      throw new ResearchGapValidationError(`Candidate ${index + 1}: invalid type.`);
    }
    const strength = raw.evidence_strength || 'low';
    if (!STRENGTHS.has(strength)) {
      throw new ResearchGapValidationError(
        `Candidate ${index + 1}: invalid evidence_strength.`,
      );
    }
    const evidence = raw.evidence || [];
    if (!Array.isArray(evidence) || !evidence.length) {
      throw new ResearchGapValidationError(
        `Candidate ${index + 1}: evidence is required.`,
      );
    }
    const checked = evidence.map((ev) => {
      const paper = paperById[ev.paper_id];
      if (!paper) {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: unknown paper_id.`,
        );
      }
      const page = paper.pages.find(
        (p) => p.page_number === ev.page_number || p.page === ev.page_number,
      );
      const body = page?.text;
      if (typeof body !== 'string') {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: page not found.`,
        );
      }
      const quote = typeof ev.quote === 'string' ? ev.quote.trim() : '';
      if (quote.length < 8) {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: quote too short.`,
        );
      }
      if (!body.includes(quote)) {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: quote not on page.`,
        );
      }
      if (!quoteSupportsDescription(description, quote)) {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: quote unrelated to description (token-overlap heuristic).`,
        );
      }
      return {
        paper_id: ev.paper_id,
        page_number: ev.page_number,
        quote,
      };
    });

    let classification_basis = raw.classification_basis;
    if (gap_type === 'explicit_author_gap') {
      classification_basis = classification_basis || 'evidence_backed';
      if (
        classification_basis !== 'evidence_backed' &&
        classification_basis !== 'tentative_inference'
      ) {
        throw new ResearchGapValidationError(
          `Candidate ${index + 1}: invalid classification_basis.`,
        );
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
      rationale: gapRationale(gap_type, checked[0].quote),
      type: gap_type,
      evidence_strength: strength,
      evidence: checked,
      contradictory_evidence: Array.isArray(raw.contradictory_evidence)
        ? raw.contradictory_evidence
        : [],
      suggested_questions: Array.isArray(raw.suggested_questions)
        ? raw.suggested_questions.slice(0, 5)
        : [],
      classification_basis,
      status: 'candidate_not_confirmed_novelty',
      scientifically_verified: false,
      corpus_scope: 'selected_papers_only',
      novelty_assessment: 'not_assessed',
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
      coverage.status === 'insufficient_search'
        ? 'insufficient_search'
        : 'evidence_supported_candidate';
  }

  return {
    schema: 'spacemind.research-gap-report.v1',
    topic: topic.trim(),
    search: {
      searched_sources: [
        ...new Set(
          (searched_sources || []).filter((s) => typeof s === 'string' && s.trim()),
        ),
      ].sort(),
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
      'Candidates are grounded only in the selected paper corpus; novelty across the wider literature was not assessed.',
    ],
  };
}

const EXPLICIT_GAP_RE =
  /\b(future work|further research|open questions?|remains? (?:unclear|unknown|unresolved)|we leave .+ for future|not (?:been )?addressed in this (?:work|paper|study)|beyond the scope of this|there is (?:a |an )?(?:need|lack) for|has yet to be (?:studied|investigated|examined)|remains? to be (?:studied|investigated|examined))\b/i;

const LIMITATION_RE =
  /\b(limitations?|limited (?:by|to)|constrained by|(?:much |considerably |substantially )?less certain|cannot (?:rule out|exclude|distinguish|resolve|constrain)|(?:detection|identification|measurement) (?:is|remains) (?:tentative|uncertain)|(?:we|this study) (?:did not|could not|cannot|do not) (?:claim|test|measure|examine|resolve|distinguish|constrain)|(?:not|poorly) (?:well )?(?:constrained|matched|resolved)|small sample size|single observing cadence)\b/i;

function gapRationale(type, quote) {
  const text = quote.replace(/\s+/g, ' ');
  if (type !== 'explicit_author_gap')
    return 'This is an inference from a stated study constraint. The selected papers may not cover the conditions outside that constraint.';
  if (/beyond the scope|not (?:been )?addressed/i.test(text))
    return 'The authors exclude this question from their analysis. This source cannot resolve it.';
  if (/open questions?|unclear|unknown|unresolved/i.test(text))
    return 'The authors explicitly describe uncertainty here. Their reported findings do not settle this question.';
  if (/future|further research/i.test(text))
    return 'The authors propose this work for a later study. The proposal does not establish a result.';
  return 'The selected document lists this question as a gap. Its status in the wider literature is unknown.';
}

export function seedAuthorGapCandidatesFromPages(papers) {
  const candidates = [];
  for (const paper of papers) {
    for (const page of paper.pages || []) {
      const text = page.text || '';
      const pageNumber = page.page_number ?? page.page;
      if (typeof text !== 'string' || typeof pageNumber !== 'number') continue;
      const sentences = text.split(/(?<=[.!?])\s+|\n+(?=(?:Future work|Further research|Open questions?)\b)|(?=\bG\d{1,3}\b[\s|:])/i);
      for (const raw of sentences) {
        const quote = raw.trim();
        if (quote.length < 12 || quote.length > 1000 || !tokens(quote).size) continue;
        // PDF.js preserves line wraps. Match reflowed text, cite the original slice.
        const description = quote.replace(/\s+/g, ' ');
        const explicit = EXPLICIT_GAP_RE.test(description);
        const listed = /^G\d{1,3}\b[\s|:]/i.test(quote) && /\bgaps?\b/i.test(text);
        if (!explicit && !listed && !LIMITATION_RE.test(description)) continue;
        if (/\b(?:no (?:further research|open questions?|limitations?)|not a limitation|no longer (?:unclear|unresolved))\b/i.test(description)) continue;
        if (candidates.some((c) => c.description === description && c.evidence[0].paper_id === paper.id)) continue;
        candidates.push({
          description,
          type: explicit || listed ? 'explicit_author_gap' : 'limitation_derived',
          evidence_strength: explicit ? 'moderate' : 'low',
          classification_basis: explicit ? 'evidence_backed' : 'tentative_inference',
          evidence: [{ paper_id: paper.id, page_number: pageNumber, quote }],
        });
        if (candidates.length >= 50) return candidates;
      }
    }
  }
  return candidates;
}
