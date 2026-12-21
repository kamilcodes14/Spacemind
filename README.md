# SpaceMind

**An AI-assisted astronomy and scientific research workspace.** SpaceMind combines cited research, paper and project organization, reproducible Python workflows, deterministic orbital calculations, and live astronomy data in one browser-based application.

> **Project status — 22 December 2026:** The features listed under **Available on `main`** are present in the default branch. Work listed under **Not yet included in `main`** is deliberately kept separate so visitors can distinguish shipped functionality from pending changes. SpaceMind is active research software; it is not presented as a peer-reviewed scientific instrument or a guarantee of correct AI answers.

- **Repository:** [kamilcodes14/Spacemind](https://github.com/kamilcodes14/Spacemind)
- **Hosted application:** [spacemind-frontend.vercel.app](https://spacemind-frontend.vercel.app)
- **Setup and deployment:** [Supabase setup guide](docs/SUPABASE_SETUP.md)
- **Mission Lab guide:** [docs/mission-lab.md](docs/mission-lab.md)

## Available on `main`

### Research workspace
- Account registration and sign-in through Supabase Auth, including email flows and configured OAuth providers.
- Private conversations and saved chat history, with search, rename, pin, delete, and JSON export.
- Per-account settings for appearance, research preferences, and privacy.
- Auto, Web, and Papers research modes, with Simple and Technical explanations.
- Source links and excerpts, evidence warnings, follow-up prompts, copy, and retry controls.
- Web research through Tavily; paper retrieval through the imported paper corpus, with optional Semantic Scholar results.
- Project and paper workspace foundations for organizing research material.

### Scientific chat calculations
Supported operations are computed by deterministic backend code after the model selects a tool and supplies validated inputs. The model-generated number is not used as the calculation result.

- Circular orbital period and orbital velocity.
- Escape velocity.
- Elliptical orbit properties, apsis speeds, and an approximate J2 nodal rate.
- Ideal coplanar Hohmann transfers.
- Supported unit conversions.
- Fixed parameter sets for Earth, Moon, Mars, and Sun.

See [Deterministic calculations](docs/DETERMINISTIC_CALCULATIONS.md) for inputs, equations, constants, units, and assumptions.

### Mission Lab and Python
- Python execution in Pyodide inside a worker and sandboxed iframe, isolated from application credentials and browser storage.
- NumPy, SciPy, Astropy, and Matplotlib workflows, loaded when needed.
- Reproducible, reviewable Python recipes for supported astronomy and orbital workflows.
- Dataset loading for CSV, JSON, XLSX, and FITS in the supported analysis tools.
- Light-curve and transit analysis, plus spectrum line fitting with a Gaussian profile and linear continuum.
- Orbit and transfer visualizations, with explicit modelling assumptions.
- Upload checksums, notebook/reproducibility outputs, bounded file and runtime resources, and stop/reset controls.

The browser Python runtime is for user-reviewed research workflows. Chat does not claim custom Python has executed until the user runs it in Mission Lab. See [Mission Lab documentation](docs/mission-lab.md).

### Astronomy and external data
- NASA asteroid close-approach data through NeoWs.
- NASA DONKI and NOAA solar activity feeds, including CME, flare, Kp, and alert information.
- JPL Horizons ephemerides, STScI MAST observations and product metadata, NASA PDS search, and launch schedule data through the Mission Lab data tools.
- Provider attribution, retrieval timestamps, bounded requests, partial-failure reporting, and supported data exports.

See [NASA Live Data](docs/NASA_LIVE_DATA.md) and [Mission Lab documentation](docs/mission-lab.md) for coverage, usage, and limitations.

### Interface and visualization
- Responsive research workspace and mobile navigation.
- Interactive 3D astronomy scenes and controls for planets, moons, stars, galaxies, nebulae, black holes, and comets.
- Reduced-motion support and adjustable scene quality and motion.
- Orbit, transfer, and Lagrange-point visualizations.

Visual scenes are explanatory illustrations and mathematical models, not scale-accurate simulations or operational mission-planning tools.

### Scientific dataset foundation
The Python science package includes bounded, non-executing inspection for CSV and JSON, with optional FITS support when Astropy is installed. It reports file metadata and SHA-256, row/column counts, inferred types, missing values, numeric summaries, and a limited preview. Inferred types do not establish units, calibration, uncertainty, or scientific meaning.

See [Python science platform architecture](docs/architecture/PYTHON_SCIENCE_PLATFORM.md) and [dataset inspection contract](docs/architecture/FEATURE_3_DATASET_CONTRACT.md).

## Architecture

```mermaid
flowchart TD
  U[Browser user] --> FE[SpaceMind frontend]
  FE --> AUTH[Supabase Auth]
  FE --> DB[(Supabase Postgres and RLS)]
  FE --> EDGE[Supabase Edge Functions]
  EDGE --> LLM[Groq]
  EDGE --> SEARCH[Tavily]
  EDGE --> PAPERS[Paper corpus and Semantic Scholar]
  EDGE --> DATA[NASA and astronomy data providers]
  FE --> LAB[Mission Lab]
  LAB --> PY[Sandboxed Pyodide runtime]
  PY --> SCI[NumPy, SciPy, Astropy, Matplotlib]
```

- **Frontend:** JavaScript application in `frontend/`; bundled into `dist/`.
- **Authentication and database:** Supabase Auth and Postgres with row-level security.
- **Hosted backend:** Supabase Edge Functions, including `research` and `space-data`.
- **Model and retrieval providers:** Groq, Tavily, Semantic Scholar, and the imported paper corpus.
- **Scientific execution:** Pyodide in the browser; it is separate from the hosted chat Edge Functions.
- **Legacy path:** the original local Python/Chroma research engine remains documented separately and does not share Supabase accounts automatically. See [LEGACY.md](LEGACY.md).

## Quick start

Requirements: Node.js 22 or newer. Python is needed only for the Python science tests and reproducibility scripts.

```bash
npm ci
npm run check
npm test
npm run test:db
npm run build
```

The frontend build needs public Supabase configuration:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`

For local development, use the example environment files and the [Supabase setup guide](docs/SUPABASE_SETUP.md). Never put service-role keys, model keys, search-provider keys, or other backend secrets in frontend variables or commit them to the repository.

### Useful test commands

| Command | What it checks |
| --- | --- |
| `npm run check` | JavaScript syntax checks for key application and backend files |
| `npm test` | Node regression tests for Supabase, science, and evaluation utilities |
| `npm run test:db` | Database behavior and row-level-security tests using the local test database |
| `npm run test:browser` | Browser Mission Lab scenarios |
| `python -m unittest discover -s tests -p 'test_science_datasets.py' -v` | Python dataset inspection tests |

Python science tests can be run with the dependencies in `requirements-science.txt`.

## Validation recorded on the default branch

The Mission Lab repair merged as [PR #45](https://github.com/kamilcodes14/Spacemind/pull/45), commit [`14c15cd`](https://github.com/kamilcodes14/Spacemind/commit/14c15cd0c93453f5fc674ad3008552e721051935). Its recorded verification included:

- 252/252 JavaScript tests passing.
- 42 Python dataset, analysis, and recipe tests passing.
- 16/16 real-Pyodide/Chrome browser scenarios passing.
- Build, syntax checks, and database tests passing.

These results describe the tested commit and its covered paths. They do not prove every provider integration, every browser/device combination, or the scientific correctness of arbitrary AI-generated research. Automated provider tests commonly use mocked responses; live behavior also depends on valid provider credentials and upstream service availability.

## Not yet included in `main`

The following work must not be mistaken for shipped functionality:

- [PR #40 — Paper intelligence, research-gap workflows, and scanned-PDF OCR](https://github.com/kamilcodes14/Spacemind/pull/40) is still a **draft and unmerged**. Its branch contains additional Paper Library intelligence and locally packaged OCR work. Until merged and validated on the default branch, those additions are not part of the release described here.
- [PR #48 — Claim-level scientific evidence verification](https://github.com/kamilcodes14/Spacemind/pull/48) was **closed without being merged**. Its stronger sentence-by-sentence evidence checks are not included in `main`.
- Other open pull requests may contain additional work. Their presence does not mean that their changes are available in the default branch.

## Known limitations and responsible use

- Citations and source excerpts help readers inspect evidence; they do not guarantee that every sentence is supported.
- AI-generated explanations can be incomplete or wrong. Verify important claims against primary sources and domain expertise.
- Deterministic calculations are limited to documented models, constants, input ranges, and assumptions. They are not full mission-design, n-body, or operational trajectory tools.
- Pyodide workflows are bounded by browser memory, execution time, supported packages, and available network access.
- NASA, NOAA, JPL, MAST, PDS, and launch feeds can be delayed, unavailable, partial, or subject to their own coverage and licensing constraints.
- Scanned-document OCR and the newer research-gap/paper-intelligence additions are not claimed as shipped on `main` while PR #40 remains unmerged.
- The project is not a substitute for peer review, expert scientific judgment, or independent reproduction of consequential results.

## Project documentation

- [Supabase setup and deployment](docs/SUPABASE_SETUP.md)
- [Mission Lab usage and technical details](docs/mission-lab.md)
- [Deterministic calculation contract](docs/DETERMINISTIC_CALCULATIONS.md)
- [NASA Live Data](docs/NASA_LIVE_DATA.md)
- [Astronomy research case study](docs/ASTRONOMY_RESEARCH_CASE_STUDY.md)
- [Python science platform architecture](docs/architecture/PYTHON_SCIENCE_PLATFORM.md)
- [Local Python setup](docs/LOCAL_PYTHON_SETUP.md)
- [Legacy architecture boundary](LEGACY.md)

## Contributing

Changes should include focused regression tests and documentation updates where behavior or limitations change. Keep provider credentials out of source control, preserve account authorization and row-level security, and distinguish mocked tests, live integration checks, and scientific validation in pull requests.
