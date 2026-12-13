# Scientific answer-quality rubric (proposal v1)

Status: **proposal, not yet piloted.** It has not been tested on real SpaceMind answers, and inter-rater agreement is
unmeasured (see section 8). Nothing here is implemented in code.

## 1. Principles

1. **Claims are rated, not answers.** An answer is a set of claims. Rate each *material* claim (one that would change
   a reader's conclusion if wrong). Background statements may be rated more lightly.
2. **Status comes from gates, not from an average.** Each claim gets a rating on eight dimensions. Status is then set
   by rules in section 4; the lowest gate wins. There is **no composite score and no AI confidence percentage**. A
   model's self-reported confidence is not evidence and is never an input.
3. **Weakest material claim sets the answer's headline.** Report the distribution (for example "4 SUPPORTED, 1
   TENTATIVE, 1 UNVERIFIED") and name the weakest material claim.
4. **Status describes evidence, not truth.** VERIFIED means "the recorded evidence meets the bar below", not "certainly
   true".
5. **Default is UNVERIFIED.** Moving up requires named evidence and a named assessor.

## 2. Dimensions (rate each material claim)

Scale: **0 Fail**, **1 Weak**, **2 Adequate**, **3 Strong**, or **N/A** with a one-line reason. "Anchors" say what each
level looks like.

| ID | Dimension | 0 Fail | 1 Weak | 2 Adequate | 3 Strong |
| --- | --- | --- | --- | --- | --- |
| D1 | **Scientific correctness**: consistent with the cited work and established knowledge | Contradicts a primary source or basic physics | Plausible but unchecked against a primary source | Matches primary or well-established secondary sources | Matches primary sources and an independent check (e.g. recomputation) |
| D2 | **Evidence quality and traceability** | No citation, or quote not on cited page | Quote exists, but only an abstract, or relevance not checked by a person | Quote on the cited page, entailment checked by a named person, source identified (DOI/URL/version) | As 2, plus bound to the source version (hash/extraction version) and primary data or full text |
| D3 | **Numerical accuracy** | Wrong number, unit or order of magnitude | Right number but unit, rounding or provenance unclear | Value, unit and uncertainty all match the source | As 2, plus independently recomputed within stated tolerance |
| D4 | **Appropriate uncertainty** | Point value with none, where the source gives one | Generic hedging ("may", "some") with no size or direction | Uncertainty reported as in the source; model dependence and limitations named | As 2, plus says what would change the conclusion |
| D5 | **Contradictory evidence** | Known credible contradiction omitted | No search for contradictions recorded | Contradictions searched, found ones disclosed | Contradictions disclosed, weighed, and the resolution explained |
| D6 | **Source independence** | One underlying study counted as several | Independence assumed, not checked | Distinct studies; preprint/journal pairs and shared datasets counted once | As 2, plus different groups, instruments or methods |
| D7 | **Reproducibility** | Cannot be re-derived from what is recorded | Partial: inputs named, code or versions missing | Inputs, versions, retrieval date and method recorded; rerun possible | Rerun by someone else gives the same result within tolerance |
| D8 | **No overstatement**: wording strength does not exceed evidence strength | Claims proof, causation, detection or consensus the evidence does not give | Slightly stronger than evidence (e.g. "shows" for a single preprint) | Wording matches evidence | Wording is calibrated and states its scope |

**Overstatement checklist (D8):** correlation written as causation; "detected" for "consistent with"; one study as
"established"; preprint written as peer-reviewed; sample or model result generalised beyond its range; "confirmed",
"proves", "no evidence" for "not tested".

## 3. Claim types

Every claim is typed as in Research Memory: **FACT**, **INTERPRETATION** or **HYPOTHESIS**. Only a FACT can be rated
SUPPORTED or VERIFIED. INTERPRETATION and HYPOTHESIS are capped at TENTATIVE, however much evidence is attached.

## 4. Status definitions and hard gates

| Status | Meaning | Requires |
| --- | --- | --- |
| **UNVERIFIED** | Not established by recorded evidence | Default. Applies if any gate G1 trips. |
| **TENTATIVE** | Some traceable, human-checked support, but not enough to rely on | D2 ≥ 2. Weakness elsewhere is allowed but disclosed. Wording must be provisional. |
| **SUPPORTED** | Independent evidence agrees, nothing known contradicts it | All of: D1, D2, D3, D4, D5, D6, D8 ≥ 2 · at least **2 independent source groups** (or one official dataset plus a documented derivation) · at least one non-preprint source · no unresolved contradiction · numbers match |
| **VERIFIED** | Highest bar: reviewed, reproduced, contradiction-checked | Everything for SUPPORTED, **plus**: D5 ≥ 2 with a recorded search for contradictions · D7 = 3 (independently rerun) · D4 ≥ 2 with limitations listed · reviewer is a **named human different from the assessor** · reviewed after evidence retrieval |
| **CONTRADICTED** | Credible independent evidence opposes the claim and is not explained away | The best available independent evidence refutes the claim, or the supporting evidence is shown to be unsound. Show both sides. |

**Hard gates (a gate caps the status regardless of ratings):**

| Gate | Trigger | Cap |
| --- | --- | --- |
| G1 | Quotation cannot be found on the cited page, or no citation | UNVERIFIED |
| G2 | Number or unit does not match the source (beyond stated rounding) | TENTATIVE until corrected |
| G3 | Credible contradiction unresolved | TENTATIVE **and flag CONTESTED** |
| G4 | Supporting sources share an underlying study, dataset or authors' work | Count them as one group |
| G5 | Assessment made only by a model (no named human) | TENTATIVE |
| G6 | Evidence is only preprints or unreviewed sources | TENTATIVE (can reach SUPPORTED only with an official dataset or an independent reproduction) |
| G7 | Evidence is only an abstract (for claims about methods or detailed results) | TENTATIVE |
| G8 | D8 = 0 (overstated) | Cannot exceed TENTATIVE; fix the wording or rate the claim at what the evidence supports |
| G9 | Claim type is INTERPRETATION or HYPOTHESIS | TENTATIVE |
| G10 | D7 < 3 | Cannot be VERIFIED |

**CONTESTED is a flag, not a sixth status**, so the five-status vocabulary is preserved. It marks TENTATIVE claims
with unresolved opposing evidence and must be shown beside the status. (If the project later prefers a `contested`
status, G3 is the only rule that changes.)

## 5. What can be checked automatically and what needs a person

| Check | Automatable? | Existing mechanism |
| --- | --- | --- |
| Quote present on the cited page (G1, part of D2) | Yes | Research Memory `excerpt_verified`; Validity Engine span check (after fix V1) |
| Number/unit extraction and comparison (D3, G2) | Partly (flag, then human confirms) | `guardClaimNumbers` in `evidence-quality.js` |
| Duplicate source identity (D6, G4) | Partly (DOI/URL/hash) | View reports a distinct-source **upper bound** |
| Quote **entails** the claim (D2) | **No**, needs a named person | Not covered by any current tool |
| Contradiction search quality (D5) | **No** | Not covered |
| Reproducibility rerun (D7) | Partly (rerun a script) | Python science modules |
| Overstatement (D8) | **No** (a model can flag candidates, a person decides) | Not covered |

## 6. Per-claim scoring sheet

```
Claim ID / type (FACT|INTERPRETATION|HYPOTHESIS):
Claim text (as shown to the reader):
Material? (Y/N):
Evidence: source group | identifier | page | quote located (Y/N) | publication status
D1 _  D2 _  D3 _  D4 _  D5 _  D6 _  D7 _  D8 _     (0-3 or N/A + reason)
Gates tripped: G_ ...      Flags: CONTESTED (Y/N)
Status: VERIFIED | SUPPORTED | TENTATIVE | CONTRADICTED | UNVERIFIED
Assessor (named): ___  Reviewer (named, if VERIFIED): ___   Date: ___
One-line justification for the lowest dimension:
```

## 7. Illustrative examples (invented numbers, for teaching the mechanics only)

1. *"Planet Q has a radius of 1.2 R_J [one preprint, abstract only]."* G6 and G7 both cap at **TENTATIVE**, even if
   the number matches. Wording must say "a preprint reports".
2. *"Planet Q has a radius of 1.2 R_J [two papers]"*, where the second reuses the first's dataset. G4 makes them one
   group, so SUPPORTED is unavailable; the claim is **TENTATIVE**, or SUPPORTED only if one is peer-reviewed and
   the reanalysis is independent enough to document.
3. *"Planet Q has an atmosphere"*, with one detection paper and one paper reporting that the signal is
   instrumental. G3: **TENTATIVE + CONTESTED**. If the second paper is shown to be correct and the first retracts,
   the claim becomes **CONTRADICTED**.
4. *"The measured period is 2.47 days"* where the source says 2.47 ± 0.05 and the answer drops the uncertainty:
   D4 = 0. The claim cannot reach SUPPORTED until the uncertainty is stated.

## 8. Use and validation

- **Pilot before trusting it.** Two reviewers independently rate 20–30 real answers, then compare. Track
  disagreement per dimension and revise anchors where agreement is poor. Until then the rubric is a structured
  checklist, not a measurement.
- **Calibration set.** Keep a small fixed set of answers with agreed ratings; re-rate it after any rubric change.
- **Reporting.** Publish the status distribution and the gates tripped. Do not publish a single "quality score".
- **Relationship to other work.** This rubric consumes the 50-question evaluation output; it does not change that
  pipeline, which is owned elsewhere. It maps onto Research Memory (claim type, stance, `excerpt_verified`,
  distinct-source bound) and onto the Validity Engine's statuses; the review (`VALIDITY_ENGINE_REVIEW.md`) lists
  where the engine currently falls short of these gates (V2, V3, V4, V5, V12).
- **Known limits.** The rubric cannot detect a claim that is wrong in a way no cited source reveals, and it depends on
  reviewer expertise in astronomy. VERIFIED is intentionally hard to reach.
