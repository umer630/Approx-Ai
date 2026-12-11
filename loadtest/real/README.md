# Approx AI — real load test you run yourself (Grafana k6)

This test hits a **real** Approx deployment: real sign-in (Supabase), the real API on Vercel, and real Turso database
reads and writes. Nothing in it is a mock or a stand-in. You run it from your own computer with **k6**, a free,
open-source load-testing tool from Grafana Labs.

> **Run it against STAGING first** (a separate copy of Approx with its own database; setup below). Production holds
> real users' data, Vercel and Supabase have usage limits, and a mistake there affects real people. A production run
> is blocked unless you add `-e I_HAVE_APPROVAL="RUN PRODUCTION TEST"`, and it is limited to 30 users unless you also
> add `-e ALLOW_PROD_ABOVE_30=1`.
> If Maintenance Mode is ON at the URL you test, the script stops at once: every user API answers 503 then, so there
> would be nothing to measure.

## What one virtual user does

A virtual user ("VU") is a simulated signed-in person, not a real one. In a loop, each VU:

1. Opens a page: 3 real reads of its own data (`/api/auth/me`, `/api/chats`, `/api/projects`, `/api/notifications`,
   `/api/usage`, `/api/settings`, `/api/models`, taken in turn).
2. Calls `/api/health/db`, the server's own Turso database round-trip check.
3. Every 3rd loop: **writes**. It creates a project named `loadtest-…` in its test account, then deletes it again.
4. Waits 2–5 seconds ("think time"), as a person reading the screen would.

Optional extras:

- **Admin dashboard reads:** if `accounts.json` has an `admin` entry, one admin reads `/api/admin/overview`,
  `/api/admin/health` and `/api/admin/clients` every 10 seconds.
- **Real AI chat** (`-e CHAT=1`): sends 2 short chat messages per minute (`CHAT_RATE`, at most 10), then purges the
  chat. **This costs model API money.** It is off by default.

**Safety.** It only uses the test accounts in your file, deletes everything it creates, and makes no request that
sends email. The one exception: the first time a test account signs in from k6, Approx emails that test account one
"New sign-in" security notice. On staging, set `MAIL_TRANSPORT=outbox` and no email leaves at all.

## 1. Install k6 (once)

