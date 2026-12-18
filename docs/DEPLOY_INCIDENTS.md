# Deployment incidents and fixes

Running log of production deployment failures on Vercel (project approx-ai) and how each was handled.
Newest first. No secrets in this file.

## 2026-12-18: every build fails with "Resource provisioning failed"

**Symptom.** From 16:36 UTC every deployment (production and preview) ended in ERROR within one
second, errorCode BUILD_FAILED, errorMessage "Resource provisioning failed", with no build log.
- dpl_4LDw7LNXAkRmNjjMkCT2zKNnPWPj (production, commit 001cbdf, git push)
- dpl_6q1M7Cud7eCSNySpCmgzngJb4GCK (production redeploy of 001cbdf)
- dpl_6DZoJAurwLPL2QVhfcZ8hEwDByd8 (preview redeploy of e15b8cf)
The last successful builds were the two previews at 16:30 UTC.
Live production stayed on dpl_FARi9M59MLaP1qCrWGnYsaCYuBSa (commit a918269), health "ok".

**Cause.** The Turso Cloud marketplace integration (store `database-citron-branch`, Starter plan,
limit 100 databases) is connected to the project with a *required* deployment action `branch`
for both production and preview. Before each build Vercel asks Turso to create a new database
branch for that deployment. Every push to any branch made one, so the free plan's database count
reached its limit: the integration's own usage showed 97 of 100 databases at 16:19 UTC, and the
deployments after that used up the rest. When Turso cannot create the branch, Vercel stops the
deployment before the build starts, which is why there is no build log.

**Second risk found.** Because production also gets a fresh branch per deployment, the
TURSO_DATABASE_URL a production deployment runs with is a copy made at deploy time. Data written
there would not carry over to the next deployment. The Turso database must not become the
production primary while branching is on for production.

**Fix.**
1. In Vercel: Storage, database-citron-branch, the approx-ai project connection: turn off the
   per-deployment branching (deployment action) for production. Turn it off for preview too, or
   keep it only after old branches are cleaned up (each preview push uses one database).
2. Free the quota: delete the old per-deployment branch databases (empty test copies), never the
   main database. Needs the owner's yes.
3. Redeploy. Then run the database move (status, create_tables, copy, finish, catch-up copy,
   verify) and switch only after every table and row verifies.

**Not the cause.** The APPROX_DB_URL / APPROX_DB_AUTH_TOKEN target change (preview removed) at
16:30 UTC happened in the same window but only changes which environments get those values.

## Earlier on 2026-12-18
- Production pushes 917250a and a918269 deployed fine (database switch file, GET form of the move tool).
- backend/node_modules was committed by mistake as a symlink in a918269; removed in b138086.

## 2026-12-18 ~21:22 UTC: API crash after deploying 5833d50 (rolled back)

- Turso branching: Umer switched off "Create database branch for deployment" for Preview and Production (~16:56 UTC). Store deployment actions are now empty; redeploy dpl_2w53ZFesxJjmmFjzDtaX8CzCDQ8G (001cbdf) came out Ready.
- Deploy of 5833d50 (dpl_DAp5g6gaXXsWPbF1iMhX2CTT1aWp) built Ready, but every API call failed with FUNCTION_INVOCATION_FAILED.
- Cause (runtime log): `Cannot find module './errorregistry.json'` from backend/src/alerttemplates.js. The file is loaded with createRequire, which Vercel's file tracing does not follow, and vercel.json only shipped backend/config/**.
- Action: rolled back to dpl_2w53Z… within about 2 minutes; /api/health returned 200 "database ok" right after.
- Fix: includeFiles now `{backend/config/**,backend/src/**/*.json}`, plus backend/test/vercel-bundle.test.js so a runtime JSON file can't be left out again.
