# Connectors: why they show "Not set up on this server", and how to activate them

All connectors use the providers' own free OAuth and APIs. No paid service is needed. Approx never stores passwords:
each person signs in on the provider's consent screen. Tokens are encrypted on the server with `APPROX_CONNECTOR_KEY`
and are never sent to the browser or written to logs.

## Root cause (audit 2026-12-04)
A connector shows **Not set up on this server** exactly when the server lacks its OAuth client or the token encryption
key (`backend/src/connectors.js` → `oauthApp()` + `encryptionReady()`). The code paths (consent, callback with state +
PKCE, encrypted storage, refresh, revoke, test call) were already implemented and are covered by tests with stand-in
providers. The production deployment does not have the variables below.
After deploying this branch, `GET https://approx-ai.vercel.app/api/health` → `integrations` shows true/false per provider
(booleans only, no values).

## Vercel → Project → Settings → Environment Variables (Production)
| Variable | For | Value comes from |
|---|---|---|
| `APPROX_CONNECTOR_KEY` | all connectors | a long random string you generate once (e.g. `openssl rand -base64 48`); keep it stable — changing it makes stored connections unreadable |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Drive, Gmail, Google Calendar, Google Meet | Google Cloud OAuth client (Web application) |
| `GOOGLE_REDIRECT_URI` (optional) | Google | only if you registered a different URI; default `https://approx-ai.vercel.app/api/connectors/oauth/callback` |
| `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | GitHub | GitHub OAuth App |
| `SLACK_OAUTH_CLIENT_ID`, `SLACK_OAUTH_CLIENT_SECRET` | Slack | Slack app |

Redeploy after adding them (Vercel applies variables to new deployments only).

Redirect URI for every provider: `https://approx-ai.vercel.app/api/connectors/oauth/callback`

## Google Cloud (Drive, Gmail, Calendar, Meet) — free
1. https://console.cloud.google.com → create or pick a project.
2. APIs & Services → Library → enable: **Google Drive API**, **Gmail API**, **Google Calendar API**, **Google Meet REST API**.
3. OAuth consent screen → External → app name "Approx AI", support email → scopes:
   `openid`, `email`, `https://www.googleapis.com/auth/meetings.space.readonly`, `https://www.googleapis.com/auth/drive.readonly`,
   `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/calendar.readonly`.
   While the app is in **Testing**, add each Google account that will connect as a test user (up to 100). Gmail and
   Drive read-only scopes are "restricted/sensitive": publishing the app to everyone requires Google's verification
   (and, for restricted Gmail/Drive scopes, a security assessment). Testing mode needs none of this.
4. Credentials → Create credentials → OAuth client ID → Web application → Authorized redirect URI:
   `https://approx-ai.vercel.app/api/connectors/oauth/callback`.
5. Copy the client ID and secret into Vercel as `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
Quotas: all four APIs are free within Google's default per-project quotas; no billing account is required.

## GitHub — free
1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
2. Homepage URL `https://approx-ai.vercel.app`; Authorization callback URL `https://approx-ai.vercel.app/api/connectors/oauth/callback`.
3. Generate a client secret → Vercel: `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`.
Scopes requested: `read:user`, `repo` (GitHub has no read-only repository scope for OAuth Apps). Approx's only write
tool is **create_branch**, which defaults to *Needs approval*; nothing is ever committed, pushed, merged or deployed.

## Slack — free
1. https://api.slack.com/apps → Create New App → From scratch → pick the workspace.
2. OAuth & Permissions → Redirect URLs → add `https://approx-ai.vercel.app/api/connectors/oauth/callback`.
3. **User Token Scopes**: `channels:read`, `channels:history`, `users:read`, `search:read`. (No `chat:write`: Approx cannot send messages.)
4. Basic Information → App Credentials → Vercel: `SLACK_OAUTH_CLIENT_ID`, `SLACK_OAUTH_CLIENT_SECRET`.
5. To let people from other workspaces connect, enable public distribution (Manage Distribution); not needed for your own workspace.

## What each connector can do (all read-only except GitHub create_branch)
| Connector | Tools |
|---|---|
| Google Drive | search_files, file_metadata, read_file (Docs, Sheets as CSV, Slides, text files) |
| Gmail | search_email (sender, subject, date, thread), read_conversation — no send/draft/delete |
| Google Calendar | upcoming_events, events_between, availability — no create/change/cancel |
| Google Meet | recent_meetings; Live Meetings page: details, participants, transcripts with speakers, summary, Q&A |
| GitHub | list_my_repositories, search_issues, read_issue, list_pull_requests, read_file, create_branch (approval) |
| Slack | list_channels, read_channel, search_messages — no send |

Tool levels per tool (Settings → Connectors → a connector): Always allow / Needs approval / Blocked. Blocked tools never
run (server-enforced). Connectors are off in every chat until turned on for that chat.

## Connecting an account (each person)
1. Settings → Connectors → Connectors directory → pick the connector → **Connect**.
2. Sign in at the provider and approve the listed permissions.
3. You return to Approx; the account shows **Connected** only after a real API call with the new token succeeds.
4. **Check connection** repeats that call any time; an expired or revoked grant shows **Needs reconnect**.
5. In a chat: ⋯ → Connectors for this chat → turn it on.
