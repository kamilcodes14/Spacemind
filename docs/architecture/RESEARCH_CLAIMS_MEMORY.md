# Research claims and evidence (NEXUS, Research Memory milestone 1)

Status: **proposed, unapplied.** `supabase/migrations/20261210120000_research_claims.sql` has been run only in
PGlite and in a scratch real-Postgres instance, never against Supabase. The owner applies it after review.

## What it adds

| Object | Purpose |
| --- | --- |
| `research_claims` | One statement per row, typed `FACT`, `INTERPRETATION` or `HYPOTHESIS`; `limitations` text; `open`/`retired`. |
| `research_claim_evidence` | Source-linked records that `SUPPORTS`, `CONTRADICTS` or state a `LIMITATION` of a claim. |
| `save_research_claim(...)` | RPC saving a claim plus up to 20 evidence records in one transaction. |
| `research_claim_overview` | Read-only `security_invoker` view: counts, distinct sources, `evidence_state`, `is_established`. |
| `normalize_quote_text(text)` | Pure helper (NFKC, lower-case, whitespace-collapsed) used to compare excerpts with page text. |

## Rules enforced by the database

1. `claim_type` is exactly `FACT`, `INTERPRETATION` or `HYPOTHESIS` and is immutable. A hypothesis cannot be edited
   into a fact; retire it and create a new, evidence-backed claim.
2. A `FACT` needs at least one `SUPPORTS` record, checked at commit (deferred constraint), so a claim and its evidence
   can be written together but an unsupported FACT never persists. Its last supporting record cannot be deleted
   or relabelled. The check locks the claim row (`FOR NO KEY UPDATE`), so two concurrent transactions removing
   *different* supports of the same FACT cannot both succeed (see "Concurrency").
3. `is_established` is true only for an open FACT with support and no contradiction. It means "structurally
   evidenced and uncontested", not "proven". Hypotheses and interpretations are never established.
4. Contradicting evidence is first-class (`contested`/`contradicted`); limitations are recorded as `LIMITATION`
   evidence and in the claim's `limitations` text.
5. Evidence names a source: `saved_paper` (FK), `experiment` (FK to a saved calculation record in the same project),
   `dataset` (identifier, DOI or URL) or `external_url`. Mismatched combinations are rejected.
6. Provenance kept: DOI (format-checked), http(s) URL, dataset identifier, `publication_type`
   (`announcement`, `preprint`, `peer_reviewed`, `dataset`, `unknown`), page, section, excerpt (12-500 characters),
   `retrieved_at` (required for datasets and external URLs, never in the future), free-form `provenance` JSON.
7. **Traceable pages and quotations.** For a saved paper, `page` must exist in its page text (abstract-only papers
   accept no page). If an excerpt is given, it must occur on that page (case, whitespace and ligature insensitive);
   `excerpt_verified` is then set by the database. Page and excerpt are re-validated on every update. Excerpts
   from sources the database cannot read (web pages, datasets, abstract-only papers) are stored with
   `excerpt_verified = false` and counted in `unverified_excerpt_count`. A client can never set the flag.
8. Deleting a saved paper or experiment keeps the evidence with a title snapshot and flags it `source_unlinked`
   (not client-settable). The page and excerpt of unlinked evidence can no longer be edited.
9. Ownership: existing `(id,user_id)` composite foreign keys plus owner-only RLS. `anon` has no access.
10. Caps: 500 claims per user, 2,500 evidence records per user, 50 per claim, serialised by the profile row lock.

Users inspect and control everything through ordinary owner CRUD plus the overview. Account deletion cascades.

## Reading the overview honestly

- `supporting_count` counts **records**; `supporting_sources` counts **distinct source identities** (paper or
  experiment id, else DOI, URL, dataset id, title). It is an *upper bound* on independent sources: one work cited
  under two identifiers counts twice, and a preprint and its journal version count as two. Independence is not
  determined by the database.
- `peer_reviewed_supporting_count` relies on the user-supplied `publication_type`, which the database does not verify.
- An experiment record is "a saved calculation record" (code and output stored by the client). The database cannot
  prove that analysis was actually executed, and the record can be edited after it is cited.

## Changes to existing objects

One: `alter table research_project_items add constraint research_project_items_id_user_key unique (id,user_id)`
(`id` is already the primary key, so no new restriction). No RLS policy, grant, authentication or guest setting is
changed. Requires PostgreSQL 15+ (`ON DELETE SET NULL (column)`, `security_invoker` views) and a **UTF8 database**
(the migration fails fast otherwise, because Unicode normalisation needs it). Supabase satisfies both.
Service-role inserts into the claim tables are refused by the cap trigger (`auth.uid()` is null), as for
`research_projects`; writes go through the user's session.

