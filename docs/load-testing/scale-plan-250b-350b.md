# Staged plan toward 250 billion and 350 billion synthetic events

**Status:** plan and arithmetic only.

- Nothing in this document has been run beyond the stages marked **measured**.
- No capacity is claimed.
- "Event" means one synthetic application operation: an HTTP request plus any database read or write it causes. It is a cumulative count, **not** simultaneous users.

## What is measured today

The test is the isolated kit (`loadtest/isolated/`). It ran on one 4-vCPU / 16 GB sandbox machine, with the app, the fake auth service and k6 all on that one machine. It used a local libSQL file.

| Stage | Concurrency | Throughput | p95 | p99 | Errors | Result |
|---|---|---|---|---|---|---|
| Dec 13 | 250 | 1,146 req/s | 34 ms | 125 ms | 0 % | pass |
| Dec 15 | 500 | 1,093 req/s | 292 ms | 2,466 ms | 0 % | pass |
| Dec 15 | 1,000 | 1,128 req/s | 458 ms | 3,730 ms | 0.28 % (308 timeouts) | **fail** |
| Dec 15, S1 (3 app processes) | 500 | 1,956 req/s | 86 ms | 416 ms | 0 % | pass |
| Dec 15, S1 (3 app processes) | 1,000 | 1,957 req/s | 356 ms | 2,651 ms | 0 % (0 timeouts) | **fail** (p99 limit) |

**Bottleneck found:** one Node.js process is CPU-bound at about 1,100 req/s.
- Database round-trips stayed at 1.4 ms or less, and memory stayed at 254 MB or less.
- The fix under test is horizontal processes (`SERVER_PROCS`, commit c944812). It is not "a bigger server".
- Nothing has been run against Vercel or Turso at scale.

## The arithmetic

The time to reach a cumulative target is the target divided by the sustained throughput.

| Sustained throughput | Time for 250 B events | Time for 350 B events |
|---|---|---|
| 1,100 /s (today, one process) | about 7.2 years | about 10.1 years |
| 10,000 /s | about 290 days | about 405 days |
| 100,000 /s | about 29 days | about 40.5 days |
| 1,000,000 /s | about 2.9 days | about 4.1 days |

Storage is the other limit. If every event wrote one row of about 200 bytes, 250 B events would need about 50 TB and 350 B about 70 TB, before indexes.

Two conclusions follow:
1. Reaching these totals in a reasonable time needs about 100k–1M events/s, from many machines.
2. Synthetic data must be **rolled up or deleted as it goes**, not stored whole.

The plan keeps a bounded working set, for example 1–10 B rows. It counts cumulative events with per-stage counters.

## Stages (each needs a cost estimate and owner approval before it starts)

| Stage | Goal | Where | Generators | Data kept | Est. duration | Est. cost |
|---|---|---|---|---|---|---|
| S0 (done) | Find the single-process limit | This sandbox | 1 (k6) | under 1 M rows | hours | $0 |
| S1 | Multi-process app; prove near-linear scaling with `SERVER_PROCS` | This sandbox | 1 | under 10 M rows | hours | $0 |
| S2 | 10k events/s sustained 1 h (36 M events); find the next bottleneck (likely the database write path) | Rented VMs, self-hosted copy of the app plus a self-hosted libSQL server, synthetic data only | 2–4 | under 100 M rows | 1 day | VMs, roughly tens of dollars; quote first |
| S3 | 100k events/s sustained 1 h (360 M events) | Same, scaled out; app behind a load balancer; libSQL / Postgres comparison | 10–20 | under 1 B rows | days | hundreds of dollars; quote first |
| S4 | First 1 B cumulative events, with roll-ups | Same | 10–20 | bounded | about 3 h at 100k/s | as S3 |
| S5 | 250 B cumulative | Same, about 29 days at 100k/s or 3 days at 1M/s | 20–200 | bounded with roll-ups | weeks | thousands of dollars or more; needs explicit budget approval |
| S6 | 350 B cumulative, after the S5 fixes | Same | same | bounded | weeks | as S5 |

## Rules for every stage

- Synthetic accounts and data only. Never Production and never real customer data. No real e-mail or SMS is sent; the kit refuses real mail and real AI credentials.
- The test runs against a self-hosted copy, not Vercel.
  - Vercel and Turso bill per invocation and per row read or written, so 250 B events on them would cost a great deal.
  - It would also be uncontrolled load on shared platforms.
  - A Vercel or Turso run would be a separate, small, approved stage.
- Each stage needs written acceptance limits before it runs: p95 under 500 ms, p99 under 2 s, errors under 0.1 %, and no data loss or cross-user access.
- When a stage fails:
  1. Capture the evidence.
  2. Assign a registry code (`backend/src/errorregistry.json`), or create a new one.
  3. Find the root cause.
  4. Make a separate fix commit with a regression test.
  5. Repeat the stage.
  6. Run the full regression suite.
  7. Record the result in `docs/load-testing/`.
- No spending without approval.

## Error log (load stages)

| Stage | Code | Symptom | Root cause | Fix | Regression | Status |
|---|---|---|---|---|---|---|
| Dec 15, 1,000 users | APPROX-ERR-008 NETWORK_TIMEOUT (308 client timeouts), APPROX-ERR-005 (CPU) | p99 3.7 s, 0.28 % timeouts | Single Node process CPU-bound (about 1,100 req/s); app, auth stub and k6 share 4 cores | Multi-process mode (c944812) plus local `busy_timeout` | S1 rerun: throughput +78 %, timeouts 0, errors 0 at 1,000 users; 500 users p99 2,466 → 416 ms | partly fixed |
| Dec 15, S1 1,000 users | APPROX-ERR-005 SERVER_RESOURCE_EXHAUSTION (machine) | p99 2.65 s, machine CPU 94 % | The whole 4-core sandbox is saturated (3 app processes + k6 + auth stub). DB probe stays under 1 ms, so this is a test-machine limit, not an application or database defect. | Needs separate machines for generator and app (stage S2). No code change. | n/a | open: needs S2 |
| Dec 15, S1 | (kit bug) | Report written, then cleanup crashed in multi-process mode (`app is not defined`) | Cleanup referenced the single-process server | Fixed in the load-test kit (stopApp) | Rerun cleanly | fixed |
