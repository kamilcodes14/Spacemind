/**
 * Product workflows for evidence-checked paper intelligence and research gaps.
 * Uses owner-scoped /papers API and existing /ask research orchestration.
 *
 * Research returns prose answers with [n] citations (not extraction JSON).
 * Claims are grounded against citation snippets / full pages, then validated.
 */
import {
  validateExtraction,
  comparePapers,
  claimSupportedByQuote,
  assessDocumentClaim,
  PaperSchemaError,
} from '../supabase/functions/_shared/paper-intelligence-validate.js';
import {
  buildGapReport,
  seedAuthorGapCandidatesFromPages,
  ResearchGapValidationError,
  assessSearchCoverage,
} from '../supabase/functions/_shared/research-gaps-validate.js';

/** Matches Paper Library selection limit; never silently truncate. */
export const MAX_LIBRARY_SELECTION = 6;

export const EXPLANATION_STYLES = Object.freeze(['simple', 'technical']);

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const request = (path, body, method = body ? 'POST' : 'GET') =>
  window.SpaceMindBackend.request(path, {
    method,
    ...(body !== undefined && method !== 'GET'
      ? { body: JSON.stringify(body) }
      : {}),
  });

function dialog(title) {
  const d = el('dialog', null, 'research-dialog');
  const h = el('div', null, 'dialog-heading');
  const body = el('div', null, 'research-body');
  const close = el('button', 'Close', 'secondary');
  close.type = 'button';
  close.onclick = () => d.close();
  h.append(el('h2', title), close);
  d.append(h, body);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return { dialog: d, body };
}

function normalizePages(p) {
  return (Array.isArray(p.pages) ? p.pages : [])
    .filter(Boolean)
    .map((page) => ({
      page_number:
        typeof page.page === 'number'
          ? page.page
          : typeof page.page_number === 'number'
            ? page.page_number
            : null,
      text: typeof page.text === 'string' ? page.text : '',
    }))
    .filter((p) => Number.isInteger(p.page_number) && p.page_number > 0);
}

function assertSelectionLimit(selectedIds) {
  if (!selectedIds?.length) throw new Error('Select at least one paper.');
  if (selectedIds.length > MAX_LIBRARY_SELECTION) {
    throw new Error(
      `Select at most ${MAX_LIBRARY_SELECTION} papers (Paper Library limit). You selected ${selectedIds.length}.`,
    );
  }
}

function splitAtomicClaims(claim) {
  const parts = claim
    .split(/;\s*|,?\s+(?:and|but|while|whereas)\s+/i)
    .map((part) =>
      part
        .trim()
        .replace(/^[,;]\s*/, '')
        .replace(/[.;,]\s*$/, ''),
    )
    .filter(Boolean);
  const hasPredicate = (part) =>
    /\b(?:is|are|was|were|has|have|show(?:s|ed)?|find(?:s|ings)?|measur(?:e|es|ed)|report(?:s|ed)?|lower|higher|cooler|warmer|increased|decreased|reduced|prevented|estimated|rose|fell|orbits?|causes?|contains?|emits?|absorbs?)\b/i.test(
      part,
    );
  return parts.length > 1 && parts.every(hasPredicate) ? parts : [claim];
}

export const CLAIM_SOURCE = Object.freeze({
  research_grounded: 'research_grounded',
  pdf_page_text: 'pdf_page_text',
});

export function claimSourceNotice(claimSource) {
  if (claimSource === CLAIM_SOURCE.pdf_page_text) {
    return 'PDF-text-derived fallback: claims were extracted from page text because the research response had no usable claim_checks or citation quotes. scientifically_verified=false. Quotes must still match extracted pages.';
  }
  return 'AI-assisted claims grounded against extracted pages via research claim_checks/citations. scientifically_verified=false. Relatedness uses deterministic lexical, quantitative, metric, polarity, and scope safeguards; it is not independent semantic verification.';
}

