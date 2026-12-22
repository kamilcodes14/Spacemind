import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateExtraction,
  comparePapers,
  PaperSchemaError,
  claimSupportedByQuote,
} from '../../supabase/functions/_shared/paper-intelligence-validate.js';

const pages = [{ page_number: 1, text: 'We find a transit depth of 1.2 percent. Future work needs larger samples.' }];

test('validateExtraction accepts evidence-backed finding', () => {
  const out = validateExtraction(
    {
      metadata: { title: 'Demo', authors: ['A'] },
      evidence: [{ page_number: 1, quote: 'We find a transit depth of 1.2 percent.' }],
      findings: [{ text: 'Transit depth is 1.2 percent.', evidence_indices: [0] }],
    },
    pages,
  );
  assert.equal(out.schema, 'spacemind.paper-intelligence.v1');
  assert.equal(out.validation.scientifically_verified, false);
  assert.equal(out.findings[0].evidence[0].page_number, 1);
});

test('unrelated quote cannot support finding', () => {
  assert.throws(
    () =>
      validateExtraction(
        {
          metadata: { title: 'Demo', authors: ['A'] },
          evidence: [{ page_number: 1, quote: 'Future work needs larger samples.' }],
          findings: [{ text: 'Transit depth is 1.2 percent.', evidence_indices: [0] }],
        },
        pages,
      ),
    PaperSchemaError,
  );
});

test('missing evidence rejected', () => {
  assert.throws(
    () =>
      validateExtraction(
        {
          metadata: { title: 'Demo', authors: ['A'] },
          evidence: [{ page_number: 1, quote: 'We find a transit depth of 1.2 percent.' }],
          findings: [{ text: 'Transit depth is 1.2 percent.', evidence_indices: [] }],
        },
        pages,
      ),
    PaperSchemaError,
  );
});

test('compare requires validated records and keeps verified false', () => {
  const one = validateExtraction(
    {
      metadata: { title: 'A', authors: ['A'] },
      evidence: [{ page_number: 1, quote: 'We find a transit depth of 1.2 percent.' }],
      findings: [{ text: 'Transit depth is 1.2 percent.', evidence_indices: [0] }],
    },
    pages,
  );
  const two = validateExtraction(
    {
      metadata: { title: 'B', authors: ['B'] },
      evidence: [{ page_number: 1, quote: 'We find a transit depth of 1.2 percent.' }],
      findings: [{ text: 'Transit depth is 1.2 percent.', evidence_indices: [0] }],
    },
    pages,
  );
  const cmp = comparePapers([one, two]);
  assert.equal(cmp.scientifically_verified, false);
});

test('token overlap requires substantial claim coverage', () => {
  assert.equal(claimSupportedByQuote('transit depth percent', 'transit depth of 1.2 percent'), true);
  assert.equal(claimSupportedByQuote('black hole spin', 'Future work needs larger samples'), false);
  assert.equal(
    claimSupportedByQuote(
      'A box-shaped transit search recovered a period of 3.198 days',
      'The box-shaped template is a simplification of a physical transit light curve.',
    ),
    false,
  );
  assert.equal(
    claimSupportedByQuote(
      'The injected transit depth was 0.0120 in fractional flux equivalent to 1.20 percent',
      'The transit search used a box-shaped template to identify periodic dips.',
    ),
    false,
  );
});

test('claim support rejects reversed directional polarity while accepting a matching claim', () => {
  const claim = 'The transit depth increased to 1.2 percent.';
  assert.equal(
    claimSupportedByQuote(claim, 'The transit depth decreased to 1.2 percent.'),
    false,
  );
  assert.equal(
    claimSupportedByQuote(
      'The transit depth decreased to 1.2 percent.',
      'The transit depth did not decrease to 1.2 percent.',
    ),
    false,
  );
  assert.equal(
    claimSupportedByQuote(claim, 'The transit depth increased to 1.2 percent.'),
    true,
  );
  assert.equal(
    claimSupportedByQuote(
      'The transit depth increased to 1.2 percent.',
      'The transit depth did not decrease to 1.2 percent.',
    ),
    true,
  );
});
