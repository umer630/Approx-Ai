# Changes waiting for the owner's decision (Dec 17, 2026)

Nothing below has been applied. Each item says exactly what would change.

## 1. security.txt

File `web/.well-known/security.txt` (served as `https://approx-ai.vercel.app/.well-known/security.txt`; Vercel serves files
before rewrites):

```
Contact: mailto:<public security contact, chosen by the owner>
Expires: 2027-12-17T00:00:00.000Z
Preferred-Languages: en, ur
Canonical: https://approx-ai.vercel.app/.well-known/security.txt
```

Needs: the address to publish. This file is public, so a dedicated address (for example a security@ alias) is better than
the administrator's personal address.

## 2. Separate database for preview deployments

Today `APPROX_DB_URL` and `APPROX_DB_AUTH_TOKEN` apply to **Production and Preview**, so every branch preview reads and
writes the production database. Change in Vercel → approx-ai → Settings → Environment Variables:

1. Edit `APPROX_DB_URL` and `APPROX_DB_AUTH_TOKEN`: untick **Preview**, keep **Production**.
2. Create a separate Turso database (for example `approx-staging`) and add new `APPROX_DB_URL` / `APPROX_DB_AUTH_TOKEN`
   values for **Preview** only, pointing at it.
3. Redeploy one preview and check `/api/health/db` answers `ok`.

Production is not redeployed and its values do not change.

## 3. Alert thresholds (see detection-rules-audit-2026-12-17.md)

| Rule | Today (per 5 min) | Proposed |
|---|---|---|
| APPROX-ERR-014 HTTP 400 | ≥500 | ≥500 **and** ≥2 % of API requests |
| APPROX-ERR-015 HTTP 401 | ≥300 | same, plus 2 % rule; exclude the sign-in routes counted by ERR-026 |
| APPROX-ERR-016 HTTP 403 | ≥200 | ≥200 and ≥2 % |
| APPROX-ERR-017 HTTP 404 | ≥1000 | ≥1000 and ≥5 % |
| APPROX-ERR-018 HTTP 429 | ≥200 | ≥200 and ≥2 % |
| APPROX-ERR-026 sign-in attack | ≥50 failed/limited sign-ins | ≥50 **from at least 5 different clients** (hashed IP) |
| APPROX-ERR-025 storage | no check | add a daily check, or remove the code from the registry |

Needs: counting all API requests per minute (one extra row per minute) and a hashed client id on sign-in failures.
