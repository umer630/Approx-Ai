-- MCP Universe (mirror of backend/src/db.js migration '2027-04-mcp-universe'; additive only).
--   * custom_connectors.registry_name: the official MCP Registry name a server was connected from (null = typed URL).
--   * mcp_oauth_clients: Approx's dynamic client registration per MCP authorization server (sealed; server only).
--   * mcp_oauth_states: single-use MCP sign-in states with the sealed PKCE verifier (server only; 10-minute life).
-- Both new tables hold sealed secrets: RLS on, no grants or policies for anon / authenticated (service role only).
alter table public.custom_connectors add column if not exists registry_name text;

create table if not exists public.mcp_oauth_clients (
  id text primary key,
  issuer text not null,
  client_enc text not null,
  created_at bigint not null
);
create table if not exists public.mcp_oauth_states (
  state_hash text primary key,
  user_id text not null references public.users(id) on delete cascade,
  payload_enc text not null,
  created_at bigint not null
);
alter table public.mcp_oauth_clients enable row level security;
alter table public.mcp_oauth_states enable row level security;
revoke all on public.mcp_oauth_clients, public.mcp_oauth_states from anon, authenticated;
