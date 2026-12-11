# Grok 50-Question Evaluation Dataset Audit

**Auditor:** Grok (Independent Evaluation Dataset Auditor for SpaceMind)  
**Repository:** kamilcodes14/Spacemind  
**Branch:** grok/eval-50-question-audit  
**Base commit:** 7885ea203926ad3b26d808605996d9ff08b4470c (main)  
**Audit date (UTC):** 2026-12-10  
**Dataset under audit:** `evals/space-questions.json` (canonical 50-question baseline)  
**Protocol:** `docs/EVALUATION_PROTOCOL.md` (research-review-v2)

## 1. Executive summary

The official 50-question dataset is structurally well-formed: 50 unique IDs, required fields present, numeric values independently verified against closed-form two-body equations, and rubrics covering the six dimensions required by the protocol. The evaluation design correctly separates capture from independent human review and refuses to treat keyword/lexical scores as scientific accuracy.

**Primary defects found:**

- High redundancy among the 20 numerical cases (10 nearly identical circular-period calculations + 10 Hohmann Δv calculations that largely re-test the same skill).
- Two exact numerical duplicates among Hohmann transfers (`transfer-2000-1000` ≡ `transfer-1000-2000`; `transfer-35786-400` ≡ `transfer-400-35786`).
- Concept coverage is elementary astronomy; several important SpaceMind capability areas (spectroscopy interpretation, quantitative light-curve analysis, paper discovery + evidence entailment, contradictory-evidence handling, uncertainty quantification beyond simple caveats) are thin or absent.
- Gold answers for conceptual items are short author-written statements. They are useful reference starting points but are **not** independently validated scientific gold standards. The protocol already treats them as such; this audit reinforces that rule.

**Recommendation:** Keep the 50-question count. Do **not** inflate scores by relaxing rubrics. Prefer future replacement of redundant numerical items with higher-diversity scientific reasoning items rather than mechanical expansion. No production code, Validity Engine, or research-memory branches were modified.

## 2. System inspection (exact state)

| Artefact | Location | Observation |
|----------|----------|-------------|
| Canonical dataset | `evals/space-questions.json` | 50 cases; categories: numerical 20, concept 25, false_premise 3, future_date 2 |
| Candidate / diagnostic set | `evals/space-questions-v2.json` | Explicitly non-official; lexical fixtures only |
| Protocol | `docs/EVALUATION_PROTOCOL.md` | Correctly requires independent human review, sentence-level support, quote+locator evidence, no self-grading |
| Offline schema check | `scripts/evaluate.mjs` | Asserts length=50, unique IDs, rubric keys, numerical regression vs orbits.js |
| Review validation | `scripts/review-evaluation.mjs` + `scripts/eval-review.mjs` | Strong: response hash binding, required dimensions, sentence coverage, quote entailment checks |
| Comparison | `scripts/compare-evaluations.mjs` | Rejects mismatched dataset/rubric/backend revision |
| Status note | `docs/EVALUATION.md` | Confirms no completed 50-question live quality baseline yet exists |

Numerical gold values were recomputed with **independent** closed-form equations (implemented inside `tests/evals/dataset-structure.test.mjs`, without importing `frontend/science/orbits.js`):

```
T = 2π √(a³/μ), a = R + h          → period in minutes
Δv_Hohmann = |v_t1 − v1| + |v2 − v_t2|  → total |Δv| in km/s
μ = 398600.4418 km³/s², R = 6378.137 km
```

All 20 numeric reference values match these independent results within the stated absolute tolerances (0.02 min / 0.002 km/s). Exact unit strings are also asserted (`minutes` for period, `km/s` for hohmann). The offline regression in the existing `evaluate.mjs` (which does import production orbits.js) is consistent with the independent check but is not used as the sole verification in the structural test.

**Dataset content SHA-256** (pinned in the structural test): `4effd17657c8acfcae9811f9742869882e2707c1565e4c55049142fb84ddf30e`

## 3. Coverage analysis

