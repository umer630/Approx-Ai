# Old Approx AI database: preserved evidence (27 Dec 2026, UTC)

No secret values appear in this file. Everything below was read, not changed.

## The only working connection to the old database
- Vercel deployment: dpl_9uHJgck2nSovEAmYMaWpXDUsgFoq (url approx-ouvb5owpz-umer630.vercel.app)
- Commit 0ad738213c609e38641b8d7fd364505742d44320, branch ccr-b9e70091-57vl48, state READY, target production
- Built 2026-12-25 ~08:35 UTC (createdAt 1798187695570). Its build holds the old APPROX_DB_URL + APPROX_DB_AUTH_TOKEN.
- backend/config/db-primary.json in that commit = "source", so it uses APPROX_DB_URL (old database), not TURSO_DATABASE_URL.
- /api/health at 2026-12-26T19:47:36Z: HTTP 200, database "ok", foreign_keys "on".
  What that check proves (backend/src/routes/platform.js): the connection authenticated, start-up ran, and
  "SELECT 1" plus "PRAGMA foreign_keys" succeeded. It does NOT prove table contents or row counts.

## Vercel environment variable history (names and timestamps only)
- APPROX_DB_URL: created 1794644148843 (14 Nov 2026, at project import); value replaced 1798298452601
  (26 Dec 2026) with the approx-ai-production address. The old value now exists only inside dpl_9uHJ.
- APPROX_DB_AUTH_TOKEN: not present in the project now; still built into dpl_9uHJ.
- APPROX_DB_MOVE_TOKEN: created 1797607715099 (18 Dec), replaced 1798226424998 (25 Dec 19:20 UTC).
  dpl_9uHJ (built 25 Dec 08:35) holds the 18 Dec value, which is not recorded anywhere reachable.

## Current production
- dpl_9spryyrNdN6BARvGyAXXZAL9HUXK: old address, no token, so the database answers HTTP 401.
  Runtime logs show LibsqlError SERVER_ERROR 401; they never print the host name.

## Places checked without finding the old address or account
Turso org approxtechnology (GitHub + uq866108 Google sign-ins), git history on all branches, deployed code,
GitHub workflow secret names, the only Vercel project, the Vercel Turso integration store (store_DO4jaaqA0ZMOBC05,
"database-citron-branch", empty), runtime logs (Hobby: 1 hour), connected Gmail accounts.
Vercel outgoing-request monitoring would show the host but needs Pro + Observability Plus (not purchased).

## New databases (Turso org approxtechnology, Tokyo aws-ap-northeast-1)
- approx-ai (chosen production): 120 tables, 68 indexes, 2 triggers, identical to release 51c814d; no rows;
  delete protection ON.
- approx-ai-production: schema + system rows, Maintenance ON row; delete protection ON; unused.
