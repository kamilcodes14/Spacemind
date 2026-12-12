-- Research claims and evidence (NEXUS workstream A). UNAPPLIED: owner reviews, then applies.
-- A claim is typed FACT / INTERPRETATION / HYPOTHESIS. Evidence is a source-linked record that
-- SUPPORTS, CONTRADICTS or states a LIMITATION of a claim. Ownership uses the existing
-- composite (id,user_id) foreign-key pattern. No existing RLS policy or auth setting is changed.
-- Only change to an existing table: a unique (id,user_id) constraint on research_project_items
-- (id is already the primary key, so it adds no new restriction) so experiments can be referenced.
-- normalize_quote_text() uses Unicode normalization, which Postgres only supports in a UTF8 database
-- (Supabase databases are UTF8). Fail at apply time rather than on the first evidence insert.
do $$ begin
 if current_setting('server_encoding')<>'UTF8' then raise exception 'research_claims requires a UTF8 database (found %)',current_setting('server_encoding'); end if;
end $$;

alter table public.research_project_items add constraint research_project_items_id_user_key unique (id,user_id);

create table public.research_claims (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 project_id uuid not null,
 claim_type text not null check (claim_type in ('FACT','INTERPRETATION','HYPOTHESIS')),
 statement text not null check (length(btrim(statement)) between 1 and 2000),
 limitations text not null default '' check (length(limitations)<=5000),
 status text not null default 'open' check (status in ('open','retired')),
 retired_reason text check (retired_reason is null or length(retired_reason)<=1000),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique (id,user_id),
 foreign key (project_id,user_id) references public.research_projects(id,user_id) on delete cascade,
 check (status='retired' or retired_reason is null)
);
create index research_claims_owner on public.research_claims(user_id);
create index research_claims_project on public.research_claims(project_id,user_id);

create table public.research_claim_evidence (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 claim_id uuid not null,
 stance text not null check (stance in ('SUPPORTS','CONTRADICTS','LIMITATION')),
 source_kind text not null check (source_kind in ('saved_paper','experiment','dataset','external_url')),
 saved_paper_id uuid,
 item_id uuid,
 -- Snapshot fields survive deletion of the linked saved paper or experiment.
 source_title text not null check (length(btrim(source_title)) between 1 and 500),
 doi text check (doi is null or (length(doi)<=200 and doi ~* '^10\.[0-9]{4,9}/[^[:space:]]+$')),
 source_url text check (source_url is null or (length(source_url)<=2048 and source_url ~* '^https?://[^[:space:]]+$')),
 dataset_identifier text check (dataset_identifier is null or length(btrim(dataset_identifier)) between 1 and 300),
 publication_type text not null default 'unknown' check (publication_type in ('announcement','preprint','peer_reviewed','dataset','unknown')),
 page integer check (page is null or page between 1 and 100000),
 section_ref text check (section_ref is null or length(btrim(section_ref)) between 1 and 200),
 excerpt text check (excerpt is null or length(btrim(excerpt)) between 12 and 500),
 -- true only when the excerpt was found on the cited page of a saved paper (set by trigger, never by the client).
 excerpt_verified boolean not null default false,
 retrieved_at timestamptz,
 provenance jsonb not null default '{}' check (jsonb_typeof(provenance)='object' and octet_length(provenance::text)<20000),
 source_unlinked boolean not null default false,
 created_at timestamptz not null default now(),
 unique (id,user_id),
 foreign key (claim_id,user_id) references public.research_claims(id,user_id) on delete cascade,
 foreign key (saved_paper_id,user_id) references public.saved_papers(id,user_id) on delete set null (saved_paper_id),
 foreign key (item_id,user_id) references public.research_project_items(id,user_id) on delete set null (item_id),
 check (source_kind='saved_paper' or saved_paper_id is null),
 check (source_kind='experiment' or item_id is null),
 check (source_kind<>'external_url' or source_url is not null),
 check (source_kind<>'dataset' or num_nonnulls(dataset_identifier,doi,source_url)>0),
 check (source_kind not in ('external_url','dataset') or retrieved_at is not null),
 check (page is null or source_kind in ('saved_paper','external_url')),
 check (not source_unlinked or (saved_paper_id is null and item_id is null)),
 check (not excerpt_verified or (excerpt is not null and page is not null)),
 -- Every record must stay identifiable, even after its linked paper or experiment is deleted.
 check (saved_paper_id is not null or item_id is not null or source_unlinked or doi is not null or source_url is not null or dataset_identifier is not null)
);
create index claim_evidence_owner on public.research_claim_evidence(user_id);
create index claim_evidence_claim on public.research_claim_evidence(claim_id,user_id);
create index claim_evidence_paper on public.research_claim_evidence(saved_paper_id,user_id) where saved_paper_id is not null;
create index claim_evidence_item on public.research_claim_evidence(item_id,user_id) where item_id is not null;

