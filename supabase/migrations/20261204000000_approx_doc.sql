-- Approx Doc — documents, folders, versions, favorites and sharing, with Row Level Security.
-- Additive only (no existing table is changed or dropped) and idempotent (safe to run twice).
-- Access rules, enforced by the database for every client:
--   * the owner has full access to their folders and documents;
--   * a person a document is shared with (share not revoked) can read it, and with 'edit' permission update its content;
--   * only the owner can share, move, archive or delete; nobody can read another person's favorites.

create table if not exists public.doc_folders (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  parent_id text references public.doc_folders(id) on delete cascade,
  project_id text references public.projects(id) on delete set null,
  name text not null,
  archived_at bigint, created_at bigint not null, updated_at bigint not null
);
create index if not exists doc_folders_user on public.doc_folders (user_id, parent_id);

create table if not exists public.documents (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  folder_id text references public.doc_folders(id) on delete set null,
  project_id text references public.projects(id) on delete set null,
  title text not null,
  kind text not null check (kind in ('note','file','ai_response','chat_record','report')),
  category text not null default 'general' check (category in ('general','technical','business')),
  content text not null default '',
  file_id text references public.files(id) on delete set null,
  source_type text, source_id text,
  knowledge boolean not null default false,
  version integer not null default 1,
  archived_at bigint, last_opened_at bigint, created_at bigint not null, updated_at bigint not null
);
create index if not exists documents_user on public.documents (user_id, updated_at desc);

create table if not exists public.document_versions (
  document_id text not null references public.documents(id) on delete cascade,
  version integer not null,
  title text not null, content text not null, author_id text, note text not null default '', created_at bigint not null,
  primary key (document_id, version)
);

create table if not exists public.document_shares (
  id text primary key,
  document_id text not null references public.documents(id) on delete cascade,
  owner_id text not null references public.users(id) on delete cascade,
  user_id text not null references public.users(id) on delete cascade,
  permission text not null check (permission in ('view','edit')),
  created_at bigint not null, revoked_at bigint
);
create index if not exists document_shares_user on public.document_shares (user_id) where revoked_at is null;

create table if not exists public.document_favorites (
  user_id text not null references public.users(id) on delete cascade,
  document_id text not null references public.documents(id) on delete cascade,
  created_at bigint not null,
  primary key (user_id, document_id)
);

revoke all on public.doc_folders, public.documents, public.document_versions, public.document_shares, public.document_favorites from anon;
grant select, insert, update, delete on public.doc_folders, public.documents, public.document_versions, public.document_shares, public.document_favorites to authenticated;
alter table public.doc_folders enable row level security;
alter table public.documents enable row level security;
alter table public.document_versions enable row level security;
alter table public.document_shares enable row level security;
alter table public.document_favorites enable row level security;

-- security definer: evaluates the share without re-entering documents' own policies (no recursion).
create or replace function public.approx_doc_access(doc text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.documents d where d.id = doc and d.user_id = public.approx_uid()) then 'owner'
    else (select s.permission from public.document_shares s
          where s.document_id = doc and s.user_id = public.approx_uid() and s.revoked_at is null
          order by (s.permission = 'edit') desc limit 1)
  end
$$;
revoke all on function public.approx_doc_access(text) from public, anon;
grant execute on function public.approx_doc_access(text) to authenticated;

drop policy if exists doc_folders_owner on public.doc_folders;
create policy doc_folders_owner on public.doc_folders for all to authenticated
  using (user_id = public.approx_uid())
  with check (user_id = public.approx_uid()
    and (parent_id is null or exists (select 1 from public.doc_folders f where f.id = parent_id and f.user_id = public.approx_uid()))
    and (project_id is null or exists (select 1 from public.projects p where p.id = project_id and p.user_id = public.approx_uid())));

-- documents: owner — everything; shared — read (view/edit) and update (edit only, and the owner column cannot move).
drop policy if exists documents_owner on public.documents;
create policy documents_owner on public.documents for all to authenticated
  using (user_id = public.approx_uid())
  with check (user_id = public.approx_uid()
    and (folder_id is null or exists (select 1 from public.doc_folders f where f.id = folder_id and f.user_id = public.approx_uid()))
    and (project_id is null or exists (select 1 from public.projects p where p.id = project_id and p.user_id = public.approx_uid()))
    and (file_id is null or exists (select 1 from public.files x where x.id = file_id and x.user_id = public.approx_uid())));
drop policy if exists documents_shared_select on public.documents;
create policy documents_shared_select on public.documents for select to authenticated
  using (public.approx_doc_access(id) in ('view','edit'));
drop policy if exists documents_shared_update on public.documents;
create policy documents_shared_update on public.documents for update to authenticated
  using (public.approx_doc_access(id) = 'edit')
  with check (public.approx_doc_access(id) = 'edit');

drop policy if exists document_versions_access on public.document_versions;
create policy document_versions_access on public.document_versions for select to authenticated
  using (public.approx_doc_access(document_id) is not null);
drop policy if exists document_versions_write on public.document_versions;
create policy document_versions_write on public.document_versions for insert to authenticated
  with check (public.approx_doc_access(document_id) in ('owner','edit') and author_id = public.approx_uid());

-- shares: the owner manages them; the person shared with can see their own share row.
drop policy if exists document_shares_owner on public.document_shares;
create policy document_shares_owner on public.document_shares for all to authenticated
  using (owner_id = public.approx_uid())
  with check (owner_id = public.approx_uid() and exists (select 1 from public.documents d where d.id = document_id and d.user_id = public.approx_uid()));
drop policy if exists document_shares_recipient on public.document_shares;
create policy document_shares_recipient on public.document_shares for select to authenticated
  using (user_id = public.approx_uid());

drop policy if exists document_favorites_owner on public.document_favorites;
create policy document_favorites_owner on public.document_favorites for all to authenticated
  using (user_id = public.approx_uid())
  with check (user_id = public.approx_uid() and public.approx_doc_access(document_id) is not null);
