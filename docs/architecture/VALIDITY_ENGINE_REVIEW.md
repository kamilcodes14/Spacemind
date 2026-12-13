# Review: Validity Engine foundation (`feat/validity-engine-foundation`)

Reviewed read-only at commit `7391dfe` (`src/science/validity.py`, `tests/test_science_validity.py`, base `7885ea2`).
The branch was not modified. Its own 15 tests pass (`pytest tests/test_science_validity.py`: 15 passed). The probes
below were run in a throwaway worktree against the unmodified code.

## What it does well

- It states its scope honestly: it checks that a quotation exists at a declared page; it does not infer entailment,
  truth or novelty, and says so in every record (`validity_notes`).
- `unverified` is the default. Any other status needs a named assessor, timestamp and basis.
- Statuses are never computed from citation counts or a model score.
- Provenance inputs are validated (HTTPS URLs, DOI format, SHA-256 format, timezone-aware timestamps, bounded sizes).

## Findings (reproduced)

| # | Finding | Evidence | Severity |
| --- | --- | --- | --- |
| V1 | **Offset bug.** Offsets are computed on `page_text.casefold()` but applied to the original text. Casefolding changes length for ligatures (`ﬁ`, `ﬂ`, common in extracted PDF text) and `ß`. | Page `"The ﬁnal ﬂux ... We detect an atmosphere."`: returned offsets 39-62 slice `' detect an atmosphere.'`, and the engine **rejects its own offsets** ("outside the referenced page"). | High (traceability) |
| V2 | **`verified` is easy to obtain.** It needs one supporting source (the weaker `supported` needs two), and free-text `verification_method` and `reviewer`. The reviewer is not checked against `assessed_by`. | `assessed_by="model"`, `reviewer="model"`, `verification_method="read it"`, one source: accepted as `verified`. | High (validity) |
| V3 | **Contradictions do not constrain status.** `verified`, `supported` and `tentative` are accepted while contradicting evidence is attached. There is no `contested` state. | A claim with one supporting and one contradicting quotation was recorded as `verified`. | High |
| V4 | **Source independence is a string comparison.** "Two distinct sources" means two different `source_id` strings. `build_claim_record` never uses `validate_source_record`, so it does not know DOI, publication status, or content hash. | A preprint and its journal version (identical text, ids `arxiv:1` and `doi:10.1/x`) satisfied `supported`. | High |
| V5 | **Publication status is ignored.** Preprints, `secondary_reporting` and `unknown` sources count the same as peer-reviewed or official-dataset sources toward `supported` and `verified`. | n/a (by construction: source records are not consulted). | Medium |
| V6 | **Trivial quotations pass.** Minimum quote length is 8 characters, so a generic phrase such as "the data" is accepted as supporting evidence. | `verify_evidence_span(... quote="the data")` returned `quote_match: True`. | Medium |
| V7 | **Stored quote is the caller's text, not the source's.** Matching is case-insensitive but the record keeps the caller's casing. | Quote `"WE DETECT AN ATMOSPHERE"` was stored as typed although the page reads `"We detect an atmosphere"`. | Low |
| V8 | **False negatives on extracted text.** No whitespace normalisation: a quote that spans a line break in the extracted text is rejected. | `"We detect an atmosphere"` vs page text `"We detect\nan atmosphere"`: rejected. | Low (safe direction) |
| V9 | **Timestamps are not sanity-checked.** `assessed_at` may be in the future and need not follow `retrieved_at`. | `assessed_at="2999-01-01T00:00:00Z"` accepted. | Low |
| V10 | **Quote is not bound to the source version.** `content_sha256` exists on source records but evidence spans do not carry or check it, so a later re-extraction can silently move or change a cited page. | By construction. | Medium |
| V11 | **Uncertainty is stated, not represented.** The notes correctly say status is not a probability, but there is no structured place for the size or direction of an effect, uncertainty intervals, sample, or whether a limitation weakens a particular claim. `limitations` may be empty even for `verified`. | By construction. | Medium |
| V12 | **Vocabulary gap with Research Memory.** The engine has no FACT / INTERPRETATION / HYPOTHESIS notion, so a hypothesis can be marked `verified`. | By construction. | Medium |

## Answers to the review questions

- *Does evidence genuinely support claims?* Not established by this engine, by design. It proves a quotation is on a
  page (modulo V1); whether the quotation supports the claim rests entirely on a human assessment whose quality is not
  checked (V2).
- *Are quotations and page references traceable?* Mostly, once V1 is fixed. Page numbers are indices into the
  extractor's page list, not the printed page labels; that should be documented. V10 leaves a version gap.
- *Is VERIFIED too easy?* Yes (V2, V3, V5). It is easier to obtain than `supported`, ignores contradictions and
  ignores source quality.
- *Are independence and contradictory evidence handled?* Independence: no (V4). Contradictions: recorded but not
  allowed to change or block a status (V3).
- *Is uncertainty honest?* The wording is honest. The data model gives little room to express it (V11).

## Recommended changes (for the Validity Engine owner; none applied here)

1. Fix V1: search a normalised copy of the page and map offsets back to the original, or normalise with NFKC and
   a character-offset map. Add a regression test with a ligature page. Return the **source's** text span, not the
   caller's casing (V7). Normalise whitespace so wrapped lines match (V8).