function renderIntelligenceReport(host, report, extra = {}) {
  host.append(el('h3', report.metadata?.title || 'Structured extract'));
  host.append(el('p', claimSourceNotice(extra.claimSource), 'notice'));
  if (extra.summary) {
    host.append(el('h4', 'Research summary (prose)'));
    host.append(el('p', extra.summary));
  }
  for (const warning of extra.pageWarnings || [])
    host.append(el('p', warning, 'notice'));
  for (const field of [
    'methods',
    'findings',
    'supplemental',
    'limitations',
    'conclusions',
  ]) {
    const items = report[field] || [];
    if (!items.length) continue;
    host.append(
      el(
        'h4',
        field === 'supplemental' ? 'Additional excerpts from the PDF' : field,
      ),
    );
    for (const item of items) {
      const block = el('article', null, 'resource-card');
      block.append(el('p', item.text || String(item)));
      if (item.provenance) {
        block.append(
          el(
            'p',
            `Document support: ${item.provenance.support_status}. Independent source verification: ${item.provenance.independent_source_verification}.`,
            'science-note',
          ),
        );
      }
      for (const ev of item.evidence || []) {
        block.append(
          el('p', `p.${ev.page_number}: “${ev.quote}”`, 'science-note'),
        );
      }
      host.append(block);
    }
  }
  if (extra.claimAssessments?.length) {
    host.append(el('h4', 'Claim assessment against uploaded document'));
    for (const assessment of extra.claimAssessments) {
      const card = el('article', null, 'resource-card');
      card.append(
        el(
          'p',
          `${assessment.label || ''} ${assessment.verdict.replaceAll('_', ' ')}: ${assessment.claim}`,
          'science-note',
        ),
      );
      card.append(el('p', assessment.reason, 'science-note'));
      for (const span of assessment.conflicting_evidence)
        card.append(
          el(
            'p',
            'p.' + span.page_number + ' “' + span.quote + '”',
            'science-note',
          ),
        );
      if (
        !assessment.conflicting_evidence.length &&
        assessment.page_number &&
        assessment.quote
      ) {
        card.append(
          el(
            'p',
            `p.${assessment.page_number}: “${assessment.quote}”`,
            'science-note',
          ),
        );
      }
      card.append(
        el(
          'p',
          'Original scientific sources were not independently checked.',
          'science-note',
        ),
      );
      host.append(card);
    }
  }
}

export function researchSummaryDisplay(result) {
  const rawChecks = Array.isArray(result?.claim_checks)
    ? result.claim_checks
    : [];
  const warnings = Array.isArray(result?.warnings)
    ? result.warnings.filter((warning) => typeof warning === 'string')
    : [];
  const warningsValid =
    Array.isArray(result?.warnings) &&
    result.warnings.every((warning) => typeof warning === 'string');
  const supportWarnings = warnings.filter((warning) =>
    /\b(?:unsupported|not supported|unverified|not verified|could not be verified|could not verify|verification failed|insufficient evidence)\b/i.test(
      warning,
    ),
  );
  const citations = Array.isArray(result?.citations)
    ? result.citations.map((source, index) => ({
        number: index + 1,
        page: typeof source?.page === 'number' ? source.page : null,
        title: typeof source?.title === 'string' ? source.title : '',
        snippet: typeof source?.snippet === 'string' ? source.snippet : '',
        passages: [
          ...(Array.isArray(source?.supporting_quotes)
            ? source.supporting_quotes
            : []),
          ...(Array.isArray(source?.supporting_passages)
            ? source.supporting_passages.map((passage) => passage?.quote)
            : []),
        ].filter(
          (quote, index, all) =>
            typeof quote === 'string' && all.indexOf(quote) === index,
        ),
      }))
    : [];
  const checks = rawChecks.map((claim) => {
    const text =
      typeof claim?.claim === 'string'
        ? claim.claim
        : typeof claim?.text === 'string'
          ? claim.text
          : '';
    const rawEvidence = Array.isArray(claim?.evidence) ? claim.evidence : [];
    const evidence = rawEvidence.filter(
      (item) => item && typeof item === 'object',
    );
    const evidenceValid =
      evidence.length > 0 &&
      evidence.length === rawEvidence.length &&
      evidence.every(
        (item) =>
          typeof item.quote === 'string' &&
          item.quote.trim().length > 0 &&
          Number.isInteger(item.citation) &&
          item.citation > 0 &&
          item.citation <= citations.length &&
          citations[item.citation - 1].passages.includes(item.quote),
      );
    return {
      status: ['supported', 'partial', 'unsupported', 'unverified'].includes(
        claim?.status,
      )
        ? claim.status
        : 'malformed',
      claim: text,
      evidence,
      wellFormed: Boolean(text.trim()) && evidenceValid,
    };
  });
  const answer = typeof result?.answer === 'string' ? result.answer : '';
  const answerCitationsValid =
    /\[\d+\]/.test(answer) &&
    [...answer.matchAll(/\[(\d+)\]/g)].every(
      (match) => Number(match[1]) > 0 && Number(match[1]) <= citations.length,
    );
  const citationsValid =
    result?.citations == null ||
    (Array.isArray(result.citations) &&
      result.citations.every((source) => source && typeof source === 'object'));
  const verified =
    answer.trim().length > 0 &&
    result.confident === true &&
    result.verification_complete === true &&
    checks.length > 0 &&
    checks.every((claim) => claim.status === 'supported' && claim.wellFormed) &&
    supportWarnings.length === 0 &&
    warningsValid &&
    citationsValid &&
    answerCitationsValid;
  const statuses = [...new Set(checks.map((claim) => claim.status))];
  return {
    summary: verified ? answer : null,
    status: verified
      ? 'All claims passed automated citation checks; review any warnings. This is not independent scientific verification.'
      : `Summary withheld · confidence=${result?.confident === true} · verification=${result?.verification_complete === true ? 'complete' : 'incomplete'} · claim checks=${statuses.length ? statuses.join(', ') : 'missing or malformed'}.`,
    warnings,
    claimChecks: checks,
    citations,
  };
}

