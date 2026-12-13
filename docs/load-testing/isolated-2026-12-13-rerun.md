# Isolated load test — 2026-12-13T18:05:43.422Z

Real Approx backend code; scratch libSQL file database; Supabase test double; simulated model; load generator on the same machine. Not a measurement of Vercel, Turso or the AI provider.

Machine: 4 CPUs, 15.7 GB, Node v22.23.5. Synthetic people: 510.

| Run | Users | Result | req/s | median ms | p95 ms | p99 ms | errors | 5xx | timeouts | chat TTFB p95 ms | server CPU max | RSS MB max | DB probe max ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| step | 10 | PASS | 53.6 | 1 | 3.2 | 92.5 | 0.00 % | 0 | 0 | 18 | 164 % | 179.3 | 0.44 |
| step | 25 | PASS | 130.2 | 0.8 | 2.6 | 92 | 0.00 % | 0 | 0 | 16 | 21.8 % | 180 | 0.34 |
| step | 50 | PASS | 253.1 | 0.9 | 3 | 92.5 | 0.00 % | 0 | 0 | 16 | 42.3 % | 180.1 | 0.47 |
| step | 100 | PASS | 501.6 | 1.1 | 5.5 | 95 | 0.00 % | 0 | 0 | 21 | 80.6 % | 181.5 | 0.34 |
| step | 250 | PASS | 1146.5 | 4.8 | 33.9 | 125 | 0.00 % | 0 | 0 | 71 | 100.8 % | 190.6 | 0.27 |
| step | 500 | PASS | 1343.4 | 85.9 | 203.2 | 1552.3 | 0.00 % | 0 | 0 | 399 | 103.3 % | 202.5 | 0.36 |
| spike | 500 | PASS | 639 | 76.2 | 214 | 1383.3 | 0.00 % | 0 | 0 | 426 | 103.2 % | 204 | 1.09 |
| stress | 500 | PASS | 1261.3 | 53.6 | 152.5 | 956.6 | 0.00 % | 0 | 0 | 368 | 102.9 % | 204.8 | 0.3 |
| recovery | 10 | PASS | 47.7 | 0.9 | 3.1 | 93.2 | 0.00 % | 0 | 0 | 17 | 141.9 % | 205.1 | 0.34 |

Highest stage passed: **500 virtual users** (in this environment only).

Recovery: {"baseline_p95_ms":3.2,"after_load_p95_ms":3.1,"recovered":true}

Integrity: {"synthetic_signups_created":2926,"loadtest_projects_left":0,"loadtest_chats_left":0,"files_left_vs_baseline":0,"dm_messages_written":14270,"dm_duplicates":0,"dm_cross_access_rows":0,"real_email_sent":0,"real_ai_calls":0}
