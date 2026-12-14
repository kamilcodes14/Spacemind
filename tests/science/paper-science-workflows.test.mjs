import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStructuredJson,
  extractionPayloadFromModel,
  MAX_LIBRARY_SELECTION,
  EXPLANATION_STYLES,
  buildExtractionQuestion,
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
    () =>
      extractionPayloadFromModel(
        { findings: ['depth is 1%'] },
        { title: 'T' },
      ),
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
  assert.deepEqual(payload.findings[0].evidence_indices, [0]);
});

test('library selection limit is explicit', () => {
  assert.equal(MAX_LIBRARY_SELECTION, 6);
});

test('parseStructuredJson rejects empty and non-json', () => {
  assert.throws(() => parseStructuredJson(''), /Empty model response/);
  assert.throws(() => parseStructuredJson('not json at all'), /not valid structured JSON/);
});

test('extractionPayloadFromModel rejects invalid page numbers', () => {
  assert.throws(
    () =>
      extractionPayloadFromModel(
        {
          findings: [
            {
              text: 'Transit depth is 1.2 percent.',
              quote: 'We find a transit depth of 1.2 percent.',
              page_number: 0,
            },
          ],
        },
        { title: 'Demo' },
      ),
    /page_number/,
  );
});

test('extractionPayloadFromModel rejects missing quote', () => {
  assert.throws(
    () =>
      extractionPayloadFromModel(
        {
          findings: [
            {
              text: 'Transit depth is 1.2 percent.',
              page_number: 1,
            },
          ],
        },
        { title: 'Demo' },
      ),
    /quote/,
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
  // Mutate quote so it no longer matches the page body.
  payload.evidence[0].quote = 'This quote is not on the page at all.';
  assert.throws(() => validateExtraction(payload, pages), PaperSchemaError);
});


test('Simple and Technical explanation choices produce distinct instructions', () => {
  assert.deepEqual(EXPLANATION_STYLES, ['simple', 'technical']);
  const simple = buildExtractionQuestion('Demo paper', 'simple');
  const technical = buildExtractionQuestion('Demo paper', 'technical');
  assert.match(simple, /plain language for a general reader/);
  assert.match(technical, /precise scientific terminology/);
  assert.match(simple, /exact substring from evidence/);
  assert.match(technical, /exact substring from evidence/);
  assert.throws(() => buildExtractionQuestion('Demo paper', 'casual'), /Choose either Simple or Technical/);
});
