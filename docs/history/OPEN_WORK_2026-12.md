# Open work triage — 2026-12-19 (updated 2026-12-20)

Scope: recommendations only. Nothing was merged, closed, retargeted or pushed to any PR branch.
Base for this document: `main` at `d89ca347`.

## How this was produced (read first)

- Source: GitHub API reads on 2026-12-19, re-read on 2026-12-20 (PR metadata, check-run conclusions, changed-file lists). **Measured** = read directly from GitHub.
- Re-check on 2026-12-20 (**measured**): `main` is still `d89ca347`; no PR in the list below was updated after 2026-12-17, so the CI and mergeability tables are unchanged.
- No repository checkout was available, so **no test, build or lint command was run** for this document. Test counts below are what each PR's own description reports, or what a CI check run concluded.
- CI logs were not opened. The *reason* any check failed is **unknown**; only pass/fail is recorded.
- The file lists for #40 and #33 were returned truncated by the API on 2026-12-19. Statements about those two PRs cover only the part of the diff that was visible, and say so. Claims about #33 in this file were not re-verified on 2026-12-20.
- "Inferred" marks conclusions drawn from the evidence above rather than observed directly.
- Owner decision recorded 2026-12-20: **auth model = guest-only** (no sign-in for anyone; credentials were removed for the open-source release).

## Recommendations

| PR | Title (short) | Draft | Verdict | One-line reason |
|----|---------------|-------|---------|-----------------|
| #45 | Mission Lab repair | yes | **Finish, then merge first** | Only PR based on current `main`; all 3 checks green; fixes a bug that fails every run with an uploaded file. |
| #40 | Paper intelligence + grounding | yes | **Finish — rebuild as a small PR from main** | Conflicts with `main`, 68 commits, no Actions run; diff touches files the description does not list. |
| #33 | Light-curve/spectrum (astronomy.py) | yes | **Finish after #45, rebased; likely split** | Contains all of #32 plus a 737-line module; `supabase` check failing on an old base. |
| #32 | Dataset inspection in Mission Lab | yes | **Supersede (by #33 or its split)** | Its changes are a strict subset of #33. |
| #11 | TrES-2 b transit fit | yes | **Finish (owner-run) or park; do not merge** | Fit never executed; needs a clean environment and data access. |
| #37 | Reproducible experiments on main | no | **Merge after CI re-check** | Superset of #30, based on `main`, its own workflow passed. |
| #30 | Reproducible experiments (stacked) | no | **Supersede (by #37), then close** | Not identical to #37: lacks the alias/integrity hardening; base is a stale feature branch. |
| #38 | Science schema contracts | no | **Merge after #37, trim two docs** | Tests passed; two docs will be stale once #34 is closed and #37 lands. |
| #34 | Routing/acceptance regressions | no | **Close as stale (confirm first)** | Failures were on an older `main`; main-based PRs now pass `npm test`. |
| #42 | Chat auto-scroll fix | no | **Supersede / retarget to main** | Base is #40's branch, so merging it does not reach `main`. |
| #44 | README status/evidence | no | **Supersede (fold into docs rewrite)** | Conflicts with `main`; its "152 tests" figure is out of date. |
| #10 | Google sign-in from iframe | no | **Close** | Owner chose guest-only; it patches a Google flow that `main` does not have. |
| #16 | Public access without sign-in | yes | **Close as superseded (confirm first)** | `main` already uses anonymous sign-in; branch conflicts. Keep its Supabase deployment note (see below). |

## CI and mergeability snapshot (measured, 2026-12-19; unchanged 2026-12-20)

`supabase` = the `Validate workspace` job (`npm ci`, check, test, eval, test:db, build). `dataset-inspection` = the Python science job. "behind" = base commit is older than current `main`.

| PR | Base | mergeable_state | Actions results | Other |
|----|------|-----------------|-----------------|-------|
| #45 | `main` (current) | unstable | supabase ✅, dataset-inspection ✅ | Vercel ✅ |
| #40 | `main` (behind) | **dirty (conflicts)** | **none ran** | Vercel ✅ only |
| #33 | `main` (behind) | dirty | supabase ❌, dataset-inspection ✅ | Vercel ✅ |
| #32 | `main` (behind) | dirty | supabase ❌, dataset-inspection ✅ | Vercel ✅ |
| #11 | `main` (far behind) | unstable | supabase ❌, dataset-inspection ✅ | Vercel ✅ |
| #37 | `main` (behind) | unstable | supabase ❌, test ✅, dataset-inspection ✅ | Vercel ✅ |
| #30 | `feat/science-data-analysis` | unstable | supabase ❌, experiments ✅, dataset-inspection ✅ | Vercel ✅ |
| #38 | `main` (behind) | unstable | supabase ❌, test ✅, dataset-inspection ✅ | Vercel ✅ |
| #34 | `main` (behind) | dirty | supabase ❌, dataset-inspection ✅ | Vercel ✅ |
| #42 | `feat/paper-gap-product-integration` (#40's branch) | unstable | supabase ❌, dataset-inspection ✅ | Vercel ✅ |
| #44 | `main` (behind) | dirty | supabase ✅, dataset-inspection ✅ | Vercel ✅ |
| #10 | `main` (far behind) | dirty | supabase ✅ | Vercel ✅ |
| #16 | `main` (far behind) | dirty | supabase ❌ | Vercel ✅ |

