# Approx connectors ecosystem — architecture and coverage audit

Last updated 2026-12-06. Every status below matches the code. Nothing is labelled "working" unless a real call proves it.

## Statuses used everywhere

The per-connector audit is in [CONNECTORS_AUDIT.md](CONNECTORS_AUDIT.md).

| Status in the app | Meaning |
|---|---|
| **Connected** (green) | Your account is signed in, and a real authenticated call worked. For Google, every API the connector uses was also probed. Shown with the time of the last success. |
| **Available** | The server has the provider's app credentials. Your account is not connected yet. |
| **Setup required** | The provider's OAuth app credentials are missing on the server. An administrator adds them; the variable names are shown, never their values. |
| **Error** | The last connect or health check failed, for example a revoked sign-in or a disabled Google API (named). Use *Retry connection*. |
| **Planned** / **Not supported** / **Via MCP** | Can't be connected from the card. The reason is written on the card. |

The detail page shows **Server** (Available / Setup required) and **Your account** (Connected / Not connected / Error) separately.

## Architecture (one framework for every connector)

| Piece | Where | What it does |
|---|---|---|
| Provider registry | `backend/src/connectors.js`, `connectors2.js`, `connectorsuites.js` | Holds one definition per service: OAuth endpoints, scopes, a "prove it works" call, plain-language access text and tools. |
| Suite OAuth | `connectorsuites.js` | **Google Workspace** and **Microsoft 365** each connect with a single consent screen that covers all their apps. Every scope is read-only. |
| OAuth flow | `routes/connectors.js` | Sign-in uses a single-use state and PKCE S256. The code is exchanged on the server, then a verification call runs; nothing is stored unless that call succeeds. |
| Encryption | `seal`/`unseal` (AES-GCM, `APPROX_CONNECTOR_KEY`) | Access and refresh tokens and MCP secrets are encrypted at rest. They are never sent to the browser or written to logs. |
| Refresh | `connectorAccessToken`, `customAuthHeaders` | Tokens refresh automatically before they expire. If the provider refuses a refresh, the connector shows **Needs reconnect**. |
| Health | `/api/connectors/:id/check` | Re-runs the real verification call and records last checked, last successful and last error. |
| Permissions | `tool_permissions`, `tool_approvals` | Each tool is set to **Always allow**, **Needs approval** or **Blocked**, and the server enforces it in every chat. Write tools and **every MCP tool** default to **Needs approval**. |
| Revoke | `DELETE /api/connectors/:id` | Revokes the token at the provider where it supports revocation, then deletes the stored secret. |
| Admin | `/admin/connectors` | Turn any connector off for everyone, see which server variables are missing, and set the MCP policy (open / approved only / off, plus a block list). |
| Audit | `audit()` | Logs connect, disconnect, MCP sign-in, custom server added and admin policy changes. Hosts are logged, never tokens. |
| Rate limits | `rateLimit()` | Applies to connect, token and MCP flows (registry search, inspect, sign-in) and to the public discovery check. |
| MCP adapter | `mcpTools` / `mcpCall` (Streamable HTTP, JSON-RPC 2.0) | Talks to remote MCP servers. Private and loopback addresses are refused in production. |
| MCP Universe | `mcpuniverse.js`, `routes/mcp.js` | Search of the official MCP Registry, inspect before connecting, MCP sign-in (OAuth 2.1 with dynamic client registration, PKCE and the `resource` parameter) and admin policy. |
| Versioning | registry `version` field, `mcp_oauth_clients` cache | Each server's registry version is shown, and tool lists can be refreshed. |

Signing in to Approx with Google only signs you in to Approx. Each service still needs its own consent, shown on the provider's own page.

## Suites

**Google Workspace** (`google-workspace`) connects with one Google consent. It uses the same OAuth client as the single-service Google connectors, and any scope Google sees as new triggers a fresh consent screen.