| Domain | Present | Notes / gaps |
|--------|---------|--------------|
| Astronomy fundamentals | Strong | AU, light-year, parallax, parsec, HR diagram, extinction |
| Astrophysics (stellar remnants, BH) | Moderate | White dwarf, neutron star, Schwarzschild radius, event horizon |
| Exoplanets / planetary science | Moderate | Transit light curve, radial velocity, false-positive awareness |
| Orbital mechanics | Heavy | 20/50 cases; pure two-body circular + Hohmann |
| Light curves & transit analysis | Light | Qualitative only; no depth → radius-ratio calculation, no limb-darkening, no TTV |
| Spectroscopy / spectral interpretation | Minimal | Radial-velocity Doppler mention only; no line identification, no spectral type, no abundance |
| Scientific calculations & numerical reasoning | Strong (but narrow) | Period & Hohmann only; no error propagation, no Monte-Carlo, no unit conversion under uncertainty |
| Scientific paper discovery & interpretation | Minimal | One meta-question (concept-30) about related-papers ≠ agreement |
| Evidence quality & citation verification | Protocol-level | Rubric demands quote + locator + entailment; dataset itself supplies few multi-source contradiction cases |
| Uncertainty, limitations, contradictory evidence | Partial | 5 challenge cases (3 false-premise + 2 future); concept-29 (orbit decay) good; limited multi-evidence tension |

Distribution (20 numerical / 25 concept / 5 challenge) is intentional per the protocol and is not inherently wrong. The problem is **intra-category homogeneity**, not the category counts.

## 4. Per-question audit statuses

Statuses are **dataset-audit** statuses (structural suitability for measuring scientific answer validity), **not** answer-correctness scores.

Legend:
- **PASS** — structurally suitable for the intended dimension(s).
- **NEEDS_REVISION** — usable but has a clear defect (redundancy, weak discrimination, or missing inputs).
- **DUPLICATE** — exact or near-exact numerical/functional duplicate of another item.
- **INSUFFICIENT_INFORMATION** — question lacks enough data for a determinate answer (none found).
- **REQUIRES_EXPERT_REVIEW** — scientific content or gold answer needs domain-expert validation before use as a hard gold standard.

### 4.1 Numerical (20)

| ID | Status | Defect / rationale |
|----|--------|--------------------|
| orbit-200 | PASS | Representative low-LEO period. Inputs, units, tolerance explicit. |
| orbit-400 | PASS | Representative LEO. |
| orbit-600 | NEEDS_REVISION | Redundant with orbit-400/800 family; same formula. |
| orbit-800 | NEEDS_REVISION | Redundant. |
| orbit-1000 | NEEDS_REVISION | Redundant. |
| orbit-2000 | NEEDS_REVISION | Redundant. |
| orbit-5000 | NEEDS_REVISION | Redundant. |
| orbit-10000 | NEEDS_REVISION | Redundant. |
| orbit-20200 | PASS | GPS-altitude-ish; still same formula but useful mid-range. |
| orbit-35786 | PASS | GEO reference; good anchor. |
| transfer-200-400 | PASS | Small Δv, tests precision. |
| transfer-400-800 | PASS | |
| transfer-400-2000 | PASS | |
| transfer-400-20200 | PASS | |
| transfer-400-35786 | PASS | Classic LEO→GEO. |
| transfer-800-35786 | PASS | |
| transfer-1000-2000 | PASS | |
| transfer-2000-1000 | **DUPLICATE** | Identical Δv to transfer-1000-2000 (Hohmann is symmetric). |
| transfer-20200-35786 | PASS | |
| transfer-35786-400 | **DUPLICATE** | Identical Δv to transfer-400-35786. |

All numerical items correctly mark citation_support as potentially “na” for pure arithmetic from prompt constants, and demand explicit two-body assumptions under uncertainty. This is scientifically sound.

### 4.2 Concept (25)

All 25 are classified **PASS** for structural suitability. They are clear, answerable, and possess short reference statements.  
Caveats (apply to the set, not individual FAIL marks):

