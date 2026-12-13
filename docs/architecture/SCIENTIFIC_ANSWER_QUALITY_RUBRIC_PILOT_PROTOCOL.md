# Pilot protocol: scientific answer-quality rubric (proposal)

Status: **proposal.** The rubric (`SCIENTIFIC_ANSWER_QUALITY_RUBRIC.md`) is **not** an approved scoring standard, and this protocol has **not been run**.
No answer data exists in this document and none may be invented for the pilot. No live evaluation is triggered by this protocol.

## 1. Purpose
Find out whether two independent trained reviewers apply the rubric consistently to **real** SpaceMind answers, and where its anchors, gates or
status rules are ambiguous. The pilot tests the rubric, not any model, and results must not be used to rank systems.

## 2. Decisions required from the approver before starting
| Item | Proposed default |
| --- | --- |
| Reviewers (2, independent) | astronomy or physics background; named by role; not authors of the answers under review |
| Adjudicator for disagreements | a third person who is not the rubric author |
| Answer source | existing real answers supplied by their owners (e.g. stored outputs from the evaluation pipeline once its owners release them, or user chats with consent and removal of personal data); **no new generation** |
| Sample size | 24 answers (allowed range 20–30) |
| Success thresholds | section 7 proposals, to be fixed before any data is seen |

## 3. Sampling
- Draw the sample **before** reviewers see anything, using a recorded random seed and a stated sampling frame (list of eligible answers, with counts).
- Stratify by question type: numerical; comparative; current-state; conceptual; contradictory literature; outside available sources. Aim for at least 3 per stratum, and record any stratum that cannot be filled.
- Record the answer mode (paper-grounded, web, science tool) as metadata, hidden from reviewers.
- Keep 3 further real answers outside the sample for reviewer training.

## 4. Materials and blinding
- Freeze the rubric version (file commit SHA) for the whole pilot. No rubric edits during scoring.
- Each reviewer receives, per answer: the question, the answer as shown to a user, its citations, and the cited source text or page snapshots. Not shown: the system, model or variant, any automatic status or confidence, the other reviewer's work.
- Randomise presentation order independently for each reviewer.

## 5. Procedure
1. **Training (about 60 minutes):** both reviewers read the rubric together and score the 3 training answers *separately*, then discuss anchors. Do not discuss pilot answers.
2. **Claim extraction:** a facilitator who is not a reviewer lists the material claims of each answer once and freezes the list, so agreement measures *rating*, not claim extraction. Check extraction agreement separately on a subsample of 6 answers by having a second person extract independently.
3. **Independent scoring:** each reviewer completes the per-claim sheet (rubric section 6) for every claim: D1–D8, gates tripped, CONTESTED flag, status, and one-line justification for the lowest dimension. Time-box 40 minutes per answer. Allow a fixed 15-minute search for contradictions and record the queries.
4. **No communication** between reviewers until both have submitted all sheets. Sheets are time-stamped.
5. **Adjudication:** compare sheets; the adjudicator resolves each disagreement and writes the reason. Keep the original independent scores unchanged.
6. **Debrief:** reviewers list anchors or gates they found ambiguous, and any case the rubric could not rate.

## 6. Data to record (one row per claim per reviewer)
`answer_id, claim_id, claim_type, reviewer_id, D1..D8 (0–3 or NA), gates (G1..G10), contested (Y/N), status, minutes_spent, queries_run, note`; plus per answer: stratum, mode, seed, rubric SHA. Use pseudonymous answer and reviewer ids. Strip personal data from any user chat before it reaches reviewers.

## 7. Analysis (to be fixed before data are seen)
- **Status agreement:** percent exact agreement and Cohen's kappa over the five statuses; weighted kappa over the ordered levels UNVERIFIED < TENTATIVE < SUPPORTED < VERIFIED (CONTRADICTED reported separately).
- **Dimension agreement:** weighted kappa and percent within one point for each of D1–D8; N/A usage rates.
- **Gate agreement:** per-gate agreement for G1–G10.
- **Critical errors:** every disagreement involving VERIFIED versus anything lower, and every two-level disagreement, listed individually.
- **Leniency:** which reviewer rates higher, per dimension.
- **Uncertainty:** report bootstrap confidence intervals. With 20–30 answers they will be wide; say so rather than quoting a point estimate alone.
- **Proposed thresholds (conventions, for the approver to confirm or change):** weighted kappa on status of at least 0.60 to proceed without changing anchors; below 0.40 revise anchors and repeat on a fresh sample; between those, revise the dimensions with the lowest agreement. Any unresolved VERIFIED-versus-lower split blocks use of VERIFIED until the anchor is fixed.

## 8. Outputs and what the pilot cannot show
- A pilot report: sample description, agreement statistics with intervals, list of ambiguities, proposed anchor changes. The rubric remains a **proposal**; only the approver can change its status.
- The pilot cannot show that ratings are *correct*, only that they are *consistent*; it cannot validate the rubric on question types or sources absent from the sample.
- A revised rubric needs a fresh sample, not a re-scoring of the same answers.

## 9. Boundaries
This protocol does not run, modify or depend on the 50-question evaluation pipeline, and does not alter any other agent's branch. It uses answers only if and when their owners provide them.
