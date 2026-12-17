# Dedicated alert inbox and repeat alerts

## Why a separate Gmail account

The monitor logs in to Gmail twice: SMTP to send alerts, and read-only IMAP to see whether anyone replied.
Use a **new Gmail account that exists only for Approx alerts** (for example `approx.alerts.<something>@gmail.com`).
The monitor then never touches the owner's personal inbox, verification codes or promotions: it only ever sees mail
sent to or from the alert account.

## Setup (owner)

1. Create the new Gmail account, turn on 2-Step Verification, create an **App password** (Google Account → Security).
2. In GitHub → umer630/Approx-Ai → Settings → Secrets and variables → Actions, add:
   - `EMERGENCY_SMTP_USER` = the new alert account address
   - `EMERGENCY_SMTP_PASS` = its app password
   - `EMERGENCY_ALERT_TO` = the address(es) that should receive alerts (your normal address)
   - optional `EMERGENCY_ESCALATE_TO` = an extra address that receives only the final escalation e-mail
3. Optional: if Claude should watch for escalations, connect **only the alert account** to Claude, never the personal one.
   A watcher then searches that account for `subject:"[APPROX-ESCALATION]"` and nothing else.

## What happens in an outage

| Minute | E-mail |
|---|---|
| 0 | `[Approx AI CRITICAL] …` first alert |
| 5, 10, 15, 20 | `[Alert 2 of 5]` … `[Alert 5 of 5]` |
| 25 | `[APPROX-ESCALATION] INC-… not acknowledged after 5 alerts …` (also to `EMERGENCY_ESCALATE_TO`) |
| 1 h, 6 h, daily | normal "still ongoing" follow-ups |
| on recovery | one recovery e-mail after 2 clean checks |

**To stop the repeats, reply to any alert e-mail (any text).** The monitor finds the reply in the alert account's
inbox (read-only IMAP search for the incident ID in a reply). Opening an e-mail cannot be detected reliably, so a reply is
the signal. Recovery also ends everything.

Settings (repository variables or workflow env): `MONITOR_REMIND_EVERY_MIN` (default 5), `MONITOR_REMIND_MAX`
(default 5, max 10), `MONITOR_ESCALATE=0` turns repeats off.

The 5-minute spacing only works when the workflow runs every 5 minutes; see `external-trigger.md`
(GitHub's own schedule ran about every 6 hours).
