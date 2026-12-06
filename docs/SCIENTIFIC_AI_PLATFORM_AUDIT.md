# SpaceMind Scientific AI Platform — Repository Audit

**Audit date:** 2026-12-06  
**Repository:** `kamilcodes14/Spacemind`  
**Audit baseline:** `design/premium-research-ui`  
**Audit scope:** Features 3–6 (Scientific Data Analysis Lab, AI Paper Intelligence, Reproducibility Engine, Research Gap Finder)

## Executive summary

SpaceMind already contains meaningful scientific-computing and research infrastructure. The main architectural risk is duplicating it or confusing the local Python stack with the hosted production stack.

The repository documents and implements two distinct execution paths:

1. **Hosted application:** JavaScript frontend + Supabase Auth/Postgres/Edge Functions + Vercel hosting. Hosted research and paper-discovery requests currently run through Supabase Edge Functions.
2. **Local/legacy Python research application:** FastAPI + SQLite workspace/session storage + LlamaIndex + Chroma. It is a separate workflow and is not automatically connected to Supabase identities or hosted production data.
3. **Browser scientific runtime:** Mission Lab launches Pyodide in an opaque-origin iframe/worker arrangement. It runs supported Python scientific calculations on the user's device; it is not a server-side execution sandbox.

The implementation should preserve these boundaries while adding the missing capabilities. Do not simply add new routes to the legacy FastAPI app and assume Vercel/Supabase production will serve them.

## Repository facts observed

### Frontend and scientific workspace

Existing relevant files include:

- `frontend/science/lab.js`
- `frontend/science/advanced-recipes.js`
- `frontend/science/recipes.js`
- `frontend/science/python-client.js`
- `frontend/science/python-frame.js`
- `frontend/science/python-worker.js`
- `frontend/science/notebook.js`
- `frontend/science/reproducibility.js`
- `frontend/science/viewer.js`
- `frontend/science/nasa-data.js`
- `frontend/science/styles.css`
- `supabase/functions/_shared/science-tools.js`

Observed capabilities:

- Mission Lab already exposes astronomy and space-science workflows, including orbital calculations, NASA archive/provider queries, light-curve/CSV-oriented tools, and a Python workspace.
- The Python worker loads Pyodide 0.14? **Correction:** the repository URL/config identifies Pyodide release `v314.0.7`; it loads NumPy, SciPy, Astropy, Matplotlib and micropip.
- The worker has a fixed optional-package allowlist for Skyfield and SpiceyPy.
- File uploads are temporary to the browser Python session, constrained by filename validation and a 64 MiB per-file limit in the worker.
- The UI explicitly tells users execution is on their device and that stopping/resetting clears the session.
- Notebook export and a reproducibility bundle already exist. The bundle contains code, output, CSV, notebook, checksums, environment/input metadata, and explicit limitations. It is a client-side export, not a durable server-side experiment registry or independently isolated server execution system.

### Python backend and ingestion

Existing relevant files include:

- `src/api/main.py`
- `src/config.py`
- `src/storage/workspace_db.py`
- `src/ingestion/arxiv_fetch.py`
- `src/ingestion/nasa_ads.py`
- `src/ingestion/nasa_ntrs.py`
- `src/ingestion/semantic_scholar.py`
- `src/ingestion/chunker.py`
- `src/embeddings/embed_config.py`
- `src/vectorstore/chroma_store.py`
- `src/query/query_engine.py`

Observed capabilities and boundaries:

- FastAPI has account/session, chat, research, library, and health/capability routes.
- The FastAPI workspace database is SQLite and has its own cookie/session model. It is not the Supabase Auth identity system.
- The local research path uses LlamaIndex and Chroma and supports paper ingestion from arXiv, NASA ADS, NASA NTRS, and Semantic Scholar.
- The existing PDF chunker extracts page text but joins it into one document string before chunking. The observed path does not yet provide the page/section/span provenance required for reliable page-level evidence citations.
- Existing ingestion modules provide source metadata and some source identifiers, but they do not constitute a complete normalized paper-intelligence schema.
- `requirements-science.txt` pins NumPy, SciPy, Astropy, and Matplotlib for the recorded observational validation workflow. The general `requirements.txt` includes FastAPI, LlamaIndex, Chroma, PDF extraction and OCR dependencies.
- The Python API is a retained local/legacy workflow. The README states the supported hosted stack does not require a running Python server.

### Hosted data and persistence

Existing relevant migrations include:

- `supabase/migrations/20261003051635_workspace.sql`
- `supabase/migrations/20261003051649_papers.sql`
- `supabase/migrations/20261009164532_trustworthy_retrieval.sql`
- `supabase/migrations/20261012073631_research_workspace.sql`
- `supabase/migrations/20261012073701_daily_research_digest.sql`
- `supabase/migrations/20261024120946_phase2_retrieval.sql`
- `supabase/migrations/20261025110801_research_projects.sql`

Observed hosted data capabilities include user-scoped conversations, saved papers/collections, research topics/alerts, chat notes, answer feedback, projects, project items, and persisted client-side execution snapshots.

