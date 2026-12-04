# Google Meet integration

Approx reads meetings from **Google's official Meet REST API v2**, using the signed-in person's own Google account,
connected with **server-side OAuth 2.0** (authorization code + PKCE). It does **not** use the Meet Media API
(which Google shuts down on 15 January 2027), browser automation, DOM scraping or any hidden endpoint.

## What works

| Capability | How | State shown in Settings → Google Meet |
|---|---|---|
| Connect / disconnect a Google account | OAuth 2.0, `openid email meetings.space.readonly` only | **Google Account Connected** — only after the token exchange *and* a real userinfo call succeed |
| Test connection | A real `conferenceRecords.list` call | **Meeting Assistant Available** — only after a passed test for the current connection |
| Link a meeting | Meet link or code is validated (`meet.google.com/xxx-xxxx-xxx`), then `spaces.get` | **Meeting Linked** |
| Participants, meeting end | `conferenceRecords.list` (filter by meeting code), `participants.list` | Meeting page |
| Transcript | `transcripts.list`, `transcripts.entries.list` (all pages) | **Transcript Available** — once Google has generated it |
| Summary, decisions, action items | The meeting's agent (or Approx) summarises the transcript | Saved as a Markdown report in Approx Work and posted in the agent's chat |
| Disconnect | Google `oauth2/revoke` + local token deletion | — |

Access tokens are refreshed on the server with the refresh token; if Google refuses a refresh, the account is marked
**Expired** and the person is asked to reconnect. Tokens are encrypted at rest (AES-256-GCM, `APPROX_CONNECTOR_KEY`)
and are never sent to the browser or written to logs.

## What does not work (and is shown as "Not supported")

* **Live audio** — no supported Google API gives a third-party agent the audio of a meeting. The Meet Media API was a
  developer preview and is being shut down on 2027-01-15.
* **Live speaking** — no supported Google API lets an agent speak in a meeting.
* **Live notes during the meeting** — the REST API provides the transcript only after Google has generated it
  (shortly after the meeting or after transcription is stopped). Live updates through the Google Workspace Events API
  need a Google Cloud Pub/Sub topic and subscription; that is not set up, so Approx checks Google Meet every 30 seconds
  while the assistant is active (participants and end of meeting) and reads the transcript afterwards.
* Approx never claims to have joined a meeting. Starting the assistant requires the person to confirm that everyone
  in the meeting has been told an AI assistant will process the transcript.

## Google Cloud Console setup

1. Create (or pick) a Google Cloud project.
2. **APIs & Services → Library**: enable **Google Meet REST API**.
3. **APIs & Services → OAuth consent screen**: app name *Approx AI*, support e-mail, authorised domain
   `approx-ai.vercel.app`, privacy-policy and terms URLs. Add the scopes
   `openid`, `.../auth/userinfo.email` and `https://www.googleapis.com/auth/meetings.space.readonly`.
   While the app is in **Testing**, add the Google accounts that may connect as test users.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**:
   * Authorised redirect URI: `https://approx-ai.vercel.app/api/connectors/oauth/callback`
5. In Vercel (Project → Settings → Environment Variables), set — never in the source code or chat:
   * `GOOGLE_CLIENT_ID` — the client ID from step 4 (if `GOOGLE_CLIENT_ID` already lists sign-in client IDs,
     put the web client first, or use `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` instead)
   * `GOOGLE_CLIENT_SECRET` — the client secret from step 4
   * `GOOGLE_REDIRECT_URI` — exactly the redirect URI from step 4
   * `APPROX_CONNECTOR_KEY` — already set if other connectors are used
6. Redeploy, open **Settings → Google Meet → Connect Google account**, then **Test connection**.

### Verification needed for production

`meetings.space.readonly` is a **sensitive** scope. Until Google verifies the app, only the test users from step 3
can connect, and they see Google's "unverified app" warning. Submit the consent screen for verification
(OAuth consent screen → Publish app → Prepare for verification) before opening the feature to everyone.

### Limits of the Meet API

* Conference records, participants and transcripts are available for meetings the connected account organised (or
  can see within its Google Workspace). Other meetings return 403/404, which Approx explains on the meeting page.
* Transcripts exist only if transcription was turned on in the meeting (a Google Workspace edition that supports
  transcripts is required).

## Server endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/meet/status` | Configuration, account, last test and the six capability states |
| POST | `/api/meet/test` | Real Meet API call; records the result |
| POST | `/api/connectors/google-meet/connect` | Start OAuth (returns Google's authorisation URL) |
| GET | `/api/connectors/oauth/callback` | OAuth callback (state + PKCE checked, token verified) |
| DELETE | `/api/connectors/google-meet` | Revoke at Google and delete tokens |
| GET/POST | `/api/meetings` | List / link meetings (`{url, title?, agent_id?}`) |
| GET/PATCH/DELETE | `/api/meetings/:id` | Read, change agent/title, remove |
| POST | `/api/meetings/:id/sync` | Read the conference record, participants and transcript state |
| POST | `/api/meetings/:id/assistant` | `start` (needs `consent: true`), `pause`, `resume`, `stop` |
| POST | `/api/meetings/:id/summarize` | Transcript → summary, decisions, action items → Approx Work + agent chat |
| GET | `/api/meetings/:id/artifacts` | Transcript and recording documents from Google |
