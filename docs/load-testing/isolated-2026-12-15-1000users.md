# Isolated load test — 2026-12-15T14:20:02.052Z

Real Approx backend code; scratch libSQL file database; Supabase test double; simulated model; load generator on the same machine. Not a measurement of Vercel, Turso or the AI provider.

Machine: 4 CPUs, 15.7 GB, Node v22.23.5. Synthetic people: 1010.

| Run | Users | Result | req/s | median ms | p95 ms | p99 ms | errors | 5xx | timeouts | chat TTFB p95 ms | server CPU max | RSS MB max | DB probe max ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| step | 500 | PASS | 1092.6 | 129.8 | 292.4 | 2466.1 | 0.00 % | 0 | 0 | 528 | 176 % | 262.9 | 0.51 |
| step | 1000 | FAIL | 1127.8 | 182.8 | 458.4 | 3730.7 | 0.28 % | 0 | 308 | 855 | 109.3 % | 254.5 | 1.43 |
| spike | 500 | PASS | 527.9 | 125.1 | 292.9 | 2324.6 | 0.00 % | 0 | 0 | 521 | 103 % | 251.6 | 0.36 |
| stress | 500 | PASS | 1077.6 | 87.2 | 282 | 1455 | 0.00 % | 0 | 0 | 595 | 105.3 % | 254.2 | 0.5 |
| recovery | 10 | PASS | 50.4 | 0.8 | 3.2 | 92.7 | 0.00 % | 0 | 0 | 16 | 11.2 % | 254.4 | 0.92 |

Highest stage passed: **500 virtual users** (in this environment only).

Recovery: not run

Integrity: {"synthetic_signups_created":2637,"loadtest_projects_left":0,"loadtest_chats_left":0,"files_left_vs_baseline":0,"dm_messages_written":15415,"dm_duplicates":0,"dm_cross_access_rows":0,"real_email_sent":0,"real_ai_calls":0}
