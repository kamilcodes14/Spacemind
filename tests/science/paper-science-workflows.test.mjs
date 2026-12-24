import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStructuredJson,
  extractionPayloadFromModel,
  MAX_LIBRARY_SELECTION,
  EXPLANATION_STYLES,
  buildExtractionQuestion,
  locateQuoteOnPages,
  buildExtractionFromResearchResult,
  CLAIM_SOURCE,
  claimSourceNotice,
  researchSummaryDisplay,
} from '../../frontend/paper-science-workflows.js';
import {
  validateExtraction,
  PaperSchemaError,
} from '../../supabase/functions/_shared/paper-intelligence-validate.js';
import {
  seedAuthorGapCandidatesFromPages,
  buildGapReport,
} from '../../supabase/functions/_shared/research-gaps-validate.js';
import { dossierClaims, dossierPages } from './fixtures/evidence-intelligence-dossier.mjs';

test('parseStructuredJson accepts fenced JSON', () => {
  const obj = parseStructuredJson('```json\n{"findings":[]}\n```');
  assert.deepEqual(obj, { findings: [] });
});

test('extractionPayloadFromModel rejects bare strings without quotes', () => {
  assert.throws(
    () => extractionPayloadFromModel({ findings: ['depth is 1%'] }, { title: 'T' }),
    /page quote/,
  );
});

test('extractionPayloadFromModel maps claims with evidence indices', () => {
  const payload = extractionPayloadFromModel(
    {
      findings: [
        {
          text: 'Transit depth is 1.2 percent.',
          quote: 'We find a transit depth of 1.2 percent.',
          page_number: 1,
        },
      ],
    },
    { title: 'Demo', authors: ['A'] },
  );
  assert.equal(payload.evidence.length, 1);
});

test('library selection limit is explicit', () => {
  assert.equal(MAX_LIBRARY_SELECTION, 6);
});

test('Simple and Technical explanation choices produce distinct instructions', () => {
  assert.deepEqual([...EXPLANATION_STYLES], ['simple', 'technical']);
  const simple = buildExtractionQuestion('Demo paper', 'simple');
  const technical = buildExtractionQuestion('Demo paper', 'technical');
  assert.match(simple, /general reader/);
  assert.match(technical, /precise scientific terminology/);
  assert.match(simple, /\[n\]/);
  assert.match(technical, /\[n\]/);
  assert.throws(() => buildExtractionQuestion('Demo paper', 'casual'), /Simple or Technical/);
});

test('buildExtractionQuestion does not request invalid depth detailed', () => {
  const q = buildExtractionQuestion('P', 'technical');
  assert.doesNotMatch(q, /depth.*detailed/i);
});

test('research citation page hint wins when the same quote appears on multiple pages', () => {
  const quote = 'A simple box-shaped transit search recovered a period of 3.198 days.';
  const pages = [
    { page_number: 1, text: quote },
    { page_number: 2, text: quote },
  ];
  const { payload } = buildExtractionFromResearchResult(
    {
      answer: '',
      claim_checks: [
        {
          status: 'supported',
          claim: 'The recovered period was 3.198 days.',
          evidence: [{ quote, citation: 1 }],
        },
      ],
      citations: [{ page: 2, supporting_quotes: [] }],
    },
    { id: 'paper-1', title: 'Repeated quote test', meta: {} },
    pages,
  );
  assert.equal(payload.evidence[0].page_number, 2);
  assert.equal(payload.evidence[0].quote, quote);
});

test('locateQuoteOnPages finds exact quotes', () => {
  const pages = [
    {
      page_number: 2,
      text: 'We measure a planetary radius of 1.4 R_earth with a period of 3.2 days.',
    },
  ];
  const hit = locateQuoteOnPages(
    'We measure a planetary radius of 1.4 R_earth with a period of 3.2 days.',
    pages,
  );
  assert.equal(hit.page_number, 2);
});

