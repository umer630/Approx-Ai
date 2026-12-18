# Approx AI implementation audit (2026-12-18)

Production runs commit `1ac9b23`. This audit reads the code at that commit plus the branch
`feature/master-upgrade-2026-12-18`, the database migrations in `backend/src/db.js`, the routes in
`backend/src/routes`, the web modules in `web/js`, and the backend test suite (463 tests after this branch: 460 pass, 0 fail, 3 skipped).

**How to read the grades**

- **A**: in production code with real backend, UI and automated tests. Not clicked through by hand on the live site.
- **B**: partly there. The note says what is missing.
- **C**: UI exists, backend incomplete.
- **D**: backend exists, UI incomplete.
- **E**: not implemented.
- **F**: blocked by missing credentials, APIs or paid services.
- **New**: added on this branch, tested, not deployed.

## Character system

| Feature | Grade | Evidence / gap |
|---|---|---|
| Main assistant character | New | Proxi in `shared/character-sdk`; before this branch the mascot changed state on a 5-second random timer |
| Custom characters (name, description, role, specialties, personality, style, voice, look) | New | `/api/characters`, `characters` table, Settings → Character |
| 13 states from real app events | New | `eventToState` + state machine; tests in `characters.test.js` |
| No random changes, reduced motion, low CPU | New | No `Math.random` (tested); CSS transform/opacity only; paused off-screen |
| Selection persists after restart and across devices | New | Saved server-side, second-login test |
| Voice matches character | New | Browser speech uses the character's pitch and rate |
| Reusable Character SDK for Approx Bot | New | `shared/character-sdk/character-sdk.js`, no app imports, copied by `scripts/sync-character-sdk.mjs` |
| Android native rendering | E | Android app does not use the SDK yet |
| Desktop (Electron) | New | Uses the web renderer |

## A. Advanced AI and chat

| Feature | Grade | Evidence / gap |
|---|---|---|
| Model router and capability selection | A | `modelrouter.js`, model registry, router tests |
| Conversation management (archive, trash, projects, retention) | A | `/api/chats` views and filters |
| Branches | A | `POST /api/chats/:id/branch` |
| Chat search | New | `?q=` plus filters by model, time window and titles only (1e8ae99, `search.test.js`) |
| Export | A | `GET /api/chats/:id/export` |
| Memory controls | A | `/api/memory` CRUD |
| Context management | New | Older turns that no longer fit are summarised by the same model after an answer and carried as notes in the next prompt; stale summaries ignored after an edit; switch in Settings, Memory (`contextsummary.js`, `contextsummary.test.js`) |
| Research with citations | A | `/api/research`, cited sources, self-test |
| Long-document reasoning | B | Office/PDF text extraction; no chunked map-reduce over very long files |
| Voice input and output | B | Transcription endpoint and browser speech; reliability depends on the configured speech provider |

## B. Files and documents

| Feature | Grade | Evidence / gap |
|---|---|---|
| PDF, Word, Excel text extraction | A | `officetext.js`, `/api/files` |
| Word generation | New | Native .docx writer: headings, lists, tables, safe links, right-to-left Urdu. Docs: Download Word; chats: Export as Word (`docxexport.js`, `docx.test.js`; opened in LibreOffice) |
| PowerPoint creation | A | `slidesexport.js` |
| File comparison, summarising, extraction, multi-file analysis | A | `docs.js` actions ask/summarize/compare/extract/report/analyze |
| Document search | B | Docs listing; no full-text index across files |
| Persistent project artifacts with versions | A | `/api/workspace/artifacts` with versions, restore, export |

## C. Approx Work

| Feature | Grade | Evidence / gap |
|---|---|---|
| Tasks with advance, cancel, resume | A | `/api/tasks` |
| Project workspaces | A | `/api/workspaces/:kind/projects`, `/api/projects` |
| Workflow automation | B | `agent-workflows` advance step by step; no visual builder |
| Scheduled tasks | A | `/api/scheduled` with runs |
| Research workflows, document production | A | Research + docs actions |
| Team collaboration | B | Organisations and shared docs; no live co-editing |
| Project memory | A | Memory and project context |
| Task approvals | A | `tool-approvals`, `agent-approvals` |
| Cross-device sync | A | Server-side state; device sessions |

## D. Approx Code