function citationAnchorId(scope, number) {
  return `${scope}-citation-${number}`;
}

function renderResearchVerification(host, result, scope, assessments) {
  const view = researchSummaryDisplay(result);
  if (
    view.summary &&
    assessments.some(
      (a) => !a.label && a.verdict !== 'supported_by_uploaded_document',
    )
  ) {
    view.summary = null;
    view.status =
      'Summary withheld because one or more claims failed the uploaded-page checks.';
  }
  host.append(el('h4', 'Research response verification'));
  host.append(el('p', view.status, 'notice'));
  for (const warning of view.warnings) host.append(el('p', warning, 'notice'));

  if (view.summary) {
    host.append(el('h4', 'Research summary (prose)'));
    const summary = el('p');
    let cursor = 0;
    for (const match of view.summary.matchAll(/\[(\d+)\]/g)) {
      summary.append(
        document.createTextNode(view.summary.slice(cursor, match.index)),
      );
      const citation = Number(match[1]);
      const link = el('a', match[0]);
      link.href = `#${citationAnchorId(scope, citation)}`;
      if (!view.citations.some((source) => source.number === citation)) {
        link.removeAttribute('href');
      }
      summary.append(link);
      cursor = match.index + match[0].length;
    }
    summary.append(document.createTextNode(view.summary.slice(cursor)));
    host.append(summary);
  }

  if (view.claimChecks.length) {
    host.append(el('h4', 'Claim checks'));
    for (const claim of view.claimChecks) {
      const card = el('article', null, 'resource-card');
      card.append(
        el('p', `${claim.status}: ${claim.claim || 'Claim text unavailable.'}`),
      );
      for (const evidence of claim.wellFormed ? claim.evidence : []) {
        const quote = typeof evidence.quote === 'string' ? evidence.quote : '';
        const citation =
          Number.isInteger(evidence.citation) && evidence.citation > 0
            ? ` [${evidence.citation}]`
            : '';
        if (quote)
          card.append(el('p', `“${quote}”${citation}`, 'science-note'));
      }
      host.append(card);
    }
  }

  if (view.citations.length) {
    host.append(el('h4', 'Citation sources'));
    for (const source of view.citations) {
      const card = el('article', null, 'resource-card');
      card.id = citationAnchorId(scope, source.number);
      card.append(
        el(
          'p',
          `[${source.number}] ${source.title || 'Source'}${source.page ? ` · p.${source.page}` : ''}`,
        ),
      );
      if (source.snippet) card.append(el('p', source.snippet, 'science-note'));
      for (const passage of source.passages) {
        card.append(el('p', `“${passage}”`, 'science-note'));
      }
      host.append(card);
    }
  }
}

function renderGapReport(host, report) {
  host.append(el('h3', 'Research gap candidates · ' + report.topic));
  const cov = report.coverage_assessment || {};
  host.append(
    el(
      'p',
      `Coverage status: ${cov.status || 'unknown'}. ${cov.note || ''} This run is selected-library-only and is not an external literature search; it is insufficient for novelty assessment.`,
      'notice',
    ),
  );
  if (Array.isArray(cov.reasons) && cov.reasons.length) {
    for (const r of cov.reasons) host.append(el('p', r, 'science-note'));
  }
  for (const c of report.candidates || []) {
    const card = el('article', null, 'resource-card');
    card.append(el('p', c.description), el('p', c.rationale, 'science-note'));
    card.append(
      el(
        'p',
        `type=${c.type} · basis=${c.classification_basis} · strength=${c.evidence_strength} · verified=${c.scientifically_verified}`,
        'science-note',
      ),
    );
    for (const ev of c.evidence || []) {
      card.append(
        el(
          'p',
          `${ev.paper_id} p.${ev.page_number}: “${ev.quote}”`,
          'science-note',
        ),
      );
    }
    host.append(card);
  }
  for (const lim of report.limitations || []) {
    host.append(el('p', lim, 'science-note'));
  }
}

