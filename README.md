# SpaceMind

## Status and evidence

| Area | Status | Evidence |
| --- | --- | --- |
| Local regression checks | measured: 152 automated Node tests pass; syntax and static build pass. The earlier workstream separately records the PGlite DB suite and check/build passing at 136 tests. | [Latest 152-test evidence](docs/NASA_LIVE_DATA.md), [workstream record](docs/WORKSTREAM_REPORT.md) |
| Hosted research and excerpt checks | implemented-not-measured for general answer accuracy; a bounded live smoke test exposed a numerical inconsistency and raw-TeX rendering defect, not a passing accuracy result | [Browser acceptance and defect record](validation/browser-2026-10-29/README.md), [historical acceptance limits](docs/history/REMAINING_PHASES_2026-10-25.md) |
| Retrieval benchmark | implemented-not-measured; example prompts have no gold labels, dense/hybrid arms skip without embeddings, and no retrieval-quality metrics are established | [Dataset card](benchmarks/retrieval/DATASET_CARD.md), [workstream evidence](docs/WORKSTREAM_REPORT.md), [tests](tests/evals/retrieval-benchmark.test.mjs) |
| Numeric catalogue labels | implemented-not-measured; tests use synthetic mocked provider responses; live claim-verifier acceptance and browser rendering are not verified | [Scope and limits](docs/CATALOGUE_VERIFIER.md), [tests](tests/supabase/catalogue.test.mjs) |
| 50-question evaluation | **Question-set validation complete**; first v35 live-answer review completed for 22 captured answers (20/22 correct; provisional 6.5/10). Full 50-question capture and grading remain incomplete | [Evaluation protocol](docs/EVALUATION_PROTOCOL.md), [historical blocker](docs/history/REMAINING_PHASES_2026-10-25.md), [progress details](#research-quality-evaluation-status) |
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

The recorded reference run uses Python 3.12.14, NumPy, SciPy, Astropy and Matplotlib. A separate TrES-2 b physical transit fit uses batman-package and emcee; see the [transit-fit method](docs/TRES2_TRANSIT_FIT.md). Exact measurements, source URLs, retrieval timestamps, checksums, methods and scientific limitations are documented in the [Astronomy Research Case Study](docs/ASTRONOMY_RESEARCH_CASE_STUDY.md) and [observational validation record](validation/observational/README.md).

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

**Scientific integrity:** these are three targeted software/data checks, not peer-reviewed discoveries or a general astronomy accuracy score. The TrES-2 b recovered period passes a deliberately broad 0.005-day check but differs from the catalogue period by more than its quoted uncertainty. Gaia magnitude agreement validates formula implementation, not catalogue accuracy. The lunar comparison validates same-epoch element conversion, not future two-body propagation. The separate 50-question deployed AI answer evaluation remains unfinished; its question set has now been reviewed and independently validated.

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
This work is tracked separately in
[PR #40](https://github.com/kamilcodes14/Spacemind/pull/40). It is **not
recorded here as hosted/accepted** until the PR branch contains all complete
implementation files, the tests pass against that branch, and hosted PDF
end-to-end checks run against a preview built from the same commit. Local
verification and hosted acceptance are distinct gates.

## Research-quality evaluation status

**Question-set validation: complete. First live-answer review: complete for the captured sample. Full 50-question evaluation: still in progress.**

The 50-question dataset has now been reviewed by the project owner and independently
checked for structural integrity, unique IDs, duplicate wording, coverage challenges,
units, tolerances and numerical reference answers. An independent recalculation of all
20 numerical reference cases matched the dataset values within their stated tolerances.
This validates the question set and its numerical references; it does **not** mean that
SpaceMind has answered or passed all 50 questions. The audit records remaining benchmark
quality improvements, including repeated numerical patterns and limited coverage in
some scientific subdomains. See the
[50-question dataset audit](https://github.com/kamilcodes14/Spacemind/blob/614d0b46a63a963285e6c71668b16f183a1546bc/docs/evaluation/GROK_50_QUESTION_AUDIT.md).

**First live-answer review (v35 checkpoint):** The first review export contained 30
attempted question records. Of these, 22 contained answer text and 8 had no answer
available (rate-limit/quota failures). An independent review found **20/22 captured
answers correct (about 91%)**, giving a **provisional score of 6.5/10** for this
captured sample—not an official benchmark score and not a 50-question pass.

The review found:
- Hohmann transfer calculations: 7/7 captured answers correct.
- Conceptual astronomy answers: 7/7 captured answers correct.
- Orbital periods: 6/8 captured answers correct; the 1,000 km and geostationary
  (35,786 km) answers were materially wrong.
- Citation support was not consistently established in this limited sample:
  some references appeared weakly matched to the associated claims, and two
  captured conceptual answers had no citations. This is a claim-level relevance
  finding, not evidence that the cited sources themselves were fabricated or invalid;
  each source should be checked against the specific claim it is used to support.
- The exported summary counters did not fully agree with the individual result
  records, so benchmark accounting also needs correction.

This is an initial independent review of the available answers only. It does not
represent completion of all 50 questions. The eight unavailable answers still need
to be captured, and the full set needs independent grading against the six rubric
dimensions with sentence-level citation evidence.

 The eight successful captures came from the 30 November 2026 v15
attempt, which was cancelled during its quota wait. They were persisted but were not
independently graded and must not be treated as passes or mixed into a fresh v35 baseline.

The latest recorded scheduled attempt,
[49015257904](https://github.com/kamilcodes14/Spacemind/actions/runs/49015257904),
found the checkpoint and installed dependencies, but live answer capture failed;
checkpoint restoration and artifact upload were skipped. The failure logs do not
establish the underlying cause, so this README does not speculate.

The resumable evaluator is being prepared on the
[test/resumable-50-question-evaluation branch](https://github.com/kamilcodes14/Spacemind/tree/test/resumable-50-question-evaluation).
It is intended to capture a fresh v35 baseline with checkpointing. Completion still
requires all 50 real answers, followed by independent review of every answer across
the six rubric dimensions and sentence-level citation evidence.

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
do not replace the still-pending 50-answer deployed evaluation or signed-in acceptance. The question-set review is complete; live-answer capture and grading remain outstanding.

## Legacy stack

The Python/Chroma/Render path is retained for historical reference and local experimentation, but is not the supported hosted stack. See [LEGACY.md](LEGACY.md) for boundaries and retained paths.