test('usable AI claim_checks keep research_grounded label and AI-assisted notice', () => {
  const pages = [
    {
      page_number: 1,
      text: 'We find a transit depth of 1.2 percent using Kepler photometry.',
    },
  ];
  const paper = { id: 'p1', title: 'Demo Transit Paper', meta: { authors: ['A'] } };
  const result = {
    answer: 'The transit depth is 1.2 percent [1].',
    claim_checks: [
      {
        status: 'supported',
        claim: 'The transit depth is 1.2 percent.',
        evidence: [
          {
            citation: 1,
            quote: 'We find a transit depth of 1.2 percent using Kepler photometry.',
          },
        ],
      },
    ],
    citations: [
      {
        doc_id: 'p1',
        page: 1,
        snippet: 'We find a transit depth of 1.2 percent using Kepler photometry.',
      },
    ],
  };
  const { payload, claimSource } = buildExtractionFromResearchResult(
    result,
    paper,
    pages,
  );
  assert.equal(claimSource, CLAIM_SOURCE.research_grounded);
  assert.match(claimSourceNotice(claimSource), /AI-assisted/);
  assert.doesNotMatch(claimSourceNotice(claimSource), /PDF-text-derived fallback/);
  const report = validateExtraction(payload, pages);
  assert.equal(report.validation?.scientifically_verified, false);
  assert.ok(report.findings.length >= 1);
  assert.equal(report.findings[0].evidence[0].page_number, 1);
  assert.ok(pages[0].text.includes(report.findings[0].evidence[0].quote));
});

test('/ask success with empty claim_checks uses PDF-text-derived fallback label', () => {
  const pages = [
    {
      page_number: 3,
      text: 'We observe a flux decrease of 0.8 percent during the primary eclipse event.',
    },
  ];
  const paper = { id: 'p2', title: 'Fallback Paper', meta: {} };
  const { payload, claimSource } = buildExtractionFromResearchResult(
    { answer: 'No structured claims available.', claim_checks: [], citations: [] },
    paper,
    pages,
  );
  assert.equal(claimSource, CLAIM_SOURCE.pdf_page_text);
  assert.match(claimSourceNotice(claimSource), /PDF-text-derived fallback/);
  assert.doesNotMatch(claimSourceNotice(claimSource), /^AI-assisted/);
  const report = validateExtraction(payload, pages);
  assert.ok(report.findings.length >= 1);
  assert.equal(report.findings[0].evidence[0].page_number, 3);
  assert.ok(pages[0].text.includes(report.findings[0].evidence[0].quote));
  assert.equal(report.validation?.scientifically_verified, false);
});

test('/ask success with mismatched unusable quotes falls back to PDF text', () => {
  const pages = [
    {
      page_number: 4,
      text: 'We measure a mass of 3.2 M_earth with a 12-day orbital period.',
    },
  ];
  const paper = { id: 'p3', title: 'Mismatch Paper', meta: {} };
  const { payload, claimSource } = buildExtractionFromResearchResult(
    {
      answer: 'Something [1].',
      claim_checks: [
        {
          status: 'supported',
          claim: 'Fabricated claim.',
          evidence: [{ citation: 1, quote: 'This quote does not appear on any page.' }],
        },
      ],
      citations: [{ doc_id: 'p3', page: 4, snippet: pages[0].text }],
    },
    paper,
    pages,
  );
  assert.equal(claimSource, CLAIM_SOURCE.pdf_page_text);
  assert.match(claimSourceNotice(claimSource), /PDF-text-derived fallback/);
  const report = validateExtraction(payload, pages);
  assert.ok(report.findings.length >= 1);
  assert.ok(pages[0].text.includes(report.findings[0].evidence[0].quote));
});

