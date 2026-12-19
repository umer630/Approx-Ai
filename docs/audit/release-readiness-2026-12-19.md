# Approx AI: audit and release readiness, 19 Dec 2026

Branch `ui/reference-format-2026-12-19`. Nothing on this branch is merged or deployed. I made no changes to the
production database or settings, and sent no emails.

Status words:
- **PASS**: verified on the server side by automated tests (local test server).
- **PARTIAL**: works, but something is unverified or missing.
- **FAIL**: does not meet the requirement.
- **NOT IMPLEMENTED**: does not exist.
- **BLOCKED**: needs access or a decision from the owner.

## 1. Remaining reference-image features (this branch)

| Feature | Status | Evidence |
|---|---|---|
| Apps with memory (Chat, Projects, Code, Agents, Voice rooms, Meet agent) | PASS | A switched-off app gets no saved memory in its prompts and saves no new memories (`engine.js`). Covered by `memory-apps-usage.test.js` and e2e. |
| Settings top: profile card, Account, Usage ring, Appearance | PASS | `features-1219-e2e` passes on phone and desktop. Per the owner's earlier rule, there is no Billing row while no payment provider exists. |
| Usage banner + usage ring | PASS | Built from `/api/usage` only. The banner shows at 75% of a real limit, named as it is: hourly plan limit, cycle limit, or the person's own weekly limit. There is no plan-wide weekly limit, so none is shown. Covered by `usagehead.test.mjs` and e2e (80% banner, close button). |
| Suggested threads in projects | PASS | `/api/projects/:id/suggestions`, built from the project's goal, scanned files, linked repo and threads idle 3+ days. Owner only, no model call. Covered by `project-suggestions.test.js` and e2e. |
| Widgets gallery (web) | PASS | `/api/widgets` offers 5 templates plus "Describe your own", with live data and a 12-widget limit. Widgets are removed with the account. Covered by `widgets.test.js` and e2e. |
| Android home-screen widget | PARTIAL | `ApproxWidget` shows the same feed. The debug APK builds and the Robolectric render test passes. **Not yet tried on a real phone or launcher.** |

## 2. Requested systems

| System | Status | Evidence / gap |
|---|---|---|
| Security Centre | NOT IMPLEMENTED | No such screen or API on any branch. What exists: Settings → Security (password, two-step, sessions; tests `csrf`, `mfa`, `sessions` pass) and the admin audit/security-event list. |
| Security staging | FAIL / BLOCKED | `approx-staging.vercel.app/api/health` returns 503: the database replies 401 (token invalid) and auth is not configured. The staging Vercel project needs a new staging DB token and Supabase keys. |
| Authentication, authorization, data isolation | PASS (local) | Auth tests pass (`authlifecycle`, `google`, `githubsignin`, `apkauth`, `authcode`). More than 20 test files check that one person cannot see another's data, plus the Supabase RLS tests. Live production health: auth configured. |
| Alerts and notifications | PARTIAL | The incident monitor runs every 5 min against production; the last run was clean (DB 216 ms, 0 errors). Emergency email secrets are set. No test alert was sent this session, so delivery is unverified. SMS is off, as required. |
| Scheduling (tasks, reminders) | PASS (local) | `tasks.test.js` and `taskcontext.test.js` pass. |
| Connectors, OAuth, token security | PARTIAL | Token encryption is on in production (`connector_encryption: true`) and the connector backend tests pass. One browser check ("Available filter") fails, the same as on production code. Real OAuth connections were not exercised. |
| Credits, usage, limits, model deductions | PARTIAL | Hourly, cycle, per-model and personal limits are enforced (`usage.test.js`). **There is no credits system**: `/api/usage/details` says so. **Every request counts as 1, whatever the model.** Model-weighted deductions do not exist. |
| Projects, Threads, Tasks, Schedules, Reminders | PASS (local) | Backend tests plus the recents/project e2e. |
| Database migration | PASS (needs owner review) | Two additive changes, both idempotent and with no data rewritten: (1) `projects.context_repos` TEXT NULL; (2) new table `widgets` plus index `widgets_user`. Account deletion also removes widgets. |
| Database backup | BLOCKED | The production DB (`APPROX_DB_URL`, primary = "source") is not in the Turso organization this session can reach. That organization holds only `approx-bot-v1` and `approx-staging`. I made no backup and verified none. |
| Admin controls | PASS (local) | `adminpanel.test.js`; admin-scroll e2e 32/32. |
| Mobile and desktop consistency | PASS | `reference-ui-e2e` 68/68 and `features-1219-e2e` 50/50 on Pixel 7 and 1280×860. The bottom tab bar and drawer are present on every phone screen checked. |
| Popups and close buttons | PASS (tested ones) | Approx Bot popup, usage banner, confirm sheets, voice screen, model list, project intro. |
| Maintenance Mode | **FAIL vs requirement** | Live production `/api/maintenance` returns `{"on": false}` on 19 Dec, 17:15 UTC. The production commit is unchanged (64c2ec4), so the switch was flipped in the database, cause unknown (runtime logs keep only 1 hour). I did not change it. |
| 1,000-user load test | BLOCKED | The earlier sandbox test passed 500 users and failed at 1,000 (p99 2.65 s on 4 cores). It needs separate machines, and production must never be load-tested. |
| Rollback plan | Ready | Current production is `dpl_5Z2pi8C1kqA453XYy9zVCpjttazj` (64c2ec4). The previous rollback candidate is `dpl_BTkYpE6eiUtvg1QzMHyCYLVifX8a` (557f91f). |

## 3. Tests run on this branch

| Suite | Result |
|---|---|
| Backend `npm test` | 493 tests: 490 pass, 0 fail, 3 skipped |
| Web unit tests | codegroup 4, greeting 4, links 1, usagehead 5: all pass |
| Browser: new and reference e2e | features-1219 50/50; reference-ui 68/68 |
| Browser: other suites | greeting 11; maintenance 21; admin-scroll 32; auth 30; ui-refresh 4; project-intro 4; health 14; incidents 24; features 10; composer 6; newsession 7; code-landing 3; github-signin 18; regression-vercel 45 pass, 1 fail |
| Android | debug APK built (Android 13 SDK); Robolectric AppScreensTest 5 pass, 3 skipped (need a server); ApproxWidgetTest 2/2 |

The one regression-vercel failure ("run completed") also fails on the production code.

## 4. Before production release (owner's list)

| Item | State |
|---|---|
| Verified backup | BLOCKED: access to the production Turso database, or a backup made by the owner |
| Migration review | Ready for review (section 2) |
| 1,000-user load test | BLOCKED: separate machines |
| Security review | Not done; there is no Security Centre |
| Alerts verification | Monitor running; delivery test needs owner approval to send one alert email |
| Connectors | Partial |
| Credits | No credits system; limits verified |
| Maintenance / rollback | Maintenance is OFF in production; owner decision needed. Rollback target listed. |
