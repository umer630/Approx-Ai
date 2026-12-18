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

## Measured on the free machine (Dec 17)

| Data | Users | Result | req/s | p95 | p99 | errors |
|---|---|---|---|---|---|---|
| almost empty | 1,000 | PASS | 2,179 | 299 ms | 2,287 ms | 0 % |
| 10 million rows, before fix | 250 | FAIL | 216 | 2,411 ms | 6,782 ms | 0 % |
| 10 million rows, with indexes | 500 | PASS | 1,729 | 107 ms | 733 ms | 0 % |
| 10 million rows, with indexes | 1,000 | FAIL (CPU 96 %) | 1,812 | 399 ms | 3,369 ms | 0 % |
| 100 million rows (27 GB), with indexes | 500 | PASS | 1,901 | 88 ms | 541 ms | 0 % |
| 100 million rows (27 GB), with indexes | 1,000 | FAIL (p99 over 2.5 s) | 1,939 | 380 ms | 2,952 ms | 0 % |
| 160 million rows (43 GB), with indexes | 250 | PASS | 1,049 | 76 ms | 213 ms | 0 % |
| 160 million rows (43 GB), with indexes | 500 | PASS | 1,194 | 286 ms | 2,104 ms | 0 % |
| 160 million rows (43 GB), with indexes | 1,000 | FAIL (p99 over 2.5 s) | 1,125 | 747 ms | 5,681 ms | 0 % |

At 160 million rows the database (43 GB) is almost three times the machine's memory (15.7 GB), so more reads go to disk and 500-user throughput drops from about 1,900 to about 1,200 req/s. Stress (500 users) and recovery passed, 0 errors, no crash, no data mixed between users, no real e-mail or AI call.

### Estimate for 1 billion rows (not measured)

- Size: about 270 GB on disk (0.27 GB per million rows). The free machine has about 60 GB, so it cannot hold it.
- The app slows down rather than crashing: no stage at any size produced errors.
- What breaks first: CPU, at about 1,000 users per 4 CPUs (seen at every size). Next, once the database is many times larger than memory, reads from disk: expect 500-user throughput to fall further unless the server has enough memory for the indexes and recent data (roughly 32 to 64 GB).
- Admin pages that count or group whole tables (users, usage events) will slow down most; they need summary tables or indexes before 1 billion rows.

The 10-million run found a real defect: `chats`, `files` and `artifacts` had no index on `project_id`, so deleting a
project scanned every chat. Fixed with three additive indexes (commit a880843 on the work branch, not deployed).

## Cost for phases 4 and 5 (estimate; exact quote before anything is rented)

Prices: Hetzner Cloud dedicated-vCPU servers, Germany/Finland, list prices from 15 June 2026, excluding VAT, billed by
the hour (https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/). Not AWS.

| Phase | Machines | Hours | Estimate |
|---|---|---|---|
| 4: 1 billion rows (~270 GB) | 1 × CCX63 (48 vCPU, 192 GB RAM, 960 GB disk) at €1.37/h | ~8 (fill ~4 h + ladder + timings) | **≈ €11–15** |
| 4: 2 billion rows (~540 GB) | same CCX63 | ~14 | **≈ €20–25** |
| 5: traffic 5k → 20k → 50k req/s | 4–8 × CCX63 app servers + 2 × CCX63 load generators + 1 database server | ~4 | **≈ €40–60** |
| 5: 175k req/s peak | ~20 × CCX63 (app + generators + database) | ~4 | **≈ €110–130** |

Notes:
- A new Hetzner account is limited in how many servers it may run; phase 5 needs a limit increase request first.
- Phase 5 needs a networked database (libSQL server / sqld or a Turso test database), because one SQLite file
  cannot be shared by many machines. That is extra setup work, not extra rent.
- Machines are deleted at the end of each phase so the hourly bill stops.

## Not started

No machines rented, nothing run. Phases 1–3 need only the owner's start signal. Phases 4–5 need a price quote and the
owner's yes before anything is rented. No AWS.