test('/ask failure path still yields PDF-text-derived source', () => {
  const pages = [
    {
      page_number: 2,
      text: 'We detect a secondary eclipse depth of 0.15 percent in the infrared band.',
    },
  ];
  const paper = { id: 'p4', title: 'Ask Failed Paper', meta: {} };
  const { payload, claimSource } = buildExtractionFromResearchResult(
    { answer: '', claim_checks: [], citations: [] },
    paper,
    pages,
  );
  assert.equal(claimSource, CLAIM_SOURCE.pdf_page_text);
  assert.match(claimSourceNotice(claimSource), /PDF-text-derived fallback/);
  const report = validateExtraction(payload, pages);
  assert.equal(report.validation?.scientifically_verified, false);
  assert.ok(pages[0].text.includes(report.findings[0].evidence[0].quote));
});

test('PDF-text fallback distributes evidence across later pages', () => {
  const pages = [
    { page_number: 1, text: 'First measured result is 1.1 percent. Second measured result is 1.2 percent. Third measured result is 1.3 percent.' },
    { page_number: 2, text: 'The analysis reports a mass of 2.4 Earth masses from the fitted model.' },
    { page_number: 3, text: 'The follow-up observation measures a period of 3.198 days in the synthetic light curve.' },
  ];
  const { payload, claimSource } = buildExtractionFromResearchResult(
    { answer: '', claim_checks: [], citations: [] },
    { id: 'multi', title: 'Multi-page paper', meta: {} },
    pages,
  );
  assert.equal(claimSource, CLAIM_SOURCE.pdf_page_text);
  const report = validateExtraction(payload, pages);
  const citedPages = new Set(report.findings.flatMap((item) => item.evidence.map((ev) => ev.page_number)));
  assert.deepEqual([...citedPages].sort(), [1, 2, 3]);
  for (const item of report.findings) {
    for (const ev of item.evidence) {
      assert.ok(pages.find((page) => page.page_number === ev.page_number).text.includes(ev.quote));
    }
  }
});

test('PDF-text fallback filters running headers and low-information fragments', () => {
  const pages = [
    { page_number: 1, text: 'Synthetic test paper — not real research | Page 1 A Controlled Test of Seasonal Light-Curve Measurements.\nWe injected a periodic dimming signal with a period of 3.200 days and a nominal depth of 1.20 percent.\nA simple box-shaped transit search recovered a period of 3.198 days.' },
    { page_number: 2, text: 'Synthetic test paper — not real research | Page 2 3.\nAnalysis method We searched trial periods from 2.5 to 4.0 days in increments of 0.001 days.\nFor each trial period, a box-shaped transit template was fitted to the phase-folded flux series.' },
    { page_number: 3, text: 'Synthetic test paper — not real research | Page 3 5.\nIt does not include stellar flares, spot modulation, data gaps, correlated noise, limb darkening, dilution, or uncertainty in stellar radius.\nConclusion In this synthetic example, a signal injected with a period of 3.200 days and depth of 1.20 percent was recovered at 3.198 days and 1.17 percent, respectively.' },
  ];
  const { payload, claimSource } = buildExtractionFromResearchResult(
    { answer: '', claim_checks: [], citations: [] },
    { id: 'fixture', title: 'Synthetic fixture', meta: {} },
    pages,
  );
  assert.equal(claimSource, CLAIM_SOURCE.pdf_page_text);
  const report = validateExtraction(payload, pages);
  const texts = report.findings.map((item) => item.text);
  assert.ok(texts.some((value) => /3\.198 days/.test(value)));
  assert.ok(texts.every((value) => !/Synthetic test paper|Page [123] [35]?$/.test(value)));
  const citedPages = new Set(report.findings.flatMap((item) => item.evidence.map((ev) => ev.page_number)));
  assert.deepEqual([...citedPages].sort(), [1, 2, 3]);
});