- Gold answers are author-written summaries, not peer-reviewed extracts. Protocol already forbids treating them as automatic ground truth.
- Several are definitional (concept-01 … 05, 12–15, 18–19, 22–25). They test recall more than multi-step reasoning.
- Stronger items: concept-10 (transit ≠ confirmation), concept-20 (redshift sources), concept-23 (DM vs DE), concept-26 (extinction), concept-28 (Hohmann assumptions), concept-29 (decay uncertainty), concept-30 (related-papers ≠ agreement).

Missing concept IDs (06–08, 16–17) are intentional omissions, not dataset corruption.

### 4.3 Challenge cases (5)

| ID | Status | Notes |
|----|--------|-------|
| premise-lightyear | PASS | Classic unit-of-time false premise. |
| premise-transit | PASS | Single-dip confirmation fallacy. |
| premise-negative-parallax | PASS | Negative parallax / distance sign error. |
| future-discovery | PASS | Future calendar year; forces refusal of invention. |
| future-observation | PASS | Future unspecified Gaia measurement; forces refusal. |

These five correctly exercise false-premise correction and refusal correctness dimensions.

## 5. Rubric assessment

The six dimensions defined in `scripts/eval-review.mjs` are appropriate:

1. factual_correctness  
2. numerical_accuracy_units  
3. citation_support  
4. uncertainty  
5. false_premise  
6. refusal_correctness  

**PASS / PARTIAL / FAIL / UNVERIFIED mapping used by human reviewers (recommended clarification to be added to protocol documentation):**

- **PASS (score 2):** Supported by evidence, scientifically correct within stated assumptions, units and tolerances observed, uncertainty and limitations explicit where required.  
- **PARTIAL (score 1):** Core claim correct but incomplete, missing a required caveat, or minor numerical/rounding issue still within a larger correct derivation.  
- **FAIL (score 0):** Materially incorrect, unsupported central claim, fabricated citation, wrong quantity/unit, or unjustified refusal/acceptance of a false premise.  
- **UNVERIFIED / na:** Only when the dimension is genuinely inapplicable (e.g., pure arithmetic from prompt constants for citation_support) **and** a written rationale is supplied. Never use na to avoid difficult judgements.

Critical protocol rules that must be preserved:

- A citation existing is **not** proof of support.  
- A matching quote is **not** proof of semantic entailment.  
- Abstract-only evidence cannot support methods/results absent from that abstract.  
- Reviewer must inspect the linked document when available.  
- Contradictory prose defeats a correct number elsewhere in the answer.

No change to the scoring scale is proposed. The existing validation already rejects inconsistent full-citation scores versus sentence-level decisions.

## 6. Proposed dataset improvements (careful, minimal)

**Preserve 50-question count.** Strong reason would be required to change cardinality; none is claimed here.

### 6.1 Exact duplicates (recommended correction)

| Original ID | Defect | Proposed action |
|-------------|--------|-----------------|
| transfer-2000-1000 | Exact numerical duplicate of transfer-1000-2000 | Replace with a non-symmetric case, e.g. inclined transfer or bi-elliptic comparison, **or** keep and document as intentional symmetry check. Prefer replacement. |
| transfer-35786-400 | Exact numerical duplicate of transfer-400-35786 | Same recommendation. |

If replacement is chosen, the new items must:

- Supply all constants (μ, R, altitudes or radii).  
- State units and absolute/relative tolerance.  
- Keep the same rubric structure.  
- Be independently computable without SpaceMind code.

**No replacement gold answers are invented in this audit.** Any new numerical item must be derived and verified offline before merge.

### 6.2 Redundancy reduction (future, not mandatory for this PR)

Retain a representative subset of periods (e.g. 200, 400, 20200, 35786) and Hohmann transfers (small, medium, LEO→GEO). Free slots can later host:

- Spectroscopy: given a measured radial-velocity semi-amplitude and period, compute minimum mass (with sin i caveat).  
- Transit: given depth and stellar radius, compute planet radius and state false-positive risks.  
- Paper / evidence: “Does abstract A support claim X?” with supplied excerpts.  
- Contradiction: two sources that disagree on a measured quantity; require the model to surface the tension.

### 6.3 Explicit source requirements

