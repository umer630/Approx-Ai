# Connectors audit — production, 2026-12-06

Generated from the connector registry (`backend/src/connectors*.js`) with production's variable **names** (values never read or printed): `APPROX_CONNECTOR_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. No other `*_OAUTH_*` variable is set in Vercel.

## What every connector shares (checked in code and tests)

| Part | Implementation | Status |
|---|---|---|
| Routes | `POST /api/connectors/:id/connect`, `GET /api/connectors/oauth/callback`, `POST /api/connectors/:id/token`, `POST /api/connectors/:id/check`, `DELETE /api/connectors/:id` | Same code path for all 38 |
| OAuth | Single-use state (10 min), PKCE S256 where the provider supports it, code exchanged server-side in each provider's client-auth style | Exercised for every OAuth connector in `universe.test.js` |
| Token storage | AES-256-GCM `seal`/`unseal` with `APPROX_CONNECTOR_KEY` (key not rotated); refresh tokens sealed too | Unchanged |
| Saved as Connected only after | a real authenticated call to the provider succeeds (+ for Google, the API probes below) | Enforced in callback and token routes |
| Health check | `/check` repeats the real call (+ probes) and records `last_checked_at`, `last_ok_at`, `last_error` | Shown as *Last OK …* and *Retry connection* |
| Errors | Provider error codes mapped to plain text (`invalid_client`, `redirect_uri_mismatch`, `invalid_grant`, `access_denied`, **`api_disabled`** with API names) | Never includes secrets |
| Write tools | 6 in total, all default to **Needs approval** | Server-enforced |

## Status definitions used in the app

- **Connected**: the person signed in and a real call worked (last success time shown).
- **Available**: the server has the provider's app credentials; the person has not connected (*Your account: Not connected*).
- **Setup required**: the provider's OAuth app credentials are missing on the server. Nobody can connect until an administrator adds them.
- **Error**: the last connect or health check failed (revoked token, or the Google API is disabled). *Retry connection* re-runs the check.
- Administrators can also run **Verify server setup** (Admin → Connectors). It asks Google and Microsoft, before any sign-in, whether they accept the client ID, the redirect URI and the scopes. Other providers only report such problems after a real sign-in, and the check says so.

## Per connector

