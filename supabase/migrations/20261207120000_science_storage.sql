-- Private scientific dataset and experiment artifact storage.
-- Apply only after review; this migration is committed to the feature branch and
-- is not applied to the hosted Supabase project by this change.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('science-datasets', 'science-datasets', false, 20971520, array['text/csv', 'application/json', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/fits', 'text/plain', 'application/octet-stream']),
  ('science-artifacts', 'science-artifacts', false, 10485760, array['application/json'])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.science_datasets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_name text not null check (length(btrim(file_name)) between 1 and 255),
  format text not null check (format in ('csv', 'json', 'xlsx', 'fits')),
  content_type text not null check (content_type in ('text/csv', 'application/json', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/fits', 'text/plain', 'application/octet-stream')),
  size_bytes bigint not null check (size_bytes between 1 and 20971520),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  object_path text not null,
  inspection jsonb not null default '{}'::jsonb
    check (jsonb_typeof(inspection) = 'object' and octet_length(inspection::text) < 50000),
  created_at timestamptz not null default now(),
  unique (id, user_id),
  unique (object_path),
  check (object_path = user_id::text || '/' || id::text || '.' || format)
);
create index science_datasets_owner_created on public.science_datasets(user_id, created_at desc);
alter table public.science_datasets enable row level security;
create policy science_datasets_owner_all on public.science_datasets
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
revoke all on public.science_datasets from public, anon, authenticated;
grant select, insert, update, delete on public.science_datasets to authenticated;
grant all on public.science_datasets to service_role;

create table public.science_experiments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null,
  title text not null check (length(btrim(title)) between 1 and 200),
  artifact_path text not null,
  artifact_size_bytes bigint not null check (artifact_size_bytes between 1 and 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb not null default '{}'::jsonb
    check (jsonb_typeof(manifest) = 'object' and octet_length(manifest::text) < 50000),
  created_at timestamptz not null default now(),
  unique (id, user_id),
  unique (artifact_path),
  foreign key (project_id, user_id)
    references public.research_projects(id, user_id) on delete cascade,
  check (artifact_path = user_id::text || '/' || id::text || '.json')
);
create index science_experiments_owner_created on public.science_experiments(user_id, created_at desc);
create index science_experiments_project on public.science_experiments(project_id, user_id, created_at desc);
alter table public.science_experiments enable row level security;
create policy science_experiments_owner_all on public.science_experiments
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
revoke all on public.science_experiments from public, anon, authenticated;
grant select, insert, update, delete on public.science_experiments to authenticated;
grant all on public.science_experiments to service_role;

create policy science_datasets_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'science-datasets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy science_datasets_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'science-datasets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy science_datasets_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'science-datasets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy science_artifacts_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'science-artifacts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy science_artifacts_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'science-artifacts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy science_artifacts_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'science-artifacts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
