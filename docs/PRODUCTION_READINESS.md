# Production readiness report — 13 Dec 2026

Status of the recovery of the latest Approx AI version, regression results, and the first isolated load test.
Every number below was measured; anything not measured is listed under "Not yet verified".

## 1. Recovery status

| Item | Result |
|---|---|
| Incident | Production deployment `dpl_6rxepNt3nE4CReMcC1GNEeP7TB2x` (commit `f44dfa5`) crashes on load; every `/api/*` request returns 500 `FUNCTION_INVOCATION_FAILED` |
| First error (Vercel runtime log, 13 Dec 15:59 UTC) | `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/var/task/backend/src/data/roadmap-seed.js' imported from /var/task/backend/src/featurecatalog.js` |
| Root cause | `.vercelignore` line 11 `data` matches every folder named `data` at any depth, so Vercel's upload removed `backend/src/data/roadmap-seed.js` (first needed by commit `09a194a`). Code and database are not damaged. |
| Fix | `data` → `/data` (only the root-level runtime folder stays excluded), commit `d99afd8` on branch `recovery/vercelignore-2026-12-13` |
| Packaging proof | Locally the fixed rule excludes 866 tracked files and not the seed file (old rule: 867). Vercel's build of `d99afd8` (`dpl_DuuCUBaTvtaoJAxbxKjYbWSeAKMp`, READY) reports exactly "Removed 866 ignored files". |
| Regression guard | `backend/test/deploy-package.test.js`: rebuilds the package exactly as Vercel uploads it, starts `api/index.js` and calls health, maintenance, auth config and the Feature Catalogue. With the old rule it fails with the same `ERR_MODULE_NOT_FOUND` as production; with the fix it passes. |
| Production deployed? | **No.** Gated on a production database backup (section 6). |

## 2. Database safety of the latest version

The first request to the new build runs these migrations on the production database. All are additive:

* `ALTER TABLE work_sessions ADD COLUMN pinned_at`, `ALTER TABLE users ADD COLUMN github_id` + a partial unique index
* new tables `auth_oauth_states`, `dm_conversations`, `dm_participants`, `dm_messages`, `feature_catalog` (+ 3 indexes)
* the 12-year release calendar seeded into the new `feature_catalog` table (`INSERT OR IGNORE`)

No existing row is updated or deleted at startup and no column is dropped or renamed. The previous build (`15f0c0b`)
ignores the new tables and columns, so a rollback stays possible afterwards. The crashing build never reached the
database (it fails while loading modules).

Note: the Vercel variables `APPROX_DB_URL` / `APPROX_DB_AUTH_TOKEN` apply to **Preview as well as Production**, so any
preview deployment that receives a request uses the production database. The Turso store connected through Vercel's
integration (`database-citron-branch`) is not used by the app (zero reads, writes and storage this month).

## 3. Feature inventory and regression results (run 13 Dec on commit `d99afd8`)

| Area | What was verified | Result |
|---|---|---|
| Whole backend (35 route modules, ~470 API routes) | `backend` test suite: auth, chat, models, files, projects, memory, admin, maintenance, incidents, Messages, Feature Catalogue, GitHub sign-in, voice rooms, Meet agent/bridge, MCP, connectors, workspace, … | **412 passed, 0 failed, 3 skipped** (415) |
| Vercel runtime (serverless entry, fail-closed DB, cold start) | `npm run test:vercel` | **13/13** |
| Deployment package | `deploy-package.test.js` | **2/2** |
| Web app end to end on the Vercel emulator | `regression-vercel.cjs` | **372/372** |
| Sign-up, sign-in, sessions | `auth-e2e` | **30/30** |
| GitHub sign-in | `github-signin-e2e` | **18/18** |
| Maintenance Mode (gate, page, admin control) | `maintenance-e2e` | **21/21** |
| Neutral greetings (permanent rule) | `greeting.test.mjs` scan + `greeting-e2e` | **4/4**, **13/13** |
| Messages (two accounts, privacy, unread, replies, retry) | `messages-e2e` | **19/19** |
| Feature Catalogue + release calendar | `features-e2e` | **10/10** |
| Approx Code landing / Projects intro | `code-landing-e2e`, `project-intro-e2e` | **10/10**, **10/10** |
| UI refresh, composer, admin mobile scrolling | `ui-refresh-e2e`, `composer-e2e`, `admin-scroll-e2e` | **39/39**, **36/36**, **32/32** |
| Plan A — Voice Rooms (real WebRTC through a local LiveKit server) | `voice-room-e2e` | **23/23** |
| Plan B — Meet agent (against a stand-in Meet page) | `meet-e2e`, `meet-start-e2e`, `meet-agent-e2e` | **14/14**, **24/24**, **24/24** |
| Plan C — multi-agent meeting panel (stand-in speech/models) | `meet-panel-e2e` | **32/32** |
| Voice conversation with real speech | `voice-e2e` | **not run** (needs a speech recording, `VOICE_WAV`) |

