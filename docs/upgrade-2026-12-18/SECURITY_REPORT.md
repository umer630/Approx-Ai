# Approx AI security review (2026-12-18)

Branch: `feature/master-upgrade-2026-12-18`. Nothing here is deployed to production.
Method: reading the backend and web code, running `npm audit --omit=dev`, and the backend test suite.
No live attacks were run against production.

## Fixed in this branch

| # | Finding | Severity | Fix | Evidence |
|---|---------|----------|-----|----------|
| S1 | Custom MCP server calls checked the address once, then fetched again. A hostile DNS server could answer with a public IP for the check and a private one (cloud metadata, internal services) for the fetch (DNS rebinding / SSRF). | High | New `guardedFetch` in `backend/src/netguard.js` resolves inside the socket and refuses non-public addresses on the connection itself, refuses redirects, and requires https outside local development. `connectors.js` rpc and `mcpuniverse.js` discovery, OAuth client registration and token requests now use it. | Commit 2f35559; mcpuniverse, chattools and high5 tests pass |
| S2 | Character avatars would have needed inline styles, which the strict CSP blocks. | Info | Sizes are set through CSSOM (`style.setProperty`), so the CSP stays strict. | Commit bca21c0 |

## Checked and in good shape

- **Security headers**: nosniff, X-Frame-Options DENY, Referrer-Policy no-referrer, Permissions-Policy, COOP, a strict CSP without inline script or style, and HSTS on https.
- **Sessions**: cookies are HttpOnly, SameSite=Strict and Secure. Session tokens and API keys are stored only as SHA-256 hashes.
- **Login and account abuse**: rate limits on signup (per IP and per email), login (per IP and per email, 15-minute windows), verification, resend, forgot and reset password, MFA, password and email change, and Google/GitHub sign-in. Accounts lock after repeated failed logins.
- **Admin**: admin routes need a separate admin session and a role (`requireRole`). Privileged API-key scopes are re-checked against the owner's current role on every call.
- **Data isolation**: file downloads, characters and the other routes checked filter by `user_id`. Another user's item returns 404.
- **SQL**: values are parameterized. Dynamic column names come from fixed allowlists in code.
- **Rendering**: markdown escapes HTML first and allows only http(s) links.
- **Uploads**: extension allowlist, magic-byte check, and a heuristic scan for executables, EICAR, PDF JavaScript/Launch and Office macros. Only clean files can be downloaded.
- **Connectors**: an OAuth connector is saved as connected only after the token exchange succeeds and a live verification call is accepted. A failed check saves an error state, not Connected. Token connectors are verified before saving. Custom MCP servers must list their tools first.
- **Secrets**: no keys found in `web/`. Connector logs record the error reason and status, never the token.
- **Dependencies**: `npm audit --omit=dev` reports 0 known vulnerabilities in both the root and backend packages.

- **Helpers (Approx Bot)**: link keys are stored as SHA-256 hashes and work only on `/api/helpers/v1`. Every task waits for the person's approval, may touch only the project and clean files the link allows (max 10), runs a limited set of capabilities, and is rate limited (120 per hour per link). Revoking a link cancels its waiting tasks. Being connected grants nothing by itself.
- **Usage keys**: a reused Idempotency-Key cannot be used to get free requests; only a retry after a server failure reuses the counted row.
- **Chat summaries**: written only for the owner's own non-temporary chats, labelled as notes in the prompt (older text is not treated as new instructions), deleted with the chat, ignored when the messages they cover were edited away, and counted in usage.
- **Word export**: every text is XML-escaped; only http, https and mailto links become hyperlinks; downloads use the same access check as the Markdown download.
- **Social posts**: drafts only, no posting to any network; a source document must be one the person can open; rate limited to 30 an hour.

## Remaining risks (not fixed here)

| # | Risk | Severity | What it needs |
|---|------|----------|---------------|
| R1 | Preview deployments use the same database as production. A preview build with a bug could change real data. | High | A separate free preview database (for example a second Turso database) and `APPROX_DB_URL` set only for the Preview environment. Needs Umer's yes to change Vercel env vars. |
| R2 | No real antivirus engine. `CLAMDSCAN_PATH` is empty in production, so only the heuristic scan runs. | Medium | A ClamAV host or a paid scanning service. Needs Umer's yes (cost). |
| R3 | No `/.well-known/security.txt`, so researchers have no reporting address. | Low | Umer chooses the public contact address. |
| R4 | No database backup before migrations. This branch adds new tables (`characters`, `helper_links`, `helper_tasks`, `helper_task_logs`, `usage_controls`, `chat_sections`, `chat_summaries`), new nullable columns on `usage_events`, and `chats.section_id`. All are additive, but `usage_events` is large in production. | Medium | A Turso backup before this branch is deployed. |
| R5 | Android app does not yet render the new character. Not a security issue; noted for completeness. | Info | Native work in a later step. |

## Not done

- No penetration test against production; the live app must not be stressed or attacked on purpose.
- No review of Approx Bot's separate codebase.
