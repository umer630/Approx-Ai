# Pre-deploy checklist: fix/monitor-hardening-2026-12-17 (Dec 18, 2026)

Status: NOT DEPLOYED. Waiting on the owner's explicit approval and a verified database backup.

## 1. What would be deployed

- Candidate: branch `fix/monitor-hardening-2026-12-17`, head `721bd7d`.
- Base: production `ccr-b9e70091-57vl48` at `1ac9b23`. The branch starts exactly at `1ac9b23`, so production can be fast-forwarded with no merge and no rollback (never to `15f0c0b`).
- 15 commits, 22 code files changed (+1,539 / −150).

Changes that reach the live app (Vercel):

| Area | Files | What it does |
|---|---|---|
| Incident engine | backend/src/incidents.js, routes/incidents.js, errorregistry.json, alerttemplates.js | 27-code error registry, per-code e-mail templates, send retries, duplicate prevention, follow-ups and recovery mail |
| SMS | backend/src/sms.js | One-way SMS module. Stays OFF: no provider, no credits |
| Admin | web/admin/incidents.js, admin.js | Emergency Alerts & Monitoring page: per-code switches, test alert, delivery status |
| Database | backend/src/db.js | Additive migrations only (section 3) and busy_timeout 5000 |
| Server | backend/src/server.js | Wires the routes above |

Changes that do NOT reach the live app: `.github/workflows/incident-monitor.yml` and `scripts/monitor/*` (GitHub Actions monitor), `loadtest/isolated/*`, tests and docs.

## 2. Relation to the master-upgrade branch

- `feature/master-upgrade-2026-12-18` was built on top of this branch (it contains `107782c`). The only commit here that it lacks is `721bd7d` (load-test document), which it does not touch. No conflicts.
- Merge order: deploy this branch first, verify it, then review and deploy the master upgrade separately later. Do not ship both in one step: a smaller release is easier to verify and roll back.
- The master upgrade adds one new table (`characters`) and one index, also additive; it needs its own checklist.

## 3. Database migrations (all additive)

- `ALTER TABLE incidents ADD COLUMN code TEXT` (only if missing)
- `ALTER TABLE incident_alerts ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1` (only if missing)
- `ALTER TABLE incident_followups ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1` (only if missing)
- `CREATE TABLE IF NOT EXISTS incident_sms (...)`
- `CREATE INDEX IF NOT EXISTS idx_chats_project / idx_files_project / idx_artifacts_project`

No DROP, no DELETE of customer data, no column renames. Existing rows are untouched. The only DELETE statements in the app code are the old monitoring-data cleanup (checks older than 30 days), unchanged by this branch.

## 4. Evidence

| Check | Result |
|---|---|
| Backend tests (a880843) | 439 tests: 436 pass, 3 skipped, 0 fail |
| External monitor tests | 14 / 14 pass |
| CI on the branch | green through 107782c (721bd7d is documents only) |
| Real test alert (Dec 17) | Gmail accepted it (250 OK), reply-inbox login OK |
| Crash drill (Dec 18, fake down site) | first alert and "Alert 2 of 5" repeat both reached the alert inbox, Inbox not Spam |
| Load, 100M rows | 500 users pass at 1,901 req/s, 0 errors |
| Load, 160M rows (43 GB) | 500 users pass at 1,194 req/s (p99 2.1 s); 1,000 slow (p99 5.7 s); 0 errors, no crash; stress and recovery pass |
| Data safety in tests | 0 duplicates, 0 cross-user access, 0 real e-mails, 0 AI calls |
| Production now (07:12 UTC Dec 18) | /api/health 200, database ok, version 1.7.0 on 1ac9b23 |

## 5. Must be done before deploy (blockers)

1. **Verified database backup.** Turso is not connected to this work, so no backup has been taken or restore-tested. Needed: a Turso dump or branch/point-in-time copy, restored once in an isolated database and row counts compared.
2. **Owner's explicit approval** to fast-forward production to `721bd7d`.

## 6. Owner decisions (recommended, not blocking)

- **Maintenance Mode:** production is live and healthy, and every migration is additive. Recommended: deploy without Maintenance Mode and verify right after. Turning it on would stop customers for the whole check.
- **Alert secrets swap:** the reply check logs into the SMTP account, now the personal Gmail. Recommended: SMTP user/pass = the alert Gmail, `EMERGENCY_ALERT_TO` = personal address.
- **Preview database:** previews share the production database. Recommended: give previews their own database (docs/monitoring/pending-decisions-2026-12-17.md).
- **5-minute monitor:** GitHub's schedule can run late; an external 5-minute trigger needs a fine-grained token (docs/monitoring/external-trigger.md).
- **security.txt contact address** and **alert thresholds** (pending-decisions document).

## 7. Deploy steps (only after section 5 is done)

1. Take and verify the backup (section 5.1).
2. Fast-forward `ccr-b9e70091-57vl48` from `1ac9b23` to `721bd7d` (no force push).
3. Wait for the Vercel deployment to be READY.
4. Check /api/health several times over 10 minutes.
5. Smoke test with a test account: sign-in, open a chat, send a message, AI reply, projects, files, admin Emergency Alerts page.
6. Watch runtime errors for 30 minutes.
7. Report the deployment id, commit and results.

## 8. Rollback

- Promote the previous production deployment (`1ac9b23`) in Vercel. It is instant and needs no rebuild.
- The new columns, table and indexes are additive, so the old code keeps working with them; nothing has to be removed from the database.

## 9. Remaining risks

- No verified backup yet (blocker).
- Previews can write to the production database.
- Capacity: on 4 CPUs the app slows past about 500 concurrent users; Vercel serverless scales differently, so production limits may differ.
- SMS alerts are off; e-mail is the only alert channel.
