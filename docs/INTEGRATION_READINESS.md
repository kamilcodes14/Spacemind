# Integration readiness — Paper Intelligence, Experiments, Gap Finder

This document coordinates Grok-owned foundations with Claude 2 (Research Memory / Validity)
and Kamil Claude (Mission Lab). It does not authorize edits to those branches.

## 1. Paper Intelligence → Research Memory

| Contract | Schema / field |
|----------|----------------|
| Page extraction | `spacemind.paper-pages.v1` (`sha256`, `pages[]`) |
| Validated extraction | `spacemind.paper-intelligence.v1` |
| Literature hits | `spacemind.literature-search.v1` |
| Inaccessible sources | `spacemind.inaccessible-source.v1` |

**Ownership:** Grok validates structure and page-grounded evidence. Claude 2 owns storage,
user scoping, retrieval UX, and memory linking.

**Persistence needs (hosted, not in these PRs):** owner-scoped rows for papers, page text
hashes, evidence spans, provider search logs, inaccessible-source records. No fabricated
abstracts.

**Missing hosted functionality:** Edge Function orchestration, upload pipeline, Memory UI.

## 2. Research Gap Finder → Validity Engine

| Contract | Schema / field |
|----------|----------------|
| Gap report | `spacemind.research-gap-report.v1` |
| Coverage | `coverage_assessment.status` ∈ `insufficient_search` \| `limited_by_inaccessible_sources` \| `documented_search` |
| Candidate status | always `candidate_not_confirmed_novelty` |

**Ownership:** Grok validates evidence-backed candidates. Claude 2 Validity must never treat
a candidate as a supported scientific claim without independent human review.

**Rule:** `coverage_context` and `coverage_assessment` describe search documentation only.

## 3. Reproducible Experiments → Mission Lab

| Contract | Schema / field |
|----------|----------------|
| Manifest | `spacemind.experiment-manifest.v1` |
| Result | `spacemind.experiment-result.v1` |
| Bundle export | `spacemind.experiment-bundle.v1` |

**Ownership:** Grok owns allow-listed deterministic execution (`descriptive_statistics`,
`pearson_correlation`, `ordinary_least_squares`). Kamil Claude owns Mission Lab UI and
Pyodide workspace; must not introduce a second Python execution engine for these ops.

**Persistence needs:** store manifests, result provenance hashes, dataset SHA-256 refs,
exported bundles. Dataset bytes remain separate.

## 4. Shared fixtures

JSON Schema fixtures live under `schemas/spacemind/`. Fixture presence tests:
`tests/test_schema_fixtures.py`.

## 5. Integration blockers

1. PR #30 should retarget base to `main` (analysis/datasets already identical on main).
2. Hosted APIs and Supabase migrations are not part of these foundation PRs.
3. Validity / Memory / Mission Lab branches must consume schemas without forking validators.
4. No OCR, arbitrary code execution, or autonomous novelty claims in these modules.
