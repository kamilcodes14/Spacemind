# Architecture Decision Record: Scientific AI Platform

**Status:** Proposed, pending deployment constraints confirmation  
**Date:** 2026-12-06

## Context

SpaceMind currently has three distinct execution paths:

1. Hosted frontend and research services on Vercel + Supabase Edge Functions.
2. A retained local FastAPI + SQLite + LlamaIndex + Chroma research application.
3. A browser-side Pyodide scientific runtime inside an isolated iframe/worker context.

The feature specification requires Python-first scientific and AI services, durable experiment records, evidence-grounded paper analysis, and long-running literature synthesis.

## Decision

Do not make the legacy FastAPI/SQLite application the default hosted backend for these features, and do not duplicate its local account/session model.

Use the following boundaries:

- **Frontend:** existing JavaScript application and Mission Lab.
- **Identity and hosted persistence:** existing Supabase Auth/Postgres/Storage patterns, with ownership enforced server-side and RLS.
- **Interactive local computation:** existing Pyodide workflow for supported, user-reviewed calculations.
- **Python domain layer:** reusable, typed Python modules for dataset validation/analysis, paper extraction/intelligence, experiment manifests, and literature-gap analysis.
- **Long-running orchestration:** a separately deployable Python worker/API or other durable job runtime, selected only after reviewing hosting constraints, current Vercel/Supabase capabilities, operational cost, and security.
- **Untrusted server-side code execution:** separate sandbox service/worker with resource limits and no default network access. Never execute user/AI code in the normal FastAPI request process.

## Consequences

### Positive

- Preserves the supported hosted architecture.
- Avoids a second user database and identity boundary.
- Reuses the existing browser scientific workspace.
- Keeps Python as the scientific and AI domain layer.
- Allows long-running work without blocking interactive API requests.
- Makes execution isolation an explicit security boundary.

### Trade-offs

- Requires a defined secure service-to-service identity and API contract if a separate Python service is deployed.
- Requires durable job orchestration and status persistence.
- Browser Pyodide and remote Python workflows will have different capabilities and must be labelled clearly.
- Some existing local Python modules may need refactoring before reuse in a multi-user hosted service.

## Alternatives considered

### A. Put all new work in Supabase Edge Functions

Rejected as the sole implementation path because the required scientific Python libraries, PDF processing and potentially long-running analysis do not fit the existing JavaScript/Deno Edge Function model cleanly.

### B. Put all work in the legacy FastAPI service

Rejected as the default without further infrastructure work because it uses a separate SQLite account/session system and is documented as a local/legacy path, not the current hosted research backend.

### C. Execute arbitrary Python in the ordinary API process

Rejected for security reasons. Process-local execution does not provide sufficient isolation for untrusted code.

### D. Replace the frontend with Python

Rejected. The current frontend is working and the project explicitly retains JavaScript for browser UI and interactions.

## Revisit when

- The user confirms the intended Python hosting/runtime and budget.
- A secure service-to-service authentication pattern is selected.
- The chosen job runtime and sandbox are available in the target deployment environment.
- Current Vercel/Supabase deployment capabilities have been verified against the intended workload.
