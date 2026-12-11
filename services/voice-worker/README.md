# Approx voice worker (Voice Rooms)

Long-running Node service that makes agents real participants in Approx voice rooms (LiveKit). Not serverless: run it on
any always-on host (a small VM, Render/Fly/Railway worker, or a container).

## What it does
- Polls the Approx API for open voice rooms (`GET /api/voice-worker/rooms`, header `x-voice-worker-key`).
- Joins each room as a visible **Approx transcriber** (subscribe-only) and one participant per agent (publishes that
  agent's voice).
- Listens to each person's own microphone track — only people who agreed to transcription — cuts phrases with a
  voice-activity detector and posts them to `/api/voice-worker/rooms/:id/heard` (the API transcribes them with that
  person's account name and routes them to the agents).
- Speaks the agents' shared replies one at a time; never over a person; a person speaking interrupts the agent.
- Reports presence so the app shows which agents are really in the room. Audio is never stored.

## Configuration
Server (Vercel) environment: `LIVEKIT_URL` (wss://…), `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `VOICE_WORKER_KEY`
(any long random string), plus the existing model key (speech recognition and agent voices).

Worker environment: `APPROX_API_URL` (e.g. https://approx-ai.vercel.app), `VOICE_WORKER_KEY` (same value), optional
`POLL_MS` (default 3000).

```
cd services/voice-worker && npm ci && npm run check && npm start
```
`npm run check` polls the server once and says in plain words whether it is ready (key accepted, maintenance on,
server not configured, unreachable) — it joins nothing.

### Windows (your own PC as the always-on host, $0)
1. Install Node.js 20+: `winget install OpenJS.NodeJS.LTS`, then open a new PowerShell window.
2. Get the repository (GitHub → Code → Download ZIP, or `git clone`), open PowerShell in `services\voice-worker`.
3. `powershell -ExecutionPolicy Bypass -File .\start-voice-worker.ps1` — it asks for `VOICE_WORKER_KEY` (hidden input),
   installs on first run, runs the check, then starts the worker. Keep the window open (and the PC awake) while rooms
   are in use.

### Verifying from the server side
Admin → API Health → "Voice Rooms (Plan A)" shows: missing variables, **room server connected / rejected / unreachable**
(a real signed request to LiveKit with the configured key and secret), and when the worker last polled.

Until these are set, the app says "Voice rooms are not available on this server yet" and lists what is missing.

## Tests
`npm test` (unit: WAV, resampling, voice detection, floor control/barge-in). End to end with a local LiveKit server,
this worker and two browsers: `LIVEKIT_SERVER=/path/to/livekit-server node web/test/voice-room-e2e.cjs`.
