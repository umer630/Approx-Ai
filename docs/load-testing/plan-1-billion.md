# Roadmap: 1 billion users and 1–2 billion rows (prepared, NOT started)

Start only on the owner's explicit word, after the alert e-mail has been confirmed working. Never against production,
the production database, real accounts or real e-mail.

## What "1 billion" can mean in a test

- **1–2 billion rows of data**: can be built for real (synthetic chats, messages, projects, files metadata).
- **1 billion users of traffic**: 1 billion people cannot be simulated at the same moment by any test rig.
  What can be tested is the *traffic that 1 billion registered users would create*: 1 billion accounts in the
  database, and the request rate they would produce. Example: if 10 % are active on a day and each makes 50 requests,
  that is 5 billion requests/day, about **58,000 requests/second on average and ~175,000 at peak (3×)**.

Measured today on one 4-CPU machine (Dec 17): about **2,180 requests/second**, breaking at 1,500 virtual users on CPU.
So the peak above needs roughly **80–100 times** today's single-machine capacity, spread over many app servers.

## Phases

| Phase | What | Where | Cost |
|---|---|---|---|
| 0 | Alert e-mail confirmed (owner) | GitHub secrets + dedicated Gmail | free |
| 1 | Data generator: synthetic users, chats, messages, projects in bulk (batched inserts) | this repo, `loadtest/` | free |
| 2 | **10–50 million rows**, then rerun the 10→1,500 ladder on top of it: shows which queries slow down as data grows | my own test machine (59 GB free disk) | free |
| 3 | **100 million rows** | same machine if disk allows | free |
| 4 | **1–2 billion rows** (~150–400 GB on disk) + query timings at that size | rented machine with ~1 TB SSD, 16+ CPU | paid, quote first |
| 5 | Traffic ladder 5k → 20k → 50k → 175k req/s | many rented app machines + separate load-generator machines, same region | paid, quote first |

Each phase reports: requests/second, p95/p99, error rate, timeouts, the first thing that breaks (CPU, database
locks, memory, disk), and whether any data was lost or mixed between users.

## What it will and won't prove

- Will show: how Approx's own code and database queries behave with billions of rows and very high request rates,
  and where they break first.
- Won't show: real Vercel serverless or Turso limits (those are separate paid services with their own quotas),
  or real AI provider capacity (the simulated model is used).

## Not started

No machines rented, nothing run. Phases 1–3 need only the owner's start signal. Phases 4–5 need a price quote and the
owner's yes before anything is rented. No AWS.
