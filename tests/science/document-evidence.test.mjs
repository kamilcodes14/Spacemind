import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExtractionFromResearchResult } from '../../frontend/paper-science-workflows.js';
import {
  assessDocumentClaim,
  validateExtraction,
} from '../../supabase/functions/_shared/paper-intelligence-validate.js';
import { verifyClaims } from '../../supabase/functions/_shared/evidence.js';
import {
  seedAuthorGapCandidatesFromPages,
  buildGapReport,
} from '../../supabase/functions/_shared/research-gaps-validate.js';
import {
  dossierPages,
  dossierClaims,
} from './fixtures/evidence-intelligence-dossier.mjs';

const paper = { id: 'dossier', title: 'Test upload' };
const ids = ['C01', 'C02', 'C04', 'C07', 'C09'];
const page = (page_number, text) => ({ page_number, text });

test('C01/C02/C04/C07/C09 survive missing model output and cannot cite the claim table', () => {
  const table = dossierClaims
    .map((row, i) => ids[i] + ' | ' + row.claim + ' | assess')
    .join('\n');
  const pages = dossierPages.map((p) =>
    p.page_number === 6 ? page(6, table + '\n' + p.text) : p,
  );
  const result = buildExtractionFromResearchResult(
    { claim_checks: [null, {}], citations: 'bad' },
    paper,
    pages,
  );
  const checks = result.claimAssessments;
  assert.deepEqual(
    checks.map((c) => c.label),
    ids,
  );
  assert.deepEqual(
    checks.map((c) => c.status),
    [
      'supported_by_uploaded_document',
      'metric_mismatch',
      'contradicted',
      'modelled_counterfactual',
      'metric_mismatch',
    ],
  );
  assert.deepEqual(
    checks.map((c) => c.page_number),
    [1, 2, 2, 4, 5],
  );
  for (const c of checks) {
    assert.equal(c.independent_source_verification, 'not_performed');
    assert.equal(c.scientifically_verified, false);
    assert.ok(pages[c.page_number - 1].text.includes(c.quote));
  }
  const report = validateExtraction(result.payload, pages);
  assert.ok(report.supplemental.length >= 3);
  assert.ok(report.evidence.every((s) => s.page_number !== 6));
});

test('whitespace normalization recovers original line wraps and reports missing and OCR pages', () => {
  const quote = 'The measured orbital period was\n  3.2 days.';
  const pages = [page(2, quote), page(3, '')];
  const result = buildExtractionFromResearchResult(
    {
      citations: [{ doc_id: paper.id, page: 2, supporting_passages: [null] }],
      claim_checks: [
        {
          text: 'The measured orbital period was 3.2 days [1].',
          evidence: [null, { citation: 1, quote: quote.replace(/\s+/g, ' ') }],
        },
      ],
    },
    { ...paper, meta: { page_count: 4, ocr: { pages: [2] } } },
    pages,
  );
  assert.equal(result.payload.evidence[0].quote, quote);
  assert.equal(
    result.claimAssessments[0].verdict,
    'supported_by_uploaded_document',
  );
  assert.match(result.pageWarnings.join(' '), /OCR.*2.*1, 3, 4/);
});

test('unrelated, absent and wrong-document citations cannot produce a positive verdict', () => {
  const { claim, quote } = dossierClaims[0];
  const result = buildExtractionFromResearchResult(
    {
      citations: [{ doc_id: 'other', page: 1 }],
      claim_checks: [
        { claim, evidence: [{ citation: 1, quote }] },
        { claim: 'The survey measured lunar gravity.' },
        { claim, evidence: [{ quote, citation: 9 }] },
      ],
    },
    paper,
    dossierPages,
  );
  assert.deepEqual(
    result.claimAssessments.map((c) => c.verdict),
    Array(3).fill('insufficient_evidence'),
  );
});

