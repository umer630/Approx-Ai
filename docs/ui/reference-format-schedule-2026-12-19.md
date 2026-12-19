# Approx AI: reference-format work (19 Dec 2026)

Source: the owner's 27 reference phone screenshots and their instructions of 19 Dec 2026. Branch
`ui/reference-format-2026-12-19`, started from production `64c2ec4`. **Not merged and not deployed.**

## Owner requirements recorded (CLAUDE.md)
- Home greeting on web and Android: exactly "Peace be upon you, <profile first name>", or "Peace be upon you" with no
  name. No time of day. AI replies are still checked by `backend/src/greetingguard.js`.
- Phones keep BOTH the bottom tab bar (Chat · Projects · Code · Artifacts) and the side drawer. Desktop uses the sidebar.

## Built on this branch
| Item | What works | Data |
|---|---|---|
| Recents filter menu | All / Pinned / Working / Needs input / Archived / Scheduled (+ Background tasks, Trash); status dots | Server filters on real rows: pins in preferences, turns being answered, running tasks, pending confirmations / approvals, archived flag |
| New project sheet | Name · What do you want to work on? · Context (+ Add context: Upload files, Choose from your files, GitHub repository) · Instructions | Goal and repositories now reach the model; existing files move into the project; GitHub only when connected (otherwise it says so) |
| Code screen ⋮ menu | Scheduled tasks · Show All / Active / Archived · Group by Date / Status / Folder / None | Group by saved per person (`prefs.code_group_by`) |
| Voice screen | "Let's talk, <name>", model chip (sets the chat model), microphone pause, speaker on/off, close | Real microphone and transcription (unchanged); only server-usable models |
| Fixes | Drawer "More" rows styled; Approx Bot popup Close (×) was covered by the artwork on phones; selected menu items showed › instead of ✓ | — |

Schema: one additive nullable column, `projects.context_repos`.

## Tests
- New: `web/test/reference-ui-e2e.cjs` (68 checks, phone and desktop), `backend/test/recents-filter.test.js`,
  `backend/test/new-project-context.test.js`, `web/test/codegroup.test.mjs`; greeting tests enforce the exact wording.
- Failing before this branch too (same result on production `64c2ec4`): connectors-e2e (1), meet-agent-e2e (8),
  messages-e2e (1 + crash), phase5-e2e (1 + crash), regression-vercel "run completed" (1), and crashes in chattasks,
  docs and voice-wave e2e. voice-e2e and voice-room-e2e need a speech recording / LiveKit binary.

## Still to build (reference screens)
| # | Item | Status |
|---|---|---|
| 5 | "Apps with memory" toggles; Settings top: profile card, Account, Usage ring, Appearance | DONE (fb08d4c) |
| 6 | Usage banner and usage ring from real limits | DONE (fb08d4c) |
| 7 | Project "Suggested threads" | DONE (170ebd3) |
| 8 | Widgets gallery (web) + Android home-screen widget | DONE (4fcb568); Android not yet tried on a real phone |

Screenshots: `screens-phone-2026-12-19.png`, `screens-desktop-2026-12-19.png`.

New screenshots: `features-phone-2026-12-19.png`, `features-desktop-2026-12-19.png`, `android-widget-2026-12-19.png`. Audit: `docs/audit/release-readiness-2026-12-19.md`.