alter table public.research_claims enable row level security;
alter table public.research_claim_evidence enable row level security;
create policy owner_all on public.research_claims for all to authenticated using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()));
create policy owner_all on public.research_claim_evidence for all to authenticated using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()));
revoke all on public.research_claims,public.research_claim_evidence from public,anon,authenticated;
grant select,insert,update,delete on public.research_claims,public.research_claim_evidence to authenticated;
grant all on public.research_claims,public.research_claim_evidence to service_role;

-- Per-user caps, serialized like bound_research_projects().
create function public.bound_research_claims() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if auth.uid() is null or new.user_id<>auth.uid() then raise exception 'Authentication required'; end if;
 perform 1 from public.profiles where id=new.user_id for update;
 if tg_table_name='research_claims' and (select count(*) from public.research_claims where user_id=new.user_id)>=500 then raise exception 'Claim limit reached (500)'; end if;
 if tg_table_name='research_claim_evidence' then
  if (select count(*) from public.research_claim_evidence where user_id=new.user_id)>=2500 then raise exception 'Evidence limit reached (2500)'; end if;
  if (select count(*) from public.research_claim_evidence where claim_id=new.claim_id and user_id=new.user_id)>=50 then raise exception 'Evidence limit per claim reached (50)'; end if;
 end if;
 return new;
end $$;

-- A claim's type, owner, project and creation time never change: a hypothesis cannot be edited into a fact.
-- To record a result, retire the claim and create a new, evidence-backed one.
create function public.guard_research_claim() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.user_id<>old.user_id or new.project_id<>old.project_id or new.claim_type<>old.claim_type or new.created_at<>old.created_at then
  raise exception 'Claim type, owner and project are immutable; retire this claim and create a new one';
 end if;
 if new.status='open' then new.retired_reason:=null; end if;
 new.updated_at:=now();
 return new;
end $$;

-- Whitespace/case/ligature-insensitive text used to compare an excerpt with page text.
create function public.normalize_quote_text(t text) returns text language sql immutable set search_path='' as $$
 select btrim(lower(regexp_replace(normalize(coalesce(t,''),NFKC),'\s+',' ','g')))
$$;

