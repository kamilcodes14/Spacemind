# Research Memory — validation status (Milestone 1)

Evidence report, 2026-12-13. Everything marked "ran" was executed in a fresh container against the commit named.
Nothing here is a claim about production.

## 1. Which environment proved what

| Environment | What it is | Used for | Ran today? |
| --- | --- | --- | --- |
| **PGlite 0.5.8** (+ pgvector) | PostgreSQL compiled to WASM, single connection, `auth.uid()` and roles **shimmed** by the test file | `npm run test:db`, `npm run test:db:claims` | Yes |
| **Real PostgreSQL 19.0.0-beta.20** (`embedded-postgres`, pgvector shimmed out, `auth.uid()` shimmed) | A real multi-connection server, but a **beta** version and not Supabase | `npm run test:db:claims:concurrency` (races) | Yes |
| **Supabase** (GoTrue, PostgREST, real `auth.uid()`, real default privileges, anonymous sign-ins) | The deployment target | Nothing | **No** |

No result below should be described as "tested on Supabase". The Supabase layer has not been exercised.

## 2. Commands actually run (commit `661e69c`, scratch worktree, Node 22.23.5)

| Command | Result |
| --- | --- |
| `npm run check` | exit 0 |
| `npm run test:db:claims` (PGlite) | 14 groups passed |
| `npm run test:db` (PGlite) | passed |
| `npm run test:db:claims:concurrency` (real PostgreSQL 19 beta) | 4 passed |
| `npm test` | 171 tests: 167 pass, **4 fail** (see section 4) |
| Mutation check on the concurrency test | With the two row-lock clauses removed from a throwaway copy of the migration, the race test **fails** (`round 0: exactly one concurrent commit may succeed, 2 !== 1`). The test detects the write-skew; it is not vacuous. |

Not run today: Python suites for the main branch (`python -m pytest tests`, CI science validation). The earlier
figures (25 and 16 passed) are therefore **not re-verified** in this report.

## 3. Branch state

- `origin/nexus/research-memory` = `661e69ce9dc233d704f42563291786051792decc` (verified; author and message match).
- It holds 4 commits on top of merge-base `437a88d`: `3dc4271` (migration), `3e86488` (PGlite tests), `34e26ed`
  (concurrency test), `661e69c` (docs).
- Main (`4c1cdc7`) is 27 commits ahead. A dry-run `git merge-tree` reports **no conflicts**; main has not touched
  `supabase/`, `package.json`, `tests/supabase` or `docs/architecture` since the merge-base. Migration timestamp
  `20261210120000` sorts after every migration on main.
- **Not recoverable here:** local commits `295e080` and `b7a8662`, and the patch series and Git bundle, do not exist in
  this container or on the remote. The pushed branch has different SHAs (it appears to be a rebased or squashed form).
  I cannot confirm the content of the missing artefacts and have not assumed it. If the bundle still exists on the
  original machine, it should be compared against the remote branch before anything is deleted.

## 4. The four failing JavaScript tests: root causes

All four fail on the branch at `661e69c` and are unrelated to the claims migration. The handover reports the same failures on untouched main; I did **not** re-run main today. Causes were found by reading
the code, instrumenting the fetcher, and testing candidate fixes **in a throwaway copy only** (no repository file
was changed).

| Test | Root cause | Kind |
| --- | --- | --- |
| `research.test.mjs:162` "no-key Wikipedia fallback" | The test regex is `/wikipedia\\.org/` (two backslashes). In a regex literal that means "a literal backslash then any character", which can never match a URL. The code is correct. | Test bug |
| `research.test.mjs:47` "forced web fails explicitly without key" | Expects the old message `/currently unavailable/`. A no-key Wikipedia fallback was added later; the test injects no `fetcher`, so it makes a **real network call** and the outcome depends on the machine (here: a different 503 message). | Stale and non-hermetic test |
| `research.test.mjs:95` "auto mode sends astronomy follow-ups" | Asserts exactly 3 upstream calls. In auto mode with weak evidence, `research()` now deliberately tries a live-web fallback (commit `5486150`), a 4th call. | Stale assertion |
| `evidence-quality.test.mjs:85` "fresh-news ... paper evidence precedes web" | `research.js:509` is `/\\b(latest|today|recent|...)\\b/i` (two backslashes): it requires a literal backslash, so the "fresh query" trigger **never fires**; no web search is made. | **Source bug** |

