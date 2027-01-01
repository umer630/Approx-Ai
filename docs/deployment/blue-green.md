# Approx AI — Blue-Green releases on Vercel (Hobby plan)

**Blue** is the production deployment that `approx-ai.vercel.app` points at. It serves every public user.
**Green** is a *staged production build*: it is built with the production settings and reached only on its own
protected deployment URL. It serves no public user until it is promoted.

| Piece | Vercel mechanism (documented, available on Hobby) |
|---|---|
| Build Green without touching live traffic | `vercel deploy --prod --skip-domain` (CLI) |
| Switch traffic | Promote (`POST /v10/projects/:id/promote/:deployment`): the production domains are re-pointed at the already-built Green in one step, with no rebuild. Requests already in flight finish on Blue. |
| Verify the switch | Alias lookup (`GET /v4/aliases/approx-ai.vercel.app`), then the live checks on the public domain |
| Roll back | Instant rollback (`POST /v9/projects/:id/rollback/:deployment`). **On Hobby only to the previous production deployment.** |
| Canary percentages | **Not available.** Rolling Releases need Pro (Vercel answered `plan_not_supported`), so none are shown or applied. |

## Health gate: every check must pass before a promote

| Check | Pass condition |
|---|---|
| build | Vercel state `READY` |
| production build | Target `production`. Promoting a preview would rebuild it, so the tested build would not be the one that goes live. |
| commit | Matches the commit that was staged |
| application | `GET /` is 200 and is the Approx AI page |
| static assets | `GET /styles.css` is 200 |
| api | `/api/health` is 200 with status `ok` |
| database | `database: ok` and foreign keys on |
| ai | The real AI test generation succeeded and is serving |
| maintenance gate | `/api/maintenance` answers with a boolean (the gate stays fail-closed) |
| authentication | Supabase auth is configured, and a signed-out `GET /api/chats` is refused with 401 (503 while maintenance is on) |

The same checks run on the live domain after the switch. If they fail, the tool rolls back to Blue **once** and
stops. It never retries.

## Safety rules built into the tool
- Promote needs `expect_current`, the Blue you saw live. If production changed in the meantime, it stops.
- Promote and rollback default to **dry run** in the workflow.
- A failed gate changes nothing.
- Automatic promotion is **off**. The scheduled job is skipped unless the owner sets the repository variable
  `AUTO_PROMOTION` to `true`. Even then it:
  - promotes only builds tagged `approxRelease=green`;
  - refuses while a rollback is in effect, which prevents failure loops.
- Green and Blue share the production database, so schema changes must be additive: expand now, contract in a later
  release, once no live deployment still uses the old shape. The app's migrations are already add-only.
- Maintenance Mode is unchanged and remains the emergency switch.

## How to release (Actions → "Release (Blue-Green)" → Run workflow)
1. **status**: note the live deployment id (Blue).
2. **stage**, ref = the full commit SHA: this builds Green and runs the gate. Note Green's id.
3. **promote**, with deployment = Green, expect_current = Blue, dry_run ticked. This re-checks everything and
   changes nothing.
4. **promote** again with dry_run unticked. This is the switch.
5. If needed, **rollback** with deployment = Blue.

## Secrets the owner adds (GitHub → Settings → Secrets and variables → Actions)
- **`VERCEL_TOKEN`**: an access token from vercel.com → Account Settings → Tokens.
  - Scope: **only the team "umer630's projects"**, never "Full Account".
  - Expiry: as short as is practical.
  - It is needed to:
    - create staged deployments;
    - read deployments and the production alias;
    - call promote and rollback.
  - Vercel tokens cannot be limited to single endpoints, so the token can do anything in that team. Keep it only in
    GitHub Secrets. It never goes into Vercel environment variables or the app.
- **`VERCEL_AUTOMATION_BYPASS_SECRET`** (optional, recommended):
  - Green's URL is protected by Vercel Authentication, so without this secret the gate's HTTP checks get 401 and the
    gate fails, which is a safe failure.
  - Create it in Vercel → Project → Settings → Deployment Protection → Protection Bypass for Automation.

## Versions (same URL, numbered releases)
- Every build serves `/version.json` with its version number, so `https://approx-ai.vercel.app/version.json` shows
  the ACTIVE version.
- `docs/deployment/versions.json` records, for every version:
  - commit and Vercel deployment;
  - status: candidate → active → retired (kept for rollback, never deleted), or failed / rolled_back;
  - every health-gate result.
- `node scripts/release/bluegreen.mjs record --version N …` updates the registry.
  - A version can become active only with a recorded deployment and a passing gate.
  - Activating it retires the previous active version.

## Staging without a Vercel token (owner decision pending)
Vercel's documented ways to build a production deployment without the live domain:
- `vercel deploy --prod --skip-domain`, which needs a CLI credential;
- the project setting **Auto-assign Custom Production Domains = off**. With it off, a production build, including
  one created by the existing Vercel connector, is staged instead of going live, and promote assigns the domain.

Preview deployments cannot stand in for Green: they are kept off the production database and have no AI key, so
database, sign-in and AI checks cannot run there. Promoting a preview also rebuilds it.
