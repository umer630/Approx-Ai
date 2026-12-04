# Worker infrastructure — decision document (Phase 6)

Status: **proposal only. Nothing has been bought, created or connected.** No account, no billing, no paid fallback.
Every price below is a *last-known list price*, not a quote: check the provider's pricing page on the day you decide.

## Why a worker is needed at all

Approx runs on Vercel serverless functions. In this repository (`vercel.json`) each request may run for at most
**60 seconds**, request bodies are limited to **4.5 MB**, there is no persistent disk, no long-lived process and no
browser binary. The scheduled job runs **once a day** (`0 6 * * *`). That is fine for chat, Approx Doc, connectors and
the formula engine, but it rules out five things the platform plan asks for:

| Capability | Why Vercel cannot do it | What the worker does |
|---|---|---|
| Cloud browser (render JS, click, fill forms) | No Chromium, 60 s limit | Runs Playwright Chromium; streams steps and screenshots back as activity events |
| Long tasks (minutes to hours) | 60 s per request | Takes jobs from a queue, keeps heartbeats, resumes after a restart |
| Terminal (run code, tests, git) | No shell or disk you may trust between requests | Runs each job in an isolated, throw-away sandbox with a command allow-list |
| Persistent sessions | Stateless functions | Keeps job state in the database plus a per-session workspace (volume or snapshot) |
| Subagents | One request = one process | Splits a job into child jobs with bounded concurrency; results join in the parent |

What already exists and stays: the `activity_events` timeline, approvals (`agent_actions`, `tool_approvals`), per-tool
permissions, and **paired devices** (`devices`, `device_jobs`) — a person's own computer can already run commands
for them at no cost to you. A cloud worker is only needed for people who have no paired device, and for the browser.

## Proposed design (provider-independent)

* **Pull, not push.** The worker polls a `jobs` table in the existing Turso database (`status`, `step`, `heartbeat_at`,
  `attempt`, `parent_id`, `owner`). It needs no public address and no new inbound port. Vercel only inserts jobs and
  reads results, so the 60 s limit no longer matters.
* **Secrets stay where they are.** The worker gets a database token and one shared worker key; OAuth tokens remain
  encrypted in the database and are decrypted only for the single tool call that needs them. Nothing reaches the
  browser.
* **Isolation.** Each terminal or browser job runs as a separate process in a separate container or micro-VM, with
  no access to the worker's own credentials, a CPU/memory/time cap, and an outbound network allow-list. Anything that
  submits data on a website or pushes code still goes through the existing approval flow.
* **Honest status.** A job is "done" only when the worker reports it; heartbeats older than 2 minutes mark it
  "stalled" in the UI. No simulated progress.
* **Kill switch.** If no worker is configured, the UI says "Background tasks are not available yet" — it never
  pretends to queue work nobody will run.

## Sizing

* Playwright Chromium needs about **1–2 GB RAM per concurrent browser**; a terminal sandbox about **0.5–1 GB**.
* A first version with **2 concurrent jobs** fits in **1 shared vCPU and 2 GB RAM**.
* Disk: 5–10 GB for the browser, toolchains and temporary workspaces (workspaces are deleted when a job ends unless
  the session is kept).

## Hosting options and last-known prices (verify before deciding)

| Option | What it is | Fit | Approx. cost for the sizing above |
|---|---|---|---|
| **Paired device** (exists) | The person's own computer runs `device_jobs` | Terminal only, per person | **$0** |
| **Fly.io Machines** | Firecracker micro-VMs, start/stop per job, volumes | Best isolation per job; scale to zero | ~**$5–12/month** for a 1–2 GB machine running all month; less if machines stop between jobs |
| **Render background worker** (`render.yaml` already exists in the repo) | Always-on container | Simplest to run; one container hosts all jobs, so sandboxing must be done inside it | ~**$7/month** (512 MB, too small for a browser) to ~**$25/month** (2 GB) |
| **Google Cloud Run jobs** | Containers per task, pay per second, free monthly allowance | Good for bursts; cold starts; max task length is limited | Often **$0–10/month** at low volume; grows with use |
| **Small VPS** (e.g. Hetzner, DigitalOcean) | One Linux server you manage | Cheapest fixed price; you patch and secure it | ~**$5–12/month** for 2–4 GB |
| **Hosted browser service** (e.g. Browserbase, Browserless) | Managed Chromium sessions over an API | Removes browser upkeep; still needs a worker for long tasks | Free tiers exist; paid plans start around **$20–50/month** |

