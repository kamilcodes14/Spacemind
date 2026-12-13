import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGapReport,
  assessSearchCoverage,
  ResearchGapValidationError,
  seedAuthorGapCandidatesFromPages,
  quoteSupportsDescription,
} from '../../supabase/functions/_shared/research-gaps-validate.js';

const papers = [
  {
    id: 'p1',
    pages: [
      {
        page_number: 2,
        text: 'A key limitation is the small sample size. Future work needs larger samples across the sky. The instrument was calibrated daily.',
      },
    ],
  },
];

test('explicit author gap can be evidence_backed', () => {
  const report = buildGapReport({
    topic: 'Sample size in transit surveys',
    searched_sources: ['arxiv', 'ads'],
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
  assert.equal(report.coverage_assessment.status, 'documented_search');
});

test('single source is insufficient_search (parity with Python min_sources=2)', () => {
  const c = assessSearchCoverage({
    searched_sources: ['user_library'],
    queries: ['q'],
    papers_considered: 3,
  });
  assert.equal(c.status, 'insufficient_search');
  assert.ok(c.reasons.some((r) => /Fewer than 2/.test(r)));
});

test('empty sources and queries never look like documented external search', () => {
  const c = assessSearchCoverage({
    searched_sources: [],
    queries: [],
    papers_considered: 2,
  });
  assert.equal(c.status, 'insufficient_search');
});

test('limitation_derived cannot be evidence_backed', () => {
  assert.throws(
    () =>
      buildGapReport({
        topic: 'T',
        searched_sources: ['arxiv', 'scholar'],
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
        searched_sources: ['arxiv', 'ads'],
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

test('seed: generic limitation is limitation_derived, not explicit_author_gap', () => {
  const seeds = seedAuthorGapCandidatesFromPages(papers);
  const lim = seeds.find((s) => /limitation is the small sample/i.test(s.description));
  assert.ok(lim);
  assert.equal(lim.type, 'limitation_derived');
  assert.equal(lim.classification_basis, 'tentative_inference');
  const fut = seeds.find((s) => /Future work needs larger samples/i.test(s.description));
  assert.ok(fut);
  assert.equal(fut.type, 'explicit_author_gap');
});

test('token overlap parity uses //4 threshold for longer descriptions', () => {
  assert.equal(
    quoteSupportsDescription(
      'future work needs larger samples across the sky survey completeness',
      'Future work needs larger samples across the sky.',
    ),
    true,
  );
  assert.equal(
    quoteSupportsDescription('black hole spin measurement', 'Future work needs larger samples'),
    false,
  );
});
