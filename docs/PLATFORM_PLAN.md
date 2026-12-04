# Approx platform expansion — audit and staged plan

Covers Master Prompts 2–5 (Approx Work inside Chat, autonomous coding agent, Artifacts, Connectors / Skills /
Plugins / Team Assistant) and Approx Doc. Each of those prompts asks for **an audit and plan first, then approval
before building**, so nothing below has been built yet. Master Prompt 1 (voice, Android startup, animated logo, live
activity) is implemented separately and reported in the final report.

Status (updated 2026-12-04):

| Item | State |
|---|---|
| Approx Doc (sections, folders, upload/download/preview, editing, search, versions, archive/restore, sharing, save chats and replies, AI assistant with sources) | **Built and deployed** (libSQL in production; Supabase migration + RLS tested in Postgres, not applied to the live Supabase project) |
| Sheets with a real formula engine | **Built and deployed** |
| Per-tool permissions (Always allow / Needs approval / Blocked) | **Built and deployed** |
| SKILL.md skills with progressive loading | **Built and deployed** |
| Slides editor, connectors directory page, plugins | **Not built yet** (OAuth connectors themselves already exist) |
| Phases C–D (long tasks, cloud browser, terminal) | **Waiting for your hosting decision** — see `docs/WORKER_PLAN.md` |

---

## 1. What already exists (audited in the code, not assumed)

| Area | Exists today | State |
|---|---|---|
| Work sessions | `work_sessions`, threads (`chats.session_id`), tasks, agent runs (`agent_runs`), session history with Recent / Active / Archived, search | Working |
| Background tasks | `POST /api/work-sessions/:id/run` keeps running if the app is closed, **but only inside one serverless request (≤ 60 s on Vercel)** | Partial: no queue, no work over 60 s |
| Scheduling | `scheduled_tasks` + runs, Vercel cron `/api/cron/scheduled`, UI with Active / Paused | Working (cron granularity limited by the Vercel plan) |
| Agents and orchestration | `agents`, 8-stage preparation, permissions (Off / Ask / On), approvals (`agent_actions`), `agent_workflows` (multi-step) | Working |
| Live activity | `activity_events` (persistent, per-step, token usage from the provider), animated monitor, context labels and tags | Working (new in this round) |
| Connectors | Catalog: Google Drive, Gmail, Calendar, Meet, GitHub, Slack (real OAuth with PKCE, encrypted tokens); custom **MCP** servers (Streamable HTTP, JSON-RPC, public-address check); per-conversation enable (`chat_connectors`); tool calls in chat | Working (OAuth needs each provider's client ID to be configured) |
| Skills | `skills` table (name, description, instructions), per-chat enable (`chat_skills`), CRUD API | Partial: no SKILL.md format, no progressive loading, no bundled files |
| Plugins / commands | — | Missing |
| Artifacts | `artifacts` + `artifact_versions`, markdown / html / code / quiz / flashcards, sharing links, rename / delete, editor page | Partial: no Sheets (formulas), Slides, Whiteboard, Design or Motion; exports are DOCX / XLSX / PPTX from chat only |
| Files | Uploads in `files` + `file_blobs` (stored in the database on Vercel), security scan, per-session files | Working |
| Research / browsing | Web search (Tavily, server-side key) plus server-side page fetching with a public-address check; live Sources in chat | Working, **but not a real browser**: no JavaScript rendering, no clicking or forms |
| Code | Approx Code: virtual repository in the database (`code_files`, versions, branches, commits, diff, checkout), proposals, paired-device jobs (`devices`, `device_jobs`) for running commands on the person's own machine | Partial: no real terminal in the cloud, no GitHub issue-to-PR, no APPROX.md onboarding |
| Meet | OAuth, link validation, conference records, participants, transcripts, summaries | Working (reads only; it never joins or speaks) |
| Projects | `projects` (Code / Work / Education), project files | Working |
| Supabase | Auth plus a Postgres schema with RLS on every table (tested in `supabase-rls.test.js`); the live app currently stores data in libSQL / Turso | Ready, not switched over |
| Admin | Admin panel: clients, usage, quotas, model controls, security events | Working |

Found during the audit and **fixed now**: the Approx Code page left its Sessions list on a loading skeleton forever when
the request failed (no error handling). It and the other lists now show the reason and Try again (commit `af2658c`).

## 2. Hard constraints of the current hosting (they shape the plan)

* **Vercel serverless:** at most 60 s per request, a 4.5 MB request body and no long-lived processes. Anything longer
  (multi-step agent work, a cloud browser, a real terminal, long background tasks) needs a **separate worker** — a small
  always-on container that takes jobs from a queue in the database.
* **There is no headless browser on Vercel.** A real "cloud browser" (rendering, clicking, logging in) has to run on
  that worker, either Playwright on our own worker or a hosted browser service. This is a cost decision for you.
* **Secrets stay on the server.** OAuth tokens are encrypted in the database and are never sent to the browser or the
  Android app. This holds for every phase.
* **No simulated flows.** A connector button appears only when that provider is configured. "Connected", "joined the
  meeting" and "ran the tests" are shown only when they really happened.

## 3. Staged plan

Each phase ends with tests and a deploy. Nothing existing is removed or migrated destructively; new tables are
additive migrations in `db.js` and in the Supabase schema, both with RLS.

### Phase A — Approx Doc and core artifacts (no new hosting needed)
* **Approx Doc** inside the same app and URL: a Docs section with document management (folders = projects, search,
  recent, starred), a rich-text editor (headings, lists, tables, images, links, comments) and version history built on
  `artifact_versions` (restore, diff).
* An **assistant grounded in the person's documents**: retrieval over their own docs (chunking plus full-text search
  first; embeddings later), answers cite the document and section, and never use other users' data.
