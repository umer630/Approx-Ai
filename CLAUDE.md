# Approx AI — permanent product requirements

## Home greeting and greetings policy (permanent; owner requirement, updated 26 Dec 2026)
**Home screen (web and Android):** a time-aware greeting by the person's LOCAL time with the signed-in profile's first
name — "Good Morning, <name>" (05:00–11:59), "Good Afternoon, <name>" (12:00–16:59), "Good Evening, <name>"
(17:00–04:59) — or the same words without ", <name>" when the profile has no usable name. The Daily Briefing card is
titled "Your Daily Briefing, <name>" and shows only real items. Never hardcode a person's name.

"Peace be upon you" was removed on the owner's instruction on 26 Dec 2026 and must never return. Nowhere in Approx AI —
home, onboarding, login, sample messages, templates, seeds, fallback text, or any agent or AI-generated reply — may use
a religious, cultural, ethnic or identity-based greeting or sign-off in any language (for example "Peace be upon you",
"Assalam o Alaikum", "Salam", "Allah Hafiz", "Khuda Hafiz", "Namaste", "Shalom", "God bless", "Insha'Allah",
"Eid Mubarak"). Allowed greetings: Good Morning, Good Afternoon, Good Evening, Hello, Welcome back. Do not ask the owner
to choose a greeting again.

How it is enforced — keep all of these when changing code:
- `web/js/greeting.js` (`greeting`, `partOfDay`, `briefingTitle`, `briefingItems`) and
  `android/src/com/approxtech/ai/Greeting.java`: the home greeting, same wording and hours on both.
- `backend/src/models.js` `identityPrompt()`: every model is told the rule.
- `backend/src/greetingguard.js`, applied in `backend/src/providers/index.js` `streamCompletion()`: every model output
  (chat, agents, meetings, voice) has a prohibited opening replaced with "Hello" and a closing farewell replaced with
  "Goodbye", while streaming and in the saved text.
- Regression tests that must stay green: `backend/test/greetingguard.test.js`, `web/test/greeting.test.mjs`
  (wording, hours, repository-wide scan with NO exemption in the files that build the greeting),
  `web/test/greeting-e2e.cjs`, `android/jvmtest/StartupJvmTest.java`, `android/robotest/.../AppScreensTest.java`.
- Recognising a greeting the USER typed is allowed only on lines marked `// greeting-guard: input`.

## Mobile navigation (permanent; owner requirement, 19 Dec 2026)
Phones and tablets keep BOTH the bottom tab bar (Chat · Projects · Code · Artifacts, `web/js/app.js` `TABS`,
`BOTTOM_TABS`) and the side drawer (`web/js/sidebar.js`). Desktop uses the sidebar. Do not remove either.
Test: `web/test/reference-ui-e2e.cjs`.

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
