# Research Memory — validation status (Milestone 1)

Evidence report. First written 2026-12-13; updated 2026-12-14 (commit timestamps are authoritative). Everything marked
"ran" was executed in a fresh container against the commit named. Nothing here is a claim about production.

## 1. Which environment proved what

| Environment | What it is | Used for | Ran? |
| --- | --- | --- | --- |
| **PGlite 0.5.8** (+ pgvector) | PostgreSQL compiled to WASM, single connection, `auth.uid()` / `auth.jwt()` and roles **shimmed** by the test file | `npm run test:db`, `test:db:claims` (14 groups), `test:db:claims:anonymous` (7 groups, new) | Yes |
| **Real PostgreSQL 19.0.0-beta.20** (`embedded-postgres`, pgvector shimmed out, `auth.uid()` shimmed) | A real multi-connection server, but a **beta** version and not Supabase | `test:db:claims:concurrency` (races) | Yes |
| **Supabase** (GoTrue, PostgREST, real `auth.uid()`/`auth.jwt()`, real default privileges, anonymous sign-ins, pooler) | The deployment target | Nothing | **No**. Blocked: no non-production target provided. See `SUPABASE_VALIDATION_CHECKLIST.md`. |

No result below should be described as "tested on Supabase". The Supabase layer has not been exercised.

## 2. Commands actually run

Tree: `26dfa7a2fe5ee10e646d49d83cdc5d357faa77b9` (verified byte-identical to the tested working tree). Node 22.23.5, Python 3.12.3.

| Command | Environment | Result |
| --- | --- | --- |
| `npm run check` | Node | exit 0 |
| `npm run test:db` | PGlite | passed |
| `npm run test:db:claims` | PGlite | 14 groups passed |
| `npm run test:db:claims:anonymous` (new) | PGlite, modelled Supabase auth | 7 groups passed |
| `npm run test:db:claims:concurrency` | real PostgreSQL 19 beta | 4 passed |
| `npm test` | Node | 171 tests: 167 pass, **4 fail** (section 4; unchanged, deliberately not touched) |
| `PYTHONPATH=src python -m pytest -q tests/test_science_datasets.py tests/test_science_analysis.py` (the CI command) | Python 3.12, pinned `requirements-science.txt` | 16 passed |
| `PYTHONPATH=src python -m pytest -q tests` | Python 3.12, `requirements.txt` + science pins | 25 passed |

Mutation checks (throwaway copies; no repository file changed). A test that cannot fail proves nothing, so each guard was broken on purpose:

| Mutation | Expected | Observed |
| --- | --- | --- |
| Remove the two row-lock clauses from the claims migration | race test fails | fails: `round 0: exactly one concurrent commit may succeed, 2 !== 1` |
| Add a restrictive policy blocking `is_anonymous` users | anonymous test fails | fails: `new row violates row-level security policy "no_guests"` |
| Loosen `owner_all` on `research_claims` to `using (true)` | anonymous test fails | fails: `guest sees no other user claims, 2 !== 0` |

Preserved protections (migration unchanged since `661e69c`, checked by diff): claim-row locking, page-checked excerpt
verification, database-set `excerpt_verified`, distinct-source upper bounds, 12-character excerpt minimum, UTF-8 fail-fast.

## 3. Branch state

- `origin/nexus/research-memory` tip at time of writing: see git log; ancestors verified: `661e69c`, `2410740`, `6b4b6ae`, `26dfa7a`.
- Main (`4c1cdc7`) is 27 commits ahead of the merge-base `437a88d`. A dry-run `git merge-tree` reports **no conflicts**; main has not touched
  `supabase/`, `package.json`, `tests/supabase` or `docs/architecture` since the merge-base.
- **Not recoverable:** local commits `295e080` and `b7a8662`, the patch series and the Git bundle are not on the remote and were never
  assumed to exist. If the bundle survives on the original machine, compare it with the remote branch before deleting anything.

## 4. The four failing JavaScript tests (held for product-owner review; nothing changed)

No test was skipped, weakened or marked xfail, and `research.js` was not edited. All four fail identically at `661e69c` and at the current tip.

| Test | Root cause | Kind |
| --- | --- | --- |
| `research.test.mjs:162` "no-key Wikipedia fallback" | Test regex is `/wikipedia\\.org/` (two backslashes): a literal backslash followed by any character, which can never match a URL. The code is correct. | Test bug |
| `research.test.mjs:47` "forced web fails explicitly without key" | Expects the old message `/currently unavailable/`. A no-key Wikipedia fallback was added later; the test injects no `fetcher`, so it makes a **real network call** and the outcome depends on the machine. | Stale and non-hermetic test |
| `research.test.mjs:95` "auto mode sends astronomy follow-ups" | Asserts exactly 3 upstream calls. In auto mode with weak evidence, `research()` deliberately tries a live-web fallback (commit `5486150`): a 4th call. | Stale assertion |
| `evidence-quality.test.mjs:85` "fresh-news ... paper evidence precedes web" | `research.js:509` is `/\\b(latest|today|recent|...)\\b/i` (two backslashes): it needs a literal backslash, so the fresh-query trigger **never fires**. | **Source bug** |

