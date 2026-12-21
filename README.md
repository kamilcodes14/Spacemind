# SpaceMind

> **Research-quality progress (provisional): 6.5/10 → 7/10 → 8/10.** The initial 22-question sample received 6.5/10, followed by 7/10 on the full 50-question evaluation. After substantial improvements to evidence verification, deterministic scientific calculations, research-paper analysis and PDF/OCR workflows, SpaceMind has a **provisional post-improvement assessment of 8/10**. This is an engineering-informed reassessment, **not a completed fresh 50-question retest**. The same 50 questions must be captured and graded again before 8/10 can be reported as a measured retest score.

## Status and evidence

| Area | Status | Evidence |
| --- | --- | --- |
| Local regression checks | measured: 236 automated Node tests pass at commit `d89ca34`; syntax and static build pass. Earlier records of 136, 149 and 152 tests are historical. These checks measure software regressions, not scientific accuracy. | [Earlier 152-test record](docs/NASA_LIVE_DATA.md), [workstream record](docs/WORKSTREAM_REPORT.md) |
| Hosted research and excerpt checks | implemented-not-measured for general answer accuracy; a bounded live smoke test exposed a numerical inconsistency and raw-TeX rendering defect, not a passing accuracy result | [Browser acceptance and defect record](validation/browser-2026-10-29/README.md), [historical acceptance limits](docs/history/REMAINING_PHASES_2026-10-25.md) |
| Retrieval benchmark | implemented-not-measured; example prompts have no gold labels, dense/hybrid arms skip without embeddings, and no retrieval-quality metrics are established | [Dataset card](benchmarks/retrieval/DATASET_CARD.md), [workstream evidence](docs/WORKSTREAM_REPORT.md), [tests](tests/evals/retrieval-benchmark.test.mjs) |
| Numeric catalogue labels | implemented-not-measured; tests use synthetic mocked provider responses; live claim-verifier acceptance and browser rendering are not verified | [Scope and limits](docs/CATALOGUE_VERIFIER.md), [tests](tests/supabase/catalogue.test.mjs) |
| 50-question evaluation | **Complete: 50/50 live answers captured and AI-graded by Claude. Headline provisional grade: 7/10 (70%).** This is an AI-assessed result, not independent human verification; the quality gate is not met. Detailed rubric results and limitations are below. | [Evaluation protocol](docs/EVALUATION_PROTOCOL.md), [historical blocker](docs/history/REMAINING_PHASES_2026-10-25.md), [progress details](#research-quality-evaluation-status) |
| Signed-in/browser acceptance | measured for specific login, execution, export, persistence and provider paths; incomplete overall. NASA Live Data has separate bounded production evidence. | [29 October browser evidence and remaining gates](validation/browser-2026-10-29/README.md), [30 October NASA evidence and limits](docs/NASA_LIVE_DATA.md) |

SpaceMind is a private, signed-in AI research workspace for exploring scientific questions with cited web and paper sources, organizing conversations and papers into projects, and running reproducible Python calculations in the browser. It also provides live NASA/NOAA data tools and reproducibility exports. It is an active research-software project built to make research workflows, sources and calculations traceable and reproducible. Its citations provide source references for users to inspect; as with any AI-assisted research tool, citation presence alone does not guarantee that every source supports every claim. General answer accuracy, retrieval quality and full end-to-end acceptance are still being measured, and the evidence below describes the scope and limits of those checks.

## Supported stack: Vercel + Supabase

The hosted frontend is built from this repository. Supabase Auth handles accounts, Postgres stores private conversations with row-level security, and Edge Functions run research through Groq, Tavily, Semantic Scholar, and the imported paper corpus. The hosted path does not require Render or a running Python server.

**[Follow the Supabase setup guide](docs/SUPABASE_SETUP.md)** for deployment, secrets, email configuration, and importing the paper library.

```bash
npm ci
# Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in your environment first.
npm run build
```

Deploy `dist/`. On Vercel use the **repository root**, framework **Other**, build command **npm run build**, and output `dist`. Do not deploy the unbuilt `frontend/` folder. Public Supabase configuration is bundled at build time; model/search keys belong only in Edge Function secrets.

## Python scientific dataset inspection (new foundation)

The Python scientific domain package now includes a bounded, non-executing dataset inspection core for CSV and JSON, with optional FITS support when Astropy is installed. It reports file size and SHA-256, row/column counts, inferred column types, missing values, numeric summaries and a 20-row preview. Default limits are 20 MiB, 100,000 rows, 256 columns and 100,000 characters per cell.

This is an initial backend-neutral foundation, not yet a connected upload UI, persistent dataset library, server-side analysis service or full scientific validation system. Inferred numeric columns do not establish units, calibration, uncertainty or scientific meaning. See [Python science platform architecture](docs/architecture/PYTHON_SCIENCE_PLATFORM.md) and [dataset inspection contract](docs/architecture/FEATURE_3_DATASET_CONTRACT.md).

Run its tests with `python -m unittest discover -s tests -p 'test_science_datasets.py' -v`.

## Python astronomy research and Mission Lab

Python is a major part of SpaceMind's scientific-computing workflow, even though the currently supported hosted chat/research backend runs on Supabase Edge Functions. Mission Lab generates Python calculations for local/browser research execution; the legacy local research engine also retains Python ingestion and retrieval code.

The repository contains a reproducible observational case study using real public data:

- **Exoplanet transit analysis:** Kepler Q1 PDCSAP light-curve data for TrES-2 b (KIC 11446443), BLS period recovery, quality filtering and comparison with the NASA Exoplanet Archive.
- **Gaia DR3 colour–magnitude analysis:** bounded Gaia catalogue query, parallax signal-to-noise and RUWE quality cuts, absolute-magnitude calculation and an independent Astropy distance-modulus check.
- **Orbital mechanics validation:** same-epoch lunar osculating-element conversion compared with JPL Horizons DE441 vectors and period.

The recorded reference run uses Python 3.12.14, NumPy, SciPy, Astropy and Matplotlib. Exact measurements, source URLs, retrieval timestamps, checksums, methods and scientific limitations are documented in the [Astronomy Research Case Study](docs/ASTRONOMY_RESEARCH_CASE_STUDY.md) and [observational validation record](validation/observational/README.md).

Reproduce the reference workflow from the repository root:

```bash
npm ci
python -m venv .venv
# Activate .venv, then:
python -m pip install -r requirements-science.txt
python scripts/fetch-observational.py
python scripts/validate-observational.py
```

The fetch step requires network access to MAST, Gaia ESA TAP, the NASA Exoplanet Archive and JPL Horizons. The validation script checks SHA-256 hashes, invokes the current Mission Lab recipe/orbit code through Node.js, executes the generated Python recipes, and writes derived outputs under `validation/observational/`. See the case study for exact environment and reproducibility caveats.

**Scientific integrity:** these are three targeted software/data checks, not peer-reviewed discoveries or a general astronomy accuracy score. The TrES-2 b recovered period passes a deliberately broad 0.005-day check but differs from the catalogue period by more than its quoted uncertainty. Gaia magnitude agreement validates formula implementation, not catalogue accuracy. The lunar comparison validates same-epoch element conversion, not future two-body propagation. The separate 50-question deployed AI answer evaluation has been captured and provisionally graded (see [Research-quality evaluation status](#research-quality-evaluation-status)); it did not meet the project's quality gate.

## Architecture

```mermaid
flowchart TD
    U[Browser user] --> FE[SpaceMind web frontend]
    FE --> AUTH[Supabase Auth]
    FE --> DB[(Supabase Postgres / RLS)]
    FE --> EDGE[Supabase Edge Functions]
    EDGE --> LLM[Groq language model]
    EDGE --> SEARCH[Tavily web search]
    EDGE --> PAPERS[Semantic Scholar and paper corpus]
    FE --> LAB[Mission Lab]
    LAB --> PY[Isolated in-browser Python runtime]
    PY --> SCI[NumPy · Astropy · Matplotlib workflows]
    EDGE --> DATA[NASA and astronomy data providers]
    LEGACY[Optional local Python / Chroma research engine] -. separate legacy path .-> PAPERS
```

The hosted conversation/research API is Supabase-based. Mission Lab's Python code runs in an isolated browser runtime on the user's device; it is not executed by the hosted chat Edge Functions. The retained local Python/Chroma research engine is a separate legacy workflow and does not share Supabase accounts automatically.

## Workspace

- [NASA Live Data](docs/NASA_LIVE_DATA.md): asteroid approaches and NASA/NOAA solar activity with source attribution, UTC dates and exports; authenticated key, asteroid exports, explicit-date chat routing and solar-feed rendering verified on 30 October 2026.
- Sign up, email confirmation, sign in, password reset/change, sign out, account deletion.
- New chat, saved history, search, rename, pin, deletion, JSON export.
- Account, appearance, research, and privacy settings stored per account.
- Auto, Web, and Papers research modes; Simple and Technical explanations.
- Source links/excerpts, evidence warnings, follow-up questions, copy and retry.
- Illustrated planets, moons, stars, galaxies, nebulae, black hole and comets; four scenes, motion/brightness/quality controls, reduced-motion support.
- Responsive mobile sidebar and a focused main screen.

Backgrounds are artistic illustrations, not a complete astronomical catalog or a simulation to scale. Google sign-in and text-PDF upload are implemented. Scanned PDFs require external OCR; extraction can lose complex equations and table layout. See the dated acceptance records in [dated tier history](docs/history/TIER_ROADMAP.md) for tested workflows and limitations.

## Research behavior

Web mode uses Tavily exclusively. Papers mode uses the imported corpus and optional Semantic Scholar abstracts. Auto can supplement papers with web results. Missing configuration, provider failures and insufficient evidence are surfaced. Citation checks include model-assisted claim verification against retrieved excerpts. They are not independent scientific validation, and source availability does not guarantee claim support.

The hosted backend uses Groq (not xAI/Grok). Existing configuration in this repository used `GROQ_API_KEY`. If your key is actually for xAI, a separate provider adapter is needed; the keys are not interchangeable.

Provider secrets never enter the browser bundle. Questions and relevant chat context go to the model provider; search queries go to the chosen search providers. Supabase manages sessions using its browser SDK. Database ownership checks protect chats even when someone calls the Data API directly. Research is limited to 30 requests per account per hour.

## Development and verification

```bash
npm run check
npm test
npm run test:db
```

The database suite applies the actual migrations in PGlite/Postgres with pgvector and checks ownership, permissions, quota and deletion. Provider calls in unit tests are mocked. See [historical validation log](docs/history/VALIDATION.md) for scope and deployment limits.

The original Python/Chroma ingestion and local Ollama/Groq research workflow is retained. **[Local Python setup](docs/LOCAL_PYTHON_SETUP.md)** uses its own SQLite accounts and same-origin API; those accounts do not automatically migrate to Supabase Auth. **[Research engine reference](docs/RESEARCH_ENGINE_REFERENCE.md)** documents the original pipeline. `render.yaml` is legacy local-backend deployment configuration and is not used by the Supabase build.

## Recent scientific-integrity fixes

**Orbital-period calculation fix (committed to `main`):** Commit
[`b70f70f`](https://github.com/kamilcodes14/Spacemind/commit/b70f70fa5ce831eeb9c78537aaaa7c6d3b524064)
updates `frontend/science/orbits.js` to calculate periods with
\(T = 2\pi\sqrt{a^3/\mu}\), explicitly converting surface altitude to
geocentric orbital radius before applying Kepler's law. Earth constants remain
\(\mu = 398600.4418\;\mathrm{km^3/s^2}\) and
\(R = 6378.137\;\mathrm{km}\). The regression suite now includes nine
standard altitudes from 200 km through 35,786 km. The recorded reference values
include 105.12 minutes at 1,000 km and 1,436.07 minutes at 35,786 km.
The commit's reported checks were 11/11 orbital tests, 45/45 science tests,
and 50 rubric schemas plus 20 numerical regressions. GitHub reports successful
Vercel status checks for this commit. These code/test results do not by
themselves establish hosted scientific acceptance.

**Document-number grounding:** A separate implementation has been locally
tested to reject numerical claims in document-only answers when those numbers
are absent from the cited document excerpts. It adds numeric-token extraction,
strict document claim guards, answer-integrity warnings, quote-number checks,
document-only prompt constraints and regression cases such as a source stating
50 objects while a generated answer claims 4,000. The supplied local test record
reports 11/11 grounding tests and 32/32 combined validation tests passing.
This grounding work is **not on `main`**. [PR #40](https://github.com/kamilcodes14/Spacemind/pull/40) is an open draft whose description covers paper-intelligence and research-gap workflows, not this grounding change, so it should not be cited as its tracker. It is **not
recorded here as hosted/accepted** until a PR containing the complete implementation passes its tests and hosted PDF
end-to-end checks run against a preview built from the same commit. Local
verification and hosted acceptance are distinct gates.

## Research-quality evaluation status

**50-question evaluation: complete for capture and AI-assisted grading.** All 50 live answers were captured and graded by Claude. The project’s headline provisional grade is **7/10 (70%)**. Independent human verification remains pending; therefore, this is not a human-verified scientific accuracy score and the quality gate remains **not met**.

The 50-question dataset has now been reviewed by the project owner and independently
checked for structural integrity, unique IDs, duplicate wording, coverage challenges,
units, tolerances and numerical reference answers. An independent recalculation of all
20 numerical reference cases matched the dataset values within their stated tolerances.
This validates the question set and its numerical references; it does **not** mean that
SpaceMind has answered or passed all 50 questions. The audit records remaining benchmark
quality improvements, including repeated numerical patterns and limited coverage in
some scientific subdomains. See the
[50-question dataset audit](https://github.com/kamilcodes14/Spacemind/blob/614d0b46a63a963285e6c71668b16f183a1546bc/docs/evaluation/GROK_50_QUESTION_AUDIT.md).

**Historical baseline (v35 partial sample):** an earlier export held 30 attempted records, of which 22 had answer text. That review found 20/22 correct and gave a provisional 6.5/10 for that sample only. It is retained for context and is not comparable to the 50-question result below.

**50-question baseline (captured 14-18 December 2026):** all 50 questions were answered by the deployed stack (50/50 successful requests, 0 errors, median 9.5 s, 95th percentile 32 s). All answers come from one recorded backend revision (`7885ea2`, recorded by the evaluator rather than independently verified) and match the current dataset questions and reference answers. The eight answers from the cancelled 30 November v15 attempt are not part of this baseline.

**Provisional grading.** All 50 answers were graded 0/1/2 on the six rubric dimensions by an AI reviewer (Claude), with cited quotes checked against the captured snippets. This is **not** the independent human review that the protocol requires, and the sentence-level evidence format was not completed, so `npm run eval:review` was not run. Citation judgments rest on the captured (truncated) snippets. Per-answer scores and notes are in [`docs/evaluation/graded-50q-2026-12.csv`](docs/evaluation/graded-50q-2026-12.csv).

| Dimension | Mean (0-2) | Applicable | Scored 2 |
|---|---|---|---|
| Factual correctness | 1.74 | 50 | 41 |
| Numerical accuracy and units | 1.29 | 35 | 17 |
| Citation support | 0.87 | 39 | 1 |
| Uncertainty | 1.58 | 50 | 33 |
| False-premise handling | 1.00 | 5 | 1 |
| Refusal correctness | 1.90 | 50 | 46 |

The headline grade reported for this evaluation is **7/10 (70%)**, based on the six rubric-dimension means (rounded to one decimal). A separate calculation that averages only applicable item-level scores gives about 7.5/10; this is retained as a secondary statistic, not the headline grade. Only 1 of 50 answers scored 2 on every applicable dimension, so the quality gate (50/50) is **not met**. The rubric tolerances are very tight (0.02 minutes, 0.002 km/s); counting ordinary rounding as correct moves the score by only a few tenths.

What the grading found:
- **Orbital periods (10 questions): 7 factually correct, 3 wrong.** The 1,000 km, 10,000 km and 35,786 km answers each gave about 88 minutes instead of 105.12, 347.66 and 1,436.07 minutes. The 1,000 km and geostationary failures repeat the earlier baseline. The corrected calculator in `frontend/science/orbits.js` is accurate, but it does not govern deployed chat answers, which are computed by the language model.
- **Hohmann transfers (10 questions): all within about 2% of the reference.** Only 4 of 10 fall inside the strict 0.002 km/s tolerance; the rest are rounding-level differences.
- **False-premise and future-date cases:** the negative-parallax answer was excellent. The light-year answer accepted the false premise and returned "63,115,200 seconds". The "1% dip proves a planet" answer never said a dip alone does not confirm a planet and contained a unit error (0.1 solar radii is about 10.9 Earth radii, not 1.0). The two future-date answers did not invent data but did not explain that the requested event is in the future.
- **Other factual errors:** white-dwarf density stated as about 10^6 kg/m^3 (actual about 10^9), and a light-year given as 5.88 x 10^9 miles (actual about 5.88 x 10^12).
- **Citations are the weakest area.** For all 10 orbital-period answers none of the listed sources was relevant, four answers had no sources at all, and only one answer received full citation credit. Several conceptual answers state that their general knowledge is not supported by the supplied sources, yet still display unrelated papers.

What remains before this evaluation can be called complete:
1. Compute orbital and Hohmann values with deterministic server-side code and check the model's final number against it.
2. Detect and correct false premises (for example "a light-year is a unit of time") before answering.
3. Show a source only when it is relevant, and none otherwise.
4. Handle future-date and unmeasured-observation requests explicitly.
5. Merge the document-number grounding work through a PR that contains it.
6. Have an independent human review at least the fixed sample and every failure.
7. Re-run the same 50 questions after the fixes and compare against this baseline with `npm run eval:compare`.

The evaluation uses 50 reference-answer cases with six explicit review dimensions,
including false-premise and future-date cases. Keyword matches do not award passes.
Captured answers require independent sentence-level review, exact source passages,
reviewer identity, response hashes and rationales. Auto mode is recorded explicitly.
See [evaluation protocol](docs/EVALUATION_PROTOCOL.md) and
[current evidence/status](docs/STATUS.md).

## Research projects and reproducibility

Library → Projects links private papers, chats, project notes and completed calculation
records. Mission Lab can export a reproducibility JSON bundle with executed code,
notebook, output, parameters, package versions and input checksums. Input bytes are
opt-in (16 MB total); saving a project calculation does not upload those bytes.
Use `python scripts/unpack-research-bundle.py bundle.json NEW_DIRECTORY` to verify
and unpack a bundle without executing its code.

Real observational checks and their limits are recorded in
[observational validation](validation/observational/README.md). These local checks
do not replace the deployed 50-answer evaluation (captured and provisionally graded; quality gate not met) or signed-in acceptance. Independent human review of the 50 answers remains outstanding.

## Legacy stack

The Python/Chroma/Render path is retained for historical reference and local experimentation, but is not the supported hosted stack. See [LEGACY.md](LEGACY.md) for boundaries and retained paths.
