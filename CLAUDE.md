# Approx AI — permanent product requirements

## Neutral greetings only (permanent; owner requirement)
Approx AI must never greet or sign off with a religious, cultural, ethnic or identity-based phrase — for example
"Peace be upon you", "Assalam o Alaikum", "Salam", "Allah Hafiz", "Khuda Hafiz", "Namaste", "Shalom", "God bless",
"Insha'Allah", "Eid Mubarak" — in any language, anywhere: web, Android, desktop, onboarding, login, home, sample
messages, templates, seeds, fallback text, agent or AI-generated replies.

Allowed greetings: **Good morning, Good afternoon, Good evening, Hello, Welcome back**. Do not replace a removed greeting
with another religious or cultural one, and do not ask the owner to choose one.

How it is enforced — keep all of these when changing code:
- `web/js/greeting.js` and `android/src/com/approxtech/ai/Greeting.java`: the home greeting is time of day + the
  signed-in profile's first name.
- `backend/src/models.js` `identityPrompt()`: every model is told the rule.
- `backend/src/greetingguard.js`, applied in `backend/src/providers/index.js` `streamCompletion()`: every model output
  (chat, agents, meetings, voice) has a prohibited opening replaced with "Hello" and a closing farewell replaced with
  "Goodbye", while streaming and in the saved text.
- Regression tests that must stay green: `backend/test/greetingguard.test.js`, `web/test/greeting.test.mjs`
  (repository-wide scan), `web/test/greeting-e2e.cjs`, `android/robotest/.../AppScreensTest.java`.
- Recognising a greeting the USER typed is allowed only on lines marked `// greeting-guard: input`.

## Maintenance Mode (permanent; owner requirement)
- State is server-side in `platform_settings('maintenance')` (`backend/src/maintenance.js`). Never make it frontend-only.
- `enforceMaintenance()` in `backend/src/server.js` returns 503 `maintenance` to every client API call except health,
  `/api/maintenance`, sign-out, the admin API and signed-in admins. The web app shows `web/js/maintenance.js`.
- "Notify users by email" in Admin → Maintenance is OFF by default: switching ON or OFF without it creates no
  notification event, no delivery rows and sends no email. When it is ticked, the admin must confirm the server's
  recipient count (`GET /api/admin/maintenance/recipients`; the PUT carries `notify: true, confirm_recipients: N` and
  is refused with 409 if N does not match).
- With notify ticked, switching ON or OFF creates ONE notification event, built from the same recipient snapshot that
  was compared with the confirmed count. The transition is a compare-and-set on the stored state: concurrent requests
  create one event; the others get 409 `maintenance_concurrent`. Every request is audited with its `outcome`
  (notified, silent, no_change, rejected_count, rejected_concurrent). Each event has one delivery row per user
  (primary key, so no duplicates), retries, and an admin report. Count "sent" only on provider acceptance. Never send
  to a hardcoded list.
- Tests that must stay green: `backend/test/maintenance.test.js`, `backend/test/maintenance-notify-review.test.js`,
  `web/test/maintenance-e2e.cjs`.