Existing migrations use ownership-aware foreign keys and Row Level Security in several areas. New feature tables must follow the actual project policies and be reviewed for anonymous Supabase sessions as well as regular authenticated sessions; in Supabase both can use the `authenticated` database role.

### Testing and evaluation

Existing checks include:

- Node test suites under `tests/science`, `tests/supabase`, and `tests/evals`.
- PGlite/Postgres migration tests via `npm run test:db`.
- Frontend build and syntax checks via `npm run build` and `npm run check`.
- Python workspace tests under `tests/test_workspace.py`.
- Evaluation scripts and benchmark scaffolding under `evals`, `benchmarks`, and `scripts`.
- A documented astronomy observational case study and validation artifacts.

Historical documentation reports prior test counts and specific validation runs. Those records are useful evidence of prior work but are not proof that the current branch has just passed those checks. This audit did not execute the test suites or live provider calls.

## Feature-by-feature gap assessment

| Feature | Existing foundation | Main gaps before the requested feature is complete |
|---|---|---|
| 3. Scientific Data Analysis Lab | Mission Lab, Pyodide, scientific recipes, astronomy providers, plots, CSV/FITS-oriented workflows, notebook export | Durable dataset catalog and ownership; robust multi-format upload validation; reusable analysis API/contracts; more explicit workflow registry and parameter schemas; durable results/artifacts; server-side reproducibility integration; acceptance tests for the requested CSV/JSON/Excel/FITS paths |
| 4. AI Paper Intelligence | Paper discovery/ingestion sources, PDF text extraction/OCR, retrieval, saved papers and citations | Structured section-aware extraction; page/section/span provenance; validated extraction schemas; methodology/findings/limitations/dataset extraction; paper comparison; evidence-linked reports; extraction evaluation fixtures |
| 5. Reproducibility Engine | Browser execution metadata, SHA-256 input/output manifests, notebook export, client-side reproducibility bundle, saved project execution snapshots | Durable experiment/run/artifact entities; server-side ownership and lifecycle; versioned workflow definitions; deterministic rerun support; environment lock/manifest; job state/idempotency; hardened remote execution sandbox if server execution is introduced |
| 6. AI Research Gap Finder | Literature discovery sources, retrieval, paper metadata and existing research topics/alerts | Dedicated literature review workflow; deduplication across provider identifiers; theme/method/finding synthesis; explicit-vs-inferred gap classification; evidence and counter-evidence graph; report persistence/export; human-reviewed evaluation set |

## Risks and constraints

1. **Split identity systems:** local FastAPI SQLite accounts are not interchangeable with hosted Supabase Auth users. New hosted records should use Supabase ownership; do not silently bridge identities.
2. **Deployment mismatch:** adding FastAPI routes alone will not expose them through the current Vercel + Supabase hosted architecture.
3. **Untrusted execution:** the current browser Pyodide runtime is not a server-side multi-tenant sandbox. Do not move arbitrary Python execution into FastAPI or a normal Vercel function.
4. **PDF provenance:** joining extracted pages into one string loses reliable page-level grounding. Introduce page-aware extraction records before claiming page-accurate citations.
5. **Provider limits and licensing:** ADS, Semantic Scholar, arXiv, NASA NTRS and full-text PDF access have different quotas, metadata completeness, and reuse rights. Do not assume all metadata or PDFs can be retained or redistributed.
6. **Anonymous users:** current no-login work uses anonymous Supabase identities. Authorization policies must be based on `auth.uid()` ownership and not assume a human-verified account.
7. **Scientific claims:** existing observational validation is deliberately narrow. Do not generalize its results into broad scientific accuracy claims.
8. **Cost and latency:** cross-provider literature searches and multi-paper LLM analysis need explicit per-run budgets, bounded concurrency, caching and background execution.
9. **Migration safety:** do not apply database changes to production as part of this implementation without explicit approval.
10. **Branch coordination:** PRs #16 and #17 are open drafts. This feature branch is based on the current design branch so it retains the active UI work without changing those PRs.

## Recommended architecture direction

Subject to confirming available hosting and project credentials before deployment:

- Keep the current JavaScript frontend and Supabase hosted application.
- Treat Supabase as the canonical hosted identity, metadata, ownership and artifact-reference layer.
- Keep browser Pyodide for interactive, user-reviewed local calculations.
- Use Python for the reusable scientific and AI domain services.
- Do not add a second account system.
- Do not assume the legacy FastAPI service is a hosted production service.
- For durable long-running AI and scientific workflows, choose a separately deployable Python worker/API runtime only after a deployment and security decision. A server-side arbitrary-code sandbox must be a separate, strongly isolated execution service, not the ordinary API worker.
- Start by adding domain modules, schemas, deterministic service tests and API contracts in Python; then choose the hosted invocation mechanism based on the actual deployment constraints.
- Reuse the existing provider adapters and frontend Mission Lab patterns instead of replacing them.

## Audit conclusion

The project already has a substantial scientific-computing foundation. Feature 3 is an extension and hardening effort, Feature 5 has a client-side provenance/export foundation but lacks a durable experiment service, Feature 4 needs a new provenance-aware paper analysis layer, and Feature 6 is a new evidence-driven literature synthesis workflow.

**No production services, database migrations, secrets, or existing feature code were changed during this audit.**
