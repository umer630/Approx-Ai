-- Approx platform tables that exist in the live libSQL store but not yet in the Postgres schema:
-- skills, connectors (accounts, OAuth states, custom MCP), per-chat enabling, tool permissions and approvals,
-- agents, meetings, plugins, activity and usage. Mirrors backend/src/db.js column for column (same IDs, millisecond
-- timestamps) so rows copy over unchanged if the data store is ever moved.
--
-- Additive only (creates tables/columns/policies; never drops a table or deletes data) and idempotent (safe to re-run).
-- NOT APPLIED to the live project: the live data store is libSQL/Turso; this file only keeps the Postgres schema in step.
--
-- Access rules, enforced by the database for every client (RLS on every table; anon has nothing):
--   * Secrets never reach a client: connector_accounts (sealed OAuth tokens), connector_oauth_states (PKCE verifiers)
--     and custom_connectors (sealed MCP secrets) have RLS on and NO grants/policies for anon or authenticated —
--     only the server (service role, which bypasses RLS) can read or write them. connector_status is a safe view.
--   * Rows the server vouches for are read-only to their owner: agent_actions, tool_approvals (an approval cannot be
--     forged by the client), activity_events, usage_events, plugins (enabling goes through server-side validation),
--     meetings (filled from the Meet API by the server). The owner may delete their meetings.
--   * Owner read/write with parent checks: skills (plugin-provided skills are read-only), chat_skills, chat_connectors,
--     tool_permissions, agents (owner may rename/disable/delete; preparation status is set by the server).

-- ------------------------------------------------------------------ skills
create table if not exists public.skills (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  name text not null, description text not null default '', instructions text not null,
  auto boolean not null default false, plugin_id text,
  created_at bigint not null, updated_at bigint not null
);
alter table public.skills add column if not exists auto boolean not null default false;
alter table public.skills add column if not exists plugin_id text;
create index if not exists skills_user on public.skills (user_id);

create table if not exists public.chat_skills (
  chat_id text not null references public.chats(id) on delete cascade,
  user_id text not null references public.users(id) on delete cascade,
  skill_id text not null references public.skills(id) on delete cascade,
  created_at bigint not null,
  primary key (chat_id, skill_id)
);

-- ------------------------------------------------------------------ plugins
create table if not exists public.plugins (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  slug text not null, name text not null, version text not null,
  description text not null default '', author text not null default '',
  permissions jsonb not null default '[]', data jsonb not null,
  enabled boolean not null default false,
  created_at bigint not null, updated_at bigint not null,
  unique (user_id, slug)
);

-- ------------------------------------------------------------------ connectors (secrets: server only)
create table if not exists public.connector_accounts (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  connector_id text not null,
  status text not null,
  token_enc text not null, refresh_enc text, expires_at bigint, scopes text, account_label text,
  last_checked_at bigint, last_ok_at bigint, last_error text,
  created_at bigint not null,
  unique (user_id, connector_id)
);
create table if not exists public.connector_oauth_states (
  state_hash text primary key,
  user_id text not null references public.users(id) on delete cascade,
  connector_id text not null, verifier_enc text not null, created_at bigint not null
);
create table if not exists public.custom_connectors (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  name text not null, url text not null, auth_mode text not null, secret_enc text,
  tools jsonb not null default '[]', created_at bigint not null
);
-- What a client may see about its connections: no token columns.
create or replace view public.connector_status with (security_invoker = false) as
  select a.id, a.connector_id, a.status, a.account_label, a.scopes, a.expires_at, a.last_checked_at, a.last_ok_at, a.last_error, a.created_at
  from public.connector_accounts a where a.user_id = public.approx_uid();

create table if not exists public.chat_connectors (
  chat_id text not null references public.chats(id) on delete cascade,
  user_id text not null references public.users(id) on delete cascade,
  connector_key text not null, created_at bigint not null,
  primary key (chat_id, connector_key)
);
create table if not exists public.tool_permissions (
  user_id text not null references public.users(id) on delete cascade,
  connector_key text not null, tool text not null,
  level text not null check (level in ('always','ask','blocked')),
  updated_at bigint not null,
  primary key (user_id, connector_key, tool)
);
create table if not exists public.tool_approvals (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  chat_id text, connector_key text not null, connector_name text not null default '', tool text not null,
  args jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending','approved','rejected','used')),
  created_at bigint not null, decided_at bigint
);
create index if not exists tool_approvals_user on public.tool_approvals (user_id, created_at);