Notes:

- **Inferred:** #40 has no Actions runs because it conflicts with `main`; GitHub does not create the merge ref that `pull_request` workflows run on for a conflicted PR. Rebasing/merging `main` into it should make `validate.yml` start. Not verified.
- **Unknown:** #45 is "unstable" although all three listed checks pass; something else (a commit status, or a check not returned) is not green. Check this before marking it ready.
- Every `supabase` failure above is on a PR whose base is older than the two passing main-based runs (#45, #44). The cause of each failure was not read.

## Per-PR notes

### #45 — Mission Lab repair (finish, merge first)
- Evidence: 16 files; description reports `npm test` 237/237, 79 Python tests passing, 15/15 browser scenarios. Only the CI-run parts are measured here (supabase ✅, dataset-inspection ✅, which now also runs `tests/test_mission_lab_recipes.py` via the edited `python-science.yml`).
- Gaps to close before "ready": the browser suite (`npm run test:browser`) is not in CI and replaces Pyodide with a CPython stand-in, so Pyodide/WASM is still unexercised; `tests/test_workspace.py` cannot be collected without `fastapi`; the "unstable" state above.
- Why first: the worker used `crypto.subtle`, undefined inside the sandboxed blob worker, so every run with an uploaded file failed. **#32/#33 still hash with `crypto.subtle`**, and their Node worker harness passes Node's `webcrypto` into the context, so their runtime tests cannot reveal that bug.

### #40 — Paper intelligence and document-number grounding (finish; rebuild small)
- New implementation files are present on the branch head `e5cc3543`: `frontend/paper-science-workflows.js`, `paper-intelligence-validate.js`, `research-gaps-validate.js`, `document-grounding.js`, plus tests. If the README says the branch lacks implementation files, that statement is out of date or refers to another branch — re-check in the landing PR.
- 14 files changed, but the description lists 6. **Visible part of the diff** also shows:
  - `supabase/functions/_shared/research.js` heavily reformatted (+92/−585). In the visible part the space-weather answer path, the history-based query rewrite, and most of the execution-explanation rules (the rocket-budget guidance) are **removed**. This looks like an unintended revert of features, not a grounding change.
  - `http.js` adds a hard-coded Vercel preview origin to the CORS allow-list.
  - `paper-tools.js` raises per-paper evidence from 3 to 12 pages.
- Document-number grounding lives in `evidence-quality.js` (`guardClaimNumbers` with a strict-document mode, `missingNumbersInEvidence`). It is not tested by any CI run (none ran).
- Recommendation: new branch from `main`; bring over only the new files, the `evidence-quality.js` change and the `paper-workspace.js` button wiring; leave `research.js` and the CORS alias behind unless each change is separately justified. Do not describe it as hosted-accepted.

### #33 / #32 — Mission Lab Python analysis (supersede #32; finish #33 after #45)
- #32 adds a dataset-inspection button and bundles `datasets.py`/`analysis.py` into the worker (`science-modules` message). #33 contains all of that and adds `src/science/astronomy.py` (+737 lines, pure stdlib) with `analyze_light_curve`, `analyze_transit`, `search_transit_period`, `analyze_variability`, `analyze_spectrum`, and tests.
- Overlap with #45: both edit `python-worker.js`, `python-client.js` (same `upload.accept` line), `package.json`, and `python-science.yml` (same `pytest` line). Expect textual conflicts either way.
- XLSX handling differs: #32's inspection installs `openpyxl==3.1.5` through micropip at run time, while #45 reads XLSX with the `python-calamine` wheel bundled with Pyodide (openpyxl only as a CPython fallback). Pick one when rebasing.
- #32 also fixes a real robustness gap #45 does not: `initialize()` caches the in-flight promise and clears it on failure, so a failed package load is retried from scratch. Keep that when its content is carried over.
- Functional overlap is partial, not total: #45 wires recipes for light curve/transit/spectrum (NumPy/SciPy/Astropy); #33's module is not called by any recipe. Decide which spectrum/transit implementation is canonical before merging both.
- Suggested split of #33: (a) science-modules plumbing + inspection UI + the real-Pyodide worker tests (the #32 content), (b) `astronomy.py` + tests + docs. Rebase both on `main` after #45.

### #11 — TrES-2 b fit (finish owner-run, or park)
- Description states the fit has not been executed in a clean environment; no fitted values may be claimed. Needs `batman`/`emcee`, network access to the archive, and the documented commands run by the owner.

### #37 / #30 — Reproducible experiments (merge #37, supersede #30)
- Not identical. #37 adds rejection of parameters that name datasets not declared in the manifest, `used_datasets` provenance, and recomputation of `reproducibility_sha256` on export/load. #30 has none of these.
- Test methods defined in the diff (counted, not run): 12 in #37, 7 in #30. #37's description says "10 passed".
- #37's description says CI has not run on its head; the check runs show its `test` job passed (measured), so that sentence is stale.
- #37's workflow is path-filtered, so it does not run on every PR. Its `supabase` job failed (cause unread).
- #30's base is a stale feature branch (`feat/science-data-analysis`), not `main`.

### #38 — Schema contracts (merge after #37)
- Adds 8 JSON schemas, two test files, a path-filtered workflow. `experiment-result.v1.json` already includes `used_datasets`, matching #37.
- Trim before merging: `docs/WORKSPACE_TEST_FAILURES.md` says the baseline failures are "assigned to PR #34", and `docs/INTEGRATION_READINESS.md` says "#30 should retarget to main". Both statements go stale when #34 closes and #37 lands.

### #34 — Acceptance regressions (close as stale, after one check)
- Its base `7885ea20` is behind `main`; main-based runs (#45, #44) pass the workspace job. **Inferred**, not verified against the diff, that the three failures it fixes no longer exist on `main`. Confirm by running `npm test` on `main` (or reading the latest `main` run) before closing. #38's and #40's descriptions refer to #34 and need updating.

### #42 — Scroll fix (retarget)
- Base is #40's branch, so merging it only changes #40's branch. A branch `fix/chat-answer-scroll-anchor-main` (`9182b204`) exists with no PR; if it is the same 3-line change on `main`, use it. Manual browser verification is still pending per its own description.

### #44 — README status (fold in)
- Conflicts with `main` and states a 152-test result; #45 reports 237. The docs rewrite (STATUS.md + README) should carry its wording and evidence links instead.

### #10 and #16 — Auth history (decided: guest-only, close both)
- `main` only calls `signInAnonymously`, so #10 patches a Google flow that is not on `main`. #16's no-login change appears to have reached `main` by another route (a `feat/guest-first-public-access` branch exists with no PR). Confirm that `main` contains the anonymous-session path before closing #16.
- Keep one thing from #16: its description says **Anonymous Sign-Ins must be enabled in the hosted Supabase project's Authentication settings**, and that each anonymous session is browser/device-specific. That belongs in the README deployment section for anyone self-hosting the open-source release.
- #10's own diagnosis (Supabase hands off to Google with HTTP 302; the 403 arises at Google) is moot under guest-only. Close without merging.
- #17 and #18 are stacked on #16's branch (`#18` → `#17` → `#16`). Closing #16 does not delete the branches, but #17/#18 would then target a closed PR's branch; decide separately whether the design work is wanted.

## Overlap and stacking map

- `main` ← #45 (current), #37, #38, #34, #33, #32, #11, #44, #10, #16, #40.
- #40's branch ← #42 (stacked).
- `feat/science-data-analysis` ← #30 (stacked on a stale branch).
- #16 ← #17 ← #18 (not in this triage; they depend on #16's branch).
- #32 ⊂ #33. #30 ⊂ #37 in intent, #37 is a superset in behaviour.

## Proposed order (proposal only; nothing executed)

1. #45: resolve "unstable", add `test:browser` to CI or document why not, mark ready, merge.
2. #37: re-run on current `main`; merge. Then close #30.
3. #38: trim the two stale docs; merge.
4. New small PR for the #40 content (grounding + paper workflows); close #40 once it lands.
5. Rebase #33 on `main` and split; close #32.
6. Retarget or replace #42; fold #44 into the docs rewrite.
7. Auth (guest-only): close #10 and #16 after confirming `main` has the anonymous path; carry the Supabase "enable Anonymous Sign-Ins" note into the README.
8. Confirm `npm test` on `main`; close #34.
9. #11: owner-run only.

## Related items outside the requested list

- Other open PRs not triaged: #17, #18, #27 (foundations on stacked branches), #35 (50-question evaluation audit — evaluation files were deliberately not touched).
- About 45 branches exist; several (`fix/eval-*`, `docs/*`, `codex/*`, `tmp-write-access-check`) have no open PR. A branch cleanup pass is worth scheduling after the PRs above are resolved.

## Decisions

1. ~~Auth model~~ — **decided 2026-12-20: guest-only.** Task 2 becomes: remove or rewrite every README/docs claim of Google sign-in, password reset and email accounts; keep anonymous sessions; make account (data) deletion work for guests (type `DELETE`), with a Settings button and tests.
2. Open: which spectrum/transit implementation is canonical (#45 recipes vs #33 `astronomy.py`).
3. Open: whether #34's three fixes are already on `main` (one `npm test` run answers it).
