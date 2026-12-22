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
  return (Array.isArray(p.pages) ? p.pages : []).map((page, i) => ({
    page_number:
      typeof page.page === 'number'
        ? page.page
        : typeof page.page_number === 'number'
          ? page.page_number
          : i + 1,
    text: typeof page.text === 'string' ? page.text : '',
  }));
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
  const parts = claim.split(/;\s*|,\s+(?=(?:and|but|while|whereas)\b)|\s+(?:and|but|while|whereas)\s+/i)
    .map((part) => part.trim().replace(/^[,;]\s*/, '').replace(/[.;,]\s*$/, ''))
    .filter(Boolean);
  const hasPredicate = (part) =>
    /\b(?:is|are|was|were|has|have|show(?:s|ed)?|find(?:s|ings)?|measur(?:e|es|ed)|report(?:s|ed)?|lower|higher|cooler|warmer|increased|decreased|reduced|prevented|estimated)\b/i.test(part);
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
  host.append(
    el(
      'p',
      claimSourceNotice(extra.claimSource),
      'notice',
    ),
  );
  if (extra.summary) {
    host.append(el('h4', 'Research summary (prose)'));
    host.append(el('p', extra.summary));
  }
  for (const field of ['methods', 'findings', 'limitations', 'conclusions']) {
    const items = report[field] || [];
    if (!items.length) continue;
    host.append(el('h4', field));
    for (const item of items) {
      const block = el('article', null, 'resource-card');
      block.append(el('p', item.text || String(item)));
      if (item.provenance) {
        block.append(el('p', `Document support: ${item.provenance.support_status}. Independent source verification: ${item.provenance.independent_source_verification}.`, 'science-note'));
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
      card.append(el('p', `${assessment.status}: ${assessment.claim}`, 'science-note'));
      card.append(el('p', assessment.reason, 'science-note'));
      if (assessment.page_number && assessment.quote) {
        card.append(
          el('p', `p.${assessment.page_number}: “${assessment.quote}”`, 'science-note'),
        );
      }
      card.append(el('p', 'This is support within the uploaded document only; original-source verification was not performed.', 'science-note'));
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
      status: ['supported', 'partial', 'unsupported', 'unverified'].includes(claim?.status)
        ? claim.status
        : 'malformed',
      claim: text,
      evidence,
      wellFormed: Boolean(text.trim()) && evidenceValid,
    };
  });
  const answer = typeof result?.answer === 'string' ? result.answer : '';
  const answerCitationsValid = [...answer.matchAll(/\[(\d+)\]/g)].every(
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

function renderResearchVerification(host, result, scope) {
  const view = researchSummaryDisplay(result);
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
      for (const evidence of claim.evidence) {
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
    card.append(el('p', c.description));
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
      if (!text || !quote || !Number.isInteger(page_number) || page_number < 1) {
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
  return `Using only the selected paper${paperTitle ? ` “${paperTitle}”` : ''}, summarize the research question, methods, quantitative findings, and limitations. ${styleInstruction} Cite every factual claim with [n] source numbers. Prefer measurements, uncertainties, and explicit limitations that appear in the excerpts. Do not invent page numbers or quotations.`;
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
    idx === 0 ||
    /[.!?]["')\]]?\s*$/.test(before) ||
    /\n\s*$/.test(before);
  const atSentenceEnd =
    after.length === 0 ||
    /^\s*[.!?]/.test(after) ||
    /^\s*$/.test(after) ||
    /^["')\]]/.test(after);
  // Reject lowercase mid-sentence clips (common model-truncation artefact).
  if (!atSentenceStart && /^[a-z]/.test(quote)) return false;
  // Short interior fragments that neither start nor end a sentence are not evidence.
  if (!atSentenceStart && !atSentenceEnd) return false;
  if (!atSentenceStart && atSentenceEnd && quote.trim().length < 60) return false;
  return true;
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

export function buildExtractionFromResearchResult(result, paper, pages) {
  const evidence = [];
  const findings = [];
  const methods = [];
  const limitations = [];
  const conclusions = [];
  const claimAssessments = [];

  const pushClaim = (text, quote, page_number, bucket) => {
    // A valid page hint is more specific than a document-wide search.
    // Otherwise a repeated sentence can be incorrectly attributed to its
    // first occurrence on an earlier page.
    const hintedPage =
      typeof page_number === 'number'
        ? pages.find(
            (p) =>
              p.page_number === page_number &&
              typeof p.text === 'string' &&
              p.text.includes(quote),
          )
        : null;
    const located = hintedPage
      ? { page_number: hintedPage.page_number, quote }
      : locateQuoteOnPages(quote, pages);
    if (!located) return;
    // Do not emit a claim when its attached quote fails even the conservative
    // relatedness screen. The validator remains strict; this prevents one bad
    // AI claim from invalidating otherwise usable, page-grounded findings.
    if (!claimSupportedByQuote(text || located.quote, located.quote)) return;
    let idx = evidence.findIndex((span) =>
      span.page_number === located.page_number && span.quote === located.quote);
    if (idx < 0) {
      idx = evidence.length;
      evidence.push({ page_number: located.page_number, quote: located.quote });
    }
    bucket.push({
      text: (text || located.quote).trim().slice(0, 400),
      evidence_indices: [idx],
    });
  };

  const claims = Array.isArray(result?.claim_checks) ? result.claim_checks : [];
  for (const claim of claims) {
    const claimText =
      typeof claim.claim === 'string'
        ? claim.claim
        : typeof claim.text === 'string'
          ? claim.text
          : '';
    const evid = Array.isArray(claim.evidence) ? claim.evidence : [];
    for (const e of evid) {
      const quote = typeof e.quote === 'string' ? e.quote : '';
      if (!quote) continue;
      let pageHint = null;
      if (typeof e.citation === 'number' && Array.isArray(result.citations)) {
        const src = result.citations[e.citation - 1];
        if (src?.doc_id && paper.id && src.doc_id !== paper.id) {
          claimAssessments.push({
            claim: claimText || quote, status: 'insufficient_evidence',
            reason: 'The cited source is not the selected uploaded paper.',
            page_number: null, quote: '', provenance: 'uploaded_document_only',
            independent_source_verification: 'not_performed',
          });
          continue;
        }
        if (src && typeof src.page === 'number') pageHint = src.page;
      }
      const located = pageHint
        ? locateQuoteOnPages(quote, pages.filter((p) => p.page_number === pageHint))
        : locateQuoteOnPages(quote, pages);
      if (!located) {
        claimAssessments.push({
          claim: claimText || quote, status: 'insufficient_evidence',
          reason: 'The quoted passage could not be located verbatim on the selected paper pages.',
          page_number: null, quote, provenance: 'uploaded_document_only',
          independent_source_verification: 'not_performed',
        });
        continue;
      }
      for (const atomicClaim of splitAtomicClaims(claimText || located.quote)) {
        const assessment = assessDocumentClaim(atomicClaim, located.quote);
        claimAssessments.push({
          claim: atomicClaim, ...assessment, page_number: located.page_number,
          quote: located.quote, provenance: 'uploaded_document_only',
          independent_source_verification: 'not_performed',
        });
        if (assessment.status !== 'supported_by_uploaded_document') continue;
        const lower = atomicClaim.toLowerCase();
        let bucket = findings;
        if (/\b(method|we (?:use|used|apply|measure|observe)|procedure|analysis)\b/i.test(lower)) {
          bucket = methods;
        } else if (/\b(limit|uncertain|future work|cannot|do not|weakness)\b/i.test(lower)) {
          bucket = limitations;
        } else if (/\b(conclud|therefore|overall|in summary)\b/i.test(lower)) {
          bucket = conclusions;
        }
        pushClaim(atomicClaim, located.quote, located.page_number, bucket);
      }
    }
  }

  for (const src of result?.citations || []) {
    if (src.doc_id && paper.id && src.doc_id !== paper.id) continue;
    const pageHint = typeof src.page === 'number' ? src.page : null;
    const quotes = [
      ...(Array.isArray(src.supporting_quotes) ? src.supporting_quotes : []),
      ...(Array.isArray(src.supporting_passages)
        ? src.supporting_passages.map((p) => p.quote).filter(Boolean)
        : []),
    ];
    for (const quote of quotes) {
      if (typeof quote !== 'string' || quote.length < 20) continue;
      pushClaim(quote.slice(0, 200), quote, pageHint, findings);
    }
  }

  const researchGrounded = evidence.length > 0;

  if (!findings.length && !methods.length && !limitations.length) {
    // Page-text fallback must not let the first page crowd later pages out.
    // Sample across the document, then take claims round-robin by page.
    // Quotes remain verbatim and are still checked by validateExtraction.
    const usablePages = pages.filter(
      (page) => typeof page.text === 'string' && page.text.trim().length >= 40,
    );
    const maxClaims = 12;
    let orderedPages = usablePages;
    if (usablePages.length > maxClaims) {
      const sampled = new Set(
        Array.from({ length: maxClaims }, (_, i) =>
          Math.round((i * (usablePages.length - 1)) / (maxClaims - 1)),
        ),
      );
      orderedPages = [
        ...usablePages.filter((_, i) => sampled.has(i)),
        ...usablePages.filter((_, i) => !sampled.has(i)),
      ];
    }
    const candidates = orderedPages.map((page) => {
      // Filter repeated running headers/page labels without changing source text.
      const body = page.text
        .split(/\r?\n/)
        .filter((line) => {
          const value = line.trim();
          if (!value || /^(?:page\s*)?\d{1,4}$/i.test(value)) return false;
          if (/^synthetic test paper\s*[—-]\s*not real research\s*\|\s*page\s*\d+/i.test(value)) return false;
          if (/^(?:copyright|all rights reserved|confidential)\b/i.test(value)) return false;
          return true;
        })
        .join(' ');
      const quantitativeRe =
        /\b(\d|percent|%|sigma|detected|observed|measure|measured|flux|mass|radius|period|transit|injected|recovered|uncertaint|noise|signal|result|limitation|method|analysis)\b/i;
      const sentences = body
        .split(/(?<=[.!?])\s+/)
        .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
        .filter((sentence) => {
          if (!sentence || sentence.length > 400) return false;
          if (/^synthetic test paper\b/i.test(sentence)) return false;
          const quantitative = quantitativeRe.test(sentence);
          // Short measurement claims remain valid evidence; non-quantitative
          // prose still needs a longer span to avoid header fragments.
          const minLen = quantitative ? 28 : 55;
          const minWords = quantitative ? 5 : 8;
          return (
            sentence.length >= minLen &&
            sentence.split(/\s+/).length >= minWords
          );
        });
      const scientific = sentences.filter((sentence) =>
        quantitativeRe.test(sentence),
      );
      // No filler claims: pages containing only headers/artefacts add no claim.
      return { page, sentences: scientific };
    });
    for (let round = 0; findings.length < maxClaims; round++) {
      let added = false;
      for (const entry of candidates) {
        const sentence = entry.sentences[round];
        if (!sentence) continue;
        pushClaim(
          sentence.slice(0, 200),
          sentence,
          entry.page.page_number,
          findings,
        );
        added = true;
        if (findings.length >= maxClaims) break;
      }
      if (!added) break;
    }
  }

  if (!evidence.length) {
    throw new Error(
      `No page-grounded quotations could be formed for “${paper.title}”. Check that the PDF text was extracted.`,
    );
  }

  const claimSource = researchGrounded
    ? CLAIM_SOURCE.research_grounded
    : CLAIM_SOURCE.pdf_page_text;

  return {
    payload: {
      metadata: {
        title: paper.title || 'Untitled',
        authors: paper.meta?.authors || ['Unknown'],
        doi: paper.meta?.doi || null,
        abstract: paper.meta?.snippet || null,
      },
      evidence,
      findings,
      methods,
      limitations,
      conclusions,
    },
    claimSource,
    claimAssessments,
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
    try {
      const papers = [];
      for (const id of selectedIds) {
        const p = await request('/papers/' + id);
        const pages = normalizePages(p);
        if (!pages.some((x) => x.text.trim())) {
          throw new Error(
            `“${p.title}” has no extractable text (missing, scanned, or inaccessible PDF).`,
          );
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

        const { payload, claimSource, claimAssessments } = buildExtractionFromResearchResult(
          result,
          paper,
          paper.pages,
        );
        const report = validateExtraction(payload, paper.pages);
        records.push({
          report,
          researchResult: result,
          claimSource,
          claimAssessments,
          askError: askError ? String(askError.message || askError) : null,
        });
      }

      body.replaceChildren();
      body.append(
        el('p', `Explanation style: ${explanationStyle}.`, 'science-note'),
      );
      for (const [
        index,
        { report, researchResult, claimSource, claimAssessments, askError },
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
        renderResearchVerification(body, researchResult, `paper-${index + 1}`);
        renderIntelligenceReport(body, report, { claimSource, claimAssessments });
      }
      if (records.length >= 2) {
        const cmp = comparePapers(records.map((r) => r.report));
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
      papers.push({ id: p.id, title: p.title, pages: normalizePages(p) });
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
    go.onclick = () => {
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
        const host = el('div');
        d.body.append(host);
        host.replaceChildren();
        renderGapReport(host, report);
      } catch (e) {
        window.SpaceMindUI?.toast?.(e.message) || alert(e.message);
      }
    };

    d.body.replaceChildren(
      el(
        'p',
        'This workflow only inspects papers already in your library. It does not search external catalogues and cannot support novelty claims. Coverage is recorded as insufficient for literature-wide assessment.',
        'notice',
      ),
      topicInput,
      go,
    );
  } catch (e) {
    d.body.textContent =
      e instanceof ResearchGapValidationError || e instanceof Error
        ? e.message
        : String(e);
  }
}

export { assessSearchCoverage };
