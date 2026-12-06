# Scientific AI Platform — Operational Readiness, SLOs and Recovery

**Status:** Initial engineering targets and recovery design; not a customer SLA or a claim of current production capability.  
**Date:** 2026-12-06

## 1. Service boundaries and operational ownership

| Component | Current observed role | Operational implication |
|---|---|---|
| Vercel frontend | Hosts the JavaScript frontend | Keep interactive UI responsive; no long-running scientific compute in the browser request lifecycle |
| Supabase Auth/Postgres/Edge Functions | Current hosted identity, persistence and research API path | RLS, migration safety, provider timeouts/quotas and function limits are part of the hosted boundary |
| Browser Pyodide runtime | User-device interactive scientific Python | User can reset/lose the session; it is not a durable job runner or server-side sandbox |
| Legacy FastAPI + SQLite + Chroma | Separate local/legacy research application | Not a production dependency unless deliberately redeployed and integrated; SQLite is not the shared hosted identity store |
| Proposed Python worker/API | Not yet deployed for these features | Must have explicit service identity, queue, observability, capacity and recovery ownership before public use |
| Proposed isolated execution sandbox | Not implemented as hosted service | Must be isolated from normal API workers; no untrusted code execution until security acceptance tests pass |

## 2. Initial SLO proposals (calibrate before adopting)

These are proposed engineering objectives for a first measured preview, not commitments. Collect a baseline with realistic load and actual hosting plan limits before setting production SLOs.

### Interactive endpoints

- p95 latency: **under 500 ms** for metadata/list/status endpoints that do not invoke an LLM or external provider.
- p95 latency: **under 2 seconds** for bounded validation and dataset preview endpoints up to the documented upload/row limits.
- Availability: measure monthly successful request ratio for owned, non-provider-dependent endpoints; do not promise an uptime percentage until the hosting plan, monitoring window and exclusions are agreed.
- Correctness: zero known cross-user data exposure in automated authorization tests; all deterministic scientific reference fixtures must pass within declared tolerances.

### Asynchronous research and analysis jobs

- Job submission acknowledgement: p95 under **1 second**, excluding upload transfer time.
- Job status freshness: visible status update within **5 seconds** after a worker state transition under normal operation.
- Every accepted job must reach a terminal state (succeeded, failed, cancelled, or timed_out) or be recoverable after a worker restart; no silently lost accepted jobs.
- Define separate per-workflow maximum runtime and resource budgets only after benchmark runs. Do not use one global timeout for PDF extraction, multi-paper literature synthesis and scientific computation.
- Retry only transient, idempotent operations; bound attempts and use exponential backoff with jitter.
- Track p50/p95/p99 latency, queue age, job completion/failure rate, retries, timeouts, CPU/memory, artifact bytes, external API calls, token use and estimated cost.

### AI/scientific quality gates

- 100% of saved factual paper-intelligence claims must carry a valid evidence reference or be explicitly marked as interpretation/hypothesis/unavailable.
- Research-gap reports must disclose source coverage and distinguish explicit statements from inferred candidates.
- No production quality threshold should be claimed until a human-reviewed, versioned evaluation set exists and baseline measurements are published.
- Scientific calculations must expose units, assumptions, method version and numerical tolerance; tests should use independent reference values.

## 3. Cost and resource budgets

Before enabling a workflow for public users, define and enforce:

- Per-user daily and monthly job quotas.
- Maximum uploaded bytes, page count, row count, columns, cells and decompressed size.
- Maximum papers per literature review and per-source request caps.
- Maximum concurrent jobs per user and globally.
- Model token/input/output budgets and maximum provider spend per run.
- Storage quotas, artifact retention, and maximum notebook/output size.
- CPU, memory, wall-clock and process-count limits for isolated execution.

A job must fail with a clear, persisted reason when it exceeds a limit. Do not silently truncate scientific input or mark partial work as complete.

## 4. Backup and disaster recovery

### Data classification

Classify before choosing backup/retention policy:

1. User metadata and experiment manifests.
2. Uploaded datasets and source PDFs (subject to license/retention constraints).
3. Derived outputs, plots, notebooks and reports.
4. Temporary job workspaces and caches.
5. Logs, traces and evaluation artifacts.

Do not back up secrets into application backups. Avoid retaining source PDFs or personal data beyond the user's selected retention and the applicable provider/license terms.

### Recovery design

