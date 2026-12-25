-- ============================================================================
-- Caseleaf AI — Fresh Supabase Database & Storage Setup (SETUP.sql)
-- Run this once in your Supabase Dashboard -> SQL Editor.
-- Safe to re-run: uses IF NOT EXISTS and DROP POLICY IF EXISTS.
-- ============================================================================

-- 1. Extensions
create extension if not exists "pgcrypto";
create extension if not exists "vector";

-- 2. User Profiles (mirrors auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role_label text not null default 'Advocate',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'full_name', split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = case when excluded.full_name <> '' then excluded.full_name else public.profiles.full_name end,
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 3. User Settings (non-secret preferences only; API keys stay in server env)
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  chat_model text not null default 'gemini-helium',
  vision_model text not null default 'gemini-helium',
  thinking_level text not null default 'medium' check (thinking_level in ('low', 'medium', 'high')),
  default_language text not null default 'auto' check (default_language in ('auto', 'en', 'hi', 'hinglish')),
  include_contrary boolean not null default true,
  enable_vision_ocr boolean not null default true,
  max_passages integer not null default 10 check (max_passages between 3 and 24),
  updated_at timestamptz not null default now()
);

-- 4. Cases / Matters & Membership
create table if not exists public.cases (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  reference_no text not null default '',
  jurisdiction text not null default 'India — General',
  forum text not null default '',
  description text not null default '',
  relevant_from date,
  relevant_to date,
  is_sample boolean not null default false,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.case_members (
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  added_at timestamptz not null default now(),
  primary key (case_id, user_id)
);

-- Helper membership functions (SECURITY DEFINER avoids recursive RLS)
create or replace function public.is_case_member(target_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.case_members cm
    where cm.case_id = target_case_id
      and cm.user_id = auth.uid()
  );
$$;

create or replace function public.is_case_editor(target_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.case_members cm
    where cm.case_id = target_case_id
      and cm.user_id = auth.uid()
      and cm.role in ('owner', 'editor')
  );
$$;

create or replace function public.is_case_owner(target_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.case_members cm
    where cm.case_id = target_case_id
      and cm.user_id = auth.uid()
      and cm.role = 'owner'
  );
$$;

-- Automatically add case owner as a member
create or replace function public.handle_new_case_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.case_members (case_id, user_id, role)
  values (new.id, new.owner_id, 'owner')
  on conflict (case_id, user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_case_created on public.cases;
create trigger on_case_created
  after insert on public.cases
  for each row execute procedure public.handle_new_case_owner();

-- 5. Collections & Documents
create table if not exists public.collections (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  name text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (case_id, name)
);

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id) on delete cascade,
  title text not null,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null default 0,
  source_kind text not null default 'upload'
    check (source_kind in ('upload', 'pasted', 'web_snapshot', 'media')),
  doc_category text not null default 'other'
    check (doc_category in ('agreement', 'legislation', 'judgment', 'case_record', 'spreadsheet', 'web_snapshot', 'transcript', 'other')),
  collection_name text not null default 'General',
  tags text[] not null default '{}',
  jurisdiction text not null default 'India — General',
  document_date date,
  storage_path text,
  sha256 text not null default '',
  current_version integer not null default 1,
  page_count integer not null default 0,
  status text not null default 'queued'
    check (status in ('queued', 'extracting', 'indexing', 'ready', 'needs_review', 'failed')),
  progress integer not null default 0 check (progress between 0 and 100),
  error_message text,
  execution_status text not null default 'unknown'
    check (execution_status in ('unsigned_or_blank', 'stamped_or_sd_unverified', 'appears_dated_only', 'unknown')),
  review_flags jsonb not null default '[]'::jsonb,
  approval_status text not null default 'approved'
    check (approval_status in ('approved', 'pending', 'rejected')),
  source_url text,
  is_deleted boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  version_number integer not null,
  file_name text not null,
  storage_path text,
  sha256 text not null default '',
  size_bytes bigint not null default 0,
  note text not null default '',
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (document_id, version_number)
);

-- Raw extracted text is preserved separately from cleaned/corrected text.
create table if not exists public.document_pages (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  version_number integer not null default 1,
  page_number integer not null,
  raw_text text not null default '',
  cleaned_text text not null default '',
  user_corrected_text text,
  ocr_method text not null default 'native'
    check (ocr_method in ('native', 'gemini_vision', 'transcription', 'manual', 'web', 'spreadsheet')),
  quality_score numeric(4,3) not null default 1.0,
  needs_vision boolean not null default false,
  suppressed_noise jsonb not null default '[]'::jsonb,
  flags jsonb not null default '[]'::jsonb,
  blocks jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (document_id, version_number, page_number)
);

