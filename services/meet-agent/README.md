# Approx Meet agent (Google Meet Agent One)

Brings a meeting's Approx agents into a Google Meet call as **one visible participant** named
**"Approx (AI agents)"**, only when the meeting owner asks for it in the Approx meeting panel and agrees to the disclosure.

What it does:
- Opens the Meet link, gives the name "Approx (AI agents)" when Meet asks for one, turns off its microphone and camera,
  and clicks **Ask to join** or **Join now**. **The host must admit it**, as with any guest.
- Turns on Meet's live captions. Each finished caption line is sent to Approx with the speaker name Meet shows.
  The meeting's agents answer when they are named, or when someone says "everyone".
- Posts this disclosure in the Meet chat when it joins: *"Hello. Approx AI agents joined at the host's request…"*
- Posts the agents' shared replies in the Meet chat as `Ana: …`. Replies to questions typed in the Approx panel are posted too.
- Leaves when the owner clicks **Remove from the call**, when the meeting is ended in Approx, or when it is removed from
  the call.
- Reports its real state every few seconds. The panel shows "Joined Google Meet" only while those reports come in.

What it does **not** do:
- It does not speak aloud in Meet.
- It does not record audio.
- It does not join without the owner's request and consent.
- It does not get around Meet's admission or sign-in rules.

## Setup (on a machine you control)

1. Install the dependencies (Node 20 or later):

   ```
   npm install
   npx playwright install chromium
   ```

2. Optional: sign the agent in to a Google account you choose. Run `npm run login`, sign in yourself in the window that
   opens, then close it. The profile is saved in `./profile`, which is git-ignored, so keep it private. Without a
   sign-in the agent joins as a guest, and only meetings that allow guests will work.

3. On the Approx server (Vercel), set `MEET_BOT_KEY` to a long random secret.

4. Run the worker with that same key:

   ```
   APPROX_URL=https://approx-ai.vercel.app MEET_BOT_KEY=<the same secret> npm start
   ```

   Google Meet may refuse headless browsers, so the worker opens a window by default. On a server, run it under `xvfb-run`.

If Google changes Meet's page, override the page selectors with `MEET_SELECTORS='{"inCall":"…"}'`. The keys are listed
in `lib.mjs`.

## Tests

- `npm test` runs the unit tests: caption finishing, chat splitting and backoff.
- `node web/test/meet-agent-e2e.cjs` runs the full flow with the real server, this worker and the panel. It uses a
  **stub** Meet page, so it does not prove a join to the real Google Meet.
