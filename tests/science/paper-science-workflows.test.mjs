import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStructuredJson,
  extractionPayloadFromModel,
  MAX_LIBRARY_SELECTION,
} from '../../frontend/paper-science-workflows.js';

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