These are automated tests against local services and stand-ins. Plans A, B and C are still **not verified against the
real LiveKit Cloud, a real Google Meet call, or the real speech providers**.

## 4. Isolated load test (13 Dec, 16:43–17:00 UTC)

Environment: the real backend code on one Node 22 process, a scratch libSQL file database, 510 synthetic accounts, the
Supabase test double, the simulated model, the k6 load generator on the same 4-CPU machine. Details and thresholds:
`loadtest/isolated/README.md`. Full table: `docs/load-testing/isolated-2026-12-13.md`.

| Users | req/s | p95 ms | p99 ms | errors | 5xx | timeouts | sign-in p95 ms | server CPU |
|---|---|---|---|---|---|---|---|---|
| 10 | 53.6 | 3.3 | 93.1 | 0 % | 0 | 0 | 9 | — |
| 25 | 129.6 | 3.2 | 92.7 | 0 % | 0 | 0 | 10 | 25 % |
| 50 | 250.4 | 3.2 | 92.3 | 0 % | 0 | 0 | 10 | 41 % |
| 100 | 501.3 | 4.0 | 93.3 | 0 % | 0 | 0 | 13 | 64 % |
| 250 | 1110.9 | 47.6 | 152.1 | 0 % | 0 | 0 | 196 | 102 % |
| 500 | 1256.8 | 216.5 | 1783.6 | 0 % | 0 | 0 | 951 | 102 % |
| spike 10→500→10 | 582.8 | 208.8 | 1648.1 | 0 % | 0 | 0 | 700 | 102 % |
| stress 125→600 cap 500 | 1173.5 | 211.7 | 1048.7 | 0 % | 0 | 0 | 931 | 104 % |
| recovery (10 after load) | 46.0 | 3.1 | 92.2 | 0 % | 0 | 0 | 5 | — |

* Every stage passed its thresholds; the highest stage passed was **500 virtual users in this environment**.
* Recovery: p95 back to 3.1 ms (baseline 3.3 ms) after the stress run.
* Rate limits: each burst of 40 sign-ins from one address returned 25–40 × 429 and **0** server errors.
* Integrity after ~16 minutes of load: 0 test projects/chats/files left, 13,890 Messages written with **0 duplicates and
  0 rows outside their conversation**, 0 real emails, 0 real AI calls.
* p99 ≈ 93 ms at low load is the streamed chat reply (simulated model), which is counted as one request.

**Bottleneck found:** at 250+ users the server process sits at one full CPU core (Node runs JavaScript on one thread),
and sign-in is the slowest path (p95 951 ms at 500 users, password hashing). On Vercel each function instance has its
own core and instances scale out, so this ceiling is not production's ceiling, but neither is it a proof of production
capacity.

**This is not a production capacity figure.** It does not include Vercel cold starts, Turso network round trips (each
query becomes a network call in production), Supabase sign-in, or the real AI provider's latency and rate limits.

## 5. Security and data integrity checks

* Messages: only participants can read a conversation (backend tests + load-test integrity query: 0 cross-access rows).
* Load tests cannot reach production: the environment refuses to start with production credentials in the shell,
  binds to 127.0.0.1, and the k6 script refuses any other target.
* No secret was printed, committed or changed during the recovery. No production setting or record was changed.

## 6. Remaining risks and gates

| Gate | Status |
|---|---|
| Verified backup of the production database before the new build runs its migrations | **Blocked.** The production database (the one in `APPROX_DB_URL`) belongs to a Turso account not connected to this session. |
| Deploy `d99afd8` to production and verify live (health, maintenance, auth config, admin, Feature Catalogue, no 500s in runtime logs) | Waiting on the gate above and the owner's approval |
| Live user journeys on production (sign-up, sign-in, chat with a real AI reply, Messages between two accounts, uploads) | Needs a short window with Maintenance Mode OFF — owner's decision |
| Load test on staging (Vercel + Turso + Supabase) | Blocked: `approx-staging` has an invalid Turso token and no staging Supabase variables |
| Preview deployments share the production database | Open risk; fix by giving Preview its own database variables |
| Plans A/B/C against real external services | Not verified (LiveKit Cloud keys, real Meet call, real speech) |
| `unpdf@2.1.0` declares Node >= 24 while functions run Node 22 | Warning only so far; tests pass on Node 22 |

## 7. Decision

* **Production recovery of the latest version:** GO once a verified database backup exists (or the owner explicitly
  accepts the additive migrations without one). Fix, package and regression evidence are complete.
* **"Approx AI is ready again" message to customers:** NO-GO until the live checks in section 6 pass on production and
  Maintenance Mode is switched off by the owner.
* **Capacity claims:** none. The 500-user result applies to the isolated environment only.