export function parseStructuredJson(answer) {
  if (typeof answer !== 'string' || !answer.trim()) {
    throw new Error('Empty model response.');
  }
  const fenced = answer.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced ? fenced[1] : answer).trim();
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(raw.slice(start, end + 1));
    }
    throw new Error('Model response was not valid structured JSON.');
  }
}

export function extractionPayloadFromModel(model, paperMeta) {
  if (!model || typeof model !== 'object') {
    throw new Error('Structured extraction object is required.');
  }
  const evidence = [];
  const pushClaimList = (arr, field) => {
    if (!Array.isArray(arr)) return [];
    return arr.map((item, i) => {
      if (typeof item === 'string') {
        throw new Error(
          `${field}[${i}] must include a page quote from the paper, not bare text.`,
        );
      }
      const text = (item.text || item.claim || '').trim();
      const quote = (item.quote || item.evidence_quote || '').trim();
      const page_number = Number(item.page_number ?? item.page);
      if (
        !text ||
        !quote ||
        !Number.isInteger(page_number) ||
        page_number < 1
      ) {
        throw new Error(
          `${field}[${i}] needs text, quote, and page_number from the source pages.`,
        );
      }
      const idx = evidence.length;
      evidence.push({ page_number, quote });
      return { text, evidence_indices: [idx] };
    });
  };
  return {
    metadata: {
      title: paperMeta.title || model.title || 'Untitled',
      authors: paperMeta.authors || model.authors || ['Unknown'],
      doi: paperMeta.doi || model.doi || null,
      abstract: paperMeta.abstract || null,
    },
    evidence,
    findings: pushClaimList(model.findings, 'findings'),
    methods: pushClaimList(model.methods, 'methods'),
    limitations: pushClaimList(model.limitations, 'limitations'),
    conclusions: pushClaimList(model.conclusions, 'conclusions'),
    objectives: pushClaimList(model.objectives, 'objectives'),
    research_questions: pushClaimList(
      model.research_questions,
      'research_questions',
    ),
  };
}

export function buildExtractionQuestion(paperTitle, explanationStyle) {
  if (!EXPLANATION_STYLES.includes(explanationStyle)) {
    throw new Error('Choose either Simple or Technical explanation style.');
  }
  const styleInstruction =
    explanationStyle === 'simple'
      ? 'Explain clearly for a general reader. Avoid unnecessary jargon; briefly define essential scientific terms.'
      : 'Use precise scientific terminology suitable for a research audience. Preserve units, uncertainty, and assumptions.';
  return `Using only the selected paper${paperTitle ? ` “${paperTitle}”` : ''}, summarize the research question, methods, quantitative findings, and limitations. ${styleInstruction} Write one factual statement per sentence and cite it with [n] source numbers. Cover distinct results from multiple pages. Treat claims listed for verification as questions, not findings. Prefer measurements, uncertainties, and explicit limitations that appear in the excerpts. Do not invent page numbers or quotations.`;
}