create table if not exists public.document_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  version_number integer not null default 1,
  page_number integer not null default 1,
  chunk_index integer not null,
  clause_ref text not null default '',
  content_cleaned text not null,
  char_start integer not null default 0,
  char_end integer not null default 0,
  bbox jsonb,
  timestamp_start real,
  timestamp_end real,
  flags jsonb not null default '[]'::jsonb,
  embedding vector(768),
  fts tsvector generated always as (to_tsvector('english', coalesce(clause_ref, '') || ' ' || coalesce(content_cleaned, ''))) stored,
  created_at timestamptz not null default now(),
  unique (document_id, version_number, chunk_index)
);

-- 6. Persistent Resumable Ingestion Jobs
create table if not exists public.ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  job_type text not null default 'ingest' check (job_type in ('ingest', 'reprocess', 'web_refresh')),
  stage text not null default 'queued'
    check (stage in ('queued', 'extracting', 'cleaning', 'chunking', 'embedding', 'completed', 'failed')),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'paused', 'completed', 'failed')),
  cursor_index integer not null default 0,
  total_items integer not null default 1,
  batch_size integer not null default 5,
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  last_error text,
  next_run_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 7. Website Sources & Snapshots
create table if not exists public.web_sources (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  url text not null,
  source_type text not null default 'page' check (source_type in ('page', 'sitemap')),
  title text not null default '',
  refresh_schedule text not null default 'manual' check (refresh_schedule in ('manual', 'daily', 'weekly')),
  last_fetched_at timestamptz,
  last_status text not null default 'pending',
  last_error text,
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  document_id uuid references public.documents(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.web_snapshots (
  id uuid primary key default gen_random_uuid(),
  web_source_id uuid not null references public.web_sources(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  version_number integer not null,
  title text not null default '',
  extracted_text text not null default '',
  sha256 text not null default '',
  http_status integer,
  fetched_at timestamptz not null default now(),
  unique (web_source_id, version_number)
);

-- 8. Chat Threads, Messages & Saved Answers
create table if not exists public.chat_threads (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New research',
  selected_document_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.chat_threads(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '',
  structured jsonb,
  citations jsonb not null default '[]'::jsonb,
  mode text not null default 'gemini' check (mode in ('gemini', 'local_search', 'error', 'user')),
  model_used text,
  language text not null default 'en',
  is_deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.saved_answers (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  thread_id uuid references public.chat_threads(id) on delete set null,
  message_id uuid references public.chat_messages(id) on delete set null,
  title text not null,
  question text not null default '',
  content text not null default '',
  structured jsonb,
  citations jsonb not null default '[]'::jsonb,
  note text not null default '',
  created_at timestamptz not null default now()
);

-- 9. Reports & Custom Templates
create table if not exists public.report_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  instructions text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  template_key text not null,
  title text not null,
  selected_document_ids uuid[] not null default '{}',
  structured jsonb,
  citations jsonb not null default '[]'::jsonb,
  mode text not null default 'gemini' check (mode in ('gemini', 'local_search', 'error')),
  model_used text,
  created_at timestamptz not null default now()
);

-- 10. Indexes
create index if not exists idx_case_members_user on public.case_members(user_id);
create index if not exists idx_documents_case_active on public.documents(case_id) where is_deleted = false;
create index if not exists idx_documents_sha on public.documents(case_id, sha256) where is_deleted = false and sha256 <> '';
create index if not exists idx_document_pages_doc on public.document_pages(document_id, version_number);
create index if not exists idx_document_chunks_case on public.document_chunks(case_id, document_id);
create index if not exists idx_document_chunks_fts on public.document_chunks using gin(fts);
create index if not exists idx_document_chunks_embedding on public.document_chunks using hnsw (embedding vector_cosine_ops);
create index if not exists idx_ingestion_jobs_pending on public.ingestion_jobs(status, next_run_at) where status in ('queued', 'paused');
create index if not exists idx_chat_threads_case_user on public.chat_threads(case_id, user_id, updated_at desc);
create index if not exists idx_chat_messages_thread on public.chat_messages(thread_id, created_at asc);
create index if not exists idx_saved_answers_user on public.saved_answers(user_id, created_at desc);
create index if not exists idx_reports_case_user on public.reports(case_id, user_id, created_at desc);

-- 11. Hybrid Retrieval Function (strictly enforces auth.uid() membership first)
create or replace function public.match_document_chunks(
  p_case_id uuid,
  p_query_text text,
  p_query_embedding vector(768) default null,
  p_document_ids uuid[] default null,
  p_jurisdiction text default null,
  p_date_from date default null,
  p_date_to date default null,
  p_match_count integer default 12
)
returns table (
  chunk_id uuid,
  document_id uuid,
  document_title text,
  doc_category text,
  source_kind text,
  source_url text,
  version_number integer,
  page_number integer,
  clause_ref text,
  content_cleaned text,
  char_start integer,
  char_end integer,
  bbox jsonb,
  timestamp_start real,
  timestamp_end real,
  flags jsonb,
  execution_status text,
  semantic_score double precision,
  keyword_score double precision
)
language sql
stable
security invoker
set search_path = public
as $$
  with allowed as (
    select
      c.*,
      d.title as document_title,
      d.doc_category,
      d.source_kind,
      d.source_url,
      d.execution_status
    from public.document_chunks c
    join public.documents d on d.id = c.document_id
    where c.case_id = p_case_id
      and public.is_case_member(p_case_id)
      and d.is_deleted = false
      and d.status in ('ready', 'needs_review')
      and d.approval_status = 'approved'
      and c.version_number = d.current_version
      and (p_document_ids is null or cardinality(p_document_ids) = 0 or d.id = any(p_document_ids))
      and (p_jurisdiction is null or p_jurisdiction = '' or d.jurisdiction ilike '%' || p_jurisdiction || '%')
      and (p_date_from is null or d.document_date is null or d.document_date >= p_date_from)
      and (p_date_to is null or d.document_date is null or d.document_date <= p_date_to)
  )
  select
    a.id as chunk_id,
    a.document_id,
    a.document_title,
    a.doc_category,
    a.source_kind,
    a.source_url,
    a.version_number,
    a.page_number,
    a.clause_ref,
    a.content_cleaned,
    a.char_start,
    a.char_end,
    a.bbox,
    a.timestamp_start,
    a.timestamp_end,
    a.flags,
    a.execution_status,
    case
      when p_query_embedding is not null and a.embedding is not null
        then 1.0 - (a.embedding <=> p_query_embedding)
      else 0.0
    end as semantic_score,
    case
      when coalesce(trim(p_query_text), '') <> ''
        then ts_rank_cd(a.fts, websearch_to_tsquery('english', p_query_text))
      else 0.0
    end as keyword_score
  from allowed a
  order by
    (case when p_query_embedding is not null and a.embedding is not null then (1.0 - (a.embedding <=> p_query_embedding)) * 0.6 else 0.0 end)
    + (case when coalesce(trim(p_query_text), '') <> '' then ts_rank_cd(a.fts, websearch_to_tsquery('english', p_query_text)) * 0.4 else 0.0 end) desc,
    a.page_number asc,
    a.chunk_index asc
  limit least(greatest(coalesce(p_match_count, 12), 1), 40);
$$;

-- 12. Row-Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.user_settings enable row level security;
alter table public.cases enable row level security;
alter table public.case_members enable row level security;
alter table public.collections enable row level security;
alter table public.documents enable row level security;
alter table public.document_versions enable row level security;
alter table public.document_pages enable row level security;
alter table public.document_chunks enable row level security;
alter table public.ingestion_jobs enable row level security;
alter table public.web_sources enable row level security;
alter table public.web_snapshots enable row level security;
alter table public.chat_threads enable row level security;
alter table public.chat_messages enable row level security;
alter table public.saved_answers enable row level security;
alter table public.report_templates enable row level security;
alter table public.reports enable row level security;

-- Profiles
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles for select using (id = auth.uid());
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles for insert with check (id = auth.uid());

-- User Settings
drop policy if exists user_settings_all_own on public.user_settings;
create policy user_settings_all_own on public.user_settings for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Cases
drop policy if exists cases_select_member on public.cases;
create policy cases_select_member on public.cases for select using (public.is_case_member(id));
drop policy if exists cases_insert_owner on public.cases;
create policy cases_insert_owner on public.cases for insert with check (owner_id = auth.uid());
drop policy if exists cases_update_editor on public.cases;
create policy cases_update_editor on public.cases for update using (public.is_case_editor(id)) with check (public.is_case_editor(id));
drop policy if exists cases_delete_owner on public.cases;
create policy cases_delete_owner on public.cases for delete using (public.is_case_owner(id));

-- Case Members
drop policy if exists case_members_select on public.case_members;
create policy case_members_select on public.case_members for select using (public.is_case_member(case_id));
drop policy if exists case_members_manage on public.case_members;
create policy case_members_manage on public.case_members for all using (public.is_case_owner(case_id)) with check (public.is_case_owner(case_id));

-- Case-scoped tables (collections, documents, versions, pages, chunks, jobs, web sources/snapshots)
drop policy if exists collections_select on public.collections;
create policy collections_select on public.collections for select using (public.is_case_member(case_id));
drop policy if exists collections_write on public.collections;
create policy collections_write on public.collections for all using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));

drop policy if exists documents_select on public.documents;
create policy documents_select on public.documents for select using (public.is_case_member(case_id));
drop policy if exists documents_insert on public.documents;
create policy documents_insert on public.documents for insert with check (public.is_case_editor(case_id) and uploaded_by = auth.uid());
drop policy if exists documents_update on public.documents;
create policy documents_update on public.documents for update using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));
drop policy if exists documents_delete on public.documents;
create policy documents_delete on public.documents for delete using (public.is_case_editor(case_id));