-- ------------------------------------------------------------------ agents
create table if not exists public.agents (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  name text not null, type text not null, purpose text not null, icon text not null, color text not null default 'green',
  status text not null default 'creating' check (status in ('creating','preparing','testing','ready','needs_attention','failed')),
  disabled boolean not null default false,
  instructions text not null default '', knowledge jsonb not null default '[]', tools jsonb not null default '[]',
  permissions jsonb not null default '{}', config jsonb not null default '{}', prep jsonb not null default '{}', evaluation jsonb not null default '{}',
  chat_id text, version integer not null default 0, lock_until bigint not null default 0,
  prep_started_at bigint, prep_finished_at bigint, created_at bigint not null, updated_at bigint not null
);
create index if not exists agents_user on public.agents (user_id);
create table if not exists public.agent_actions (
  id text primary key,
  agent_id text not null references public.agents(id) on delete cascade,
  user_id text not null references public.users(id) on delete cascade,
  action text not null, detail jsonb not null default '{}',
  status text not null check (status in ('ok','failed','denied','pending_approval','approved','rejected','used')),
  created_at bigint not null, decided_at bigint
);
create index if not exists agent_actions_agent on public.agent_actions (agent_id, created_at);
create table if not exists public.agent_workflows (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  task text not null, mode text not null, steps jsonb not null default '[]', result text, status text not null,
  created_at bigint not null, finished_at bigint
);

-- ------------------------------------------------------------------ meetings
create table if not exists public.meetings (
  id text primary key,
  user_id text not null references public.users(id) on delete cascade,
  agent_id text, meet_url text not null, meeting_code text not null, title text not null,
  space_name text, conference_record text, transcript_name text,
  status text not null default 'linked' check (status in ('linked','assisting','paused','ended','summarized','failed')),
  participants jsonb not null default '[]', transcript_status text not null default 'unknown', transcript_entries integer not null default 0,
  summary text, decisions jsonb not null default '[]', action_items jsonb not null default '[]',
  artifact_id text, chat_id text, consent_at bigint, error text, checked_at bigint not null default 0, conference_start bigint, conference_end bigint,
  created_at bigint not null, updated_at bigint not null
);
create index if not exists meetings_user on public.meetings (user_id, created_at);

-- ------------------------------------------------------------------ activity and usage
create table if not exists public.activity_events (
  id text primary key, task_id text not null, seq integer not null,
  user_id text not null references public.users(id) on delete cascade,
  conversation_id text, agent_id text, activity_type text not null, activity_label text not null,
  status text not null check (status in ('running','completed','failed','cancelled')),
  started_at bigint not null, completed_at bigint, duration_ms integer, provider text, model text,
  token_usage jsonb, safe_metadata jsonb not null default '{}', error text
);
create index if not exists activity_events_user on public.activity_events (user_id, started_at);
create table if not exists public.usage_events (
  id bigint generated by default as identity primary key,
  user_id text not null references public.users(id) on delete cascade,
  source text not null, model_id text not null, mode text not null, request_id text not null, created_at bigint not null
);
create index if not exists usage_events_user on public.usage_events (user_id, created_at);

-- ------------------------------------------------------------------ grants + RLS
revoke all on public.skills, public.chat_skills, public.plugins, public.connector_accounts, public.connector_oauth_states,
  public.custom_connectors, public.chat_connectors, public.tool_permissions, public.tool_approvals, public.agents,
  public.agent_actions, public.agent_workflows, public.meetings, public.activity_events, public.usage_events, public.connector_status from anon, authenticated;
grant select, insert, update, delete on public.skills, public.chat_skills, public.chat_connectors, public.tool_permissions to authenticated;
grant select, update, delete on public.agents to authenticated;
grant select, delete on public.meetings to authenticated;
grant select on public.plugins, public.tool_approvals, public.agent_actions, public.agent_workflows, public.activity_events, public.usage_events, public.connector_status to authenticated;
-- connector_accounts, connector_oauth_states, custom_connectors: no grants at all (server only).

alter table public.skills enable row level security;
alter table public.chat_skills enable row level security;
alter table public.plugins enable row level security;
alter table public.connector_accounts enable row level security;
alter table public.connector_oauth_states enable row level security;
alter table public.custom_connectors enable row level security;
alter table public.chat_connectors enable row level security;
alter table public.tool_permissions enable row level security;
alter table public.tool_approvals enable row level security;
alter table public.agents enable row level security;
alter table public.agent_actions enable row level security;
alter table public.agent_workflows enable row level security;
alter table public.meetings enable row level security;
alter table public.activity_events enable row level security;
alter table public.usage_events enable row level security;