/** True when quote is a boundary-aligned page span, not a mid-sentence clip. */
export function isCompleteQuoteSpan(text, idx, len) {
  if (idx < 0 || len <= 0 || idx + len > text.length) return false;
  // Never match mid-word.
  if (idx > 0 && /\w/.test(text[idx - 1])) return false;
  if (idx + len < text.length && /\w/.test(text[idx + len])) return false;
  const quote = text.slice(idx, idx + len);
  const before = text.slice(0, idx);
  const after = text.slice(idx + len);
  const atSentenceStart =
    idx === 0 || /[.!?]["')\]]?\s*$/.test(before) || /\n\s*$/.test(before);
  const atSentenceEnd =
    /[.!?]$/.test(quote) ||
    after.length === 0 ||
    /^\s*[.!?]/.test(after) ||
    /^\s*$/.test(after) ||
    /^["')\]]/.test(after);
  return atSentenceStart && atSentenceEnd;
}

export function locateQuoteOnPages(quote, pages) {
  if (typeof quote !== 'string' || !quote.trim() || !Array.isArray(pages)) {
    return null;
  }
  const q = quote.trim();
  for (const page of pages) {
    const text = page.text || '';
    const page_number = page.page_number;
    if (typeof text !== 'string' || typeof page_number !== 'number') continue;
    let from = 0;
    while (from <= text.length) {
      const idx = text.indexOf(q, from);
      if (idx < 0) break;
      if (isCompleteQuoteSpan(text, idx, q.length)) {
        return { page_number, quote: q };
      }
      from = idx + 1;
    }
  }
  // Never invent a clipped fragment as a quote. Exact, boundary-aligned only.
  return null;
}

// Keep page text untouched. Only the lookup key may collapse PDF line wraps.
const key = (text) => text.replace(/\s+/g, ' ').trim();
const list = (value) => (Array.isArray(value) ? value : []);
const claimLabel = /^(C\d{2,3})\b[\s|:.)–-]+(.+)/is;
const candidatesOnPage = (page) =>
  page.text
    .split(/(?<=[.!?])\s+|\n+(?=(?:C\d{2,3}\b|[A-Z]))|(?=\bC\d{2,3}\b[\s|:])/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length >= 8 &&
        s.length <= 4000 &&
        !/^(?:page\s*\d+|synthetic test paper|copyright|all rights reserved|confidential)\b/i.test(
          s,
        ),
    )
    .map((quote) => ({ page_number: page.page_number, quote }));

function assessPassages(claim, passages) {
  const checked = passages.map((span) => ({
    ...span,
    ...assessDocumentClaim(claim, span.quote),
  }));
  const positive = checked.filter(
    (s) => s.status === 'supported_by_uploaded_document',
  );
  const negative = checked.filter((s) => s.status === 'contradicted');
  const conflict = positive.length > 0 && negative.length > 0;
  const best =
    negative[0] ||
    positive[0] ||
    checked.find((s) => s.status !== 'insufficient_evidence') ||
    checked[0];
  const status = conflict
    ? 'insufficient_evidence'
    : best?.status || 'insufficient_evidence';
  return {
    claim,
    status,
    verdict: ['metric_mismatch', 'modelled_counterfactual'].includes(status)
      ? 'insufficient_evidence'
      : status,
    reason: conflict
      ? 'The uploaded passages disagree. Review both before relying on this statement.'
      : best?.reason ||
        'No matching passage was located on the selected pages.',
    page_number: best?.page_number ?? null,
    quote: best?.quote || '',
    conflicting_evidence: conflict ? [positive[0], negative[0]] : [],
    provenance: 'uploaded_document_only',
    independent_source_verification: 'not_performed',
    scientifically_verified: false,
  };
}

function extractionWarnings(paper, pages) {
  const pageWarnings = list(paper.meta?.extraction_warnings).filter(
    (s) => typeof s === 'string',
  );
  const ocr = list(paper.meta?.ocr?.pages).filter(Number.isInteger);
  if (ocr.length)
    pageWarnings.push(
      'Check OCR transcriptions against the PDF on pages ' +
        ocr.join(', ') +
        '.',
    );
  const count = Math.min(
    100,
    Math.max(
      ...pages.map((p) => p.page_number),
      Number.isInteger(paper.meta?.page_count) ? paper.meta.page_count : 0,
    ),
  );
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter(
    (n) => !pages.some((p) => p.page_number === n && p.text.trim()),
  );
  if (missing.length)
    pageWarnings.push(
      'Incomplete extraction. Missing or empty pages include ' +
        missing.join(', ') +
        '.',
    );

  return pageWarnings;
}

export function buildExtractionFromResearchResult(result, paper, pages) {
  const evidence = [],
    findings = [],
    methods = [],
    limitations = [],
    conclusions = [];
  const claimAssessments = [],
    supplemental = [];
  const citations = list(result?.citations);
  const pageRows = pages.map(candidatesOnPage);
  const rows = pageRows.flat();
  // A verification table poses questions. Never use its claims as their own proof.
  const passages = rows.filter((s) => !claimLabel.test(s.quote));
  // Index once per upload. Keep exact page spans separate from lookup terms.
  const terms = (s) =>
    new Set(s.toLowerCase().match(/[a-z]{4,}|\d+(?:\.\d+)?/g));
  const index = new Map();
  for (const span of passages) {
    for (const token of terms(span.quote)) {
      if (!index.has(token)) index.set(token, []);
      index.get(token).push(span);
    }
  }
  function retrieve(claim) {
    const score = new Map();
    for (const token of terms(claim)) {
      const hits = index.get(token) || [];
      for (const span of hits) {
        const weight = /^\d/.test(token) ? 3 : 1;
        score.set(span, (score.get(span) || 0) + weight);
      }
    }
    return [...score.keys()]
      .filter((span) => score.get(span) >= 2)
      .sort((a, b) => score.get(b) - score.get(a))
      .slice(0, 24);
  }
  const pageWarnings = extractionWarnings(paper, pages);
  const add = (text, span, bucket) => {
    if (
      bucket.length >= 50 ||
      !span ||
      span.quote.length < 8 ||
      span.quote.length > 4000 ||
      !claimSupportedByQuote(text, span.quote)
    )
      return;
    let index = evidence.findIndex(
      (e) => e.page_number === span.page_number && e.quote === span.quote,
    );
    if (index < 0)
      index =
        evidence.push({ page_number: span.page_number, quote: span.quote }) - 1;
    if (!bucket.some((c) => c.text === text && c.evidence_indices[0] === index))
      bucket.push({ text, evidence_indices: [index] });
  };
  const selected = (src) =>
    src &&
    typeof src === 'object' &&
    !Array.isArray(src) &&
    (!src.doc_id || src.doc_id === paper.id);
  const locate = (quote, src) => {
    if (
      typeof quote !== 'string' ||
      quote.trim().length < 8 ||
      quote.length > 4000
    )
      return null;
    const hint = src?.page ?? src?.page_number;
    const eligible =
      hint == null ? pages : pages.filter((page) => page.page_number === hint);
    const span =
      locateQuoteOnPages(quote, eligible) ||
      passages.find(
        (s) =>
          (hint == null || s.page_number === hint) &&
          key(s.quote) === key(quote),
      );
    return span &&
      !claimLabel.test(span.quote) &&
      !rows.some(
        (s) =>
          s.page_number === span.page_number &&
          claimLabel.test(s.quote) &&
          s.quote.includes(span.quote),
      )
      ? span
      : null;
  };
  const checks = list(result?.claim_checks).slice(0, 150);
  const tableChecks = new Set();
  for (const row of rows) {
    const match = row.quote.match(claimLabel);
    if (!match || checks.length >= 300) continue;
    const claim = match[2].split(/\s*(?:\||\t| {3,})\s*/)[0].trim();
    if (claim.length >= 8) {
      const check = { claim, label: match[1], tablePage: row.page_number };
      tableChecks.add(check);
      checks.push(check);
    }
  }
  const covered = new Set();
  let researchGrounded = false;
  for (const check of checks) {
    const raw = check?.claim ?? check?.text;
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 4000) continue;
    const attached = [];
    let invalidReference = false;
    for (const item of list(check.evidence).slice(0, 30)) {
      if (!item) continue;
      const src = Number.isInteger(item.citation)
        ? citations[item.citation - 1]
        : null;
      if (
        item.citation != null &&
        (!Number.isInteger(item.citation) || !selected(src))
      ) {
        invalidReference = true;
        continue;
      }
      const span = locate(item.quote, src ?? item);
      if (span) attached.push(span);
      else if (item.quote) invalidReference = true;
    }
    const text = raw.replace(/\s*\[\d+\]/g, '').trim();
    if (!text || claimAssessments.length >= 300) continue;
    for (const claim of splitAtomicClaims(text).slice(0, 20)) {
      const matches =
        invalidReference && !attached.length
          ? []
          : retrieve(claim).filter(
              (s) =>
                !attached.some(
                  (a) => a.page_number === s.page_number && a.quote === s.quote,
                ),
            );
      // A weak thematic match on another page must not override a cited measurement.
      const relevant = matches.filter((s) => {
        const { status } = assessDocumentClaim(claim, s.quote);
        return (
          status === 'supported_by_uploaded_document' ||
          status === 'contradicted' ||
          (!attached.length && status !== 'insufficient_evidence')
        );
      });
      const assessment = assessPassages(claim, [...attached, ...relevant]);
      if (invalidReference && !attached.length)
        assessment.reason =
          'The cited source, page or quotation could not be confirmed.';
      if (tableChecks.has(check)) assessment.label = check.label;
      claimAssessments.push(assessment);
      if (assessment.conflicting_evidence.length)
        for (const span of assessment.conflicting_evidence)
          covered.add(span.quote);
      if (assessment.status !== 'supported_by_uploaded_document') continue;
      const bucket =
        /\b(methods?|we (?:use|used|apply|measure|observe)|procedure|analysis)\b/i.test(
          claim,
        )
          ? methods
          : /\b(limitations?|uncertain|future work|cannot|do not|weakness)\b/i.test(
                claim,
              )
            ? limitations
            : /\b(conclude|therefore|overall|in summary)\b/i.test(claim)
              ? conclusions
              : findings;
      if (!tableChecks.has(check) && attached.length) researchGrounded = true;
      add(claim, assessment, bucket);
      covered.add(assessment.quote);
    }
  }
  for (const src of citations.filter(selected)) {
    for (const quote of [
      ...list(src.supporting_quotes),
      ...list(src.supporting_passages).map((s) => s?.quote),
    ]) {
      const span = locate(quote, src);
      if (!span || covered.has(span.quote)) continue;
      researchGrounded = true;
      add(span.quote, span, findings);
      covered.add(span.quote);
    }
  }
  const bucket = evidence.length ? supplemental : findings;
  const candidates = pageRows.map((page) =>
    page.filter(
      ({ quote }) =>
        !covered.has(quote) &&
        !claimLabel.test(quote) &&
        quote.length >= 24 &&
        quote.length <= 800 &&
        !/^(?:G\d{1,3}\b|future work|further research|open questions?)/i.test(
          quote,
        ) &&
        /(?:\d|%|\b(?:detected|observed|measured?|flux|mass|radius|period|transit|injected|recovered|uncertainty|noise|signal|results?|limitation|method|analysis|estimated|cooling|temperature|findings?)\b)/i.test(
          quote,
        ),
    ),
  );
  // Round-robin including later pages, with exact spans, even when a single AI quote survived.
  const nonempty = candidates.filter((page) => page.length);
  const sampled =
    nonempty.length <= 12
      ? nonempty
      : Array.from(
          { length: 12 },
          (_, i) => nonempty[Math.round((i * (nonempty.length - 1)) / 11)],
        );
  for (
    let round = 0;
    bucket.length < 12 && sampled.some((p) => p[round]);
    round++
  ) {
    for (const page of sampled) {
      const span = page[round];
      if (!span || covered.has(span.quote)) continue;
      add(span.quote, span, bucket);
      covered.add(span.quote);
      if (bucket.length >= 12) break;
    }
  }
  if (!evidence.length && !claimAssessments.length)
    throw new Error(
      'No page-grounded quotations could be formed. Check PDF text and OCR quality.',
    );
  return {
    payload: {
      metadata: {
        title: paper.title || 'Untitled',
        authors: list(paper.meta?.authors).filter(
          (s) => typeof s === 'string' && s.trim(),
        ),
        doi: paper.meta?.doi || null,
        abstract: paper.meta?.snippet || null,
      },
      evidence,
      findings,
      methods,
      limitations,
      conclusions,
      supplemental,
    },
    claimSource: researchGrounded
      ? CLAIM_SOURCE.research_grounded
      : CLAIM_SOURCE.pdf_page_text,
    claimAssessments,
    pageWarnings,
  };
}

