# Python scientific platform: architecture audit and implementation decision

**Status:** Proposed implementation boundary; no production architecture or deployment changed  
**Repository baseline:** `main` at `a164d7b75c84554f2e0c5a2e477d5ba123fb0467`  
**Work branch:** `feat/python-science-platform-foundation`

## 1. Verified current architecture

The repository has three distinct execution paths. They must not be described as one deployed backend.

| Path | Current implementation | Role and boundary |
| --- | --- | --- |
| Hosted product | Vercel-built browser app + Supabase Auth/Postgres/Edge Functions | Supported hosted accounts, projects, paper workspace, chat/research and provider calls |
| Mission Lab | Pyodide 314.0.7 in a worker inside an opaque-origin sandboxed iframe | User-device scientific calculations, uploads, plots and notebook/reproducibility exports |
| Legacy local Python | FastAPI + SQLite account/chat store + LlamaIndex/Chroma ingestion and retrieval | Separate local/legacy application; it does not automatically share Supabase identity or production data |

The Python scientific runtime currently loads NumPy, SciPy, Astropy and Matplotlib in the browser. The worker accepts user code, runs it in a worker, enforces a 120-second termination timeout in the frame, caps input files at 64 MB each, caps stdout and returned tables/plots, and can be reset. This is a useful interactive notebook-like experience, but it is not a server-side job service or a hardened multi-tenant execution sandbox.

Mission Lab already has astronomy data-provider tools, orbital/transfer recipes, light-curve and Gaia recipes, CSV output, notebooks, and a portable reproducibility JSON bundle. Existing project records can save code/output/provenance while intentionally excluding uploaded input bytes. These are real foundations; Features 3 and 5 are therefore extensions, not greenfield replacements.

The hosted research Edge Function authenticates the Supabase user, checks chat ownership, consumes per-user quota, retrieves papers, calls the research orchestrator and persists the answer through owner-scoped database operations. Paper discovery already has Semantic Scholar and NASA ADS paths and can fall back to the imported corpus. Saved-paper records include metadata and extracted page content. These are the natural integration points for Feature 4 and the evidence corpus for Feature 6.

The legacy FastAPI app uses a separate SQLite user/session model. Reusing it as the hosted production API without an explicit identity bridge would create a second account/security boundary. It must not be silently wired into the Supabase app.

## 2. Architectural decision

**Keep the existing JavaScript/Supabase hosted product and make Python the scientific-compute and research-automation layer. Do not replace the frontend or migrate hosted auth/chat to the legacy FastAPI application.**

Implement reusable, deterministic Python domain modules first. Keep them independent of HTTP, Supabase credentials, LLM vendors and browser state. Add a separately deployable Python scientific API/worker only after the job contract, identity handoff, storage model, queue and isolation strategy are specified and tested.

This decision preserves working product paths while allowing scientific workflows to become Python-first. JavaScript remains responsible for browser UI, Supabase SDK integration, streaming and user interaction.

### Proposed responsibilities

- **Browser / JavaScript:** UI, sign-in, ownership-aware calls, streaming, uploads to private storage, job status and result rendering.
- **Supabase:** identity, RLS, private metadata, job/result ownership, quota/accounting and durable references to uploaded objects.
- **Python domain layer:** CSV/JSON/FITS parsing, scientific validation, numerical analysis, PDF structure extraction, paper comparison, evidence aggregation and reproducibility manifests.
- **Python worker (future hosted stage):** bounded asynchronous jobs, never arbitrary code execution inside the main API process.
- **LLM/provider adapters:** task-specific structured extraction and synthesis, with source evidence retained separately from generated prose.

## 3. Data and identity boundary

1. Every dataset, paper analysis, experiment and research-gap report belongs to one authenticated Supabase user.
2. The browser must not supply an authoritative `user_id`; derive ownership from the verified Supabase identity at the trusted API boundary.
3. Store raw uploads in a private bucket with per-user object paths and Storage policies. Validate actual bytes, extension, format, size and parser limits server-side. Never fetch arbitrary user-supplied URLs from the worker.
4. Store content hashes, media/format metadata, byte size, parser version and provenance with each dataset. A hash identifies bytes; it does not establish scientific validity or licensing.
5. Keep large binary files and plots out of Postgres JSON rows. Store object references and bounded summaries in Postgres.
6. Enable RLS on every exposed table. Policies must constrain both the authenticated role and row ownership. UPDATE policies need both `USING` and `WITH CHECK`. Never rely on `TO authenticated` alone.
7. A future Python service must receive only short-lived, scoped job references through an authenticated service-to-service boundary. Do not put Supabase service-role credentials in the browser or in downloadable notebooks.
8. Preserve existing paper/chat/project ownership constraints and existing migrations. New migrations must be additive, reviewed, tested against PGlite/Postgres and have a rollback plan.

