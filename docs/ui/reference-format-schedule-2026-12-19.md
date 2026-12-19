# Approx AI: reference-format check and schedule (19 Dec 2026)

Source: the owner's 27 reference phone screenshots, and the "MASTER PROJECT RESUME" text.
Checked against production code `64c2ec4` (live as `dpl_5Z2pi8C1kqA453XYy9zVCpjttazj`), run locally on a phone-sized
screen (Pixel 7 emulation) with a fake sign-in. No production data was used.

## Fixed on branch `ui/reference-format-2026-12-19` (not deployed)

| Item | Before | After |
|---|---|---|
| Home greeting (CLAUDE.md permanent rule) | "Peace be upon you, <name>" (commit 5833d50, 18 Dec) | Good morning / afternoon / evening / Hello + first name (reverted 5833d50 and b3acbe2) |
| Greeting regression test | A line marked `greeting-guard: rule` let the phrase into greeting.js | The files that build the home greeting get no exemption; a new test allows only the 5 neutral greetings (web + Android) |
| Drawer "More" list | Plain underlined links, icons out of line | Quiet rows that match the reference drawer |
| greeting-e2e | Failed: the "Welcome to the new look" sheet covered the menu | Marks the sheet as seen, then checks; 13/13 pass |

## Already matching the reference format (in production code)

Mobile bottom tab bar (Chat · Projects · Code · Artifacts), side drawer with a bottom row (Settings · Search · New),
home with search and incognito (ghost) buttons, incognito screen text, Code screen with Devices / Add device / Recent
sessions, grouped Settings (Your Approx, Capabilities, …), App settings (Default tab, Haptic feedback, Always full
screen), project tabs Threads / Library / Scheduled, Approx Bot "Coming Soon" popup.

## Schedule: reference items not built yet

| # | Item (reference screen) | Status | Needs |
|---|---|---|---|
| 1 | Recents filter menu: All / Pinned / Working / Needs input / Archived / Scheduled / Select | PARTIAL (History has filters, not this menu) | Front end only; "Working / Needs input" need a session status from the server |
| 2 | Usage banner "You've used N% of your weekly limit, resets …" + Usage ring in Settings | NOT IMPLEMENTED | Real weekly limits per plan (backend), no fake numbers |
| 3 | New project sheet: Name, "What do you want to work on?", Context with "+ Add context" and repo chips | PARTIAL (name-only form) | Front end + existing project fields |
| 4 | Project chat "Suggested threads" | NOT IMPLEMENTED | Model-written suggestions from project instructions |
| 5 | Code screen ⋮ menu: Scheduled tasks, All / Archived, Group by Date / Status / Folder / None | PARTIAL | Front end |
| 6 | "Your Approx": Instructions, memory toggles, "Apps with memory" | PARTIAL (instructions and memory exist) | Per-app memory toggle (backend pref) |
| 7 | Settings top: profile card with plan, Account, Billing, Appearance | PARTIAL | Billing stays "not configured" until a payment provider is approved |
| 8 | Widgets gallery (Beta) with templates and "Describe your own" | NOT IMPLEMENTED | Android home-screen widgets; separate Android work |
| 9 | Voice screen "Let's talk, <name>" with model selector | PARTIAL (voice orb mode exists) | Front-end title and layout |

Suggested order: 1, 3, 5, 9 (front end only, quick) → 6, 7 → 2, 4 (backend) → 8 (Android).
Each item ships on a branch with screenshots and tests first. Nothing is deployed without the owner's approval.