drop policy if exists document_versions_select on public.document_versions;
create policy document_versions_select on public.document_versions for select using (public.is_case_member(case_id));
drop policy if exists document_versions_write on public.document_versions;
create policy document_versions_write on public.document_versions for all using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));

drop policy if exists document_pages_select on public.document_pages;
create policy document_pages_select on public.document_pages for select using (public.is_case_member(case_id));
drop policy if exists document_pages_write on public.document_pages;
create policy document_pages_write on public.document_pages for all using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));

drop policy if exists document_chunks_select on public.document_chunks;
create policy document_chunks_select on public.document_chunks for select using (public.is_case_member(case_id));
drop policy if exists document_chunks_write on public.document_chunks;
create policy document_chunks_write on public.document_chunks for all using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));

drop policy if exists ingestion_jobs_select on public.ingestion_jobs;
create policy ingestion_jobs_select on public.ingestion_jobs for select using (public.is_case_member(case_id));
drop policy if exists ingestion_jobs_write on public.ingestion_jobs;
create policy ingestion_jobs_write on public.ingestion_jobs for all using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));

drop policy if exists web_sources_select on public.web_sources;
create policy web_sources_select on public.web_sources for select using (public.is_case_member(case_id));
drop policy if exists web_sources_write on public.web_sources;
create policy web_sources_write on public.web_sources for all using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));

