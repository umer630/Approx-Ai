-- Approx Code environments (mirror of backend/src/db.js migration '2027-05-code-environments'; additive only).
--   * code_environments: a person's saved command rules (network none / limited / full, allowed domains, package
--     managers, setup script). The built-in "Default" environment is not stored.
--   * work_sessions.environment_id / env_setup_done: the environment a Code session uses, and whether its setup
--     script has succeeded on the device.
-- Validation (domains, explicit confirmation for full network) lives in the server, so clients only read their own rows.
create table if not exists public.code_environments (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  name text not null,
  preset text,
  network text not null default 'limited' check (network in ('none', 'limited', 'full')),
  allowed_domains text not null default '[]',
  package_managers integer not null default 1,
  setup_script text not null default '',
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists code_environments_user on public.code_environments(user_id);
alter table public.work_sessions add column if not exists environment_id text;
alter table public.work_sessions add column if not exists env_setup_done integer not null default 0;

alter table public.code_environments enable row level security;
revoke all on public.code_environments from anon;
grant select on public.code_environments to authenticated;
drop policy if exists code_environments_owner_read on public.code_environments;
create policy code_environments_owner_read on public.code_environments for select to authenticated using (user_id = public.approx_uid());
