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
} from '../../frontend/paper-science-workflows.js';
import {
  validateExtraction,
  PaperSchemaError,
} from '../../supabase/functions/_shared/paper-intelligence-validate.js';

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

test('buildExtractionFromResearchResult grounds claim_checks against pages', () => {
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
  const payload = buildExtractionFromResearchResult(result, paper, pages);
  const report = validateExtraction(payload, pages);
  assert.equal(report.validation?.scientifically_verified, false);
  assert.ok(report.findings.length >= 1);
  assert.equal(report.findings[0].evidence[0].page_number, 1);
  assert.ok(pages[0].text.includes(report.findings[0].evidence[0].quote));
});

test('buildExtractionFromResearchResult falls back to PDF page text when AI claims missing', () => {
  const pages = [
    {
      page_number: 3,
      text: 'We observe a flux decrease of 0.8 percent during the primary eclipse event.',
    },
  ];
  const paper = { id: 'p2', title: 'Fallback Paper', meta: {} };
  const payload = buildExtractionFromResearchResult(
    { answer: '', claim_checks: [], citations: [] },
    paper,
    pages,
  );
  const report = validateExtraction(payload, pages);
  assert.ok(report.findings.length >= 1);
  assert.equal(report.findings[0].evidence[0].page_number, 3);
  assert.ok(pages[0].text.includes(report.findings[0].evidence[0].quote));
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