The same over-escaping is on `research.js:280` (`ASTRONOMY_TERMS`) and `:283` (the direct-question pattern). Raw bytes were confirmed for
line 509; lines 280 and 283 were found by a repository-wide scan and by the effect of correcting them. Line 509 dates from `e9f3da2`;
I did not trace 280 and 283. (`space-data/providers.js:10` has `\\.` legitimately.)

**Implications for the product owner:**
1. The astronomy fast path and the "fresh news" trigger described in the code are currently **inactive**. Questions that were meant to
   bypass the model router (astronomy) always go through it, and fresh-news questions are not routed to live web retrieval by that rule.
   (They can still reach the web through the separate weak-evidence fallback.)
2. Correcting the regexes is a **behaviour change**, not a pure bug fix. In a throwaway copy it repaired tests 111 and 161, but made
   `routing.test.mjs` 64 and 65 (NASA date routing) fail: planet-related questions then skip the model router and go straight to paper
   retrieval, bypassing the NASA science-tool route. Tests 136 and 151 still fail afterwards.
3. Options for the owner (not decided here): (a) fix the regexes and change routing so NASA-data intents are excluded from the fast path;
   (b) remove the inactive regexes and make tests describe the behaviour that actually runs; (c) leave routing as is and fix only the
   three test defects (hermetic `fetcher`, current expected message, current call count, correct regex).
4. Until decided, `npm test` stays red (4 failures). That is the honest state; it should not be hidden.

## 5. Security and integrity findings (Research Memory)

**Holds up** (PGlite / PostgreSQL 19 beta; not Supabase): RLS enabled with `owner_all` policies for `authenticated`; privileges revoked from
`public`/`anon`/`authenticated` and re-granted minimally (matters on Supabase, whose defaults would grant access); functions are
`security invoker` with `set search_path=''`; the overview view is `security_invoker=true`; cross-user reads, writes, spoofed `user_id`,
cross-user references and cascades are rejected; the FACT-support write-skew is prevented by locking (mutation-checked).

**Guest model, verified against documentation.** Supabase documents that an anonymous user (`signInAnonymously()`, used at
`frontend/supabase-backend.js:17`) assumes the **`authenticated`** role, carries an `is_anonymous` JWT claim, and has a null email in
`auth.users`; the `anon` role belongs to the publishable key with no user. The new test models exactly that. It shows that, in the
model: a guest can use Research Memory with every integrity rule intact; guests and members are mutually isolated; the anon role and a
subject-less authenticated token have no access; no policy reads `is_anonymous`, so guests and members are treated identically; the
profile trigger tolerates a null email; deleting an anonymous user cascades. It is documentation-based modelling, **not** a GoTrue/PostgREST test.

| ID | Finding | Severity | Status |
| --- | --- | --- | --- |
| R1 | Guests are `authenticated`, not `anon`; the earlier "anon has no access" test did not describe guests. | Medium (coverage gap, not a leak) | **Partly addressed:** modelled PGlite test added. Real behaviour **unverified** (needs Supabase). |
| R2 | Caps (500 claims, 2500 evidence rows) are per `auth.uid()`; anonymous sign-in can mint unlimited users. Supabase documents a default IP rate limit of 30 anonymous sign-ins/hour and recommends CAPTCHA; this project's dashboard values are not visible from the repo. | Medium (abuse/cost) | **Characterised by test, not fixed.** Dashboard setting unverified. |
| R3 | `auth.uid()` / `auth.jwt()` are shimmed; the shim now reads `request.jwt.claims` JSON like PostgREST, but is still not compared with the real function definitions. | Medium (assumption) | Open |
| R4 | The cap trigger raises "Authentication required" when `auth.uid()` is null, so `service_role` cannot insert claims through it. | Low | Open; product decision |
| R5 | The cap trigger locks the owner's `profiles` row. Profiles are created by a trigger on `auth.users` and the new test shows this includes guests, so the row exists. | Low | Mitigated for guests (modelled) |
| R6 | Real-Postgres runs use a **beta** engine with pgvector shimmed out. | Low | Open (environment) |
| R7 | Source counts are a distinct-source **upper bound**; same as Validity Engine V4. | Medium (validity) | By design, flagged |
| R8 | No policy distinguishes guests from members and the app has no guest-upgrade flow (`linkIdentity` is not used). Equal treatment may be intended, but it is an implicit decision. If guests are ever restricted, Supabase advises checking `is_anonymous` in a restrictive policy and notes a stale-claim window after identity linking. `supabase/config.toml` has no `enable_anonymous_sign_ins` entry (local default not verified here). | Informational | Needs product decision |

**Migration safety** (static review only): the migration was not applied to any database with existing data and no production migration was run.
It creates new objects and references existing tables by foreign key; it fails fast on non-UTF-8 encoding; there is no rollback script.
Apply it to a Supabase *branch* first (see the checklist).

## 6. What remains for Milestone 1

1. Run `SUPABASE_VALIDATION_CHECKLIST.md` against an approved **non-production** target (blocked). This is the only way to settle R1, R2, R3, R6.
2. Product decisions: R4 (`service_role` writes), R8 (guest treatment), and the JavaScript routing question in section 4.
3. Resolve or reassign the four JavaScript failures (owner decision; not done).
4. Decide whether the claims migration needs a documented rollback script.