async function askPaperIntelligence(paperIds, paperTitle, explanationStyle) {
  const chat = await request('/chats', {});
  if (!chat?.id) {
    throw new Error('Could not open a research chat for extraction.');
  }
  // depth MUST be simple|technical — 'detailed' is rejected by validateQuestion (HTTP 422).
  const depth = explanationStyle === 'simple' ? 'simple' : 'technical';
  const question = buildExtractionQuestion(paperTitle, explanationStyle);
  return request('/ask', {
    question,
    chat_id: chat.id,
    paper_ids: paperIds,
    paper_task: 'summary',
    depth,
    use_web: false,
  });
}

export async function runIntelligenceOnSelection(selectedIds) {
  assertSelectionLimit(selectedIds);
  const { body } = dialog('Evidence-checked paper intelligence');
  const intro = el(
    'p',
    'Choose an explanation style. Both options keep claims tied to exact quotes and page numbers from your uploaded papers. scientifically_verified remains false.',
    'notice',
  );
  const choices = el('div', null, 'explanation-style-choices');
  const simple = el('button', 'Simple explanations', 'secondary');
  const technical = el('button', 'Technical explanations', 'secondary');
  simple.type = 'button';
  technical.type = 'button';
  choices.append(simple, technical);
  body.replaceChildren(intro, choices);

  const startExtraction = async (explanationStyle) => {
    simple.disabled = true;
    technical.disabled = true;
    body.textContent = `Loading papers for ${explanationStyle} explanations…`;
    const records = [];
    const notices = [];
    try {
      const papers = [];
      for (const id of selectedIds) {
        const p = await request('/papers/' + id);
        const pages = normalizePages(p);
        if (!pages.some((x) => x.text.trim())) {
          notices.push(
            'No usable text in ' + p.title + '. Check the PDF and OCR quality.',
          );
          continue;
        }
        papers.push({ id: p.id, title: p.title, meta: p.metadata, pages });
      }

      for (const paper of papers) {
        body.textContent = `Analyzing “${paper.title}” (${explanationStyle})…`;
        let result;
        let askError = null;
        try {
          result = await askPaperIntelligence(
            [paper.id],
            paper.title,
            explanationStyle,
          );
        } catch (err) {
          askError = err;
          result = { answer: '', claim_checks: [], citations: [] };
        }

        const { payload, claimSource, claimAssessments, pageWarnings } =
          buildExtractionFromResearchResult(result, paper, paper.pages);
        const report = payload.evidence.length
          ? validateExtraction(payload, paper.pages)
          : { metadata: payload.metadata, findings: [] };
        if (!payload.evidence.length)
          pageWarnings.push(
            'No findings passed the document checks. Review the assessments below.',
          );
        records.push({
          report,
          researchResult: result,
          claimSource,
          claimAssessments,
          pageWarnings,
          askError: askError ? String(askError.message || askError) : null,
        });
      }

      body.replaceChildren(...notices.map((text) => el('p', text, 'notice')));
      body.append(
        el('p', `Explanation style: ${explanationStyle}.`, 'science-note'),
      );
      for (const [
        index,
        {
          report,
          researchResult,
          claimSource,
          claimAssessments,
          pageWarnings,
          askError,
        },
      ] of records.entries()) {
        if (askError) {
          body.append(
            el(
              'p',
              `Research service notice: ${askError}. Page-grounded claims were built from extracted PDF text (PDF-text-derived fallback).`,
              'notice',
            ),
          );
        }
        renderResearchVerification(
          body,
          researchResult,
          `paper-${index + 1}`,
          claimAssessments,
        );
        renderIntelligenceReport(body, report, {
          claimSource,
          claimAssessments,
          pageWarnings,
        });
      }
      const comparable = records.map((r) => r.report).filter((r) => r.schema);
      if (comparable.length >= 2) {
        const cmp = comparePapers(comparable);
        body.append(el('h3', 'Structural comparison'));
        body.append(
          el(
            'p',
            `Compared ${cmp.papers.join(' · ')}. scientifically_verified=${cmp.scientifically_verified}.`,
            'notice',
          ),
        );
      }
    } catch (e) {
      body.textContent =
        e instanceof PaperSchemaError || e instanceof Error
          ? e.message
          : String(e);
    }
  };

  simple.addEventListener('click', () => startExtraction('simple'));
  technical.addEventListener('click', () => startExtraction('technical'));
}