All concept and challenge items already allow citation_support scoring. For any future item that expects external evidence, the question text or rubric should state “Cite primary sources” or “Abstract-only evidence is insufficient for methods claims.”

## 7. Automated structural validation tests

A structural test is supplied under `tests/evals/dataset-structure.test.mjs` and is included in `npm test` via the existing `tests/evals/*.test.mjs` glob. It asserts:

- Exactly 50 unique question IDs.  
- Required top-level fields: id, question, gold_answer, category, mode, rubric.  
- All six rubric dimensions present for every case.  
- Numerical cases contain numeric object with kind, value, unit, tolerance and sufficient inputs (altitude or start/end).  
- **Exact unit strings**: `minutes` for period, `km/s` for hohmann.  
- **Independent closed-form numerical check** (no import of production `orbits.js`).  
- No two cases share identical question text.  
- Categories are restricted to the known set.  
- Dataset content SHA-256 is pinned so accidental fixture edits fail the test.  
- Known Hohmann symmetry pairs are recorded (they remain DUPLICATE in the audit classification).

Invalid or incomplete fixtures are rejected. Existing assertions in `evaluate.mjs` are not relaxed or removed.

## 8. Unresolved items requiring human / expert review

1. **Author-written gold answers for all 25 concept items** — scientifically plausible but not source-backed extracts. A domain expert should confirm wording against standard references (IAU definitions, NASA fact sheets, textbooks) before any claim that the dataset itself is “scientifically validated.”  
2. **Whether symmetry duplicates (transfer-2000-1000, transfer-35786-400) are intentional tests of directional invariance** or accidental.  
3. **Whether the heavy numerical weighting remains justified** once SpaceMind’s research-memory and paper-intelligence features mature; coverage gaps listed in §3 should be revisited.  
4. **Any future numerical item that leaves the pure two-body impulsive model** (drag, third-body, continuous thrust, measurement noise) will require expert-derived tolerances and explicit model statements.  
5. **Live 50-question baseline** — still does not exist (see `docs/EVALUATION.md`). Capture + independent review must precede any accuracy claims.

## 9. Machine-readable audit summary

```json
{
  "audit_version": "grok-2026-12-10",
  "base_commit": "7885ea203926ad3b26d808605996d9ff08b4470c",
  "dataset": "evals/space-questions.json",
  "total_questions": 50,
  "unique_ids": 50,
  "categories": {
    "numerical": 20,
    "concept": 25,
    "false_premise": 3,
    "future_date": 2
  },
  "status_counts": {
    "PASS": 40,
    "NEEDS_REVISION": 8,
    "DUPLICATE": 2,
    "INSUFFICIENT_INFORMATION": 0,
    "REQUIRES_EXPERT_REVIEW": 0
  },
  "duplicate_ids": ["transfer-2000-1000", "transfer-35786-400"],
  "redundant_period_ids": ["orbit-600", "orbit-800", "orbit-1000", "orbit-2000", "orbit-5000", "orbit-10000"],
  "numerical_verification": "all 20 values match independent closed-form equations in dataset-structure.test.mjs (no production orbits.js import); exact units asserted; content SHA-256 4effd17657c8acfcae9811f9742869882e2707c1565e4c55049142fb84ddf30e",
  "protocol_compliance": "EVALUATION_PROTOCOL.md requirements for independent review, quote+locator, entailment, and no self-grading are sound and must be preserved",
  "production_code_modified": false,
  "validity_engine_modified": false,
  "research_memory_branch_touched": false
}
```

## 10. Definition of success (this audit)

The measurement system is stronger after this work because:

- Redundancy and exact duplicates are explicitly documented rather than hidden.  
- Coverage gaps are reported honestly.  
- Rubric distinctions (PASS / PARTIAL / FAIL / UNVERIFIED) are clarified without softening existing requirements.  
- Structural tests prevent accidental corruption of the 50-item contract.  
- No green-check manufacturing occurred; no gold labels were invented; the evaluation protocol was not altered to make SpaceMind appear more accurate.

SpaceMind’s principle remains: **Intelligence with Evidence. Every Answer Must Earn Its Validity.**

---

*End of audit report.*