**Source defect, wider than the tests.** The same over-escaping is on `research.js:280` (`ASTRONOMY_TERMS`) and
`:283` (the "what/who/why ... planet/star/..." direct-question pattern). Raw bytes were confirmed for line 509 (`/ \ \ b (`); lines 280 and 283 were identified by a repository-wide scan and
by the fact that correcting them changed test outcomes (below). Line 509 dates from the original commit `e9f3da2`; I did
not trace when 280 and 283 were introduced. These three routing regexes therefore do not do what they describe. (`space-data/providers.js:10` contains `\\.` legitimately and is fine.)

**Fixing it is not a one-line change.** In a throwaway copy I corrected the four regexes. Result: tests 111 and 161
then pass, but tests `routing.test.mjs` 64 and 65 (NASA date routing) start **failing**: once the astronomy regex
works, questions mentioning a planet skip the model router and go straight to paper retrieval, bypassing the NASA
science-tool route. Tests 136 and 151 still fail. So the fix changes product behaviour and needs an owner decision.
It also lies outside Research Memory and the Validity Engine, so I have **not** applied it.

## 5. Security and integrity findings (Research Memory)

Verified by reading the migration, plus PGlite and real-Postgres tests where noted.

**Holds up (tested on PGlite/PG19-beta, not Supabase):**
- RLS enabled on both tables with `owner_all` policies for `authenticated`; table, function and view privileges are
  explicitly revoked from `public`, `anon`, `authenticated` and re-granted minimally. This matters on Supabase,
  whose default privileges would otherwise grant access.
- All functions are `security invoker` with `set search_path=''`; the overview view is `security_invoker=true`,
  so it cannot bypass RLS.
- Cross-user reads, writes, spoofed `user_id`, cross-user references and cascades are rejected (test group 11).
- The FACT-support write-skew is prevented by locking, shown by the mutation check above.

**Open findings:**

| ID | Finding | Severity | Why it is not yet settled |
| --- | --- | --- | --- |
| R1 | **Guest users are `authenticated`, not `anon`.** The app uses `signInAnonymously()` (`frontend/supabase-backend.js:17`). Supabase gives such users the `authenticated` role plus an `is_anonymous` claim. The test "anon role has no access" therefore does not describe what a guest can do: a guest **can** read and write their own claims. No test uses an authenticated user with `is_anonymous=true`. | Medium (coverage gap, not a leak) | Needs a real Supabase project |
| R2 | **Per-user caps (500 claims, 2500 evidence rows) are per `auth.uid()`.** Anonymous sign-in can create unlimited users, so caps limit one session, not abuse. Rate limits or CAPTCHA for anonymous sign-in are a Supabase project setting that cannot be seen from the repo. | Medium (abuse/cost) | Dashboard setting, unverified |
| R3 | `auth.uid()` is **shimmed** in every test (`request.jwt.claim.sub`). Real Supabase reads the `request.jwt.claims` JSON. Behaviour should match but is unproven. | Medium (assumption) | Needs real Supabase |
| R4 | The cap trigger raises "Authentication required" when `auth.uid()` is null, so **`service_role` cannot insert claims** through the trigger. Possibly intended, but undocumented; a backend job that writes claims would fail. | Low | Product decision |
| R5 | The cap trigger locks the owner's `profiles` row (`for update`). Profiles are created by a trigger on `auth.users`, so the row should always exist; if it were missing, the lock would silently not serialise the cap check. | Low | Not reproduced |
| R6 | pgvector is shimmed out in the real-Postgres run, and the engine is a **beta** (19.0.0-beta.20). Supabase runs a stable release. | Low | Environment gap |
| R7 | Source counts are an **upper bound** on distinct sources (same work under different identifiers counts twice). Documented in the view; the Validity Engine review (V4) is the same problem. | Medium (validity) | By design, flagged |

**Migration safety (static review only; the migration was not applied to any database with existing data, and no
production migration was run):** it creates new objects only and references existing tables by foreign key. The
migration fails fast on non-UTF-8 encoding. No rollback script exists. Applying to a Supabase *branch* database
first is recommended.

## 6. What remains for Milestone 1

1. Run the migration and the claims tests against a **non-production Supabase project or branch** (needs your
   approval and a target; see the report). That settles R1, R2, R3 and R6.
2. Decide R4 (should `service_role` be able to insert claims?).
3. Add a test for an authenticated user carrying `is_anonymous=true` (cheap, can be done on PGlite).
4. Re-verify the Python suites on this commit.
5. Resolve or reassign the four JavaScript failures (section 4), which belong to the routing owner.