-- Source integrity for evidence rows. Page and excerpt are re-validated on every change.
create function public.guard_claim_evidence() returns trigger language plpgsql security invoker set search_path='' as $$
declare p record; it record; cl record; page_text text; check_locator boolean:=false;
begin
 if tg_op='UPDATE' then
  if new.user_id<>old.user_id or new.claim_id<>old.claim_id or new.source_kind<>old.source_kind then
   raise exception 'Evidence owner, claim and source kind are immutable';
  end if;
  if (new.saved_paper_id is not null and new.saved_paper_id is distinct from old.saved_paper_id) or (new.item_id is not null and new.item_id is distinct from old.item_id) then
   raise exception 'Evidence cannot be repointed to another source; add a new evidence record';
  end if;
  -- Recorded when a linked paper/experiment is deleted (or unlinked); never settable by a client.
  new.source_unlinked:=old.source_unlinked or (old.saved_paper_id is not null and new.saved_paper_id is null) or (old.item_id is not null and new.item_id is null);
  new.excerpt_verified:=old.excerpt_verified;
  if new.source_kind='saved_paper' and (new.page is distinct from old.page or new.excerpt is distinct from old.excerpt) then
   if new.saved_paper_id is null then raise exception 'The page or excerpt of evidence whose saved paper was removed cannot be changed'; end if;
   check_locator:=true;
  elsif new.source_kind<>'saved_paper' and new.excerpt is distinct from old.excerpt then
   new.excerpt_verified:=false;
  end if;
 else
  new.source_unlinked:=false;
  new.excerpt_verified:=false;
  select claim_type,project_id into cl from public.research_claims where id=new.claim_id and user_id=new.user_id;
  if not found then raise exception 'Evidence must reference one of your claims'; end if;
  if new.source_kind='saved_paper' then
   if new.saved_paper_id is null then raise exception 'Saved-paper evidence needs saved_paper_id'; end if;
   check_locator:=true;
  elsif new.source_kind='experiment' then
   if new.item_id is null then raise exception 'Experiment evidence needs item_id'; end if;
   select title,execution,project_id into it from public.research_project_items where id=new.item_id and user_id=new.user_id;
   if not found then raise exception 'Experiment record not found'; end if;
   if it.execution is null then raise exception 'Experiment evidence must reference a saved calculation record'; end if;
   if it.project_id<>cl.project_id then raise exception 'Experiment belongs to a different project than the claim'; end if;
   if new.source_title is null or btrim(new.source_title)='' then new.source_title:=it.title; end if;
  end if;
 end if;
 if check_locator then
  select title,pages into p from public.saved_papers where id=new.saved_paper_id and user_id=new.user_id;
  if not found then raise exception 'Saved paper not found'; end if;
  if tg_op='INSERT' and (new.source_title is null or btrim(new.source_title)='') then new.source_title:=p.title; end if;
  if new.page is not null then
   if jsonb_array_length(p.pages)=0 then raise exception 'This saved paper has no page-level text; a page reference would be invented'; end if;
   select e->>'text' into page_text from jsonb_array_elements(p.pages) e where e->>'page'=new.page::text limit 1;
   if not found then raise exception 'Page % is not in this saved paper',new.page; end if;
  elsif new.excerpt is not null and jsonb_array_length(p.pages)>0 then
   raise exception 'An excerpt from a paper with page text must name the page it appears on';
  end if;
  if new.excerpt is not null and new.page is not null then
   if position(public.normalize_quote_text(new.excerpt) in public.normalize_quote_text(page_text))=0 then
    raise exception 'Excerpt was not found on page % of the saved paper',new.page;
   end if;
   new.excerpt_verified:=true;
  end if;
 end if;
 if new.retrieved_at is not null and new.retrieved_at>now()+interval '1 day' and (tg_op='INSERT' or new.retrieved_at is distinct from old.retrieved_at) then
  raise exception 'Retrieval date cannot be in the future';
 end if;
 return new;
end $$;

-- A FACT must keep at least one SUPPORTS record. Checked at commit so a claim and its
-- evidence can be saved together (see save_research_claim) without ever persisting an unsupported FACT.
create function public.require_fact_support() returns trigger language plpgsql security invoker set search_path='' as $$
declare cid uuid; ctype text;
begin
 if tg_table_name='research_claims' then cid:=new.id; else cid:=old.claim_id; end if;
 -- Lock the claim so two transactions removing different supports of one FACT cannot both pass (write skew);
 -- the loser re-checks after the winner commits. NO KEY UPDATE does not block ordinary evidence inserts.
 select claim_type into ctype from public.research_claims where id=cid for no key update;
 if not found then return null; end if;
 if ctype='FACT' and not exists(select 1 from public.research_claim_evidence where claim_id=cid and stance='SUPPORTS') then
  raise exception 'A FACT needs at least one supporting, source-linked evidence record';
 end if;
 return null;
end $$;
revoke all on function public.bound_research_claims(),public.guard_research_claim(),public.guard_claim_evidence(),public.require_fact_support() from public,anon,authenticated;

-- Pure text helper called by the evidence trigger with the caller's privileges.
revoke all on function public.normalize_quote_text(text) from public,anon;
grant execute on function public.normalize_quote_text(text) to authenticated,service_role;

create trigger bound_claims before insert on public.research_claims for each row execute function public.bound_research_claims();
create trigger bound_claim_evidence before insert on public.research_claim_evidence for each row execute function public.bound_research_claims();
create trigger guard_claim before update on public.research_claims for each row execute function public.guard_research_claim();
create trigger guard_evidence before insert or update on public.research_claim_evidence for each row execute function public.guard_claim_evidence();
create constraint trigger fact_needs_support after insert on public.research_claims deferrable initially deferred for each row execute function public.require_fact_support();
create constraint trigger fact_keeps_support after delete or update of stance,claim_id on public.research_claim_evidence deferrable initially deferred for each row execute function public.require_fact_support();

