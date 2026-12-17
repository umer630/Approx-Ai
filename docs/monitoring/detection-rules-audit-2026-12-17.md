# Detection rules audit (Dec 17, 2026)

Read from `backend/src/incidents.js` and `backend/src/errorregistry.json` on `feature/system-health-alerts`.
Not yet checked against real traffic counts.

## What is already safe

- Only answers under `/api/` are counted; static files and page loads are not.
- Maintenance Mode 503s are never counted.
- 401 spike (APPROX-ERR-015) ignores `/api/auth/me`, `/api/auth/mfa` and `/api/auth/sessions`, so expired sessions
  polling the app do not look like an incident.
- Sign-in service and AI alerts need two failing checks in a row; slow database needs two slow checks in a row.
- 5xx: one cause gives one incident (whole API, or the upload/chat feature, never both).

## Possible false positives

1. **Absolute thresholds, not ratios.** 400 ≥500, 401 ≥300, 403 ≥200, 404 ≥1000 and 429 ≥200 per 5 minutes are fixed
   counts. At the 1,000-user load test rate (about 1,100 requests/second, about 330,000 per 5 minutes) a 0.3% rate of
   404s (missing avatars, old links) would already fire APPROX-ERR-017. Suggested fix: fire only when the count is over
   the threshold AND over a share of all API requests (for example 2%).
2. **One client looks like an attack.** APPROX-ERR-026 fires at 50 failed or rate-limited sign-ins in 5 minutes.
   A single app or browser stuck retrying a 429 can reach that alone. The counter stores no client identity, so it
   cannot tell one client from many. Suggested fix: count distinct clients (hashed IP) and require at least 5.
3. **Double alert for one attack.** 401s on `/api/auth/login` count toward both APPROX-ERR-026 and APPROX-ERR-015,
   so a real attack of 300+ gives two incidents. Suggested fix: exclude the sign-in routes from APPROX-ERR-015.
4. **APPROX-ERR-025 (storage capacity)** is in the registry but has no automatic check, so it can never fire.

None of these are changed yet; each needs a decision on thresholds.
