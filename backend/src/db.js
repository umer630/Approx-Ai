// libSQL persistence (SQLite-compatible, async). Works with a local file (file:...) for Docker/Render/local
// and a remote Turso database (libsql://...) for serverless (Vercel). Every user-owned table carries user_id and
// every query in the route layer filters on it — that is the tenant-isolation boundary.
//   APPROX_DB_URL        libsql://<db>.turso.io  (serverless)  OR  file:/data/approx.db  (default, local/persistent)
//   APPROX_DB_AUTH_TOKEN Turso auth token (only for a remote libsql:// URL)
import { createClient } from '@libsql/client';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { HttpError } from './http.js';
import { seedLifecycle } from './lifecycle.js';
import { catalog } from './catalog.js';

const SCHEMA = `
-- Blob storage for uploads / training exports when APPROX_FILE_STORAGE=db (serverless deployments).
CREATE TABLE IF NOT EXISTS file_blobs (
  storage_key TEXT PRIMARY KEY,
  data BLOB NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin','superadmin')),
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free','pro','enterprise')),
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','deleted','suspended')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_lifecycle (
  model_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  version TEXT,
  adapter_sha256 TEXT,
  artifact_uri TEXT,
  base_model TEXT,
  base_revision TEXT,
  failed_stage TEXT,
  detail TEXT NOT NULL DEFAULT '',
  verified_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS model_lifecycle_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_id TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT NOT NULL,
  actor TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS message_feedback (
  message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating TEXT CHECK (rating IN ('up','down')),
  reported INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  comment TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One-time codes that hand a browser Google sign-in back to the Android app (PKCE-style challenge).
CREATE TABLE IF NOT EXISTS auth_handoffs (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'auto'
);

CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  default_model TEXT NOT NULL DEFAULT 'nick-4.8',
  default_mode TEXT NOT NULL DEFAULT 'medium' CHECK (default_mode IN ('low','medium','high')),
  memory_enabled INTEGER NOT NULL DEFAULT 1,
  training_opt_in INTEGER NOT NULL DEFAULT 0,
  notifications_email INTEGER NOT NULL DEFAULT 1,
  personalization TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'dark'
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  client TEXT NOT NULL DEFAULT 'web',
  ip TEXT, user_agent TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS email_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset','email_change')),
  token_hash TEXT NOT NULL UNIQUE,
  payload TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'manual',
  started_at INTEGER NOT NULL,
  ends_at INTEGER
);

CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  family TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('default','advanced','premium','restricted')),
  description TEXT NOT NULL,
  history_training_allowed INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS model_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES models(id),
  granted_by TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (user_id, model_id)
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'knowledge' CHECK (kind IN ('knowledge','fabbox','coeprox')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT 'New chat',
  model_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'medium',
  archived INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  -- training eligibility is recorded per chat; FAB chats can never be eligible (enforced by CHECK)
  training_eligible INTEGER NOT NULL DEFAULT 0,
  is_fab INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (NOT (is_fab = 1 AND training_eligible = 1))
);
CREATE INDEX IF NOT EXISTS idx_chats_user ON chats(user_id, updated_at);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content TEXT NOT NULL,
  model_id TEXT,
  model_version TEXT,
  mode TEXT,
  route_reason TEXT,
  attachments TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'complete',
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  scan_status TEXT NOT NULL,
  scan_detail TEXT NOT NULL DEFAULT '',
  extracted_text TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  model_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_events(user_id, created_at);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  rotated_from TEXT
);

CREATE TABLE IF NOT EXISTS api_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  api_key_id TEXT,
  endpoint TEXT NOT NULL,
  model_id TEXT,
  model_version TEXT,
  mode TEXT,
  status INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_requests_user ON api_requests(user_id, created_at);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  chat_id TEXT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('document','code','table','markdown','json','html')),
  language TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS artifact_versions (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, version)
);

-- Fabbox Code / Coeprox: per-project virtual file tree + agent change proposals
CREATE TABLE IF NOT EXISTS code_files (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path)
);
CREATE TABLE IF NOT EXISTS code_proposals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  changes TEXT NOT NULL,           -- JSON [{op, path, content}]
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);

-- Training system (spec §13, §30–34)
CREATE TABLE IF NOT EXISTS training_datasets (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  target_model TEXT NOT NULL,
  source TEXT NOT NULL,
  record_count INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  manifest TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS training_jobs (
  id TEXT PRIMARY KEY,
  dataset_id TEXT NOT NULL REFERENCES training_datasets(id),
  target_model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','blocked')),
  environment TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS model_versions (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES models(id),
  version TEXT NOT NULL,
  base_model TEXT NOT NULL,
  adapter_id TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS adapters (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES models(id),
  job_id TEXT REFERENCES training_jobs(id),
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  eval_report TEXT NOT NULL DEFAULT '{}',
  safety_passed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  ip TEXT,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL,
  ip TEXT,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_outbox (
  id TEXT PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_buckets (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

-- Model releases: METADATA mirror of the artifact registry (APPROX_MODELS_DIR). Weights are never
-- stored in the database — artifact_uri points at a directory / object-storage prefix.
CREATE TABLE IF NOT EXISTS model_releases (
  model_id TEXT NOT NULL,
  version TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'language_model',
  status TEXT NOT NULL,
  production_ready INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0,
  adapter_sha256 TEXT,
  base_model TEXT,
  base_model_revision TEXT,
  dataset_version TEXT,
  dataset_fingerprint TEXT,
  evaluation_score REAL,
  artifact_uri TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'scan',
  detail TEXT NOT NULL DEFAULT '{}',
  first_seen_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  activated_at INTEGER,
  activated_by TEXT,
  deactivated_at INTEGER,
  PRIMARY KEY (model_id, version)
);

-- GPU compute control plane: jobs requested by admins, executed by GPU workers (e.g. a Colab runtime
-- running run_all_training.py --worker). The API server itself never trains.
CREATE TABLE IF NOT EXISTS gpu_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'training',
  models TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('queued','running','stop_requested','succeeded','failed','stopped','blocked')),
  requested_by TEXT NOT NULL,
  worker_id TEXT,
  phase TEXT,
  progress TEXT NOT NULL DEFAULT '{}',
  results TEXT NOT NULL DEFAULT '{}',
  log_tail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_gpu_jobs_status ON gpu_jobs(status, created_at);
CREATE TABLE IF NOT EXISTS gpu_workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  api_key_id TEXT,
  gpu TEXT NOT NULL DEFAULT '{}',
  runtime TEXT NOT NULL DEFAULT '{}',
  current_job_id TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);
`;

// ---- migrations for databases created by earlier releases (fresh databases already match SCHEMA) ----
async function hasColumn(c, table, column) {
  const r = await c.execute(`PRAGMA table_info(${table})`);
  return r.rows.some((col) => col.name === column);
}

