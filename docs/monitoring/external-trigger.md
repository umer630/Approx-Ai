# Running the incident monitor every 5 minutes

GitHub does not guarantee scheduled runs. The `*/5` cron in `incident-monitor.yml` ran only about every
6 hours between Dec 15 and Dec 17, 2026, so an outage could go unnoticed for hours.

A free external scheduler can start the workflow through the GitHub API instead. No AWS is involved.

## Setup (repository owner only)

1. Create a fine-grained personal access token on GitHub:
   - Repository access: only `umer630/Approx-Ai`
   - Permissions: **Actions: Read and write**, nothing else
   - Expiry: the shortest you are comfortable renewing
2. In a free scheduler (for example cron-job.org or a second GitHub account's Actions), add a job that runs every
   5 minutes and sends:

   ```
   POST https://api.github.com/repos/umer630/Approx-Ai/actions/workflows/incident-monitor.yml/dispatches
   Authorization: Bearer <the token from step 1>
   Accept: application/vnd.github+json
   Content-Type: application/json

   {"ref":"ccr-b9e70091-57vl48"}
   ```

   The ref must be the production branch, because production trusts the monitor's identity only from that branch.
3. Check the Actions tab: a new `incident-monitor` run should appear every 5 minutes.

## Notes

- The token can only start workflows in this one repository. Keep it in the scheduler's secret field, never in the repo.
- A dispatched run behaves exactly like a scheduled one, including the outage state kept in the Actions cache.
- Alert e-mail still needs the three repository secrets `EMERGENCY_SMTP_USER`, `EMERGENCY_SMTP_PASS` and
  `EMERGENCY_ALERT_TO`. Without them every run now shows an "Alert e-mail NOT configured" warning.