## Example

```js
const {data:claimId}=await supabase.rpc('save_research_claim',{
 p_project:projectId, p_type:'HYPOTHESIS', p_statement:'TrES-2 b may retain a thin atmosphere',
 p_limitations:'Single-band photometry only',
 p_evidence:[{stance:'SUPPORTS',source_kind:'saved_paper',saved_paper_id:paperId,page:3,excerpt:'quoted text on page 3'},
  {stance:'LIMITATION',source_kind:'dataset',source_title:'Kepler Q1 PDCSAP',dataset_identifier:'MAST:KIC11446443',retrieved_at:'2026-12-02T10:00:00Z',publication_type:'dataset'}]});
```

## Review findings and fixes (this milestone)

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| 1 | **Write skew:** two concurrent transactions each deleting a *different* support of one FACT both committed, leaving a FACT with no support (reproduced on real Postgres: both commits succeeded). | High (integrity) | Fixed: commit-time check takes `FOR NO KEY UPDATE` on the claim; test passes 5/5 rounds. |
| 2 | Page was validated on insert only; `update ... set page = 99` bypassed the invented-page check. | Medium | Fixed: locator re-validated on update; unlinked evidence locator frozen. |
| 3 | Excerpts were free text: a FACT could cite page 2 with a fabricated quotation. | Medium (scientific validity) | Fixed: excerpt must occur on the cited page; `excerpt_verified` is server-set. |
| 4 | Overview counted records only, so two citations of one paper read as two supports. | Medium (honesty) | Fixed: added `supporting_sources`, `contradicting_sources`, labelled as upper bounds. |
| 5 | Blank or one-word excerpts accepted. | Low | Fixed: excerpt must be 12-500 characters. |
| 6 | Non-UTF8 database would fail at the first evidence insert. | Low | Fixed: migration fails fast at apply time. |
| 7 | Reviewed, not a bug: `execution` jsonb is already constrained to an object with `code` and `output`; JSON `null` cannot masquerade as an experiment. | n/a | Verified. |

## Security and data-integrity assessment

- **Isolation:** owner-only RLS on both tables; composite FKs stop evidence from referencing another user's
  claim, paper or experiment even for a forged `user_id`; the view is `security_invoker`; `anon` is denied;
  function search paths are pinned; trigger functions are not executable by clients; the only client-callable
  functions are `save_research_claim` and the pure `normalize_quote_text`. Covered by 14 PGlite test groups.
- **Integrity:** typing, FACT support, immutability, caps, locator checks, cascade and unlink behaviour are enforced
  in the database, independent of client code. Races on the FACT rule and the claim cap were tested with concurrent
  connections.
- **Trust boundary (not solved here):** `doi`, `publication_type`, `source_url`, `provenance` and an experiment's
  `execution` are user-asserted. The database checks format and consistency, not truth. It cannot judge that a quote
  *entails* a claim. Excerpts and provenance may contain third-party text; excerpts are capped at 500 characters.
- **Not covered:** the account-export function does not yet include claims; no rate limiting beyond caps.

## Verification

```
npm run test:db:claims               # PGlite: 14 test groups
npm run test:db                      # existing suite; applies every migration including this one
npm run test:db:claims:concurrency   # real Postgres; needs: npm i --no-save embedded-postgres pg (skips otherwise)
```

## Rollback

```sql
drop view if exists public.research_claim_overview;
drop function if exists public.save_research_claim(uuid,text,text,text,jsonb);
drop table if exists public.research_claim_evidence;
drop table if exists public.research_claims;
drop function if exists public.require_fact_support();
drop function if exists public.guard_claim_evidence();
drop function if exists public.guard_research_claim();
drop function if exists public.bound_research_claims();
drop function if exists public.normalize_quote_text(text);
alter table public.research_project_items drop constraint if exists research_project_items_id_user_key;
```

## Known limitations

- No UI and no Edge Function yet; nothing in the app calls the schema.
- Real-engine testing used an embedded PostgreSQL 19 beta with the pgvector extension shimmed out, not a Supabase
  project. Behaviour on Supabase's Postgres 15/17 with real PostgREST is unverified.
- Excerpt matching misses hyphenated line breaks (`atmo-\nsphere`) and text the PDF extractor garbled; those
  excerpts are rejected rather than accepted.
- Citing an experiment does not freeze it: a later edit to the saved calculation is not detected (a stored digest
  is a recommended follow-up).
- Datasets have no table of their own; no claim-to-claim links or research-question table.
- Open PRs #29 and #31 add no migration or table that collides with these names (checked by diff against the
  base commit), but their application logic has not been reviewed against this schema.