-- Atomic save of one claim with up to 20 evidence records (single transaction per RPC call).
create function public.save_research_claim(p_project uuid,p_type text,p_statement text,p_limitations text default '',p_evidence jsonb default '[]')
returns uuid language plpgsql security invoker set search_path='' as $$
declare uid uuid:=auth.uid(); cid uuid;
begin
 if uid is null then raise exception 'Authentication required'; end if;
 if jsonb_typeof(p_evidence) is distinct from 'array' or jsonb_array_length(p_evidence)>20 then raise exception 'Evidence must be an array of at most 20 records'; end if;
 insert into public.research_claims(user_id,project_id,claim_type,statement,limitations)
  values(uid,p_project,p_type,p_statement,coalesce(p_limitations,'')) returning id into cid;
 insert into public.research_claim_evidence(user_id,claim_id,stance,source_kind,saved_paper_id,item_id,source_title,doi,source_url,dataset_identifier,publication_type,page,section_ref,excerpt,retrieved_at,provenance)
  select uid,cid,e.stance,e.source_kind,e.saved_paper_id,e.item_id,e.source_title,e.doi,e.source_url,e.dataset_identifier,coalesce(e.publication_type,'unknown'),e.page,e.section_ref,e.excerpt,e.retrieved_at,coalesce(e.provenance,'{}'::jsonb)
  from jsonb_to_recordset(p_evidence) as e(stance text,source_kind text,saved_paper_id uuid,item_id uuid,source_title text,doi text,source_url text,dataset_identifier text,publication_type text,page integer,section_ref text,excerpt text,retrieved_at timestamptz,provenance jsonb);
 return cid;
end $$;
revoke all on function public.save_research_claim(uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_research_claim(uuid,text,text,text,jsonb) to authenticated,service_role;

-- Inspection view (RLS applies to the caller). A HYPOTHESIS or INTERPRETATION is never "established".
create view public.research_claim_overview with (security_invoker=true) as
select s.*,
 case when s.supporting_count=0 and s.contradicting_count=0 then 'unsupported'
  when s.contradicting_count=0 then 'supported'
  when s.supporting_count=0 then 'contradicted'
  else 'contested' end as evidence_state,
 (s.claim_type='FACT' and s.status='open' and s.supporting_count>0 and s.contradicting_count=0) as is_established
from (
 select c.id,c.user_id,c.project_id,c.claim_type,c.statement,c.limitations,c.status,c.created_at,c.updated_at,
  count(e.id) filter (where e.stance='SUPPORTS') as supporting_count,
  count(e.id) filter (where e.stance='CONTRADICTS') as contradicting_count,
  count(e.id) filter (where e.stance='LIMITATION') as limitation_count,
  -- Distinct source identities (paper/experiment id, else DOI, URL, dataset id, title). This is an UPPER BOUND on
  -- independent sources: the same work cited under different identifiers counts more than once.
  count(distinct coalesce(e.saved_paper_id::text,e.item_id::text,lower(e.doi),lower(e.source_url),lower(e.dataset_identifier),lower(btrim(e.source_title)))) filter (where e.stance='SUPPORTS') as supporting_sources,
  count(distinct coalesce(e.saved_paper_id::text,e.item_id::text,lower(e.doi),lower(e.source_url),lower(e.dataset_identifier),lower(btrim(e.source_title)))) filter (where e.stance='CONTRADICTS') as contradicting_sources,
  count(e.id) filter (where e.stance='SUPPORTS' and e.publication_type='peer_reviewed') as peer_reviewed_supporting_count,
  count(e.id) filter (where e.excerpt is not null and not e.excerpt_verified) as unverified_excerpt_count,
  count(e.id) filter (where e.source_unlinked) as unlinked_evidence_count
 from public.research_claims c left join public.research_claim_evidence e on e.claim_id=c.id and e.user_id=c.user_id
 group by c.id
) s;
revoke all on public.research_claim_overview from public,anon,authenticated;
grant select on public.research_claim_overview to authenticated;
grant all on public.research_claim_overview to service_role;