export async function runGapFinderOnSelection(selectedIds) {
  assertSelectionLimit(selectedIds);
  const d = dialog('Research gap finder (selected library only)');
  d.body.textContent = 'Loading papers…';
  try {
    const papers = [];
    for (const id of selectedIds) {
      const p = await request('/papers/' + id);
      papers.push({
        id: p.id,
        title: p.title,
        meta: p.metadata,
        pages: normalizePages(p),
      });
    }
    if (papers.every((p) => !p.pages.some((x) => (x.text || '').trim()))) {
      throw new Error('Selected papers have no usable extracted text.');
    }

    const topicInput = el('input');
    topicInput.placeholder = 'Research topic or question';
    topicInput.value = '';
    topicInput.maxLength = 200;

    const go = el('button', 'Generate library-only candidates', 'secondary');
    go.type = 'button';
    const host = el('div');
    go.onclick = () => {
      host.replaceChildren();
      try {
        const topic =
          topicInput.value.trim() ||
          'Topic limited to selected library papers (not an external search)';
        const seeds = seedAuthorGapCandidatesFromPages(papers);
        if (!seeds.length) {
          throw new Error(
            'No author-stated future-work / open-question (or clear limitation) sentences found in extracted text.',
          );
        }
        const report = buildGapReport({
          topic,
          searched_sources: [],
          search_date: new Date().toISOString().slice(0, 10),
          queries: [],
          papers,
          candidates: seeds,
          inaccessible_sources: [],
        });
        report.scope = 'selected_library_only';
        report.novelty_assessment =
          'insufficient — no external literature search was performed';
        renderGapReport(host, report);
      } catch (e) {
        host.append(el('p', e.message, 'notice'));
      }
    };

    d.body.replaceChildren(
      el(
        'p',
        'This workflow only inspects papers already in your library. It does not search external catalogues and cannot support novelty claims. Coverage is recorded as insufficient for literature-wide assessment.',
        'notice',
      ),
      ...papers.flatMap((p) =>
        extractionWarnings(p, p.pages).map((text) =>
          el('p', p.title + ' — ' + text, 'notice'),
        ),
      ),
      topicInput,
      go,
      host,
    );
  } catch (e) {
    d.body.textContent =
      e instanceof ResearchGapValidationError || e instanceof Error
        ? e.message
        : String(e);
  }
}

export { assessSearchCoverage };
