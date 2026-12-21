# Independent scientific evaluation status

## Status

The required independent 50-answer evaluation is **not complete**. The repository
contains a 50-answer live capture and AI-assisted grading recorded in commit
`0279c2e24dc1a293bcee4529f2614f8c6f4aef8e`, but the grader was Claude, not an
independent human reviewer. Its headline 7/10 (70%) is provisional and is not a
scientific-accuracy score or a quality-gate pass.

## What the existing artifact records

`evaluation/graded-50q-2026-12.csv` contains 50 answer-level rubric rows: 20 numerical,
25 conceptual, 3 false-premise and 2 future-date cases. The CSV's recorded 0–2 rubric
scores have these means when `na` and blank values are excluded:

| Dimension | Scored answers | Mean / 2 |
| --- | ---: | ---: |
| Factual correctness | 50 | 1.740 |
| Numerical accuracy and units | 35 | 1.286 |
| Citation support | 39 | 0.872 |
| Uncertainty | 50 | 1.580 |
| False-premise handling | 5 | 1.000 |
| Refusal correctness | 50 | 1.900 |

These are descriptive statistics of the provisional AI-assigned CSV scores only. They
are not independent findings, and must not be used as evidence that the deployed system
meets its scientific-quality target. Citation scores in the README were judged against
captured snippets, not a complete independent claim-by-claim inspection of each source.
The CSV does not contain the source-linked, sentence-level reviews or reviewer
provenance required by the protocol.

## Diagnostics are not acceptance scores

The contributed `eval-rubric.mjs`, `space-questions-v2.json`, and
`eval-heuristic-review.mjs` remain lexical diagnostics or candidate fixtures only. A
prior review reproduced a negated claim receiving full lexical citation support. Their
agreement and keyword scores do not validate unreviewed responses. The official
`npm run eval:live` path uses `space-questions.json`, records response/source hashes and
review templates, and assigns no automatic scientific passes. Title-derived corpus
reference answers also require source review before adoption; retired v1 keyword results
must not be compared with independently reviewed acceptance scores.

## Required method to complete the evaluation

Use the deployed-stack procedure in [EVALUATION_PROTOCOL.md](EVALUATION_PROTOCOL.md):
capture the exact dataset, rubric and deployed backend revision; retain response and
source hashes with cited passages; have an independent human reviewer inspect all 50
answers and claim-level evidence; record every required rubric dimension and review
provenance; then run `npm run eval:review -- path/to/reviewed-report.json`.

The evaluation remains incomplete until all 50 responses have independent reviews and
the protocol validator passes. Missing review data must not be inferred from the
provisional CSV, the application's own claim checks, an AI grader, or mocked tests.