- Apps: Gmail, Drive, Docs, Sheets, Slides, Calendar, Contacts (People API), Tasks.
- Scopes: `gmail.readonly`, `drive.readonly`, `documents.readonly`, `spreadsheets.readonly`, `presentations.readonly`, `calendar.readonly`, `contacts.readonly`, `tasks.readonly`, plus `openid email`.
- Tools (16): `gmail_search_email`, `gmail_read_conversation`, `drive_search_files`, `drive_file_metadata`, `drive_read_file`, `docs_read_document`, `sheets_list_sheets`, `sheets_read_range`, `slides_read_presentation`, `calendar_upcoming_events`, `calendar_events_between`, `calendar_availability`, `contacts_search`, `contacts_list`, `tasks_lists`, `tasks_list_tasks`.
- Server setup: the Google Docs, Sheets, Slides, People and Tasks APIs must be enabled in the Cloud project. If an API is off, the tool says exactly that: *"Google People API is not enabled in Google Cloud project N…"*.
- Google Meet stays a separate connector. Its REST API is also not enabled in project 675179225441 today.

**Microsoft 365** (`microsoft-365-suite`) connects through Microsoft Graph with one Microsoft consent.

- Delegated scopes: `Mail.Read`, `Files.Read`, `Calendars.Read`, `People.Read`, `Contacts.Read`, `Tasks.Read`, `Notes.Read`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `Sites.Read.All`.
- `ChannelMessage.Read.All` is left out because it needs admin consent. It is still available in the standalone Teams connector.
- Tools (23):
  - Outlook mail (3)
  - OneDrive (4)
  - Excel workbooks: `excel_list_worksheets`, `excel_read_range`
  - Outlook Calendar: `calendar_upcoming_events`
  - People: `people_find`
  - Contacts: `contacts_search`
  - To Do: `todo_lists`, `todo_tasks`
  - Planner: `planner_my_tasks`
  - OneNote: `onenote_recent_pages`, `onenote_read_page`
  - Teams: `teams_list_teams`, `teams_list_channels`
  - SharePoint (4)
- Planner, Teams and SharePoint exist only for work or school accounts.
- Server setup: `MICROSOFT_OAUTH_CLIENT_ID` / `MICROSOFT_OAUTH_CLIENT_SECRET` are **not set in production**, so the suite shows **Setup required**.

## MCP Universe

- **Source:** the official MCP Registry API, `https://registry.modelcontextprotocol.io/v0.1/servers`.
- **Registry size:** a crawl on 2026-12-06 found more than 20,000 latest-version entries. The crawl stopped at a 200-page cap, so the total is higher. About 94% of the entries crawled list a remote endpoint (19,077 Streamable HTTP, 182 SSE-only).
- **Connectable from the web:** a server with a fixed `https://` Streamable HTTP endpoint. The app says why the others can't connect: SSE-only, URL templates that need values for your own account, or local packages.
- **Before connecting:** Approx shows the registry name, the publisher (from the namespace domain, or GitHub user), the version, the host, the sign-in type and, for servers without sign-in, the tool list with the server's own read-only / destructive hints. The label always reads **"Listed in the MCP Registry · not reviewed by Approx"**.
- **Sign-in:**
  1. Discover the protected-resource metadata (RFC 9728).
  2. Discover the authorization-server metadata (RFC 8414 or OpenID).
  3. Register Approx with dynamic client registration; the registration is cached per authorization server, sealed.
  4. Sign in with PKCE S256 and the `resource` parameter.
  5. Exchange the code, then run a real MCP `initialize` + `tools/list` with the new token before anything is saved.

  Tokens are sealed and refresh automatically.
- **Safety:**
  - Approx never runs a tool on its own. Every MCP tool defaults to **Needs approval**, and a server's own "read-only" claim is shown but not trusted.
  - Administrators can block or approve servers by registry name or host. Blocking takes effect immediately, including for servers already connected: refresh and chat use are refused.
  - Servers can still be added by typing a URL, with no sign-in, a bearer token or custom headers.