| Your computer | Command |
|---|---|
| Windows | `winget install k6 --source winget` (or download the `.msi` from https://github.com/grafana/k6/releases) |
| macOS | `brew install k6` |
| Ubuntu / Debian | see https://grafana.com/docs/k6/latest/set-up/install-k6/ (apt repository), or download from the releases page |

Check it worked: `k6 version`. These instructions were tested with k6 v1.8.3.

## 2. Prepare test accounts (once)

1. Create **3 to 5** new Approx accounts that only you use for testing. Gmail "plus" addresses work well, e.g.
   `yourname+lt1@gmail.com`. Verify each one (they must be verified and approved).
2. Copy `accounts.example.json` to `accounts.json` and put their emails and passwords in it. **This file holds
   passwords:** keep it on your computer only. It is in `.gitignore`, so never commit or share it.
3. Optional: add an `"admin"` entry for the admin dashboard reads. On staging, use a staging-only admin. If the admin
   uses two-step sign-in, add `-e ADMIN_MFA=123456` with a fresh code just before starting.

Why only a few accounts? Approx allows **30 sign-ins per 15 minutes per IP address**, so the script signs each
account in **once** and many VUs share each session. 100 VUs on 5 accounts is fine. The chat test is limited to
**20 messages per minute per account**.

## 3. Run: 30, then 50, then 100 users

Open a terminal in this folder (`loadtest/real`) and run these. Change `BASE_URL` to your staging address.

```
k6 run --no-usage-report -e BASE_URL=https://approx-staging.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=30 -e PROFILE=ramp approx-real.k6.js
k6 run --no-usage-report -e BASE_URL=https://approx-staging.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=50 -e PROFILE=ramp approx-real.k6.js
k6 run --no-usage-report -e BASE_URL=https://approx-staging.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=100 -e PROFILE=ramp approx-real.k6.js
```

To go from 30 to 50 to 100 users, change only `USERS=`. The maximum is 100. Run the levels one after another, never
in parallel, and look at each result before starting the next.

| `PROFILE=` | What it does | Length |
|---|---|---|
| `ramp` (gradual ramp-up) | 2 min up to half of `USERS` → 2 min up to `USERS` → hold 3 min → 1 min down | about 8 min |
| `sustain` (sustained load) | 3 min up to `USERS` → hold 10 min → 1 min down (`-e HOLD_MIN=5` for a shorter hold) | about 14 min |
| `stress` | climbs in 4 steps (30 %, 50 %, 75 %, 100 % of `USERS`), each held 2 min, then down | about 13 min |

Optional settings:

- `-e WRITES=0` — read-only run.
- `-e CHAT=1 -e CHAT_RATE=2` — add real AI chats (costs money).
- `-e ABORT_ERR_PCT=5 -e ABORT_P95_MS=3000` — the automatic stop limits; these are the defaults.
- `-e QUICK=1` — every stage lasts only 10 s. Use it to check that your accounts work, not to measure anything.

### Windows, step by step (PowerShell)

1. Press **Start**, type `PowerShell` and open **Windows PowerShell**.
2. Install k6 once: `winget install k6 --source winget`. Then **close PowerShell and open it again** so the `k6`
   command is found. Check it with `k6 version`.
3. Get this folder: download the repository as a ZIP from GitHub (branch `claude/rebuild-1796660362`) and unzip it,
   or use `git clone`. Then go into the folder, for example:
   `cd "$HOME\Downloads\Approx-Ai\loadtest\real"`
4. Create your private accounts file and fill it in, then save and close Notepad:
   `Copy-Item accounts.example.json accounts.json`
   `notepad accounts.json`
5. Check that the accounts work (about 1 minute, light load):
   `k6 run --no-usage-report -e BASE_URL=https://approx-staging.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=5 -e QUICK=1 approx-real.k6.js`
6. The real runs, one at a time:
   `k6 run --no-usage-report -e BASE_URL=https://approx-staging.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=30 -e PROFILE=ramp approx-real.k6.js`
   `k6 run --no-usage-report -e BASE_URL=https://approx-staging.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=50 -e PROFILE=ramp approx-real.k6.js`
   `k6 run --no-usage-report -e BASE_URL=https://approx-staging.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=100 -e PROFILE=ramp approx-real.k6.js`
   For the other test types, replace `ramp` with `sustain` or `stress`.
7. Results are saved in the same folder (`approx-ramp-30vu-….txt`). Open one with `notepad <file name>`, or list
   them with `dir approx-*.txt`.

Always run the commands from inside `loadtest\real`: k6 looks for `accounts.json` next to the script.

## 4. Stop the test immediately

- Press **Ctrl + C** once. k6 stops and still prints the results so far. Press it a second time to quit without
  waiting.
- Automatic stop: after the first 30 s, the test **stops itself** if more than 5 % of requests fail or p95 passes
  3 s. A run can also never exceed 100 users or 20 minutes.

## 5. Read the results

At the end, k6 prints its full table followed by an "Approx AI load test" block. It also saves the results next to
the script as `approx-<profile>-<users>vu-<time>.txt` (readable) and `.json` (everything).

| Line | Meaning | Healthy |
|---|---|---|
| Requests (… per second) | total requests and average **requests per second** | rises with users |
| Response time avg / p95 / p99 | average; 95 % / 99 % of requests were faster than this | p95 under ~800 ms for reads |
| reads / writes / database check / admin reads | the same numbers per kind of request | writes a bit slower than reads |
| chat (time to first byte) | how long until the AI reply starts | depends on the model |
| Error rate | failed requests (status ≥ 400 or no answer) | under 1 % |
| Timeouts / 429 / 503 / 5xx | no answer in 15 s / rate limited / maintenance / server errors | all 0 |
| Aborted by a safety limit | whether the automatic stop fired | no |

**Capacity:** the highest `USERS` level with an error rate under 1 %, p95 within your target, and 0 server errors is
the number you can quote. Only quote it for the target you actually tested. Staging results are a strong estimate
for production only if staging has the same Vercel plan, the same Turso region and plan, and similar data size.

## 6. CPU, memory and database (outside the script)

Vercel serverless functions don't expose CPU or memory to the app, and k6 measures from outside. Look here while
the test runs:

| What | Where |
|---|---|
| Function duration, errors, timeouts, cold starts | Vercel → the project → **Observability** (and **Logs**, filter "500") |
| Memory used per function call | Vercel → Logs → open a request → "Memory Used" |
| Database queries, rows read/written, latency | Turso dashboard → the database → **Analytics / Usage** |
| Sign-in load and rate limits | Supabase → **Reports → Auth** and **Logs → Auth** |
| Approx's own view | Admin → **API Health** and **Incidents & Alerts** (5xx count per minute) |

## 7. Staging setup (production-equivalent, free tiers)

1. **Database:** at https://app.turso.tech, create a new database `approx-staging` **in the same region as
   production**, plus a token for it. Never point staging at the production database.
2. **Sign-in:** at https://supabase.com/dashboard, create a second project `approx-staging` (the free plan allows
   two). In it, go to Authentication → Users → **Add user**, tick **Auto confirm**, and create your 3–5 test users
   and one test admin.
3. **App:** in Vercel, choose **Add New → Project** and import the same GitHub repository again under the name
   `approx-staging`. Set its Environment Variables:
   - `APPROX_DB_URL` and `APPROX_DB_AUTH_TOKEN`: the staging Turso database.
   - `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`: the staging Supabase project.
   - `APPROX_CONNECTOR_KEY`: a **new** random 40-character value. Never copy production's.
   - `APPROX_ADMIN_EMAILS` and `APPROX_BOOTSTRAP_SUPERADMIN_EMAIL`: the test admin's address.
   - `APPROX_ENV=production`, `APPROX_PUBLIC_URL=https://<staging>.vercel.app` and `MAIL_TRANSPORT=outbox`. Outbox
     means no email ever leaves staging.
   - Only if you want the chat test: `GEMINI_API_KEY`. Ideally use a separate key with a spending limit.
4. Deploy, then open `https://<staging>.vercel.app/api/health`. It should show `"database":"ok"`.
5. Sign in to `https://<staging>.vercel.app/admin` once with the test admin. This makes it superadmin on staging only.

How staging differs from production: it has a smaller, nearly empty database; its own Supabase project (same plan
limits); and no real users. Same code, same Vercel and Turso platforms. A staging project on Vercel Hobby shares
your account's monthly free usage with production, so watch Vercel → Usage.

## Before you run against production

You need the owner's approval, a time window when few users are online, Maintenance Mode OFF (otherwise everything
answers 503), test accounts that exist in production, and 30 users at most to begin with. Watch Vercel and Turso
while it runs, and stop with Ctrl + C at the first sign of errors.