2. Make `verified` strictly stronger than `supported`: at least two independent sources, no unresolved contradicting
   evidence, a `reviewer` who differs from `assessed_by` and is a named human, plus a non-empty `limitations` list
   (even "none identified, because ..."). Reject placeholder values.
3. Add a `contested` status, and refuse `verified`, `supported` and `tentative` while contradicting evidence is
   unresolved unless a recorded resolution explains why.
4. Require evidence to reference validated source records. Compute independence from DOI, version-of relationships
   (preprint/journal pairs), shared authors or shared underlying dataset, and let a reviewer mark sources as
   dependent. Count only independent groups.
5. Make publication status matter: do not let `preprint`, `secondary_reporting` or `unknown` alone reach `verified`,
   and show source quality next to each status.
6. Raise the minimum quote length, reject quotations that match many places on the page, and bind each span to the
   source's `content_sha256` and extractor version.
7. Reject future timestamps and require `assessed_at >= retrieved_at`.
8. Add structured uncertainty (effect size and interval, sample, method caveats) before any quantitative claim can
   be `verified`.
9. Integrate with Research Memory: only `FACT` claims may be `verified`; `HYPOTHESIS` and `INTERPRETATION` stay at
   `tentative` or below. Share one vocabulary and one DOI/URL policy (this branch accepts `https://doi.org/...` and
   HTTPS only; the claims schema stores a bare DOI and accepts http or https), and consider storing the engine's
   validated record in `research_claim_evidence.provenance`.

## Reproducing the probes

From a checkout of the validity branch, run a Python session that imports `src.science.validity`:

```python
pages={'A':{1:'The ﬁnal ﬂux of TrES-2 b is 0.9 mag. We detect an atmosphere.'}}
ev=verify_evidence_span({'source_id':'A','page_number':1,'quote':'We detect an atmosphere'},pages)
print(ev['start_char'],ev['end_char'],repr(pages['A'][1][ev['start_char']:ev['end_char']]))   # V1
```

---

## Re-verification — 2026-12-13

**Scope and method.** Read-only. The probes were re-run in a throwaway worktree against the unmodified engine. No
engine code was changed, and none of the nine recommendations was implemented (approval is still pending).

**Is the engine on main?** No. `src/science/validity.py` exists only on `feat/validity-engine-foundation`, whose tip
is still `7391dfe5c3b1ef7fcf213b3c3b3c6728340fd454` (unchanged since the original review). Main (`4c1cdc7`) has
`paper_intelligence.py`, `papers.py` and `research_gaps.py`, which contain their own evidence rules. Those were **not**
reviewed here. Every finding below therefore applies to the validity branch, and would only apply to main once that
branch is merged.

**Branch's own tests:** `pytest tests/test_science_validity.py`: 15 passed (re-run today).

| # | Re-run today at `7391dfe` | Result | Status | Severity |
| --- | --- | --- | --- | --- |
| V1 | Ligature page, quote "We detect an atmosphere" | Offsets 39-62 slice `' detect an atmosphere.'`; engine **rejects its own offsets** ("outside the referenced page") | Reproduced | High |
| V2 | `verified`, 1 supporting source, `assessed_by="model"`, `reviewer="model"`, `verification_method="read it"`, `limitations=[]` | Accepted as `verified` | Reproduced | High |
| V3 | 1 supporter + 1 contradictor | `verified` and `tentative` **accepted** (`supported` was rejected only for lacking a 2nd supporter) | Reproduced | High |
| V3b | 2 supporters + 1 contradictor, status `supported` | **Accepted**: the contradiction does not constrain `supported` either | Reproduced (new, closes a gap in the V3 probe) | High |
| V4 | Preprint and journal copy with identical text, ids `arxiv:1` / `doi:10.1/x` | `supported` accepted (counted as two independent sources) | Reproduced | High |
| V5 | `validate_source_record` is referenced 0 times inside `build_claim_record` | Source records, hence publication status, are never consulted | Confirmed by code reading | Medium |
| V6 | Quote `"the data"` (8 characters) | `quote_match: True` | Reproduced | Medium |
| V7 | Quote `"WE DETECT AN ATMOSPHERE"` | Stored as typed, not as the page reads | Reproduced | Low |
| V8 | Quote spanning a line break | Rejected ("not found") | Reproduced (safe direction) | Low |
| V9 | `assessed_at="2999-01-01T00:00:00Z"` | Accepted | Reproduced | Low |
| V10 | Evidence spans carry no `content_sha256` | By construction | Confirmed by code reading | Medium |
| V11 | No structured uncertainty fields; `limitations` may be empty even for `verified` (shown in V2) | By construction | Confirmed | Medium |
| V12 | A claim titled "HYPOTHESIS: ..." recorded as `verified`; record has no claim-type field | Accepted | Reproduced | Medium |

**Corrections to the original review.** None of the severities changed. One clarification: V3 originally implied a
single probe covered all three statuses. It covered `verified` and `tentative`; `supported` is covered by V3b.

**Vocabulary note.** Recommendation 3 proposes a `contested` *status*. The answer-quality rubric
(`SCIENTIFIC_ANSWER_QUALITY_RUBRIC.md`) instead treats `CONTESTED` as a *flag* so the five-status vocabulary
(VERIFIED / SUPPORTED / TENTATIVE / CONTRADICTED / UNVERIFIED) stays intact. This needs a decision before either is
implemented.