Servers published under the vendor's own registry namespace, found on 2026-12-06:

- Atlassian: `com.atlassian/atlassian-mcp-server`
- Notion: `com.notion/mcp`
- Cloudflare: `com.cloudflare.mcp/mcp`
- GitLab: `com.gitlab/mcp`
- Figma: `com.figma.mcp/mcp`
- Stripe: `com.stripe/mcp`
- Microsoft: `com.microsoft/azure`, `com.microsoft/workiq-*`, `com.microsoft/microsoft-learn-mcp`
- Others: Linear, Airtable, Canva, monday.com, PayPal, PostHog, Neon, DigitalOcean, New Relic, Postman, Railway, Close, Buffer, Jotform, PandaDoc, Amplitude, Ahrefs, Hugging Face

## Coverage by ecosystem

| Ecosystem | Built-in (status in production) | Planned / not supported / via MCP |
|---|---|---|
| Google Workspace | **Available**: suite, Drive, Gmail, Calendar, Docs, Sheets, Slides, Meet (Meet REST API disabled in the project) | Chat (planned), Forms (planned), Keep (not supported: admin service accounts only) |
| Microsoft 365 | Suite, Outlook, OneDrive, Teams, SharePoint, Calendar & People: **Setup required** | Word/PowerPoint text extraction (planned); Forms (not supported: no Graph API); Teams chats and meetings (via MCP, Work IQ) |
| Apple | — | iCloud Mail/Calendar/Contacts, Notes, Reminders, Photos: **not supported** (no OAuth API) |
| Adobe | — | Acrobat / Creative Cloud: planned; community MCP servers |
| Atlassian | Jira (needs setup) | Confluence via Atlassian's MCP server |
| Salesforce, HubSpot, Pipedrive | Built in (need setup) | — |
| Zoho, Zendesk, Intercom, Stripe | — | Via MCP (Stripe: vendor server); built-in Zoho planned |
| AWS | — | Not supported as one-click (IAM keys); community MCP servers |
| Azure, Cloudflare | — | Via MCP (vendor servers) |
| Google Cloud | — | Planned |
| GitHub, GitLab, Bitbucket, Linear, Notion, Asana, monday.com, ClickUp, Airtable, Trello, Figma, Canva, WordPress, Discord, Zoom, Slack, Dropbox, Box, Telegram, Shopify | Built in. Telegram, Trello and Shopify connect with a token you paste (**Available**). All the OAuth ones, GitHub included, show **Setup required** in production: their `*_OAUTH_CLIENT_ID` variables are not set | — |

Production variables on 2026-12-06 (names only): `APPROX_CONNECTOR_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. So in production the Google connectors, the Google Workspace suite and the token connectors are **Available**. Every other OAuth connector, including the Microsoft 365 suite and GitHub, is **Setup required**. Adding a provider's two variables in Vercel (steps in the app) makes it Available, with no code change.

## Tests

| Test | Result |
|---|---|
| `backend/test/suites.test.js` | Suites are read-only and their tool names unique. Every suite tool runs against provider-shaped answers and calls only its own hosts with the account's token. Includes the "API not enabled" message. |
| `backend/test/mcpuniverse.test.js` | Registry search and connectability. Public discovery is limited to registry names. Inspect shows tool hints. Full sign-in: dynamic registration, PKCE, resource, single-use state, sealed tokens, refresh. Admin policy: approved only, block list, blocking a server already connected. |
| `backend/test/universe.test.js` | Every OAuth connector, including both suites, goes through connect → callback → token exchange in the provider's style → verified → encrypted → check → refresh → disconnect. |
| `web/test/connectors-e2e.cjs` | Directory e2e: 30/30. |
| `web/test/mcp-universe-e2e.cjs` | Browser test, 20/20: suites, legend, planned cards, one-consent suite connect, MCP search, inspect, connect, MCP sign-in, admin block, phone layout. |