test('research summary is shown only when every verification signal passes', () => {
  const quote = 'We find a transit depth of 1.2 percent using Kepler photometry.';
  const verified = researchSummaryDisplay({
    answer: 'The transit depth is 1.2 percent [1].',
    confident: true,
    verification_complete: true,
    warnings: [
      'Selected paper excerpts are used; this may not cover every page.',
    ],
    claim_checks: [
      {
        status: 'supported',
        claim: 'The transit depth is 1.2 percent.',
        evidence: [{ citation: 1, quote }],
      },
    ],
    citations: [
      {
        page: 1,
        title: 'Demo paper',
        supporting_passages: [{ quote }],
      },
    ],
  });
  assert.equal(verified.summary, 'The transit depth is 1.2 percent [1].');
  assert.match(verified.status, /not independent scientific verification/);
  assert.equal(verified.warnings.length, 1);
  assert.deepEqual(verified.citations[0].passages, [quote]);
  assert.equal(verified.claimChecks[0].status, 'supported');

  const unsupported = researchSummaryDisplay({
    answer: 'The transit depth is 1.2 percent [1].',
    confident: false,
    verification_complete: true,
    warnings: ['Some factual statements are unsupported.'],
    claim_checks: [{ status: 'unsupported', claim: 'The transit depth is 1.2 percent.' }],
    citations: [],
  });
  assert.equal(unsupported.summary, null);
  assert.match(unsupported.status, /unsupported/);
  assert.deepEqual(unsupported.warnings, [
    'Some factual statements are unsupported.',
  ]);

  const contradictoryWarning = researchSummaryDisplay({
    answer: 'The transit depth is 1.2 percent [1].',
    confident: true,
    verification_complete: true,
    warnings: ['Some details could not be verified.'],
    claim_checks: [
      {
        status: 'supported',
        claim: 'The transit depth is 1.2 percent.',
        evidence: [{ citation: 1, quote }],
      },
    ],
    citations: [{ page: 1, title: 'Demo paper', supporting_quotes: [quote] }],
  });
  assert.equal(contradictoryWarning.summary, null);

  const mismatchedCitationPassage = researchSummaryDisplay({
    answer: 'The transit depth is 1.2 percent [1].',
    confident: true,
    verification_complete: true,
    warnings: [],
    claim_checks: [
      {
        status: 'supported',
        claim: 'The transit depth is 1.2 percent.',
        evidence: [{ citation: 1, quote }],
      },
    ],
    citations: [
      {
        page: 1,
        title: 'Demo paper',
        supporting_quotes: ['A different passage from the source.'],
      },
    ],
  });
  assert.equal(mismatchedCitationPassage.summary, null);

  const malformed = researchSummaryDisplay({
    answer: 'Unverified answer [1].',
    confident: true,
    verification_complete: true,
    warnings: [],
    claim_checks: [{ claim: 'Claim without a status.' }],
    citations: [],
  });
  assert.equal(malformed.summary, null);
  assert.equal(malformed.claimChecks[0].status, 'malformed');

  const missingWarnings = researchSummaryDisplay({
    answer: 'The transit depth is 1.2 percent [1].',
    confident: true,
    verification_complete: true,
    claim_checks: [
      {
        status: 'supported',
        claim: 'The transit depth is 1.2 percent.',
        evidence: [{ citation: 1, quote }],
      },
    ],
    citations: [
      {
        page: 1,
        title: 'Demo paper',
        supporting_quotes: [quote],
      },
    ],
  });
  assert.equal(missingWarnings.summary, null);

  const incompleteEvidence = researchSummaryDisplay({
    answer: 'The transit depth is 1.2 percent [1].',
    confident: true,
    verification_complete: true,
    warnings: [],
    claim_checks: [
      {
        status: 'supported',
        claim: 'The transit depth is 1.2 percent.',
        evidence: [{ citation: 1, quote }, null],
      },
    ],
    citations: [{ page: 1, title: 'Demo paper', supporting_quotes: [quote] }],
  });
  assert.equal(incompleteEvidence.summary, null);
});