- **Postgres:** use the backup and point-in-time recovery capabilities actually available on the selected Supabase plan. Verify the plan's retention window and restore process; never assume PITR is enabled.
- **Object storage:** determine whether Supabase Storage object versioning/backup is available in the deployed plan. If not, implement a documented export/replication strategy for durable artifacts before promising recovery.
- **Metadata-to-object consistency:** store object key, byte size, content type, SHA-256 checksum, owner, schema/version and lifecycle state. Validate checksums after restore.
- **Jobs:** persist state and idempotency keys. After restore/restart, reconcile queued/running jobs; mark irrecoverable jobs failed rather than fabricating completion.
- **Vector indexes/caches:** treat as rebuildable only when the source corpus, embeddings, model/version and ingestion manifest are retained and licensing permits rebuilding.
- **Encryption and access:** protect backups using provider-supported encryption and least-privilege access. Never put service-role keys or provider credentials in backup archives.

### Initial RPO/RTO proposals (unverified)

- Proposed metadata RPO: **24 hours or better**.
- Proposed metadata RTO: **8 hours or better**.
- Proposed durable-artifact RPO: **24 hours or better**, only after the storage replication/backup design exists.
- Proposed durable-artifact RTO: **24 hours or better**.

These are planning targets, not verified capabilities. Revise them to match actual provider plan limits, data volume, restore throughput and budget. If a target cannot be met, document the actual supported recovery window rather than implying compliance.

### Restore drills

Before production readiness:

1. Create a documented backup using the selected provider's supported mechanism.
2. Restore into a separate non-production project/bucket.
3. Verify schema/migration version and row counts.
4. Verify RLS and ownership behavior using two distinct test users.
5. Verify object count, object size and SHA-256 checksums.
6. Reconcile job states and orphaned object references.
7. Rebuild derived indexes from permitted source data.
8. Record elapsed time, failures and the achieved RPO/RTO.
9. Repeat after material schema/storage changes and at an agreed recurring interval.

## 5. Architecture choices that must be evaluated before deployment

No queue, sandbox, storage vendor or Python host is selected by this document. Produce an ADR from the actual branch, deployment plan and workload measurements.

| Decision | Options to evaluate | Required comparison |
|---|---|---|
| Durable job orchestration | Supabase Queues/pgmq, Vercel Workflow/Queues, managed Redis queue (if already available), database-backed outbox + worker | At-least-once semantics, retries, visibility, cancellation, idempotency, throughput, operational burden, cost, vendor coupling |
| Python API/worker hosting | Existing Vercel Python/Service capabilities, a container host already in use, or a managed container platform | Runtime duration, native scientific wheels, persistent workers, memory/CPU, cold starts, networking, deployment complexity, secrets and cost |
| Untrusted execution | Managed microVM/sandbox service, isolated container workers with hardened runtime, no remote execution (browser-only) | Kernel isolation, escape risk, egress policy, filesystem, resource quotas, auditability, startup latency and cost |
| Dataset/artifact storage | Existing Supabase Storage, compatible object storage already provisioned, or provider-native artifact storage | RLS/signed URL behavior, maximum object size, retention, versioning, backup, egress, checksums and cost |
| Metadata ownership | Existing Supabase Postgres vs legacy SQLite | Identity consistency, RLS, migrations, transactions, concurrency and backup |
| Vector retrieval | Existing Chroma vs hosted Postgres/pgvector or another existing vector service | Corpus size, filter/tenant isolation, embedding provenance, retrieval quality, backups and operating burden |
| Scheduling | Existing GitHub Actions for corpus refresh/evals; Supabase Cron or durable workflow scheduler | Job duration, retries, secrets, idempotency, overlap prevention and monitoring |
| Observability | Existing provider logs plus structured application metrics/tracing; managed observability only if justified | Trace propagation, PII redaction, retention, alerting, cost and access control |

### Decision rule

Prefer the simplest existing platform that satisfies the measured workload and threat model. Do not introduce Redis, Celery, a second database, a new vector store, or a second hosting vendor simply because the technology is familiar. Do not select browser execution as a substitute for durable server-side execution.

## 6. Release and recovery gates

Do not label the features production-ready until:

- Service ownership and on-call responsibility are named.
- SLO metrics are instrumented and measured on preview/staging.
- Load tests establish realistic concurrency and queue behavior.
- Per-user/global resource and cost limits are enforced.
- Backups are configured on the actual plan and a restore drill has passed.
- RLS and storage authorization are tested for anonymous and normal authenticated Supabase users.
- Job restart/retry/idempotency tests pass.
- Sandbox isolation tests pass before remote code execution is enabled.
- A rollback and data-migration recovery runbook exists.
- No production deployment or destructive migration occurs without explicit approval.