async function migrate(c) {
  const appliedRows = await c.execute('SELECT id FROM schema_migrations');
  const applied = new Set(appliedRows.rows.map((r) => r.id));
  const apply = async (id, stmts) => {
    if (applied.has(id)) return;
    // libSQL runs a batch atomically (BEGIN/COMMIT/ROLLBACK implied).
    await c.batch([...stmts, { sql: 'INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', args: [id, Date.now()] }], 'write');
  };

  // 1.1.0 — efficiency mode "low": the old CHECK only allowed ('medium','high'); SQLite cannot alter a
  // CHECK constraint, so the table is rebuilt with identical data.
  if (!applied.has('2026-11-settings-low-mode')) {
    const row = (await c.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'settings'")).rows[0];
    if (row && !row.sql.includes("'low'")) {
      await apply('2026-11-settings-low-mode', [
        { sql: `CREATE TABLE settings_new (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            default_model TEXT NOT NULL DEFAULT 'nick-4.8',
            default_mode TEXT NOT NULL DEFAULT 'medium' CHECK (default_mode IN ('low','medium','high')),
            memory_enabled INTEGER NOT NULL DEFAULT 1,
            training_opt_in INTEGER NOT NULL DEFAULT 0,
            notifications_email INTEGER NOT NULL DEFAULT 1,
            personalization TEXT NOT NULL DEFAULT '',
            theme TEXT NOT NULL DEFAULT 'dark'
          )` },
        { sql: `INSERT INTO settings_new (user_id, default_model, default_mode, memory_enabled, training_opt_in, notifications_email, personalization, theme)
            SELECT user_id, default_model, default_mode, memory_enabled, training_opt_in, notifications_email, personalization, theme FROM settings` },
        { sql: 'DROP TABLE settings' },
        { sql: 'ALTER TABLE settings_new RENAME TO settings' },
      ]);
    } else {
      await apply('2026-11-settings-low-mode', []);
    }
  }

  // 1.1.0 — record which adapter version produced a message / served an API request.
  if (!applied.has('2026-11-model-version-columns')) {
    const stmts = [];
    if (!(await hasColumn(c, 'messages', 'model_version'))) stmts.push({ sql: 'ALTER TABLE messages ADD COLUMN model_version TEXT' });
    if (!(await hasColumn(c, 'api_requests', 'model_version'))) stmts.push({ sql: 'ALTER TABLE api_requests ADD COLUMN model_version TEXT' });
    await apply('2026-11-model-version-columns', stmts);
  }

  // 1.2.0 — the product's default theme is now the green + white (light) theme. Accounts still on the previous
  // default move to it once; anyone can switch back to Dark in Settings afterwards.
  if (!applied.has('2026-11-light-theme-default')) {
    await apply('2026-11-light-theme-default', [{ sql: "UPDATE settings SET theme = 'light' WHERE theme = 'dark'" }]);
  }

  // 1.3.0 — Google Sign-In: the Google account (stable `sub`) linked to an Approx account.
  if (!applied.has('2026-11-google-sub')) {
    const stmts = [];
    if (!(await hasColumn(c, 'users', 'google_sub'))) {
      stmts.push({ sql: 'ALTER TABLE users ADD COLUMN google_sub TEXT' });
      stmts.push({ sql: 'CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL' });
    }
    await apply('2026-11-google-sub', stmts);
  }

  // 1.4.0 — Supabase Auth is the identity provider: each Approx account is linked to its Supabase user id.
  if (!applied.has('2026-11-supabase-uid')) {
    const stmts = [];
    if (!(await hasColumn(c, 'users', 'supabase_uid'))) {
      stmts.push({ sql: 'ALTER TABLE users ADD COLUMN supabase_uid TEXT' });
      stmts.push({ sql: 'CREATE UNIQUE INDEX IF NOT EXISTS users_supabase_uid ON users(supabase_uid) WHERE supabase_uid IS NOT NULL' });
    }
    await apply('2026-11-supabase-uid', stmts);
  }

  // 1.5.0 — app shell: per-user tool permission mode (manual | automatic) and general product feedback.
  if (!applied.has('2026-11-workspace-shell')) {
    const stmts = [{ sql: `CREATE TABLE IF NOT EXISTS app_feedback (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL, message TEXT NOT NULL, chat_id TEXT, user_agent TEXT, created_at INTEGER NOT NULL)` }];
    if (!(await hasColumn(c, 'settings', 'permissions_mode'))) {
      stmts.push({ sql: "ALTER TABLE settings ADD COLUMN permissions_mode TEXT NOT NULL DEFAULT 'manual'" });
    }
    await apply('2026-11-workspace-shell', stmts);
  }

  // 1.6.0 — secure admin panel: client approval status, country/last login, admin sessions, per-client limits and model
  // allow/deny overrides, platform settings, and an append-only audit log (UPDATE/DELETE refused by triggers).
  if (!applied.has('2026-11-admin-panel')) {
    const stmts = [];
    const addCol = async (table, col, ddl) => { if (!(await hasColumn(c, table, col))) stmts.push({ sql: `ALTER TABLE ${table} ADD COLUMN ${ddl}` }); };
    await addCol('users', 'approval_status', "approval_status TEXT NOT NULL DEFAULT 'approved'");   // existing accounts stay usable
    await addCol('users', 'approval_reason', 'approval_reason TEXT');
    await addCol('users', 'approval_updated_at', 'approval_updated_at INTEGER');
    await addCol('users', 'country', 'country TEXT');
    await addCol('users', 'last_login_at', 'last_login_at INTEGER');
    await addCol('model_access', 'access', "access TEXT NOT NULL DEFAULT 'grant'");
    stmts.push(
      { sql: `CREATE TABLE IF NOT EXISTS admin_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE, csrf_token TEXT NOT NULL, ip TEXT, user_agent TEXT, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, revoked_at INTEGER)` },
      { sql: `CREATE TABLE IF NOT EXISTS user_limits (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, window_limit INTEGER,
        cycle_limit INTEGER, model_limits TEXT NOT NULL DEFAULT '{}', updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: 'CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_events(created_at)' },
      { sql: "CREATE TRIGGER IF NOT EXISTS audit_logs_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END" },
      { sql: "CREATE TRIGGER IF NOT EXISTS audit_logs_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END" },
    );
    await apply('2026-11-admin-panel', stmts);
  }
  if (!applied.has('2026-11-model-control')) {
    // Model availability (admin on/off), visibility (private = admin-granted only) and a failed-request log.
    const stmts = [];
    if (!(await hasColumn(c, 'models', 'available'))) stmts.push({ sql: 'ALTER TABLE models ADD COLUMN available INTEGER NOT NULL DEFAULT 1' });
    if (!(await hasColumn(c, 'models', 'visibility'))) stmts.push({ sql: "ALTER TABLE models ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'" });
    stmts.push({ sql: "UPDATE models SET visibility = 'private' WHERE id = 'fab-500x'" });
    stmts.push({ sql: `CREATE TABLE IF NOT EXISTS model_failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, model_id TEXT NOT NULL, code TEXT NOT NULL, status INTEGER, source TEXT, created_at INTEGER NOT NULL)` });
    stmts.push({ sql: 'CREATE INDEX IF NOT EXISTS idx_model_failures_model ON model_failures(model_id, created_at)' });
    await apply('2026-11-model-control', stmts);
  }
  if (!applied.has('2026-11-fab500x-workspace')) {
    // FAB 500X Code workspace: projects flagged workspace='fab500x', per-file version history and checkpoints.
    const stmts = [];
    if (!(await hasColumn(c, 'projects', 'workspace'))) stmts.push({ sql: 'ALTER TABLE projects ADD COLUMN workspace TEXT' });
    stmts.push({ sql: `CREATE TABLE IF NOT EXISTS code_file_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, path TEXT NOT NULL, content TEXT, author TEXT NOT NULL, created_at INTEGER NOT NULL)` });
    stmts.push({ sql: 'CREATE INDEX IF NOT EXISTS idx_code_versions ON code_file_versions(project_id, path, id)' });
    stmts.push({ sql: `CREATE TABLE IF NOT EXISTS code_checkpoints (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message TEXT NOT NULL, snapshot TEXT NOT NULL, created_at INTEGER NOT NULL)` });
    await apply('2026-11-fab500x-workspace', stmts);
  }
  if (!applied.has('2026-11-sessions')) {
    // Workspace sessions (Education / Approx Code / Approx Work): a project with a purpose.
    const stmts = [];
    if (!(await hasColumn(c, 'projects', 'purpose'))) stmts.push({ sql: 'ALTER TABLE projects ADD COLUMN purpose TEXT' });
    stmts.push({ sql: 'CREATE INDEX IF NOT EXISTS idx_projects_purpose ON projects(user_id, purpose, updated_at)' });
    await apply('2026-11-sessions', stmts);
  }
  if (!applied.has('2026-11-workspace-sessions')) {
    // One session/thread architecture for Approx Work, Approx Code and Approx Education:
    // User → Organization → Workspace (work|code|education) → Project → Session → Thread (= chat) → Messages,
    // with Tasks, Artifacts, Files, AgentRuns and ToolExecutions attached to the session. Every row carries user_id;
    // every route checks ownership server-side (the database is libSQL — Supabase is used for Auth only).
    const stmts = [
      { sql: `CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS org_members (org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner','admin','member')), created_at INTEGER NOT NULL, PRIMARY KEY (org_id, user_id))` },
      { sql: `CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('work','code','education')), name TEXT NOT NULL,
        created_at INTEGER NOT NULL, UNIQUE (user_id, kind))` },
      { sql: `CREATE TABLE IF NOT EXISTS work_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('work','code','education')), title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
        context TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, last_opened_at INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_work_sessions_user ON work_sessions(user_id, kind, status, updated_at)' },
      { sql: `CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE, thread_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
        title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('task','assignment')),
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done','blocked')), due_at INTEGER, position INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'user' CHECK (created_by IN ('user','agent')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_tasks_session ON tasks(session_id, position)' },
      { sql: `CREATE TABLE IF NOT EXISTS agent_runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE, thread_id TEXT, kind TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed')), input TEXT NOT NULL DEFAULT '', output TEXT NOT NULL DEFAULT '',
        model_id TEXT, created_at INTEGER NOT NULL, finished_at INTEGER)` },
      { sql: `CREATE TABLE IF NOT EXISTS tool_executions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE, thread_id TEXT, agent_run_id TEXT, tool TEXT NOT NULL,
        input TEXT NOT NULL DEFAULT '', output TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('ok','error','unavailable')), created_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_tool_exec_session ON tool_executions(session_id, created_at)' },
      { sql: `CREATE TABLE IF NOT EXISTS connectors (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE, provider TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'connected', created_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS code_commits (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_id TEXT, branch TEXT NOT NULL, parent_id TEXT, message TEXT NOT NULL,
        snapshot TEXT NOT NULL, created_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS code_branches (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL,
        head_commit_id TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (project_id, name))` },
      { sql: `CREATE TABLE IF NOT EXISTS study_attempts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE, artifact_id TEXT NOT NULL, score INTEGER NOT NULL, total INTEGER NOT NULL,
        answers TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL)` },
    ];
    for (const [table, col, type] of [['projects', 'workspace_id', 'TEXT'], ['projects', 'current_branch', "TEXT"], ['chats', 'session_id', 'TEXT'],
      ['files', 'session_id', 'TEXT'], ['artifacts', 'session_id', 'TEXT'], ['code_proposals', 'session_id', 'TEXT']]) {
      if (!(await hasColumn(c, table, col))) stmts.push({ sql: `ALTER TABLE ${table} ADD COLUMN ${col} ${type}` });
    }
    stmts.push({ sql: 'CREATE INDEX IF NOT EXISTS idx_chats_session ON chats(session_id, updated_at)' });
    stmts.push({ sql: 'CREATE INDEX IF NOT EXISTS idx_files_session ON files(session_id)' });
    await apply('2026-11-workspace-sessions', stmts);
  }
  if (!applied.has('2026-11-settings-v2')) {
    // Settings that the server enforces: notification preferences, conversation retention, text size, start screen
    // and per-workspace preferences (education quiz length/difficulty/explanation style, code default branch, work
    // planning). Notifications gain a kind and an optional in-app link.
    const stmts = [];
    for (const [col, def] of [['notify_task_updates', 'INTEGER NOT NULL DEFAULT 1'], ['chat_retention_days', 'INTEGER NOT NULL DEFAULT 0'],
      ['text_size', "TEXT NOT NULL DEFAULT 'medium'"], ['default_workspace', "TEXT NOT NULL DEFAULT 'home'"], ['workspace_prefs', "TEXT NOT NULL DEFAULT '{}'"]]) {
      if (!(await hasColumn(c, 'settings', col))) stmts.push({ sql: `ALTER TABLE settings ADD COLUMN ${col} ${def}` });
    }
    if (!(await hasColumn(c, 'users', 'mfa_enabled'))) stmts.push({ sql: 'ALTER TABLE users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0' });
    if (!(await hasColumn(c, 'notifications', 'kind'))) stmts.push({ sql: "ALTER TABLE notifications ADD COLUMN kind TEXT NOT NULL DEFAULT 'system'" });
    if (!(await hasColumn(c, 'notifications', 'link'))) stmts.push({ sql: 'ALTER TABLE notifications ADD COLUMN link TEXT' });
    stmts.push({ sql: 'CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at)' });
    await apply('2026-11-settings-v2', stmts);
  }
  if (!applied.has('2026-11-devices-scheduled')) {
    // Devices (the person's own computers running the Approx device agent: they execute Code commands), scheduled
    // tasks + their runs (each run is a real Co Approx session), session branch/device, artifact share links.
    const stmts = [
      { sql: `CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','connected','revoked')), pairing_code_hash TEXT, pairing_expires_at INTEGER,
        token_hash TEXT UNIQUE, hostname TEXT, platform TEXT, last_seen_at INTEGER, created_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id, status)' },
      { sql: `CREATE TABLE IF NOT EXISTS device_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT, tool_execution_id TEXT, kind TEXT NOT NULL, command TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','cancelled')),
        exit_code INTEGER, output TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_device_jobs_device ON device_jobs(device_id, status, created_at)' },
      { sql: `CREATE TABLE IF NOT EXISTS scheduled_tasks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        workspace TEXT NOT NULL DEFAULT 'work' CHECK (workspace IN ('work','code','education')), project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        name TEXT NOT NULL, instructions TEXT NOT NULL, frequency TEXT NOT NULL CHECK (frequency IN ('once','hourly','daily','weekdays','weekly')),
        start_at INTEGER NOT NULL, timezone TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, tools TEXT NOT NULL DEFAULT '[]',
        next_run_at INTEGER, last_run_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_scheduled_due ON scheduled_tasks(enabled, next_run_at)' },
      { sql: `CREATE TABLE IF NOT EXISTS scheduled_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_id TEXT, trigger TEXT NOT NULL DEFAULT 'schedule',
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed')), output TEXT NOT NULL DEFAULT '', started_at INTEGER NOT NULL, finished_at INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_scheduled_runs_task ON scheduled_runs(task_id, started_at)' },
    ];
    for (const [table, col, type] of [['work_sessions', 'branch', 'TEXT'], ['work_sessions', 'device_id', 'TEXT'], ['artifacts', 'share_token', 'TEXT'], ['projects', 'subject', 'TEXT']]) {
      if (!(await hasColumn(c, table, col))) stmts.push({ sql: `ALTER TABLE ${table} ADD COLUMN ${col} ${type}` });
    }
    stmts.push({ sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_artifacts_share ON artifacts(share_token)' });
    await apply('2026-11-devices-scheduled', stmts);
  }
  if (!applied.has('2026-11-lala-transform')) {
    // Lala 3.5 (Ollama via the owner's gateway device), the server-side model registry, the Lala → Nick 4.8
    // transformation state machine, its log, model incidents (fallback / recovery) and gateway inference jobs.
    const stmts = [
      { sql: `CREATE TABLE IF NOT EXISTS model_registry (model_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, provider TEXT NOT NULL, model_tag TEXT,
        status TEXT NOT NULL DEFAULT 'configured', priority INTEGER NOT NULL DEFAULT 100, activation_state TEXT NOT NULL DEFAULT 'inactive',
        health_status TEXT NOT NULL DEFAULT 'unknown', deployment_version TEXT, activated_at INTEGER, last_health_check INTEGER,
        fallback_enabled INTEGER NOT NULL DEFAULT 0, gateway_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL, updated_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS model_transform (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, nick_health TEXT NOT NULL DEFAULT 'inactive',
        nick_version TEXT, nick_activated_at INTEGER, fallback_active INTEGER NOT NULL DEFAULT 0, consecutive_failures INTEGER NOT NULL DEFAULT 0,
        consecutive_successes INTEGER NOT NULL DEFAULT 0, degraded_at INTEGER, last_switch_at INTEGER, gate_error TEXT, updated_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS model_transform_log (id INTEGER PRIMARY KEY AUTOINCREMENT, from_state TEXT NOT NULL, to_state TEXT NOT NULL,
        reason TEXT, created_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS model_incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, reason TEXT NOT NULL, action TEXT NOT NULL,
        detail TEXT, created_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS inference_jobs (id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, model_tag TEXT NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('chat','load','unload')), payload TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled')),
        text TEXT NOT NULL DEFAULT '', seq INTEGER NOT NULL DEFAULT 0, error TEXT, usage TEXT, created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_inference_jobs_device ON inference_jobs(device_id, status, created_at)' },
      { sql: "INSERT OR IGNORE INTO model_transform (id, state, nick_health, updated_at) VALUES (1, 'TEMPORARY_LALA_ACTIVE', 'inactive', ?)", args: [Date.now()] },
      { sql: `INSERT OR IGNORE INTO model_registry (model_id, display_name, provider, status, priority, activation_state, health_status, fallback_enabled, updated_at)
        VALUES ('lala-3.5', 'Lala 3.5', 'ollama', 'configured', 10, 'active_default', 'unknown', 1, ?)`, args: [Date.now()] },
      { sql: `INSERT OR IGNORE INTO model_registry (model_id, display_name, provider, status, priority, activation_state, health_status, fallback_enabled, updated_at)
        VALUES ('nick-4.8', 'Nick 4.8', 'approx-inference', 'training', 20, 'not_deployed', 'unknown', 0, ?)`, args: [Date.now()] },
    ];
    for (const [table, col, type] of [['devices', 'ollama_status', 'TEXT'], ['devices', 'ollama_checked_at', 'INTEGER']]) {
      if (!(await hasColumn(c, table, col))) stmts.push({ sql: `ALTER TABLE ${table} ADD COLUMN ${col} ${type}` });
    }
    await apply('2026-11-lala-transform', stmts);
  }
  if (!applied.has('2026-11-model-registry')) {
    // Dynamic model registry: admin-added models (source 'admin') and registry-field overrides (meta JSON).
    const stmts = [];
    if (!(await hasColumn(c, 'models', 'meta'))) stmts.push({ sql: "ALTER TABLE models ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'" });
    if (!(await hasColumn(c, 'models', 'source'))) stmts.push({ sql: "ALTER TABLE models ADD COLUMN source TEXT NOT NULL DEFAULT 'catalog'" });
    await apply('2026-11-model-registry', stmts);
  }
  if (!applied.has('2026-12-connectors')) {
    // Connectors: OAuth connections (tokens encrypted), single-use OAuth states, custom remote MCP servers, per-chat enabling.
    await apply('2026-12-connectors', [
      { sql: `CREATE TABLE IF NOT EXISTS connector_accounts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, connector_id TEXT NOT NULL,
        status TEXT NOT NULL, token_enc TEXT NOT NULL, refresh_enc TEXT, expires_at INTEGER, scopes TEXT, account_label TEXT, created_at INTEGER NOT NULL, UNIQUE (user_id, connector_id))` },
      { sql: `CREATE TABLE IF NOT EXISTS connector_oauth_states (state_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        connector_id TEXT NOT NULL, verifier_enc TEXT NOT NULL, created_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS custom_connectors (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
        url TEXT NOT NULL, auth_mode TEXT NOT NULL, secret_enc TEXT, tools TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS chat_connectors (chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        connector_key TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (chat_id, connector_key))` },
    ]);
  }
  if (!applied.has('2027-04-mcp-universe')) {
    // MCP Universe: registry-listed servers remember their registry name; MCP sign-in (dynamic client registration)
    // keeps one sealed client per authorization server, and single-use sign-in states (sealed PKCE verifier + context).
    await apply('2027-04-mcp-universe', [
      { sql: 'ALTER TABLE custom_connectors ADD COLUMN registry_name TEXT' },
      { sql: 'CREATE TABLE IF NOT EXISTS mcp_oauth_clients (id TEXT PRIMARY KEY, issuer TEXT NOT NULL, client_enc TEXT NOT NULL, created_at INTEGER NOT NULL)' },
      { sql: `CREATE TABLE IF NOT EXISTS mcp_oauth_states (state_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        payload_enc TEXT NOT NULL, created_at INTEGER NOT NULL)` },
    ]);
  }
  if (!applied.has('2027-05-code-environments')) {
    // Approx Code environments (network rules, package managers, setup script) and the environment each session uses.
    await apply('2027-05-code-environments', [
      { sql: `CREATE TABLE IF NOT EXISTS code_environments (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
        preset TEXT, network TEXT NOT NULL DEFAULT 'limited', allowed_domains TEXT NOT NULL DEFAULT '[]', package_managers INTEGER NOT NULL DEFAULT 1,
        setup_script TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS code_environments_user ON code_environments(user_id)' },
      { sql: 'ALTER TABLE work_sessions ADD COLUMN environment_id TEXT' },
      { sql: 'ALTER TABLE work_sessions ADD COLUMN env_setup_done INTEGER NOT NULL DEFAULT 0' },
    ]);
  }
  if (!applied.has('2026-12-capability-checks')) {
    // Evidence for the Capabilities page: the last real end-to-end check of each feature (research, image generation).
    await apply('2026-12-capability-checks', [
      { sql: 'CREATE TABLE IF NOT EXISTS capability_checks (id TEXT PRIMARY KEY, ok INTEGER NOT NULL, detail TEXT, checked_at INTEGER NOT NULL)' },
    ]);
  }
  if (!applied.has('2026-12-temporary-chats')) {
    // Temporary chats (the ghost button): never listed in History / Recents / projects, never trained on, purged when
    // the person leaves them and at the latest after 24 hours.
    const stmts = [];
    if (!(await hasColumn(c, 'chats', 'temporary'))) stmts.push({ sql: 'ALTER TABLE chats ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0' });
    await apply('2026-12-temporary-chats', stmts);
  }
  if (!applied.has('2026-12-ui-prefs')) {
    // Reference-design settings: interface preferences (JSON), profile full name and photo.
    const stmts = [];
    if (!(await hasColumn(c, 'settings', 'prefs'))) stmts.push({ sql: "ALTER TABLE settings ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}'" });
    if (!(await hasColumn(c, 'profiles', 'full_name'))) stmts.push({ sql: 'ALTER TABLE profiles ADD COLUMN full_name TEXT' });
    if (!(await hasColumn(c, 'profiles', 'avatar_file_id'))) stmts.push({ sql: 'ALTER TABLE profiles ADD COLUMN avatar_file_id TEXT' });
    await apply('2026-12-ui-prefs', stmts);
  }
  if (!applied.has('2026-12-video-jobs')) {
    // Video generation: one row per provider job (asynchronous, minutes long), finished into a stored file.
    await apply('2026-12-video-jobs', [{ sql: `CREATE TABLE IF NOT EXISTS video_jobs (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id TEXT, message_id TEXT,
        prompt TEXT NOT NULL, model TEXT, operation TEXT, status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
        error TEXT, file_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0)` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_video_jobs_user ON video_jobs(user_id, created_at)' }]);
  }
  if (!applied.has('2026-12-skills')) {
    // Skills: a person's named instruction sets, switched on per chat (Add to session → Skills).
    await apply('2026-12-skills', [{ sql: `CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
    { sql: `CREATE TABLE IF NOT EXISTS chat_skills (chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id TEXT NOT NULL, skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL, PRIMARY KEY (chat_id, skill_id))` }]);
  }
  if (!applied.has('2027-01-agents')) {
    // Custom agents: identity, purpose, prepared configuration, per-agent permissions, own chat; preparation is a
    // resumable server pipeline (stages persisted on the row); every agent action and approval is audited.
    const stmts = [{ sql: `CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, type TEXT NOT NULL, purpose TEXT NOT NULL,
        icon TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'green',
        status TEXT NOT NULL DEFAULT 'creating' CHECK (status IN ('creating','preparing','testing','ready','needs_attention','failed')),
        disabled INTEGER NOT NULL DEFAULT 0, instructions TEXT NOT NULL DEFAULT '', knowledge TEXT NOT NULL DEFAULT '[]', tools TEXT NOT NULL DEFAULT '[]',
        permissions TEXT NOT NULL DEFAULT '{}', config TEXT NOT NULL DEFAULT '{}', prep TEXT NOT NULL DEFAULT '{}', evaluation TEXT NOT NULL DEFAULT '{}',
        chat_id TEXT, version INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0,
        prep_started_at INTEGER, prep_finished_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id, created_at)' },
    { sql: `CREATE TABLE IF NOT EXISTS agent_actions (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL CHECK (status IN ('ok','failed','denied','pending_approval','approved','rejected','used')),
        created_at INTEGER NOT NULL, decided_at INTEGER)` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_agent_actions ON agent_actions(agent_id, created_at)' },
    { sql: `CREATE TABLE IF NOT EXISTS agent_workflows (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, task TEXT NOT NULL, mode TEXT NOT NULL,
        steps TEXT NOT NULL DEFAULT '[]', result TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, finished_at INTEGER)` }];
    if (!(await hasColumn(c, 'chats', 'agent_id'))) stmts.push({ sql: 'ALTER TABLE chats ADD COLUMN agent_id TEXT' });
    await apply('2027-01-agents', stmts);
  }
  if (!applied.has('2027-01-activity')) {
    // Live Activity & Token Usage Monitor: one row per real step of a task (chat turn, agent preparation, meeting
    // summary …); token usage only as reported by the provider. Safe summaries only — never model reasoning.
    const stmts = [{ sql: `CREATE TABLE IF NOT EXISTS activity_events (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, seq INTEGER NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT, agent_id TEXT, activity_type TEXT NOT NULL, activity_label TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled')),
        started_at INTEGER NOT NULL, completed_at INTEGER, duration_ms INTEGER, provider TEXT, model TEXT, token_usage TEXT,
        safe_metadata TEXT NOT NULL DEFAULT '{}', error TEXT)` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_activity_task ON activity_events(task_id, seq)' },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_activity_user ON activity_events(user_id, started_at)' }];
    if (!(await hasColumn(c, 'messages', 'usage'))) stmts.push({ sql: 'ALTER TABLE messages ADD COLUMN usage TEXT' });
    await apply('2027-01-activity', stmts);
  }
  if (!applied.has('2027-01-meetings')) {
    // Google Meet: a linked meeting (validated Meet link), its agent, consent, and what the official Meet REST API
    // returned (conference record, participants, transcript reference) plus the generated report.
    await apply('2027-01-meetings', [{ sql: `CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, agent_id TEXT, meet_url TEXT NOT NULL, meeting_code TEXT NOT NULL,
        title TEXT NOT NULL, space_name TEXT, conference_record TEXT, transcript_name TEXT,
        status TEXT NOT NULL DEFAULT 'linked' CHECK (status IN ('linked','assisting','paused','ended','summarized','failed')),
        participants TEXT NOT NULL DEFAULT '[]', transcript_status TEXT NOT NULL DEFAULT 'unknown', transcript_entries INTEGER NOT NULL DEFAULT 0,
        summary TEXT, decisions TEXT NOT NULL DEFAULT '[]', action_items TEXT NOT NULL DEFAULT '[]', artifact_id TEXT, chat_id TEXT,
        consent_at INTEGER, error TEXT, checked_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_meetings_user ON meetings(user_id, created_at)' }]);
  }
  if (!applied.has('2027-02-skills-auto')) {
    // SKILL.md skills: "use automatically when relevant" (progressive loading). Existing skills keep working as before (auto = 0).
    await apply('2027-02-skills-auto', [{ sql: 'ALTER TABLE skills ADD COLUMN auto INTEGER NOT NULL DEFAULT 0' }]);
  }
  if (!applied.has('2027-03-chat-tasks')) {
    // Tasks in Chat: a task assigned inside a normal chat, as a list of real steps run one per request.
    await apply('2027-03-chat-tasks', [
      { sql: `CREATE TABLE IF NOT EXISTS chat_tasks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, kind TEXT NOT NULL, title TEXT NOT NULL, instruction TEXT NOT NULL,
        repo TEXT, branch TEXT, status TEXT NOT NULL CHECK (status IN ('running','waiting_approval','completed','failed','cancelled')),
        steps TEXT NOT NULL DEFAULT '[]', result TEXT, doc_id TEXT, approval_id TEXT, error TEXT, lock_until INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_chat_tasks_chat ON chat_tasks(chat_id, created_at)' },
    ]);
  }
  if (!applied.has('2027-03-meeting-times')) {
    // Conference start/end from the Meet API, for the meeting's date and duration. Additive, nullable.
    await apply('2027-03-meeting-times', [{ sql: 'ALTER TABLE meetings ADD COLUMN conference_start INTEGER' }, { sql: 'ALTER TABLE meetings ADD COLUMN conference_end INTEGER' }]);
  }
  if (!applied.has('2027-03-reflections')) {
    // Reflect: saved reflections (a headline and a few paragraphs written from the person's own chats in a period),
    // so they can be reopened, read aloud and deleted. Additive.
    await apply('2027-03-reflections', [
      { sql: `CREATE TABLE IF NOT EXISTS reflections (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, range TEXT NOT NULL,
        period_start INTEGER NOT NULL, period_end INTEGER NOT NULL, headline TEXT NOT NULL, body TEXT NOT NULL, themes TEXT NOT NULL DEFAULT '[]',
        chats_considered INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_reflections_user ON reflections(user_id, created_at)' },
    ]);
  }
  if (!applied.has('2027-03-plugins')) {
    // Plugins: installed packages (validated manifest, skills, commands, script inspection report) and the link from
    // a skill to the plugin that provides it. Additive; existing skills keep plugin_id NULL.
    await apply('2027-03-plugins', [
      { sql: `CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, slug TEXT NOT NULL,
        name TEXT NOT NULL, version TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', author TEXT NOT NULL DEFAULT '', permissions TEXT NOT NULL DEFAULT '[]',
        data TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (user_id, slug))` },
      { sql: 'ALTER TABLE skills ADD COLUMN plugin_id TEXT' },
    ]);
  }
  if (!applied.has('2027-03-media-jobs')) {
    // Media jobs: video_jobs also carries images made by the self-hosted media worker (kind), the provider that runs
    // it, the worker's reported progress/stage, and claim bookkeeping. Additive; existing rows are provider videos.
    await apply('2027-03-media-jobs', [
      { sql: "ALTER TABLE video_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'video'" },
      { sql: 'ALTER TABLE video_jobs ADD COLUMN provider TEXT' },
      { sql: 'ALTER TABLE video_jobs ADD COLUMN progress INTEGER' },
      { sql: 'ALTER TABLE video_jobs ADD COLUMN stage TEXT' },
      { sql: 'ALTER TABLE video_jobs ADD COLUMN worker_id TEXT' },
      { sql: 'ALTER TABLE video_jobs ADD COLUMN claimed_at INTEGER' },
      { sql: 'ALTER TABLE video_jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0' },
      { sql: 'ALTER TABLE video_jobs ADD COLUMN options TEXT' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_video_jobs_queue ON video_jobs(provider, status, created_at)' },
    ]);
  }
  if (!applied.has('2027-03-connector-health')) {
    // Connector health: when the connection was last checked with a real call, when it last worked, and the last
    // error. Additive columns; existing connections keep their status.
    await apply('2027-03-connector-health', [
      { sql: 'ALTER TABLE connector_accounts ADD COLUMN last_checked_at INTEGER' },
      { sql: 'ALTER TABLE connector_accounts ADD COLUMN last_ok_at INTEGER' },
      { sql: 'ALTER TABLE connector_accounts ADD COLUMN last_error TEXT' },
    ]);
  }
  if (!applied.has('2027-02-tool-permissions')) {
    // Per-tool permission levels for connector tools (Always allow / Needs approval / Blocked) and the approvals a
    // "Needs approval" tool waits for. No row = Always allow (the behaviour before levels existed).
    await apply('2027-02-tool-permissions', [
      { sql: `CREATE TABLE IF NOT EXISTS tool_permissions (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, connector_key TEXT NOT NULL, tool TEXT NOT NULL,
        level TEXT NOT NULL CHECK (level IN ('always','ask','blocked')), updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, connector_key, tool))` },
      { sql: `CREATE TABLE IF NOT EXISTS tool_approvals (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id TEXT, connector_key TEXT NOT NULL,
        connector_name TEXT NOT NULL DEFAULT '', tool TEXT NOT NULL, args TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','used')),
        created_at INTEGER NOT NULL, decided_at INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_tool_approvals_user ON tool_approvals(user_id, status, created_at)' },
    ]);
  }
  if (!applied.has('2027-02-approx-doc')) {
    // Approx Doc: documents (notes, uploaded files via `files`, saved AI answers, chat records, reports), nested folders,
    // full version history, per-user favorites and per-user sharing. Additive only: no existing table changes.
    await apply('2027-02-approx-doc', [
      { sql: `CREATE TABLE IF NOT EXISTS doc_folders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES doc_folders(id) ON DELETE CASCADE, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, name TEXT NOT NULL,
        archived_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_doc_folders_user ON doc_folders(user_id, parent_id)' },
      { sql: `CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        folder_id TEXT REFERENCES doc_folders(id) ON DELETE SET NULL, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, title TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('note','file','ai_response','chat_record','report')),
        category TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('general','technical','business')),
        content TEXT NOT NULL DEFAULT '', file_id TEXT REFERENCES files(id) ON DELETE SET NULL, source_type TEXT, source_id TEXT,
        knowledge INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, archived_at INTEGER, last_opened_at INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, updated_at)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder_id)' },
      { sql: `CREATE TABLE IF NOT EXISTS document_versions (document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, version INTEGER NOT NULL,
        title TEXT NOT NULL, content TEXT NOT NULL, author_id TEXT, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (document_id, version))` },
      { sql: `CREATE TABLE IF NOT EXISTS document_shares (id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        permission TEXT NOT NULL CHECK (permission IN ('view','edit')), created_at INTEGER NOT NULL, revoked_at INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_document_shares_user ON document_shares(user_id, revoked_at)' },
      { sql: `CREATE TABLE IF NOT EXISTS document_favorites (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, document_id))` },
    ]);
  }
  if (!applied.has('2027-02-doc-format')) {
    // Approx Doc sheets: a document's format ('markdown' or 'sheet'). Additive column; existing documents stay Markdown.
    await apply('2027-02-doc-format', [{ sql: "ALTER TABLE documents ADD COLUMN format TEXT NOT NULL DEFAULT 'markdown'" }]);
  }
  if (!applied.has('2026-11-lala-verify')) {
    // Evidence of the last real Lala 3.5 check (exact-reply prompt answered by the gateway's Ollama).
    const stmts = [];
    for (const [col, type] of [['verified_at', 'INTEGER'], ['verified_detail', 'TEXT']]) {
      if (!(await hasColumn(c, 'model_registry', col))) stmts.push({ sql: `ALTER TABLE model_registry ADD COLUMN ${col} ${type}` });
    }
    await apply('2026-11-lala-verify', stmts);
  }
  if (!applied.has('2027-07-meeting-panel')) {
    // Multi-agent meeting panel (Option C, Google Meet mode): several agents per meeting, each with its own role, status
    // and controls, and one shared conversation (typed, or heard through the host's audio bridge with its speaker and
    // source). Additive only: new tables and nullable columns.
    const stmts = [
      { sql: `CREATE TABLE IF NOT EXISTS meeting_agents (
        id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'initializing',
        activity TEXT NOT NULL DEFAULT '', error TEXT, muted INTEGER NOT NULL DEFAULT 0, replies_enabled INTEGER NOT NULL DEFAULT 1,
        initialized_at INTEGER, removed_at INTEGER, lock_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_meeting_agents ON meeting_agents(meeting_id, created_at)' },
      { sql: `CREATE TABLE IF NOT EXISTS meeting_messages (
        id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('user','agent','system')), agent_id TEXT, to_agent_id TEXT, content TEXT NOT NULL, model TEXT,
        speaker_name TEXT, source TEXT, answered_at INTEGER, created_at INTEGER NOT NULL)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_meeting_messages ON meeting_messages(meeting_id, created_at)' },
    ];
    for (const [col, type] of [['notes', 'TEXT'], ['ended_at', 'INTEGER'], ['panel_lock', 'INTEGER NOT NULL DEFAULT 0']]) {
      if (!(await hasColumn(c, 'meetings', col))) stmts.push({ sql: `ALTER TABLE meetings ADD COLUMN ${col} ${type}` });
    }
    await apply('2027-07-meeting-panel', stmts);
  }
  if (!applied.has('2027-08-voice-rooms')) {
    // Approx Voice Rooms (Plan A): a voice room is a meetings row with kind 'voice_room' (its agents, conversation, notes
    // and voices reuse the meeting panel), plus who may join (members, each with their own consent) and when each agent's
    // participant was last seen in the LiveKit room by the voice worker. Additive only.
    const stmts = [
      { sql: `CREATE TABLE IF NOT EXISTS voice_room_members (
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'guest' CHECK (role IN ('owner','guest')), consent_at INTEGER, joined_at INTEGER, seen_at INTEGER,
        created_at INTEGER NOT NULL, PRIMARY KEY (meeting_id, user_id))` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_voice_room_members_user ON voice_room_members(user_id, created_at)' },
    ];
    for (const [col, type] of [['kind', "TEXT NOT NULL DEFAULT 'google_meet'"], ['room_name', 'TEXT'], ['join_code', 'TEXT']]) {
      if (!(await hasColumn(c, 'meetings', col))) stmts.push({ sql: `ALTER TABLE meetings ADD COLUMN ${col} ${type}` });
    }
    if (!(await hasColumn(c, 'meeting_agents', 'in_room_at'))) stmts.push({ sql: 'ALTER TABLE meeting_agents ADD COLUMN in_room_at INTEGER' });
    stmts.push({ sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_join_code ON meetings(join_code) WHERE join_code IS NOT NULL' });
    await apply('2027-08-voice-rooms', stmts);
  }
  if (!applied.has('2027-09-meet-bot')) {
    // Google Meet Agent One (Plan B): the Approx Meet agent (services/meet-agent) joins a Google Meet call as one visible
    // participant when the meeting owner asks and consents, reads Meet's live captions and replies in the Meet chat.
    // These columns hold what the agent last reported, so presence in the panel is never claimed without a live report.
    const stmts = [];
    for (const [col, type] of [['bot_status', 'TEXT'], ['bot_seen_at', 'INTEGER'], ['bot_error', 'TEXT'], ['bot_consent_at', 'INTEGER'], ['bot_requested_at', 'INTEGER']]) {
      if (!(await hasColumn(c, 'meetings', col))) stmts.push({ sql: `ALTER TABLE meetings ADD COLUMN ${col} ${type}` });
    }
    await apply('2027-09-meet-bot', stmts);
  }
  if (!applied.has('2027-10-maintenance')) {
    // Maintenance Mode notifications: one event per real ON/OFF transition, one delivery row per user per event
    // (the primary key prevents duplicate notices). The state itself lives in platform_settings('maintenance').
    await apply('2027-10-maintenance', [
      { sql: `CREATE TABLE IF NOT EXISTS maintenance_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('start','end')),
        message TEXT, return_window TEXT, updates TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, provider_ready INTEGER NOT NULL DEFAULT 0,
        total_users INTEGER NOT NULL DEFAULT 0, eligible INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, finished_at INTEGER)` },
      { sql: `CREATE TABLE IF NOT EXISTS maintenance_deliveries (event_id TEXT NOT NULL REFERENCES maintenance_events(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL, email TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','sending','sent','failed','skipped','blocked')),
        attempts INTEGER NOT NULL DEFAULT 0, last_status TEXT, last_error TEXT, next_at INTEGER, claimed_at INTEGER, sent_at INTEGER,
        created_at INTEGER NOT NULL, PRIMARY KEY (event_id, user_id))` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_maintenance_deliveries_status ON maintenance_deliveries(status, next_at)' },
    ]);
  }
  if (!applied.has('2027-11-maintenance-mail')) {
    // Provider message ids and replies per notice; whether verification was refreshed from Supabase. Additive only.
    const stmts = [];
    for (const [col, type] of [['provider_message_id', 'TEXT'], ['provider_response', 'TEXT']]) {
      if (!(await hasColumn(c, 'maintenance_deliveries', col))) stmts.push({ sql: `ALTER TABLE maintenance_deliveries ADD COLUMN ${col} ${type}` });
    }
    if (!(await hasColumn(c, 'maintenance_events', 'verification_synced'))) stmts.push({ sql: 'ALTER TABLE maintenance_events ADD COLUMN verification_synced INTEGER' });
    await apply('2027-11-maintenance-mail', stmts);
  }
  if (!applied.has('2027-12-loadtest')) {
    // Load & Performance Center: one row per k6 load test (requested limits, live progress, measured results).
    await apply('2027-12-loadtest', [
      { sql: `CREATE TABLE IF NOT EXISTS loadtest_runs (id TEXT PRIMARY KEY, target TEXT NOT NULL CHECK (target IN ('sandbox','staging','production')),
        target_url TEXT, profile TEXT NOT NULL, max_vus INTEGER NOT NULL, duration_s INTEGER NOT NULL, rps_cap INTEGER NOT NULL, request_budget INTEGER NOT NULL,
        thresholds TEXT NOT NULL, stages TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued','running','passed','failed','aborted','cancelled','expired')),
        requested_by TEXT NOT NULL, created_at INTEGER NOT NULL, window_start INTEGER, window_end INTEGER, claimed_at INTEGER, started_at INTEGER,
        finished_at INTEGER, last_progress_at INTEGER, runner_url TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0, abort_reason TEXT,
        summary TEXT, series TEXT, breakpoint TEXT, infra TEXT, max_vus_ok INTEGER, total_requests INTEGER)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_loadtest_runs_created ON loadtest_runs(created_at)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_loadtest_runs_status ON loadtest_runs(status)' },
    ]);
  }
  if (!applied.has('2027-12-incidents')) {
    // Emergency incident response: up to 12 verified alert contacts, incidents (one per fingerprint while open), one
    // alert row per incident × contact (no duplicate alerts), single-use expiring emergency tokens, monitor check
    // history (recovery monitoring) and per-minute server-error counts (crash detection). New tables only.
    await apply('2027-12-incidents', [
      { sql: `CREATE TABLE IF NOT EXISTS emergency_contacts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, role TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','active','disabled')), verify_token_hash TEXT UNIQUE, verify_expires_at INTEGER,
        verify_sent_at INTEGER, verify_send_status TEXT, verified_at INTEGER, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` },
      { sql: `CREATE TABLE IF NOT EXISTS incidents (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, kind TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('critical','major','minor')), title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL CHECK (status IN ('open','resolved')), opened_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, resolved_at INTEGER,
        resolved_by TEXT, recovery_checks INTEGER NOT NULL DEFAULT 0, root_cause TEXT, notes TEXT, maintenance_activated_at INTEGER, maintenance_activated_by TEXT)` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status, fingerprint)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_incidents_opened ON incidents(opened_at)' },
      { sql: `CREATE TABLE IF NOT EXISTS incident_alerts (incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE, contact_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('alert','recovered')), email TEXT NOT NULL, status TEXT NOT NULL, provider_message_id TEXT, provider_response TEXT,
        created_at INTEGER NOT NULL, sent_at INTEGER, PRIMARY KEY (incident_id, contact_id, kind))` },
      { sql: `CREATE TABLE IF NOT EXISTS emergency_tokens (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, incident_id TEXT NOT NULL,
        contact_id TEXT, action TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, used_by TEXT, result TEXT)` },
      { sql: `CREATE TABLE IF NOT EXISTS incident_checks (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, source TEXT NOT NULL, ok INTEGER NOT NULL,
        detail TEXT NOT NULL DEFAULT '{}')` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_incident_checks_at ON incident_checks(at)' },
      { sql: `CREATE TABLE IF NOT EXISTS server_error_minutes (minute INTEGER NOT NULL, route TEXT NOT NULL, code TEXT NOT NULL, n INTEGER NOT NULL,
        PRIMARY KEY (minute, route, code))` },
    ]);
  }

  // Approx Code "Pinned": sessions a person pins show above recent sessions.
  if (!(await hasColumn(c, 'work_sessions', 'pinned_at'))) await c.execute('ALTER TABLE work_sessions ADD COLUMN pinned_at INTEGER');
  // GitHub Sign-In: the GitHub account id an Approx account signs in with, and one-time OAuth states.
  if (!(await hasColumn(c, 'users', 'github_id'))) {
    await c.execute('ALTER TABLE users ADD COLUMN github_id TEXT');
    await c.execute('CREATE UNIQUE INDEX IF NOT EXISTS users_github_id ON users(github_id) WHERE github_id IS NOT NULL');
  }
  await c.execute(`CREATE TABLE IF NOT EXISTS auth_oauth_states (state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, provider TEXT NOT NULL,
    expires_at INTEGER NOT NULL, used_at INTEGER)`);
  // Person-to-person messages (routes/dm.js): one conversation per pair of people, its two participants, and messages.
  await c.execute(`CREATE TABLE IF NOT EXISTS dm_conversations (id TEXT PRIMARY KEY, pair_key TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, last_message_at INTEGER)`);
  await c.execute(`CREATE TABLE IF NOT EXISTS dm_participants (conversation_id TEXT NOT NULL REFERENCES dm_conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, last_read_at INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, user_id))`);
  await c.execute('CREATE INDEX IF NOT EXISTS dm_participants_user ON dm_participants(user_id)');
  await c.execute(`CREATE TABLE IF NOT EXISTS dm_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES dm_conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, content TEXT NOT NULL, client_id TEXT NOT NULL, created_at INTEGER NOT NULL,
    UNIQUE (conversation_id, sender_id, client_id))`);
  await c.execute('CREATE INDEX IF NOT EXISTS dm_messages_conv ON dm_messages(conversation_id, created_at)');
  // Incident follow-up alerts (incidents.js): while an incident stays open, contacts get at most one follow-up per stage
  // (1 h, 6 h, then once a day), so a long outage is neither silent nor a flood.
  await c.execute(`CREATE TABLE IF NOT EXISTS incident_followups (incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    contact_id TEXT NOT NULL, stage TEXT NOT NULL, email TEXT NOT NULL, status TEXT NOT NULL, provider_message_id TEXT, provider_response TEXT,
    created_at INTEGER NOT NULL, sent_at INTEGER, PRIMARY KEY (incident_id, contact_id, stage))`);
  // Emergency Alerts & Monitoring (alerttemplates.js): the registry code of each incident, send attempts for retries, and
  // one-way SMS alerts (one row per incident × event × recipient). Additive only.
  if (!(await hasColumn(c, 'incidents', 'code'))) await c.execute('ALTER TABLE incidents ADD COLUMN code TEXT');
  if (!(await hasColumn(c, 'incident_alerts', 'attempts'))) await c.execute('ALTER TABLE incident_alerts ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1');
  if (!(await hasColumn(c, 'incident_followups', 'attempts'))) await c.execute('ALTER TABLE incident_followups ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1');
  await c.execute(`CREATE TABLE IF NOT EXISTS incident_sms (incident_id TEXT NOT NULL, event TEXT NOT NULL, recipient TEXT NOT NULL, status TEXT NOT NULL,
    provider_message_id TEXT, provider_response TEXT, created_at INTEGER NOT NULL, sent_at INTEGER, PRIMARY KEY (incident_id, event, recipient))`);
  // Admin Feature Catalogue (see featurecatalog.js).
  await c.execute(`CREATE TABLE IF NOT EXISTS feature_catalog (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'medium', release_id TEXT, dependencies TEXT NOT NULL DEFAULT '[]',
    approval TEXT NOT NULL DEFAULT 'proposed', impl_status TEXT NOT NULL DEFAULT 'not_started', test_status TEXT NOT NULL DEFAULT 'not_tested',
    test_results TEXT NOT NULL DEFAULT '', promotion TEXT NOT NULL DEFAULT 'pending', test_requirements TEXT NOT NULL DEFAULT '',
    release_notes TEXT NOT NULL DEFAULT '', history TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  // Large-data load test (Dec 17, 10 million rows): deleting a project made SQLite scan every chat, file and artifact to
  // apply ON DELETE SET NULL / CASCADE, because their project_id columns had no index. Indexes only; no data changes.
  await c.execute('CREATE INDEX IF NOT EXISTS idx_chats_project ON chats(project_id)');
  await c.execute('CREATE INDEX IF NOT EXISTS idx_files_project ON files(project_id)');
  await c.execute('CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(project_id)');
  // Character Engine (characters.js, Dec 18): the person's own assistant characters. New table only; additive.
  await c.execute(`CREATE TABLE IF NOT EXISTS characters (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'Assistant', description TEXT NOT NULL DEFAULT '', specialties TEXT NOT NULL DEFAULT '[]',
    personality TEXT NOT NULL DEFAULT 'friendly', response_style TEXT NOT NULL DEFAULT 'balanced', voice TEXT NOT NULL DEFAULT 'Kore',
    body TEXT NOT NULL DEFAULT 'proxi', palette TEXT NOT NULL DEFAULT 'approx_green', avatar_file_id TEXT, motion TEXT NOT NULL DEFAULT 'auto',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`);
  await c.execute('CREATE INDEX IF NOT EXISTS idx_characters_user ON characters(user_id, deleted_at)');
  // Approx Bot Helpers (helpertasks.js, Dec 18): a person connects Approx Bot with a revocable link key limited to the
  // capabilities they pick; every task is approved by the person before it runs and touches only the files it names.
  // New tables only; additive.
  await c.execute(`CREATE TABLE IF NOT EXISTS helper_links (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, capabilities TEXT NOT NULL, created_at INTEGER NOT NULL,
    last_used_at INTEGER, revoked_at INTEGER)`);
  await c.execute('CREATE INDEX IF NOT EXISTS idx_helper_links_user ON helper_links(user_id)');
  await c.execute(`CREATE TABLE IF NOT EXISTS helper_tasks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    link_id TEXT NOT NULL REFERENCES helper_links(id) ON DELETE CASCADE, client_task_id TEXT, parent_task_id TEXT,
    helper_id TEXT NOT NULL, helper_name TEXT NOT NULL, capability TEXT NOT NULL, project_id TEXT, permissions TEXT NOT NULL DEFAULT '{}',
    input_text TEXT NOT NULL DEFAULT '', input_refs TEXT NOT NULL DEFAULT '[]', output_refs TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL, approval_state TEXT NOT NULL DEFAULT 'pending', decided_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER)`);
  await c.execute('CREATE INDEX IF NOT EXISTS idx_helper_tasks_user ON helper_tasks(user_id, created_at)');
  await c.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_helper_tasks_client ON helper_tasks(link_id, client_task_id) WHERE client_task_id IS NOT NULL');
  await c.execute(`CREATE TABLE IF NOT EXISTS helper_task_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES helper_tasks(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, actor TEXT NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL)`);
  await c.execute('CREATE INDEX IF NOT EXISTS idx_helper_task_logs_task ON helper_task_logs(task_id, id)');
  // Usage accuracy (quota.js, Dec 18): nullable columns only, so existing rows and readers are unchanged.
  //  idem_key: a client retry with the same Idempotency-Key is counted once (unique per person when set);
  //  served_model_id / tokens_in / tokens_out / status: what actually answered (a fallback model, the provider's token
  //  counts) and whether it succeeded; chat_id: per-conversation usage.
  for (const [col, ddl] of [['idem_key', 'idem_key TEXT'], ['served_model_id', 'served_model_id TEXT'], ['tokens_in', 'tokens_in INTEGER'],
    ['tokens_out', 'tokens_out INTEGER'], ['status', 'status TEXT'], ['chat_id', 'chat_id TEXT']]) {
    if (!(await hasColumn(c, 'usage_events', col))) await c.execute(`ALTER TABLE usage_events ADD COLUMN ${ddl}`);
  }
  await c.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_idem ON usage_events(user_id, idem_key) WHERE idem_key IS NOT NULL');
  // Spending controls the person sets for themselves (requests per day / week, and a separate daily cap for Approx Bot).
  await c.execute(`CREATE TABLE IF NOT EXISTS usage_controls (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    daily_limit INTEGER, weekly_limit INTEGER, bot_daily_limit INTEGER, updated_at INTEGER NOT NULL)`);
  // Sidebar sections: the person's own groups of chats (Work, Ideas…). A chat sits in at most one section.
  await c.execute(`CREATE TABLE IF NOT EXISTS chat_sections (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`);
  await c.execute('CREATE INDEX IF NOT EXISTS idx_chat_sections_user ON chat_sections(user_id, position)');
  if (!(await hasColumn(c, 'chats', 'section_id'))) await c.execute('ALTER TABLE chats ADD COLUMN section_id TEXT');
  await c.execute('CREATE INDEX IF NOT EXISTS idx_chats_section ON chats(user_id, section_id) WHERE section_id IS NOT NULL');
  // Context summary: a model-written summary of the older turns of a chat that no longer fit the context budget.
  // upto_created_at / upto_count let a reader check that the summarised messages still exist (an edit or regenerate
  // deletes later messages; a stale summary is then ignored and rewritten).
  await c.execute(`CREATE TABLE IF NOT EXISTS chat_summaries (chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, summary TEXT NOT NULL DEFAULT '', upto_created_at INTEGER,
    upto_count INTEGER NOT NULL DEFAULT 0, model_id TEXT, lease_until INTEGER, updated_at INTEGER NOT NULL)`);
  // Approx Bot launch analytics: daily counts per event and platform only. No user id, IP or device detail is kept.
  await c.execute(`CREATE TABLE IF NOT EXISTS approx_bot_events (day TEXT NOT NULL, event TEXT NOT NULL, platform TEXT NOT NULL DEFAULT '',
    count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, event, platform))`);
  // New project sheet (19 Dec 2026): GitHub repositories added as project context (JSON array of "owner/name").
  // Nullable, additive: existing projects and readers are unchanged.
  if (!(await hasColumn(c, 'projects', 'context_repos'))) await c.execute('ALTER TABLE projects ADD COLUMN context_repos TEXT');
  // Widgets gallery (19 Dec 2026): the person's own widgets (web gallery + Android home-screen widget). New table, additive.
  await c.execute(`CREATE TABLE IF NOT EXISTS widgets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, title TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`);
  await c.execute('CREATE INDEX IF NOT EXISTS widgets_user ON widgets(user_id, position)');
  // Interactive questions & Hand Raise (Dec 2026): AI clarifying questions and the person's raised questions. New table, additive.
  await c.execute(`CREATE TABLE IF NOT EXISTS chat_questions (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('ai','hand')), message_id TEXT,
    question TEXT NOT NULL, options TEXT NOT NULL DEFAULT '[]', multi INTEGER NOT NULL DEFAULT 0, optional INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL, answer TEXT, answer_message_id TEXT, created_at INTEGER NOT NULL, answered_at INTEGER)`);
  await c.execute('CREATE INDEX IF NOT EXISTS chat_questions_chat ON chat_questions(chat_id, created_at)');
}

// The `models` table is seeded and kept in sync from the catalog file (name, tier, description…);
// `enabled` stays under admin control and is never overwritten.
async function syncCatalog(c) {
  await c.batch(catalog.models.map((m) => ({
    sql: `INSERT INTO models (id, name, family, tier, description, history_training_allowed${m.visibility === 'private' ? ", visibility" : ''}) VALUES (?,?,?,?,?,?${m.visibility === 'private' ? ",'private'" : ''})
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, family = excluded.family, tier = excluded.tier,
        description = excluded.description, history_training_allowed = excluded.history_training_allowed`,
    args: [m.id, m.name, m.family, m.tier, m.description, m.history_training_allowed ? 1 : 0],
  })), 'write');
}

/**
 * Which database this deployment uses. Vercel Preview deployments (VERCEL_ENV=preview) never use the production
 * database, whatever APPROX_DB_URL / TURSO_DATABASE_URL say: they use APPROX_PREVIEW_DB_URL (+ _AUTH_TOKEN) when it is
 * set to a different database, and otherwise refuse to start rather than write customer data.
 */
export function chooseDatabase(env, filePrimary = 'source') {
  const useTurso = (env.APPROX_DB_PRIMARY || filePrimary) === 'turso' && !!env.TURSO_DATABASE_URL;
  const prodUrl = useTurso ? env.TURSO_DATABASE_URL : env.APPROX_DB_URL;
  const prodToken = (useTurso ? env.TURSO_AUTH_TOKEN : env.APPROX_DB_AUTH_TOKEN) || undefined;
  if (env.VERCEL_ENV === 'preview') {
    const url = env.APPROX_PREVIEW_DB_URL;
    const production = [env.APPROX_DB_URL, env.TURSO_DATABASE_URL].filter(Boolean);
    if (!url || production.includes(url)) {
      throw new HttpError(503, 'preview_database_not_configured',
        'Preview deployments do not use the production database. Set APPROX_PREVIEW_DB_URL (and APPROX_PREVIEW_DB_AUTH_TOKEN) to a separate database for Preview.');
    }
    return { url, authToken: env.APPROX_PREVIEW_DB_AUTH_TOKEN || undefined, preview: true };
  }
  return { url: prodUrl, authToken: prodToken, preview: false };
}

let _client;
let _initPromise;
let _local = false;
function rawClient() {
  if (_client) return _client;
  // APPROX_DB_PRIMARY=turso (or "primary": "turso" in backend/config/db-primary.json) moves the app onto the Vercel Turso integration's database (TURSO_DATABASE_URL), after the
  // one-time copy in routes/dbmove.js. The old APPROX_DB_URL stays set, untouched, as the backup and rollback.
  let filePrimary = 'source';
  try { filePrimary = JSON.parse(fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../config/db-primary.json'), 'utf8')).primary; } catch { /* default */ }
  let { url, authToken } = chooseDatabase(process.env, filePrimary);
  // APPROX_TEST_EPHEMERAL_DB lets the serverless test suite run against a scratch file; it is ignored in production.
  const testHatch = process.env.APPROX_TEST_EPHEMERAL_DB === '1' && config.env !== 'production' && url?.startsWith('file:');
  if (config.serverless && !testHatch && (!url || url.startsWith('file:'))) {
    // Fail closed: a serverless filesystem is ephemeral and per-instance, so a local file database would silently
    // lose every account and chat. Persistent storage must be a remote libSQL database (Turso).
    throw new HttpError(503, 'database_not_configured',
      'Persistent database is not configured: set APPROX_DB_URL to a libsql:// Turso URL and APPROX_DB_AUTH_TOKEN.');
  }
  if (!url) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    url = `file:${process.env.APPROX_DB_FILE || path.join(config.dataDir, 'approx.db')}`;
  }
  // Local file: in-process writes are serialized by `localLock` below; `timeout` only guards against another
  // process (e.g. the operator CLI) holding the file lock. Remote libsql:// (Turso) handles concurrency itself.
  _local = url.startsWith('file:');
  _client = createClient({ url, authToken, intMode: 'number',
    ...(_local ? { timeout: 15_000 } : {}) });
  return _client;
}

// Which start-up step the database is in, and the last start-up failure (stage + driver error code, never a message
// that could carry a URL or token). Read by /api/health so an outside monitor can tell "migration failed" from "unreachable".
let _initStage = 'idle';
let _lastInitError = null;
export const dbInitStatus = () => ({ stage: _initStage, last_error: _lastInitError });

/** Returns a ready libSQL client (schema applied, migrations + catalog sync run once). */
export function getDb() {
  if (!_initPromise) {
    _initPromise = (async () => {
      _initStage = 'connect';
      const c = rawClient();
      if (_local) {
        // Local-file settings. A remote libSQL server (Turso) manages its own journal and rejects journal_mode.
        await c.execute('PRAGMA journal_mode = WAL');
        await c.execute('PRAGMA busy_timeout = 5000');   // several local processes (load-test cluster) wait for a lock instead of failing
        await c.execute('PRAGMA foreign_keys = ON');
      }
      _initStage = 'schema'; await c.executeMultiple(SCHEMA);
      _initStage = 'migrate'; await migrate(c);
      _initStage = 'catalog'; await syncCatalog(c);
      _initStage = 'seed'; await seedLifecycle(c);
      _initStage = 'ready'; _lastInitError = null;
      return c;
    })().catch((e) => {
      _lastInitError = { stage: _initStage, at: Date.now(), code: String(e?.code || e?.name || 'error').slice(0, 60) };
      _initPromise = null; throw e;
    });
  }
  return _initPromise;
}

export const now = () => Date.now();

/**
 * Short, non-secret description of a database failure for /api/health: the driver's error code plus its message
 * with any URL or token-like string removed. Full details go to the server log only.
 */
export function describeDbError(e) {
  const msg = String(e?.message || e || '')
    .replace(/(libsql|https?|wss?|file):\/\/\S+/gi, '<url>')
    .replace(/eyJ[\w-]{10,}(\.[\w-]+){0,2}/g, '<token>')
    .replace(/[A-Za-z0-9_-]{40,}/g, '<redacted>')
    .slice(0, 200);
  return { code: String(e?.code || e?.name || 'unknown').slice(0, 60), message: msg };
}

// libSQL args must be null (not undefined); booleans are stored as 0/1.
function norm(p) { return p.map((a) => (a === undefined ? null : typeof a === 'boolean' ? (a ? 1 : 0) : a)); }

// Transaction context is per async call chain (AsyncLocalStorage), so concurrent requests never share a
// transaction: one/all/run inside tx(fn) use that request's transaction; everything else uses the client.
const txStore = new AsyncLocalStorage();

// Local SQLite file: SQLite allows one writer at a time and its busy-wait is synchronous native code, which would
// block the event loop and deadlock against a transaction held by another request in this same process. So in
// local mode an async FIFO lock serializes access: a transaction holds it for its whole duration and a statement
// outside a transaction holds it for that one statement. (Remote Turso does not need or use this lock.)
let lockTail = Promise.resolve();
function localLock() {
  let release;
  const held = new Promise((r) => { release = r; });
  const prev = lockTail;
  lockTail = prev.then(() => held);
  return prev.then(() => release);
}

async function exec(sql, p) {
  const t = txStore.getStore();
  if (t) return t.execute({ sql, args: norm(p) });
  const c = await getDb();
  if (!_local) return c.execute({ sql, args: norm(p) });
  const release = await localLock();
  try { return await c.execute({ sql, args: norm(p) }); } finally { release(); }
}

// Small async helpers to keep route code terse. SQL is unchanged (SQLite dialect).
export async function one(sql, ...p) { return (await exec(sql, p)).rows[0]; }
export async function all(sql, ...p) { return (await exec(sql, p)).rows; }
export async function run(sql, ...p) {
  const r = await exec(sql, p);
  return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid };
}

/** Atomic transaction scoped to the calling request. A nested tx() joins the outer transaction. */
export async function tx(fn) {
  if (txStore.getStore()) return fn();
  const c = await getDb();
  const release = _local ? await localLock() : null;
  try {
    const t = await c.transaction('write');
    try {
      const r = await txStore.run(t, fn);
      await t.commit();
      return r;
    } catch (e) {
      try { await t.rollback(); } catch { /* already closed */ }
      throw e;
    } finally {
      t.close();
    }
  } finally {
    if (release) release();
  }
}

export async function audit(userId, actor, action, target = null, ip = null, detail = {}) {
  await run('INSERT INTO audit_logs (user_id,actor,action,target,ip,detail,created_at) VALUES (?,?,?,?,?,?,?)',
    userId, actor, action, target, ip, JSON.stringify(detail), now());
}
export async function securityEvent(userId, kind, severity, ip, detail = {}) {
  await run('INSERT INTO security_events (user_id,kind,severity,ip,detail,created_at) VALUES (?,?,?,?,?,?)',
    userId, kind, severity, ip, JSON.stringify(detail), now());
}

/** For tests / graceful shutdown. */
export function close() { if (_client) { try { _client.close(); } catch { /* ignore */ } _client = null; _initPromise = null; } }
