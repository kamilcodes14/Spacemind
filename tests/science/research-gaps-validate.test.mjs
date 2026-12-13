import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGapReport,
  assessSearchCoverage,
  ResearchGapValidationError,
  seedAuthorGapCandidatesFromPages,
} from '../../supabase/functions/_shared/research-gaps-validate.js';

const papers = [
  {
    id: 'p1',
    pages: [
      {
        page_number: 2,
        text: 'A key limitation is the small sample size. Future work needs larger samples across the sky.',
      },
    ],
  },
];

test('explicit author gap can be evidence_backed', () => {
  const report = buildGapReport({
    topic: 'Sample size in transit surveys',
    searched_sources: ['library'],
    search_date: '2026-12-13',
    queries: ['transit sample size'],
    papers,
    candidates: [
      {
        description: 'Future work needs larger samples across the sky.',
        type: 'explicit_author_gap',
        evidence_strength: 'moderate',
        classification_basis: 'evidence_backed',
        evidence: [
          {
            paper_id: 'p1',
            page_number: 2,
            quote: 'Future work needs larger samples across the sky.',
          },
        ],
      },
    ],
  });
  assert.equal(report.candidates[0].scientifically_verified, false);
  assert.equal(report.candidates[0].classification_basis, 'evidence_backed');
  assert.equal(report.schema, 'spacemind.research-gap-report.v1');
});

test('limitation_derived cannot be evidence_backed', () => {
  assert.throws(
    () =>
      buildGapReport({
        topic: 'T',
        searched_sources: ['library'],
        queries: ['q'],
        search_date: '2026-12-13',
        papers,
        candidates: [
          {
            description: 'Small sample size limits the survey completeness claim.',
            type: 'limitation_derived',
            classification_basis: 'evidence_backed',
            evidence: [
              {
                paper_id: 'p1',
                page_number: 2,
                quote: 'A key limitation is the small sample size.',
              },
            ],
          },
        ],
      }),
    ResearchGapValidationError,
  );
});

test('unrelated quote rejected', () => {
  assert.throws(
    () =>
      buildGapReport({
        topic: 'T',
        searched_sources: ['library'],
        queries: ['q'],
        search_date: '2026-12-13',
        papers,
        candidates: [
          {
            description: 'Need infrared spectroscopy of host stars.',
            type: 'explicit_author_gap',
            evidence: [
              {
                paper_id: 'p1',
                page_number: 2,
                quote: 'A key limitation is the small sample size.',
              },
            ],
          },
        ],
      }),
    ResearchGapValidationError,
  );
});

test('insufficient search coverage', () => {
  const c = assessSearchCoverage({ searched_sources: [], queries: [], papers_considered: 0 });
  assert.equal(c.status, 'insufficient_search');
});

test('seed author gaps from pages', () => {
  const seeds = seedAuthorGapCandidatesFromPages(papers);
  assert.ok(seeds.length >= 1);
  assert.equal(seeds[0].type, 'explicit_author_gap');
});
