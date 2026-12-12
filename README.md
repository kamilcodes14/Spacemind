# SpaceMind

## Status and evidence

| Area | Status | Evidence |
| --- | --- | --- |
| Local regression checks | measured: 136 passing Node tests; local DB/check/build pass | [Workstream record](docs/WORKSTREAM_REPORT.md) |
| Hosted research and excerpt checks | implemented-not-measured for general answer accuracy | [Latest historical acceptance](docs/history/REMAINING_PHASES_2026-10-25.md) |
| Retrieval benchmark | implemented-not-measured; examples have no gold labels | [Dataset card](benchmarks/retrieval/DATASET_CARD.md), [tests](tests/evals/retrieval-benchmark.test.mjs) |
| Numeric catalogue labels | implemented-not-measured; mocked checks only | [Scope and limits](docs/CATALOGUE_VERIFIER.md), [tests](tests/supabase/catalogue.test.mjs) |
| Completed live 50-answer evaluation / before-after quality scores | **not done** — 8/50 live answers were captured in the older v15 run; 42/50 remain incomplete for the fresh v35 baseline; 0/50 independently reviewed and no quality score established | [Evaluation protocol](docs/EVALUATION_PROTOCOL.md), [historical blocker](docs/history/REMAINING_PHASES_2026-10-25.md), [progress details](#research-quality-evaluation-status) |
| Signed-in/browser acceptance | measured for specific execution, export, persistence and provider paths; incomplete overall | [29 October evidence and remaining gates](validation/browser-2026-10-29/README.md) |

A private space-research workspace with sign-in, saved chats, cited research, settings, and an animated universe. No premium tier.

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

**Scientific integrity:** these are three targeted software/data checks, not peer-reviewed discoveries or a general astronomy accuracy score. The TrES-2 b recovered period passes a deliberately broad 0.005-day check but differs from the catalogue period by more than its quoted uncertainty. Gaia magnitude agreement validates formula implementation, not catalogue accuracy. The lunar comparison validates same-epoch element conversion, not future two-body propagation. The separate 50-question deployed AI research evaluation remains unfinished.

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

## Research-quality evaluation status

**Progress: 8/50 live answers captured successfully; 42/50 are not done.**
This is capture progress only, not an evaluation pass rate: **0/50 answers have completed
independent human review, and no scientific quality score or pass count is available.**
The eight successful captures came from the 30 November 2026 v15 attempt. That run was
cancelled during its quota wait. The remaining 42 questions have not been completed in a
valid fresh v35 baseline. Do not report this as "8 questions passed" or as 16% scientific
accuracy: the eight answers were captured and persisted, but not independently graded.

The 30 November 2026 GitHub Actions attempt captured 8 of 50 real Auto-mode answers, then
was cancelled during its quota wait. All eight requests succeeded and were persisted, but
none has an independent human review. Their latency figures are descriptive only, not a
quality score or baseline. The older capture used research Edge Function v15; the currently
observed deployment is v35, so those eight answers must not be mixed into a new v35 baseline.

**Latest live-evaluation status (12 December 2026): still blocked; no new answers captured.**
The latest scheduled run, [49015257904](https://github.com/kamilcodes14/Spacemind/actions/runs/49015257904),
successfully found the checkpoint and installed dependencies, but the **Capture one live answer and save checkpoint** step failed. Checkpoint restoration and artifact upload were skipped.
The preceding scheduled attempt, [48923599912](https://github.com/kamilcodes14/Spacemind/actions/runs/48923599912),
also failed. No later successful live capture is recorded in the repository's Actions history.
The failure logs do not establish the underlying cause, so this README does not speculate.

The resumable evaluator's latest recorded branch validation
([run 47699400798](https://github.com/kamilcodes14/Spacemind/actions/runs/47699400798))
passed npm run check but failed npm test; evaluation, DB tests and build were skipped.

A resumable evaluator is being prepared on the
[test/resumable-50-question-evaluation branch](https://github.com/kamilcodes14/Spacemind/tree/test/resumable-50-question-evaluation).
It processes one real question per hourly run, checkpoints captured responses in GitHub
Actions artifacts, and resumes only when the dataset, rubric and deployed backend revision
match. It starts a fresh baseline for v35 rather than importing v15 responses. A full
capture still requires all 50 successful answers, followed by independent review of every
answer across the six rubric dimensions and sentence-level citation evidence.

The evaluation now uses 50 reference-answer cases with six explicit review dimensions,
including false-premise and future-date cases. Keyword matches no longer award passes.
Captured answers require independent sentence-level review, with exact source passages,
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
do not replace the blocked 50-answer deployed evaluation or signed-in acceptance.

## Legacy stack

The Python/Chroma/Render path is retained for historical reference and local experimentation, but is not the supported hosted stack. See [LEGACY.md](LEGACY.md) for boundaries and retained paths.