drop policy if exists web_snapshots_select on public.web_snapshots;
create policy web_snapshots_select on public.web_snapshots for select using (public.is_case_member(case_id));
drop policy if exists web_snapshots_write on public.web_snapshots;
create policy web_snapshots_write on public.web_snapshots for all using (public.is_case_editor(case_id)) with check (public.is_case_editor(case_id));

-- Private per-user research history, saved answers, templates & reports
drop policy if exists chat_threads_own on public.chat_threads;
create policy chat_threads_own on public.chat_threads for all
  using (user_id = auth.uid() and public.is_case_member(case_id))
  with check (user_id = auth.uid() and public.is_case_member(case_id));

drop policy if exists chat_messages_own on public.chat_messages;
create policy chat_messages_own on public.chat_messages for all
  using (user_id = auth.uid() and public.is_case_member(case_id))
  with check (user_id = auth.uid() and public.is_case_member(case_id));

drop policy if exists saved_answers_own on public.saved_answers;
create policy saved_answers_own on public.saved_answers for all
  using (user_id = auth.uid() and public.is_case_member(case_id))
  with check (user_id = auth.uid() and public.is_case_member(case_id));

drop policy if exists report_templates_own on public.report_templates;
create policy report_templates_own on public.report_templates for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists reports_own on public.reports;
create policy reports_own on public.reports for all
  using (user_id = auth.uid() and public.is_case_member(case_id))
  with check (user_id = auth.uid() and public.is_case_member(case_id));

-- 13. Private Storage Bucket & Row-Level Policies
-- Files are stored at path: <case_id>/<document_id>/<version>-<filename>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'caseleaf-documents',
  'caseleaf-documents',
  false,
  26214400, -- 25 MB
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'image/png',
    'image/jpeg',
    'image/webp',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/mp4',
    'audio/x-m4a',
    'audio/webm',
    'video/mp4',
    'video/webm'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists storage_caseleaf_select on storage.objects;
create policy storage_caseleaf_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'caseleaf-documents'
    and (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    and public.is_case_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists storage_caseleaf_insert on storage.objects;
create policy storage_caseleaf_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'caseleaf-documents'
    and (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    and public.is_case_editor(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists storage_caseleaf_delete on storage.objects;
create policy storage_caseleaf_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'caseleaf-documents'
    and (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    and public.is_case_editor(((storage.foldername(name))[1])::uuid)
  );