## 4. Execution and sandbox decision

The current browser Pyodide worker is appropriate for interactive, user-reviewed calculations. Its 120-second timeout and file/output caps are useful resource controls, but do not treat them as a complete security boundary for server-side multi-user execution.

For any hosted rerun of code, require a disposable isolated worker/container with:
- non-root execution and a read-only base filesystem;
- a per-job scratch directory and no access to application secrets or other users' files;
- no network by default (explicit allowlisted data fetches happen in a separate ingestion stage);
- CPU, memory, process-count, wall-clock, output-size and disk quotas enforced outside Python;
- pinned/allowlisted packages and immutable environment identifiers;
- cancellation, hard termination, cleanup and audit records;
- no privileged Docker socket, host mounts or shared writable runtime.

Never execute model-generated or user-supplied Python in the FastAPI request process, Edge Function, or a long-lived shared worker interpreter.

## 5. Feature mapping and gaps

### Feature 3 — Scientific Data Analysis Lab

**Already present:** browser Python runtime; NumPy/SciPy/Astropy/Matplotlib; CSV-oriented light-curve and Gaia recipes; astronomy providers; plots/tables; CSV export.

**Still needed:** a first-class dataset lifecycle; consistent CSV/JSON/FITS ingestion and validation; column/type/unit metadata; missing-value and quality diagnostics; generic exploratory statistics; bounded previews; reusable Python analysis APIs; persisted dataset provenance and user-owned storage; explicit uncertainty/assumption reporting; end-to-end UI integration and tests.

**First implementation slice:** a pure Python dataset-inspection module with strict format/size/row/column limits, deterministic metadata, numeric summaries, content hashes and tests. It must not execute uploaded code or persist files.

### Feature 4 — AI Paper Intelligence

**Already present:** saved-paper workspace; browser PDF extraction; page content; paper discovery; imported corpus and citations.

**Still needed:** normalized paper document model; extraction of title/authors/abstract/sections/tables/equations/references with page/section spans; methods/dataset/result/limitation extraction; claim-to-evidence links; cross-paper comparison; OCR and extraction-quality diagnostics; structured evaluation against human-labelled papers.

Do not infer full-text methods/results from an abstract. Preserve page/section locations and exact source spans. Treat equation/table extraction as uncertain unless validated.

### Feature 5 — Reproducibility Engine

**Already present:** notebook export; JSON bundle; package/runtime metadata; input SHA-256 checksums; optional embedded inputs; project snapshots; a warning that browser execution is not independently verified.

**Still needed:** canonical experiment schema and versioning; deterministic input manifests; immutable environment lock; server-side isolated rerun; output/plot artifacts; run comparison; reproducibility status taxonomy; failure/cancellation records; artifact retention and provenance verification.

A recorded output is not proof of reproducibility. A rerun is not bitwise reproducible unless the environment, inputs, randomness and external data are controlled.

### Feature 6 — AI Research Gap Finder

**Already present:** paper corpus, hybrid search, Semantic Scholar/NASA ADS discovery, saved-paper collections and topic alerts.

**Still needed:** deduplicated literature sets; structured evidence extraction; transparent topic/theme clustering; contradiction and result comparison; explicit vs inferred gap classification; evidence-linked gap candidates; search-coverage and recency limitations; human review and evaluation.

A model-generated “gap” is only a candidate. It must not be represented as proven novelty or exhaustive literature coverage.

## 6. Delivery order and gates

1. **Foundation:** dataset inspection core, tests and API-neutral contracts (this branch).
2. **Feature 3:** data lifecycle, generic analysis operations, UI, storage and provenance; retain browser execution as the interactive option.
3. **Feature 4:** paper normalization and evidence-grounded extraction/comparison.
4. **Feature 5:** experiment manifests and isolated reruns; do not enable hosted arbitrary-code execution before the sandbox gate passes.
5. **Feature 6:** evidence graph/theme analysis and candidate gap reports.
6. **Integration:** RLS, migrations, job reliability, observability, cost controls, evaluation datasets, accessibility, preview acceptance and rollback verification.

Each feature requires unit, integration, security and domain-specific scientific tests. Provider/LLM tests must include evidence-grounding and unsupported-claim checks. Report measured quality only from independently reviewed outputs.

## 7. Decisions deliberately deferred

The following require measured workload and deployment review rather than assumptions:
- managed queue choice and retry/dead-letter semantics;
- Python hosting provider, regions and autoscaling;
- private object-storage bucket layout and retention;
- service-to-service authentication and token rotation;
- package mirror/build strategy for isolated runners;
- SLOs, backup/restore targets and disaster-recovery drills;
- per-user compute quotas, storage quotas and cost ceilings.

No production resource, schema, secret, deployment or billing setting was changed by this ADR.