**Recommendation:** start with **one Fly.io machine (or a VPS) running Playwright ourselves**, 2 concurrent jobs,
plus the existing paired-device route for terminals. Expected cost: **under about $15/month**, no hosted browser
account. Move to per-job micro-VMs or a hosted browser only if usage justifies it.

## What changed since this was written (2026-12-04)

**Tasks in Chat** now runs coding, browser-research, document and multi-step tasks **without a worker**: each request
runs one real step (≤ 52 s) and the app requests the next one, with real timings recorded per step. This covers
research, writing, GitHub reading and branch creation. A worker is still required for what that cannot do: driving a
real browser (clicks, forms, JS-heavy pages), running code or tests, and jobs that must continue while no app is open.

## Security comparison

| Option | Isolation between jobs | Credentials exposure | Network control | Patching / ops burden | Notes |
|---|---|---|---|---|---|
| Paired device | The person's own machine; only their jobs | Device token only; OAuth tokens never leave the server | Person's own network | The person | Risk is limited to the person who paired it; already behind approvals |
| Fly.io Machines | **Strong**: one Firecracker micro-VM per job possible | Fly secrets; per-machine env | Egress allow-list must be built (proxy or firewall rules) | Low (managed hosts, you maintain the image) | Best isolation for untrusted code |
| Render worker | Weak by default: one container for all jobs → must sandbox inside (separate users, seccomp, no shared FS) | Render env vars | No built-in egress filter | Low | Simplest, but untrusted code shares a kernel and container |
| Cloud Run jobs | Good: one container per task (gVisor sandbox) | Secret Manager | VPC egress controls available | Low | Per-task time limits; cold starts |
| VPS | Only what you build (Docker/Firecracker yourself) | Files on the server | Full control (iptables) | **High**: OS patches, SSH hardening, monitoring | Cheapest; most responsibility |
| Hosted browser | Provider isolates browsers | Session pages may contain user data at a third party | Provider's | None for the browser | Adds a data processor; check their DPA |

Common rules for whichever is chosen: the worker never receives OAuth tokens in bulk (decrypts one per tool call),
runs untrusted commands as an unprivileged user with CPU/memory/time limits, has an outbound allow-list, and every
write action (form submit, git push) still waits for the person's approval in Approx.

## Deployment plan (when you approve a provider — nothing is bought or created by me)

1. **Migration**: additive `jobs` table (id, user_id, kind, status, step, heartbeat_at, attempt, parent_id, input, result, created_at).
2. **Worker skeleton** in `worker/` (Node 22): poll → claim with a lease (`UPDATE … WHERE status='queued'`) → heartbeat
   every 15 s → write results and `activity_events`. Tests: lease expiry → retry; cancel; crash/restart resumes.
3. **Image**: Debian slim + Node 22 + Playwright Chromium; non-root user; read-only root FS; `/work` tmpfs per job.
4. **Secrets** (set by you in the provider's secret store): `APPROX_DB_URL`, `APPROX_DB_TOKEN`, `APPROX_WORKER_KEY`,
   `APPROX_CONNECTOR_KEY` (only if the worker must call connector tools).
5. **Browser jobs**: Playwright against a local test site in CI first; screenshots as activity; form submits need approval.
6. **Terminal jobs**: command allow-list + denied-command test; per-job timeout; no network unless the job's allow-list grants it.
7. **App side**: "Background tasks are not available yet" until a worker heartbeat is seen; then Tasks in Chat offers
   "Use cloud browser" / "Run tests" steps.
8. **Rollout**: one machine, 2 concurrent jobs, your account only; then everyone. Rollback = stop the machine (the app
   falls back to step-per-request tasks).

## What I need from you to start (nothing is done until you say so)

1. Choose a provider (or "VPS" / "Fly.io" / "Render" / "Cloud Run") and create the account yourself; billing is your
   decision. I will not create accounts, enter payment details or add a paid fallback.
2. Put the worker's secrets (database token, worker key) into that provider's secret store — never into chat.
3. Approve the additive `jobs` migration (new table only; no existing data is changed).

Then the build order is: job queue + worker skeleton with tests (a job that outlives a request, cancel, retry after a
restart) → cloud browser against a local test site → terminal sandbox with a denied-command test → subagents.