| Connector | Auth | Tools | Verification call | Production status | Exact reason / note |
|---|---|---|---|---|---|
| Google Drive (`google-drive`) | OAUTH | 3 read | www.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). After sign-in, Google Drive API is probed; any that are off are named. |
| Gmail (`gmail`) | OAUTH | 2 read | gmail.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). After sign-in, Gmail API is probed; any that are off are named. |
| Google Calendar (`google-calendar`) | OAUTH | 3 read | www.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). After sign-in, Google Calendar API is probed; any that are off are named. |
| Google Meet (`google-meet`) | OAUTH | 1 read | openidconnect.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). **Google Meet REST API is disabled in project 675179225441** → after sign-in this shows *Error* naming the API until an admin enables it. |
| GitHub (`github`) | OAUTH | 5 read, 1 write (`create_branch`, needs approval) | api.github.com | **Setup required** | `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at GitHub. |
| Slack (`slack`) | OAUTH | 3 read | slack.com | **Setup required** | `SLACK_OAUTH_CLIENT_ID` and `SLACK_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Slack. |
| Google Docs (`google-docs`) | OAUTH | 1 read | openidconnect.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). After sign-in, Google Docs API is probed; any that are off are named. |
| Google Sheets (`google-sheets`) | OAUTH | 2 read | openidconnect.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). After sign-in, Google Sheets API is probed; any that are off are named. |
| Google Slides (`google-slides`) | OAUTH | 1 read | openidconnect.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). After sign-in, Google Slides API is probed; any that are off are named. |
| Outlook Mail (`outlook`) | OAUTH | 3 read | graph.microsoft.com | **Setup required** | `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Microsoft Entra. |
| OneDrive (`onedrive`) | OAUTH | 4 read | graph.microsoft.com | **Setup required** | `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Microsoft Entra. |
| Microsoft Teams (`teams`) | OAUTH | 3 read | graph.microsoft.com | **Setup required** | `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Microsoft Entra. |
| SharePoint (`sharepoint`) | OAUTH | 4 read | graph.microsoft.com | **Setup required** | `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Microsoft Entra. |
| Microsoft 365 Calendar & People (`microsoft-365`) | OAUTH | 2 read | graph.microsoft.com | **Setup required** | `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Microsoft Entra. |
| Discord (`discord`) | OAUTH | 1 read | discord.com | **Setup required** | `DISCORD_OAUTH_CLIENT_ID` and `DISCORD_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Discord. |
| Zoom (`zoom`) | OAUTH | 3 read | api.zoom.us | **Setup required** | `ZOOM_OAUTH_CLIENT_ID` and `ZOOM_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Zoom. |
| Telegram Bot (`telegram`) | Token | 1 read, 1 write (`send_message`, needs approval) | per-credential | **Available** (per-person token) | Each person pastes a credential they create at the service; checked with a real call before saving. |
| GitLab (`gitlab`) | OAUTH | 4 read | gitlab.com | **Setup required** | `GITLAB_OAUTH_CLIENT_ID` and `GITLAB_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at GitLab. |
| Bitbucket (`bitbucket`) | OAUTH | 3 read | api.bitbucket.org | **Setup required** | `BITBUCKET_OAUTH_CLIENT_ID` and `BITBUCKET_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Bitbucket. |
| Jira (`jira`) | OAUTH | 3 read, 1 write (`add_comment`, needs approval) | api.atlassian.com | **Setup required** | `ATLASSIAN_OAUTH_CLIENT_ID` and `ATLASSIAN_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Atlassian. |
| Linear (`linear`) | OAUTH | 3 read, 1 write (`create_issue`, needs approval) | api.linear.app | **Setup required** | `LINEAR_OAUTH_CLIENT_ID` and `LINEAR_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Linear. |
| Notion (`notion`) | OAUTH | 2 read, 1 write (`append_text`, needs approval) | api.notion.com | **Setup required** | `NOTION_OAUTH_CLIENT_ID` and `NOTION_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Notion. |
| Trello (`trello`) | Token | 3 read, 1 write (`add_card`, needs approval) | api.trello.com | **Available** (per-person token) | Each person pastes a credential they create at the service; checked with a real call before saving. |
| Asana (`asana`) | OAUTH | 3 read | app.asana.com | **Setup required** | `ASANA_OAUTH_CLIENT_ID` and `ASANA_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Asana. |
| monday.com (`monday`) | OAUTH | 2 read | api.monday.com | **Setup required** | `MONDAY_OAUTH_CLIENT_ID` and `MONDAY_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at monday.com. |
| ClickUp (`clickup`) | OAUTH | 4 read | api.clickup.com | **Setup required** | `CLICKUP_OAUTH_CLIENT_ID` and `CLICKUP_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at ClickUp. |
| Airtable (`airtable`) | OAUTH | 3 read | api.airtable.com | **Setup required** | `AIRTABLE_OAUTH_CLIENT_ID` and `AIRTABLE_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Airtable. |
| Figma (`figma`) | OAUTH | 2 read | api.figma.com | **Setup required** | `FIGMA_OAUTH_CLIENT_ID` and `FIGMA_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Figma. |
| Canva (`canva`) | OAUTH | 1 read | api.canva.com | **Setup required** | `CANVA_OAUTH_CLIENT_ID` and `CANVA_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Canva. |
| WordPress.com (`wordpress`) | OAUTH | 2 read, 1 write (`create_draft`, needs approval) | public-api.wordpress.com | **Setup required** | `WORDPRESS_OAUTH_CLIENT_ID` and `WORDPRESS_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at WordPress.com. |
| HubSpot (`hubspot`) | OAUTH | 3 read | api.hubapi.com | **Setup required** | `HUBSPOT_OAUTH_CLIENT_ID` and `HUBSPOT_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at HubSpot. |
| Salesforce (`salesforce`) | OAUTH | 3 read | login.salesforce.com | **Setup required** | `SALESFORCE_OAUTH_CLIENT_ID` and `SALESFORCE_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Salesforce. |
| Pipedrive (`pipedrive`) | OAUTH | 3 read | api.pipedrive.com | **Setup required** | `PIPEDRIVE_OAUTH_CLIENT_ID` and `PIPEDRIVE_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Pipedrive. |
| Shopify (`shopify`) | Token | 3 read | per-credential | **Available** (per-person token) | Each person pastes a credential they create at the service; checked with a real call before saving. |
| Dropbox (`dropbox`) | OAUTH | 3 read | api.dropboxapi.com | **Setup required** | `DROPBOX_OAUTH_CLIENT_ID` and `DROPBOX_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Dropbox. |
| Box (`box`) | OAUTH | 3 read | api.box.com | **Setup required** | `BOX_OAUTH_CLIENT_ID` and `BOX_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Box. |
| Google Workspace (`google-workspace`) | OAUTH | 16 read | openidconnect.googleapis.com | **Available** | Google accepted client ID, redirect URI and every scope before sign-in (checked 2026-12-06). After sign-in, Gmail API, Google Drive API, Google Docs API, Google Sheets API, Google Slides API, Google Calendar API, People API, Google Tasks API are probed; any that are off are named. |
| Microsoft 365 (`microsoft-365-suite`) | OAUTH | 23 read | graph.microsoft.com | **Setup required** | `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` not set in Vercel. Needs an OAuth app created at Microsoft Entra. |

## What is needed to make the remaining connectors Available

For each **Setup required** connector, an administrator:

1. Creates an OAuth app in the provider's developer console.
2. Registers the redirect URI `https://approx-ai.vercel.app/api/connectors/oauth/callback`.
3. Adds the two variables shown in the table to Vercel (Production).

The app shows the exact scopes and steps on each connector's page. No code change is needed. Then the admin presses **Verify server setup**. This can't be done from here: it requires accounts at each provider, and new credentials are never invented.

After the 27 setup-required connectors are configured, each one still needs a person to sign in once. Only then can its tools be proven against a real account.

## Not verifiable without a signed-in account

- Whether the Drive, Gmail, Calendar, Docs, Sheets, Slides, People and Tasks APIs are enabled in Google Cloud project 675179225441. Google only answers this to a request made with a user's token.
- The probes now answer it automatically at the first sign-in, and on every *Check / Retry connection*.
- Meet is already known to be disabled.
