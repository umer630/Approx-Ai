# Emergency Alerts & Monitoring

Built into Approx AI. No AWS. Two independent layers share one error registry and one set of templates.

| Layer | Runs on | Detects | Works when Approx AI is fully down? |
|---|---|---|---|
| In-app monitor (`backend/src/incidents.js`) | The Approx AI backend, triggered every 5 min by GitHub Actions (OIDC) or "Run check now" | Database, sign-in service, AI service, 5xx per route, 4xx spikes (400/401/403/404/429), sign-in attack, upload / chat failures, slow database, server memory | No. It needs the app to run. |
| External monitor (`scripts/monitor/external.mjs`, workflow `incident-monitor`) | GitHub Actions, outside Approx AI | Site down: crash, 502/503/504, timeout, DNS, TLS certificate, database down, migration failure. Also failed production deployments and failing scheduled jobs (GitHub API) | **Yes.** |

## Error registry

- **Location:** `backend/src/errorregistry.json`. It has 27 codes, `APPROX-ERR-001` to `APPROX-ERR-027`.
- **Fields on every code:** code, name, severity, service, description, detection condition, recommended action, and default e-mail / SMS switches.
- **Extending it:** add an entry with the next free number, then add its detection.
  - Codes are never reused or renumbered.
  - The test `backend/test/external-monitor.test.js` checks that every entry is complete and that every template renders.
- **Templates:** `backend/src/alerttemplates.js` renders each code's own e-mail.
  - E-mail kinds: alert, reminder, recovered, test.
  - Each e-mail includes: Error, Code, Severity, Affected service, Incident ID, Detected time, Status, Evidence, Recommended action and Customer impact.
  - It also renders a one-way SMS of 160 characters or fewer.

## Admin → Emergency Alerts & Monitoring (`/admin/incidents`)

The page shows:
- overall status and component health;
- active incidents and incident history;
- the last check and the last successful check;
- alert e-mail counts, failed attempts with their retry state, and recovery notifications;
- SMS status;
- the registry, with a search box and per-code **E-mail** / **SMS** switches. Only a superadmin can change the switches, and each change is audited.

**Send test alert** (superadmin only, 5 per hour):
- Sends the chosen code's template to every verified emergency contact. It never goes to customers.
- If "also SMS" is ticked, it also sends an SMS to the SMS recipients.
- It shows the provider's answer.

**Accepted** means the provider accepted the message. Inbox or handset delivery is not confirmed.

## Delivery rules

- **One alert per incident.** Each incident sends one alert per contact; the database primary key prevents duplicates. A refused send is retried at the next monitor runs, up to 3 attempts, within 24 h.
- **Reminders** go out at 1 h, 6 h and then daily while an incident stays open.
- **Recovery:** after 2 clean checks, one recovery e-mail goes out with the start time, recovery time and outage duration.
- **No double incidents.** API 5xx errors at or above the threshold open one `API_SERVER_ERROR` incident. A feature-specific incident (uploads, chat) opens only below that threshold.
- **Unsafe content is never sent.** Messages never contain secrets or customer data, and the admin summary hides contact addresses.
- **Nothing is switched off automatically.** Each first alert carries a single-use, 30-minute link to switch Maintenance Mode ON. Using it needs an administrator sign-in and an explicit confirmation.

## What the owner must configure

### E-mail for the external monitor (GitHub repository secrets)

These secrets are needed so that alerts arrive when the app is down:
- `EMERGENCY_SMTP_USER`: the Gmail address that sends the alerts.
- `EMERGENCY_SMTP_PASS`: a Gmail App Password. Create it at https://myaccount.google.com/apppasswords (2-Step Verification must be on).
- `EMERGENCY_ALERT_TO`: the administrator address or addresses, comma-separated, up to 12.

Add them in GitHub → repository → Settings → Secrets and variables → Actions → New repository secret.

Until these are set, the external monitor logs a warning, and GitHub's own failed-run e-mail is the only outage notice.

### E-mail for the in-app monitor

The in-app monitor uses the production mail settings (`MAIL_*`, Gmail SMTP), which are already configured. Add at least one emergency contact on the admin page and confirm it from its e-mail. Then press **Send test alert**.

### One-way SMS (optional; off until configured; costs money)

The provider is Twilio Programmable Messaging. Set the following in **both** places: Vercel production env for the in-app monitor, and GitHub secrets for the external monitor.

| Variable | Value |
|---|---|
| `SMS_PROVIDER` | `twilio` |
| `TWILIO_ACCOUNT_SID` | Twilio console → Account info |
| `TWILIO_AUTH_TOKEN` | Twilio console → Account info (secret) |
| `TWILIO_FROM` or `TWILIO_MESSAGING_SERVICE_SID` | A Twilio number / registered alphanumeric sender, or a Messaging Service |
| `ALERT_SMS_TO` | Administrator numbers in E.164 form, comma-separated: `+923001234567` |

By default, Critical codes send SMS and other severities do not. The admin can switch SMS on or off per code. Reminders never send SMS; only the first alert and the recovery do.

#### SMS provider comparison (Pakistan + international)

| Provider | Pakistan price (outbound, per segment) | Sender ID in Pakistan | Delivery reports | Notes |
|---|---|---|---|---|
| Twilio | about $0.47 (resold rate published by Close; confirm on Twilio's page) | Alphanumeric needs pre-registration; operators may overwrite it | Yes (status callbacks / API) | Mature API, international coverage, free trial credit with verified numbers only |
| Plivo | $0.26 (Zong) to $0.47 (Mobilink), per carrier | Alphanumeric supported; may be replaced by a generic ID; registration via support | Yes | Similar API; slightly cheaper on some networks |
| Local Pakistani aggregators (e.g. CEQUENS, D7) | Usually lower; quote needed | Local sender registration (PTA / operators) | Varies | Better local rates, more paperwork |

**Recommendation:** use Twilio for one-way alerts.
- **Cost:** a few administrator numbers and a few incidents a month cost well under $10 a month.
- **Cost example:** 2 numbers × (1 alert + 1 recovery) × 10 incidents = 40 SMS ≈ $19 at $0.47.
- **Setup:**
  1. Create an account at https://www.twilio.com/try-twilio. Upgrading the account needs a payment method; that is your approval point.
  2. Buy a number or register a sender.
  3. Set the variables above.
  4. Press **Send test alert** with "also SMS" ticked.

**Pakistan caveats:**
- Twilio states that Pakistani operators may overwrite the sender ID.
- Peer-to-peer traffic is prohibited.

Sources:
- Twilio Pakistan guidelines: https://www.twilio.com/en-us/guidelines/pk/sms
- Twilio Pakistan pricing: https://www.twilio.com/en-us/sms/pricing/pk
- Plivo Pakistan pricing: https://www.plivo.com/sms/pricing/pk/
- Close (Twilio rates): https://close.com/telephony-pricing/pakistan

Nothing has been purchased. SMS stays off until you approve and configure it.
