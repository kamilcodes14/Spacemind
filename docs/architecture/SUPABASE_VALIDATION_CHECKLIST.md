# Supabase validation checklist (Research Memory, future non-production run)

Status: **not executed.** No non-production target has been provided, so nothing in this file has been run. It lists what a
future run must check, so that the result can be reported as real-Supabase evidence and kept apart from PGlite and local PostgreSQL results.

## Ground rules
- Use only a **dedicated non-production** Supabase project or database branch with no real user data. Never production. Record the project
  reference and confirm with the approver that it is not production before any command runs.
- Apply only this repository's migrations, in filename order, to that target. Change no dashboard setting without approval; record settings, do not edit them.
- Use that target's own keys only. Delete test users afterwards. Stop and report on anything unexpected (existing data, a production-looking reference, an unexplained failure).

## A. Record the environment
- `select version()`, `show server_encoding` (expect UTF8), installed extensions with versions (pgvector).
- Dashboard: anonymous sign-ins enabled? CAPTCHA or Turnstile on? anonymous sign-in rate limit (documented default: 30/hour/IP)? JWT expiry? email confirmation? exposed schemas? connection mode used by the app (pooler)?
- Repository commit SHA under test.

## B. Migration safety
- Apply all migrations to an empty target; record time and errors. Re-applying the claims migration should fail cleanly, not corrupt.
- Confirm UTF-8 fail-fast behaviour is not tripped on a UTF-8 target.

## C. Catalog checks (SQL on the target)
| Check | Settles |
| --- | --- |
| RLS enabled on `research_claims`, `research_claim_evidence`; policies are the expected `owner_all` ones | RLS |
| `has_table_privilege` / `has_function_privilege` for `anon`: no table, view or `save_research_claim` access; for `authenticated`: only intended | real default privileges |
| `research_claim_overview` has `security_invoker=true` in `reloptions` | view cannot bypass RLS |
| `pg_get_functiondef('auth.uid()'::regprocedure)` and `auth.jwt()` compared with the test shims | R3 |
| Supabase security and performance advisors: no new findings from the claims objects | linting |

## D. Black-box checks through the Data API with real sessions
Use supabase-js with the publishable key; two independent `signInAnonymously()` sessions (G1, G2) and, if possible, one permanent user (M).
1. **R1.** Decode a guest JWT: role `authenticated`, `is_anonymous: true`; `auth.users` row has null email. Confirm the whole guest flow works through RPC `save_research_claim`.
2. **Integrity through the API:** FACT without support rejected; fabricated excerpt rejected; 11-character excerpt rejected and 12 accepted; a client-supplied `excerpt_verified=true` is ignored.
3. **Isolation:** G2 and M cannot read, update, delete or cite G1's claims, evidence, papers or projects; spoofed `user_id` rejected.
4. **Anon role:** the publishable key with no session is denied on tables, view and RPC.
5. **R4.** Call the RPC with the target's secret (service_role) key; record the outcome and report it for a product decision.
6. **R2.** Confirm the per-user cap through the API; then measure anonymous sign-ins from one address until the configured limit (HTTP 429) and whether CAPTCHA is enforced. Report the numbers; change nothing.
7. **Concurrency through the pooler:** at least 20 rounds of two parallel RPC calls removing different supports of one FACT (expect exactly one to succeed), and two inserts racing at 499 claims (expect one to succeed).
8. **Cleanup:** deleting anonymous users through the admin API cascades to claims and evidence without foreign-key errors.
9. **Stale claim:** not applicable while the app has no `linkIdentity` flow (finding R8); repeat if one is added.

## E. Report
For each check: expected, observed, pass or fail, and the environment (Supabase). Include project reference (not keys), PostgreSQL version, extension versions, date and SHA. Do not merge PGlite, local PostgreSQL and Supabase results into one claim.

## Decisions needed before running
Approved non-production target; permission to apply this repository's migrations to it; who may view or change its dashboard settings.
