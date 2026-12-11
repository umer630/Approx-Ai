# Approx AI — D-update deployment system

Every roadmap update has a number: **D1 = Deployment 1, D2 = Deployment 2, …** (183 updates, one every two days; see
[../roadmap/12-month-master-roadmap.md](../roadmap/12-month-master-roadmap.md)). Nothing deploys automatically: an update
goes live only when the owner sends its command, for example **"D1"**.

## Where things live
| What | Where |
|---|---|
| Plan, status and acceptance criteria of every update (single source of truth) | `docs/roadmap/updates.json` |
| One readable page per update, and the master roadmap (generated) | `docs/roadmap/D<n>.md`, `docs/roadmap/12-month-master-roadmap.md` |
| The code of an update | branch `release/D<n>`; every commit subject contains `[D<n>]` |
| Deploy / roll back | `.github/workflows/deploy-update.yml`, `.github/workflows/rollback-update.yml` → `scripts/release/*.sh` |
| What production serves right now | https://approx-ai.vercel.app/release.json |
| Every deploy and rollback | [history.md](history.md), plus git tags `D<n>` (deploy merge) and `pre-D<n>` (state before it) |

## Life of an update
`planned` → `in-progress` → `ready` → `deployed` (or `rolled-back`).

1. **Build** (when the owner asks for D<n>, or ahead of time): Claude implements it on `release/D<n>`, rebased on the
   production branch, with its own automated test, and lists that test under `tests` in `updates.json`.
2. **Ready**: when the update's acceptance criteria and all tests pass, its status becomes `ready`
   (`node scripts/release/roadmap.mjs --status D<n> ready`), committed with `[D<n>]` on its branch.
3. **Deploy**, only on the owner's command: GitHub → **Actions** → **Deploy update** → **Run workflow** →
   `update: D<n>`. Run it first with **dry run** ticked (checks and tests, pushes nothing), then unticked to deploy.
   Claude starts the same workflow when the owner writes "D<n>".
4. The workflow:
   - refuses if the status isn't `ready`, the branch is missing, the update is already deployed, or the branch has
     commits that aren't `[D<n>]`, so two updates can never go out together by accident;
   - merges `release/D<n>` into the production branch (`--no-ff`), then runs the **full backend test suite**, the
     roadmap check and the update's own tests;
   - records the deployment (status, [history.md](history.md), `web/release.json`) in a second commit;
   - pushes without force, with tags `pre-D<n>` and `D<n>`; Vercel deploys production from that push;
   - waits until **https://approx-ai.vercel.app/release.json** reports `D<n>`, then checks `/api/health`.

   If any step fails, it stops and says why. If it stops before the push, production is untouched.
   Commit messages carry `[skip release]`, so no APK/EXE release is triggered (the APK release is on hold).

## Rollback
GitHub → **Actions** → **Roll back update** → `update: D<n>` (dry run first). It reverts that update's deploy merge
(history is kept, no force push), runs the tests, records `rolled-back`, pushes, and verifies that production serves
`rollback-D<n>`. Only that one update's code is removed. If later updates changed the same code, the workflow stops
with "needs a manual fix" instead of guessing.

Vercel also keeps every earlier production deployment. In an emergency: Vercel → project **approx-ai** →
**Deployments** → an earlier production deployment → **⋯ → Promote to Production** restores it in seconds, without git.

## Tested
`backend/test/release-system.test.js` runs both scripts against a throwaway git repository on every test run:
- a `planned` update is refused;
- a branch with a foreign commit is refused;
- a dry run pushes nothing;
- a real deploy pushes the merge, the record commit and both tags;
- deploying the same update again is refused;
- rollback removes only that update's files and keeps history.
