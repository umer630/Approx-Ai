# Isolated load testing

Load tests run here **never touch production, real customers or real credentials**. Two environments exist:

| | Isolated (this folder) | Staging (Vercel project `approx-staging`) |
|---|---|---|
| Code | the real Approx backend (`backend/src/server.js`) | the real deployment build |
| Database | a new scratch libSQL file per run, deleted afterwards | Turso `approx-staging` (separate from production) |
| Accounts | synthetic `ltNNNN@example.test`, created through the real sign-up API | synthetic test accounts in the staging Supabase project |
| Sign-in service | Supabase Auth test double (`backend/test/fake-supabase.js`) | staging Supabase project |
| AI model | the labelled simulated model (`APPROX_DEV_PROVIDER=1`): no provider call, no cost | real provider, rate-limited by the kit |
| Email | `MAIL_TRANSPORT=outbox`: stored, never sent | `MAIL_TRANSPORT=outbox` |
| Measures | Approx's own code, database queries, limits and data integrity under load | adds Vercel cold starts, Turso network latency, real AI latency |
| Status | **ready; runs from any computer with Node 22 and k6** | blocked: needs a valid Turso token and a staging Supabase project (see the readiness report) |

`environment.mjs` refuses to start when production credentials (`APPROX_DB_URL`, `SUPABASE_URL`, …) are present in the
shell, binds to `127.0.0.1` only, and `scenarios.k6.js` refuses any target other than `http://127.0.0.1:<port>`.

## Run it

```
# k6: https://grafana.com/docs/k6/latest/set-up/install-k6/  (Windows: winget install k6 --source winget)
node loadtest/isolated/environment.mjs                      # full ladder 10→25→50→100→250→500, then spike, stress, recovery (~25 min)
LEVELS=10,25 EXTRA=none node loadtest/isolated/environment.mjs   # quick check
SOAK_S=1800 node loadtest/isolated/environment.mjs          # adds a 30-minute soak at 50 users
```

Results: `loadtest/isolated/results/<time>/report.md` and `report.json` (raw k6 summaries beside them). Ctrl+C stops at once;
the scratch database is a temporary file and holds nothing real.

## Test plan

Each virtual user is one synthetic person with their own account and their own client address, so per-person and
per-address limits apply as they would to real customers. Think time 1–3 s between actions.

| | Scenario | What a virtual user does |
|---|---|---|
| A | Startup / homepage | `GET /`, `GET /api/health` every iteration |
| B | Authentication | session check `GET /api/auth/me`; every 10th iteration a real sign-in |
| C | Registration | every 25th iteration a real sign-up with a synthetic address (202, or 429 when the per-address limit engages) |
| D | AI chat | every 5th iteration: new chat, one streamed reply (simulated model), chat purged |
| E | History and database | chat list, one chat, projects; every 3rd iteration a project created and deleted |
| F | Messages | unread count; every 2nd iteration open a conversation with another synthetic person, send, read |
| G | Feature Catalogue | the admin keeps `GET /api/admin/features` open throughout |
| H | Files | every 4th iteration upload ~2 KB, download, delete |
| I | Admin | overview, health, Feature Catalogue every 5 s |
| J | Maintenance | `GET /api/maintenance` every iteration (the web app polls it) |
| K | Rate limits | one burst of 40 sign-ins from one address: must produce 429s and no 5xx |
| L | Database | `GET /api/health/db` every iteration, plus a `SELECT 1` probe each second inside the server |

Profiles: **step** (ramp 20 s, hold, ramp down) for each level, **spike** (10 → peak in 10 s → 10), **stress** (25 % → 120 %
of the highest passed level, capped at 500), **recovery** (10 users after the load: p95 must return to within 1.5× of the
10-user baseline), **soak** (optional, `SOAK_S`).

The ladder moves to the next level only when the previous one passes every threshold.

## Thresholds (fixed before running)

| Measure | Pass |
|---|---|
| Failed requests (no response, or 5xx) | < 1 % |
| API response time p95 / p99 | < 1000 ms / < 2500 ms |
| Chat first byte p95 (simulated model) | < 3000 ms |
| Client timeouts (30 s) | 0 |
| Rate-limit burst | at least one 429, zero 5xx |
| Data integrity after the run | no test projects/chats/files left, no duplicate or orphaned Messages rows |

## What the numbers mean

Results from this folder say how Approx's code and queries behave under concurrent use on the machine that ran the test.
They are **not** a statement of production capacity: production runs as Vercel serverless functions against Turso over
the network, with a real AI provider. The same scenarios run against staging once it is set up.