test('quote matching rejects clipped partial quotations', () => {
  const pages = [
    { page_number: 1, text: 'We present a small simulated dataset for testing.' },
  ];
  assert.equal(locateQuoteOnPages('present a small simulated dataset', pages), null);
  assert.deepEqual(
    locateQuoteOnPages('We present a small simulated dataset for testing.', pages),
    { page_number: 1, quote: 'We present a small simulated dataset for testing.' },
  );
});

test('validateExtraction rejects quote not present on the cited page', () => {
  const pages = [{ page_number: 1, text: 'We find a transit depth of 1.2 percent.' }];
  const payload = extractionPayloadFromModel(
    {
      findings: [
        {
          text: 'Transit depth is 1.2 percent.',
          quote: 'We find a transit depth of 1.2 percent.',
          page_number: 1,
        },
      ],
    },
    { title: 'Demo', authors: ['A'] },
  );
  payload.evidence[0].quote = 'This quote is not on the page at all.';
  assert.throws(() => validateExtraction(payload, pages), PaperSchemaError);
});

test('unsupported upstream claim checks are reassessed against exact uploaded-paper pages', () => {
  const paper = { id: 'dossier', title: 'Dossier', meta: {} };
  const result = {
    claim_checks: dossierClaims.map((item) => ({
      status: 'unsupported',
      claim: item.claim,
      evidence: [{ quote: item.quote, citation: 1 }],
    })),
    citations: [{ doc_id: 'dossier', page: 1 }],
  };
  result.claim_checks.forEach((item, index) => {
    result.citations.push({ doc_id: 'dossier', page: dossierClaims[index].page });
    item.evidence[0].citation = index + 2;
  });

  const { payload, claimAssessments, claimSource } =
    buildExtractionFromResearchResult(result, paper, dossierPages);

  assert.equal(claimSource, CLAIM_SOURCE.research_grounded);
  assert.deepEqual(
    claimAssessments.map((item) => item.status),
    [
      'supported_by_uploaded_document',
      'metric_mismatch',
      'contradicted',
      'modelled_counterfactual',
      'metric_mismatch',
    ],
  );
  assert.equal(payload.findings.length, 1);
  assert.equal(claimAssessments[0].page_number, 1);
  assert.equal(claimAssessments[0].independent_source_verification, 'not_performed');
});

test('compound claim checks create distinct assessments without duplicate evidence', () => {
  const quote = 'The signal period was 3.2 days, and the recovered period was 3.198 days.';
  const result = {
    claim_checks: [{
      status: 'unsupported',
      claim: 'The signal period was 3.2 days, and the recovered period was 3.198 days.',
      evidence: [{ quote, citation: 1 }],
    }],
    citations: [{ doc_id: 'paper', page: 1 }],
  };
  const { payload, claimAssessments } = buildExtractionFromResearchResult(
    result,
    { id: 'paper', title: 'Paper', meta: {} },
    [{ page_number: 1, text: quote }],
  );

  assert.equal(claimAssessments.length, 2);
  assert.equal(payload.evidence.length, 1);
});

test('research-gap candidates are page-grounded and explicitly limited to selected corpus', () => {
  const paper = { id: 'dossier', pages: dossierPages };
  const candidates = seedAuthorGapCandidatesFromPages([paper]).map((item) => ({
    ...item,
    evidence: item.evidence.map((evidence) => ({ ...evidence, paper_id: paper.id })),
  }));
  const report = buildGapReport({
    topic: 'Urban canopy cooling',
    searched_sources: ['selected_library'],
    queries: ['canopy cooling'],
    papers: [paper],
    candidates,
  });

  assert.equal(candidates.length, 7);
  assert.ok(report.candidates.every((item) => item.corpus_scope === 'selected_papers_only'));
  assert.ok(report.candidates.every((item) => item.novelty_assessment === 'not_assessed'));
  assert.match(report.limitations.join(' '), /wider literature was not assessed/);
});