test('opposing passages on separate pages block a supported verdict', () => {
  const claim = 'The transit depth increased to 1.2 percent.';
  const pages = [
    page(2, claim),
    page(4, claim.replace('increased', 'decreased')),
  ];
  const result = buildExtractionFromResearchResult(
    { claim_checks: [{ claim, evidence: [{ quote: claim }] }] },
    paper,
    pages,
  );
  const check = result.claimAssessments[0];
  assert.equal(check.verdict, 'insufficient_evidence');
  assert.deepEqual(
    check.conflicting_evidence.map((e) => e.page_number),
    [2, 4],
  );
  assert.equal(result.payload.findings.length, 0);
});

test('reversed entities, units, rounding and observation windows cannot inherit support', () => {
  for (const [claim, quote] of [
    ['Mars orbits Earth.', 'Earth orbits Mars.'],
    ['The transit period was 4 days.', 'The transit period was 4 hours.'],
    ['The measured mass is about 0.01 kg.', 'The measured mass is 0.09 kg.'],
    [
      'Parks were approximately 0.9 °C cooler during nighttime.',
      dossierClaims[0].quote,
    ],
  ])
    assert.notEqual(
      assessDocumentClaim(claim, quote).status,
      'supported_by_uploaded_document',
    );
});

test('one malformed verifier row does not discard a checked neighbor or grant confidence', async () => {
  const requests = [];
  const result = await verifyClaims(
    'Mars has polar ice [1]. The Sun is a star [2].',
    [{ snippet: 'Mars has polar ice.' }, { snippet: 'The Sun is a star.' }],
    async (messages) => {
      requests.push(JSON.parse(messages[1].content).claims.map((c) => c.id));
      return requests.length === 1
        ? JSON.stringify({
            claim_checks: [
              null,
              {
                id: 0,
                status: 'supported',
                evidence: [{ citation: 1, quote: 'Mars has polar ice.' }],
              },
            ],
          })
        : 'bad';
    },
  );
  assert.deepEqual(requests, [[0, 1], [1]]);
  assert.equal(result.complete, false);
  assert.deepEqual(
    result.claims.map((c) => c.status),
    ['supported', 'unverified'],
  );
});

test('limitations retain evidence and all seven gaps keep exact provenance and scope', () => {
  const quote = 'The study was limited by sample size.';
  const pages = [page(1, quote)];
  const report = validateExtraction(
    {
      metadata: { title: 'Test' },
      evidence: [{ page_number: 1, quote }],
      limitations: [{ text: quote, evidence_indices: [0] }],
    },
    pages,
  );
  assert.equal(report.limitations[0].evidence[0].quote, quote);
  const papers = [{ ...paper, pages: dossierPages }];
  const gaps = buildGapReport({
    topic: 'Cooling',
    papers,
    candidates: seedAuthorGapCandidatesFromPages(papers),
  });
  assert.deepEqual(
    gaps.candidates.map((c) => c.evidence[0].page_number),
    [6, 6, 7, 7, 7, 7, 7],
  );
  for (const c of gaps.candidates) {
    assert.ok(c.rationale && c.novelty_assessment === 'not_assessed');
    const e = c.evidence[0];
    assert.ok(dossierPages[e.page_number - 1].text.includes(e.quote));
  }
});

test('wrapped PDF gap cues preserve verbatim text and exclude the preceding table column', () => {
  const text =
    '| assess\nFuture work should quantify winter cooling. Cooling in low-canopy areas remains\nunresolved.';
  const papers = [{ id: 'dossier', pages: [page(7, text)] }];
  const candidates = seedAuthorGapCandidatesFromPages(papers);
  const report = buildGapReport({ topic: 'Cooling', papers, candidates });
  assert.equal(report.candidates.length, 2);
  assert.ok(report.candidates[0].description.startsWith('Future work'));
  assert.match(report.candidates[1].evidence[0].quote, /remains\nunresolved/);
  assert.match(report.candidates[1].description, /remains unresolved/);
  assert.notEqual(
    report.candidates[0].rationale,
    report.candidates[1].rationale,
  );
});