| Feature | Grade | Evidence / gap |
|---|---|---|
| Git operations (status, diff, log, branches, commit, checkout) | A | `/api/code/:pid/*` |
| GitHub import and repo listing | A | `/api/code/import/github`, `/api/code/github/*` |
| Run commands in environments | A | `/api/code/:pid/run`, `/api/code/environments` |
| Code generation, debugging, review, test generation | B | Done through chat with project context; no dedicated review or test-generation flow |
| Deployment assistance | E | No deploy integration from Approx Code |
| Secure execution | B | Environment validation exists; isolation depends on the configured runner |

## E. Education

| Feature | Grade | Evidence / gap |
|---|---|---|
| AI tutor, subject material | A | Education work sessions with teacher prompt |
| Quiz generation and attempts | A | `/api/work-sessions/:id/quiz` |
| Flashcards, study plan, exam prep | A | Work-session endpoints |
| Question paper generation | New | Education sessions: paper with marking scheme saved as an artifact (8977bce, `worksessions.test.js`) |
| Teacher workspace, lesson planning | New | Teacher tab with lesson plans (8977bce) |
| Student progress | B | Quiz attempts are stored; no progress view |
| Multilingual, voice-based learning | B | Model follows the learner's language; voice uses the general speech path |

## F. Creative and multimedia

| Feature | Grade | Evidence / gap |
|---|---|---|
| Image generation | A | Image events in chat, media worker |
| Image editing | E | Not found |
| Video production | B | Video jobs and chunked uploads; no editing workflow |
| Voice studio | B | Voice preview in character settings; no studio |
| Presentation generation | A | Slides export |
| Social content production | New | Social posts studio: drafts for X, LinkedIn, Instagram, Facebook, TikTok from a real model call, length checked per network, saved in Approx Doc, never posted (`routes/social.js`, `social.test.js`) |
| Animated character support | New | Character Engine |
| Audio transcription | A | `POST /api/voice/transcribe` |
| Media project management | B | Files and projects; no media library view |

## Layout (new look)

| Feature | Grade | Evidence / gap |
|---|---|---|
| Sidebar: Chat/Code switch, New button, Pinned, own sections with drag and drop, short Recents (day or week) | New | `routes/sections.js`, `web/js/sidebar.js` (392d932, e3821f8, `sections.test.js`). Not checked in a browser: the browser download is blocked on the build machine |
| Library (chats and artifacts) and Explore pages | New | `#/library`, `#/explore` (e3821f8) |
| Welcome tour with a way back to the old look | New | Shown once; Settings, App, Layout switches back (e3821f8) |

## Helpers, connectors, usage

| Feature | Grade | Evidence / gap |
|---|---|---|
| Helpers task API (task, parent, helper identity, capability, permissions, logs, approvals, retries, artifacts) | New | `/api/helpers/v1`, approval by the person, scoped links, logs, retries, artifacts (393f9be, `helpers-api.test.js`). Code, testing and deployment capabilities refused for now |
| Connectors show Connected only after a passing check | A | OAuth saved as connected only after a verified API call (`routes/connectors.js`) |
| GitHub, Google Drive, Gmail, Calendar, Slack connectors | A | Connector catalog with OAuth; each needs its app credentials set by the admin |
| Vercel, Supabase connectors | B | Through custom MCP servers; no built-in connector |
| Usage: daily (14 days), per model, cycle quota | A | `/api/usage`, `/api/usage/details` |
| Usage: weekly, per session, Approx Bot attribution | New | Today, 7 days, cycle, by app, by answering model, by session (e26ccbf, `usage.test.js`) |
| Duplicate usage for retried requests | New | Idempotency-Key per send; retry after failure counted once, other repeats refused with 409 (e26ccbf) |
| Spending controls | New | Daily, 7-day and Approx Bot daily caps (e26ccbf) |
| Background requests shown in usage | New | Summaries of older turns and tool planning are counted and listed on the Usage page |
| Actual vs estimated cost | F | No model prices and no provider billing data; the Usage page says so instead of guessing |
| Subscriptions, credits, billing history | F | No payment provider is connected; needs a provider choice and account |

## Security

See `SECURITY_REPORT.md`. Supabase is used for sign-in only; app data lives in libSQL (Turso), so Supabase Row Level Security does not apply. Isolation is enforced in the API by user ID on every query that was checked.

## Deferred on purpose

Meeting app, meeting agents, meeting room automation and participant agent workflows. The existing meeting routes are left as they are and nothing new was built there.