* **Sheets** with real formulas (a formula engine: SUM, AVERAGE, IF, VLOOKUP, references, ranges, recalculation),
  CSV / XLSX import and export.
* **Slides** (layouts, themes in the green / white / black brand, PPTX and PDF export) and a simple **Whiteboard**
  (shapes, arrows, sticky notes, export to PNG / SVG).
* Real exports: DOCX / PDF / XLSX / PPTX produced on the server and downloaded, then opened and checked in tests.
* Migrations: `docs_folders`, `doc_comments`, `doc_stars`, `doc_chunks` (search index); RLS for each.
* Tests: editor round-trip, formula correctness against a reference table, export files opened and checked, access
  isolation between two users.

### Phase B — Connectors directory, permissions, Skills, Plugins
* **Connectors directory**: categories, search, details page (what it can read and do), connect / disconnect, health
  status (last successful call, token expiry, errors).
* **Per-tool permission levels** — *Always allow / Needs approval / Blocked* — per connector and per tool, applied in
  chat and by agents. The existing approval flow becomes the "Needs approval" path.
* **MCP**: keep Streamable HTTP; add tool listing and refresh, OAuth for MCP servers that require it, and per-tool
  permissions.
* **Skills** in a SKILL.md format (front matter: name, description; body: instructions; optional files), with
  **progressive loading**: only names and descriptions go to the model, and the full skill is loaded when it is
  relevant. Import from a ZIP, export, versioning.
* **Plugins** = a bundle of skills, slash commands, agents and connector requirements; install / remove; admin
  allow-list.
* Tests: permission enforcement (a blocked tool is never called; a tool that needs approval waits), skill loading
  shown in the activity monitor, MCP against a local test server.

### Phase C — Approx Work in Chat, background tasks, approvals *(needs the worker)*
* Merge the Approx Work entry point into Chat: one composer, with "Run as task" for long jobs. Existing Work sessions
  stay and open as before (**no data moves**).
* A **job queue** (`jobs` table: status, steps, heartbeats, retries) plus the **worker** that runs long tasks, with
  activity events streamed back, cancel / resume, and notifications when a task finishes.
* Parallel subtasks (bounded), approvals before sensitive actions, continuity (pick a task up on another device).
* **Cloud browser** on the worker: navigate, read, click, fill forms behind approval for anything that submits data,
  with screenshots in the activity timeline.
* Tests: a job that outlives a request, cancellation, retry after a worker restart, browser task against a local site.

### Phase D — Autonomous coding agent *(the terminal needs the worker or a paired device)*
* Onboarding: read a repository, write **APPROX.md** (structure, commands, conventions) and keep it updated.
* GitHub: issue → branch → changes → tests → pull request, through the GitHub connector; **never** force-push,
  never merge without your approval, feature branches only.
* A real terminal in an isolated container on the worker (or on the person's paired device, which already exists),
  with command permissions (allow-list / ask / deny) and output in the activity timeline.
* Multiple agents and sessions in parallel, code review on pull requests, bug triage.
* Tests: end to end against a scratch repository; a denied command is never executed.

### Phase E — Team Assistant (Slack) and admin
* A Slack app: mention the assistant in a channel, it answers in the thread with the person's own permissions;
  admin controls for which workspaces, channels and connectors are allowed.
* Admin: plugin allow-list, connector policy per organization, audit log of tool calls.

## 4. Decisions needed from you before building

1. **Worker hosting** for Phases C–D (long tasks, cloud browser, terminal): for example Render, Fly.io or Google Cloud
   Run. It costs money, so I will not create it without your go-ahead, and no paid fallback is added automatically.
2. **Cloud browser**: Playwright on our own worker (cheaper, more upkeep) or a hosted browser service (a paid account
   you would create; the key goes into the server environment, never into chat).
3. **Approx Doc storage**: keep files in the current database (works now), or switch documents to Supabase Storage
   with RLS (the schema is ready; this is a data move, so it needs your approval).
4. **Slack**: a Slack app has to be created in your Slack workspace (client ID and secret go into the server
   environment).
5. **Order**: proposed A → B → C → D → E. Phase A and Phase B need no new hosting and can start immediately.
