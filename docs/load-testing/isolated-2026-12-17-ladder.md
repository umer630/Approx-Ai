# Isolated load test, Dec 17, 2026: 10 to 1,500 users

Real Approx backend code (branch `fix/monitor-hardening-2026-12-17`, same backend as `feature/system-health-alerts` e14a807),
3 app processes (`SERVER_PROCS=3`), scratch libSQL file, Supabase test double, simulated AI model, `MAIL_TRANSPORT=outbox`.
The load generator (k6 v1.8.3) ran on the same 4-CPU, 15.7 GB machine. **Not production, no customer data, no real e-mail,
no real AI calls.** These numbers describe Approx's own code on one small machine, not Vercel + Turso capacity.

| Users | Result | req/s | p95 ms | p99 ms | errors | 5xx | timeouts | CPU max |
|---|---|---|---|---|---|---|---|---|
| 10 | PASS | 53.7 | 3.9 | 94 | 0 % | 0 | 0 | 47.7 % |
| 50 | PASS | 256.7 | 3.6 | 93.3 | 0 % | 0 | 0 | 18 % |
| 100 | PASS | 502.3 | 4.4 | 93.9 | 0 % | 0 | 0 | 34.4 % |
| 250 | PASS | 1,203.9 | 8.8 | 99.6 | 0 % | 0 | 0 | 66.1 % |
| 500 | PASS | 2,106.4 | 53.4 | 209 | 0 % | 0 | 0 | 82 % |
| 1,000 | PASS | 2,178.7 | 299.2 | 2,287.3 | 0 % | 0 | 0 | 80.9 % |
| spike 10→1,000 | PASS | 1,056 | 336.4 | | 0 % | 0 | 0 | |
| stress up to 500 | PASS | 1,588.3 | 98.2 | | 0 % | 0 | 0 | |
| recovery 10 | PASS | 46.6 | 3.1 | | 0 % | 0 | 0 | |
| **1,500** | **FAIL** | 1,668.9 | 630.1 | **4,457.7** | 0.09 % | 0 | **136** | **99.2 %** |

For the 1,500 stage the kit's 1,000-user cap was raised in a local copy only (not committed).

## What breaks first

- Throughput stops growing at about **2,180 requests/second** (1,000 users). Past that, the CPU is full and requests wait in line.
- At 1,500 users: p99 4.5 s (limit 2.5 s), 136 client timeouts (30 s), longest request 60 s. **No 5xx and no crash**:
  the server stayed up and answered everything it reached; the failures are slowness and timeouts.
- The 12 "burst 5xx" in the 1,500 summary are requests with no response (status 0) during CPU saturation, not server errors.
- Database probe max 0.82 ms, memory 175 MB per process: the limit is CPU, not the database or memory.

## Data integrity (both runs)

No test projects, chats or files left behind; 0 duplicate and 0 cross-user Messages rows (28,354 messages written);
0 real e-mails; 0 real AI calls.

## Beyond this

Higher stages need separate machines for the app and the load generator, so this result is a floor for one 4-CPU box.
Billion-user figures cannot be measured; any such number would be a projection.