drop policy if exists skills_owner_read on public.skills;
create policy skills_owner_read on public.skills for select to authenticated using (user_id = public.approx_uid());
drop policy if exists skills_owner_insert on public.skills;
create policy skills_owner_insert on public.skills for insert to authenticated with check (user_id = public.approx_uid() and plugin_id is null);
drop policy if exists skills_owner_update on public.skills;
create policy skills_owner_update on public.skills for update to authenticated
  using (user_id = public.approx_uid() and plugin_id is null) with check (user_id = public.approx_uid() and plugin_id is null);
drop policy if exists skills_owner_delete on public.skills;
create policy skills_owner_delete on public.skills for delete to authenticated using (user_id = public.approx_uid() and plugin_id is null);

drop policy if exists chat_skills_owner on public.chat_skills;
create policy chat_skills_owner on public.chat_skills for all to authenticated
  using (user_id = public.approx_uid())
  with check (user_id = public.approx_uid()
    and exists (select 1 from public.chats c where c.id = chat_id and c.user_id = public.approx_uid())
    and exists (select 1 from public.skills k where k.id = skill_id and k.user_id = public.approx_uid()));

drop policy if exists chat_connectors_owner on public.chat_connectors;
create policy chat_connectors_owner on public.chat_connectors for all to authenticated
  using (user_id = public.approx_uid())
  with check (user_id = public.approx_uid() and exists (select 1 from public.chats c where c.id = chat_id and c.user_id = public.approx_uid()));

drop policy if exists tool_permissions_owner on public.tool_permissions;
create policy tool_permissions_owner on public.tool_permissions for all to authenticated
  using (user_id = public.approx_uid()) with check (user_id = public.approx_uid());

drop policy if exists agents_owner_read on public.agents;
create policy agents_owner_read on public.agents for select to authenticated using (user_id = public.approx_uid());
drop policy if exists agents_owner_update on public.agents;
create policy agents_owner_update on public.agents for update to authenticated using (user_id = public.approx_uid()) with check (user_id = public.approx_uid());
drop policy if exists agents_owner_delete on public.agents;
create policy agents_owner_delete on public.agents for delete to authenticated using (user_id = public.approx_uid());
-- The server alone moves an agent through preparation: a client update cannot change status, permissions or tools.
create or replace function public.approx_agents_guard() returns trigger language plpgsql as $$
begin
  if current_user = 'authenticated' and (new.status is distinct from old.status or new.permissions is distinct from old.permissions
     or new.tools is distinct from old.tools or new.evaluation is distinct from old.evaluation or new.user_id is distinct from old.user_id) then
    raise exception 'agent status, permissions, tools and evaluation are managed by the server';
  end if;
  return new;
end $$;
drop trigger if exists agents_guard on public.agents;
create trigger agents_guard before update on public.agents for each row execute function public.approx_agents_guard();

drop policy if exists meetings_owner_read on public.meetings;
create policy meetings_owner_read on public.meetings for select to authenticated using (user_id = public.approx_uid());
drop policy if exists meetings_owner_delete on public.meetings;
create policy meetings_owner_delete on public.meetings for delete to authenticated using (user_id = public.approx_uid());

drop policy if exists plugins_owner_read on public.plugins;
create policy plugins_owner_read on public.plugins for select to authenticated using (user_id = public.approx_uid());
drop policy if exists tool_approvals_owner_read on public.tool_approvals;
create policy tool_approvals_owner_read on public.tool_approvals for select to authenticated using (user_id = public.approx_uid());
drop policy if exists agent_actions_owner_read on public.agent_actions;
create policy agent_actions_owner_read on public.agent_actions for select to authenticated using (user_id = public.approx_uid());
drop policy if exists agent_workflows_owner_read on public.agent_workflows;
create policy agent_workflows_owner_read on public.agent_workflows for select to authenticated using (user_id = public.approx_uid());
drop policy if exists activity_events_owner_read on public.activity_events;
create policy activity_events_owner_read on public.activity_events for select to authenticated using (user_id = public.approx_uid());
drop policy if exists usage_events_owner_read on public.usage_events;
create policy usage_events_owner_read on public.usage_events for select to authenticated using (user_id = public.approx_uid());
