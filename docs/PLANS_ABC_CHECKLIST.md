# Plans A, B and C — what is still needed to make them really work

Status as of 11 December 2026, production commit `28fd3bb`. Settings were checked by name only (values are never
read), through the protected `config_status` report of the maintenance-pump workflow.

**Status words used here**

- **Deployed:** the code is on production.
- **Configured:** the setting exists on Vercel. That is not the same as working.
- **Verified:** a real test with real people or real services passed.

None of the three plans is verified yet. Every test so far ran locally, with stand-ins for the AI models and speech
providers (the Plan A local test used a real local LiveKit server).

Where settings go:

- Vercel: https://vercel.com/umer630/approx-ai/settings/environment-variables. Every change needs **Deployments →
  ⋯ → Redeploy** before it takes effect.
- A random key: generate 40 or more letters and digits with a password manager. Never paste one into a chat.

---

## Plan A — Voice Rooms (people and agents talking in one live audio room)

| Item | Status now | Where to get it | Where it goes | Cost |
|---|---|---|---|---|
| `LIVEKIT_URL` (starts with `wss://`) | **missing** | https://cloud.livekit.io → create a project → Settings → Keys | Vercel | LiveKit Cloud free plan with monthly limits; above them, paid (https://livekit.io/pricing) |
| `LIVEKIT_API_KEY` | **missing** | same page | Vercel | — |
| `LIVEKIT_API_SECRET` | **missing** | same page (shown once) | Vercel | — |
| `VOICE_WORKER_KEY` | **missing** | you create it (random key) | Vercel **and** the worker computer | free |
| Speech-to-text and agent voices | configured | uses `GEMINI_API_KEY` unless `STT_KEY` / `TTS_KEY` are set (`VOICE_TTS=espeak` for free robot voices) | Vercel | Gemini usage-based (https://ai.google.dev/pricing) |
| Voice worker (`services/voice-worker`) | **not running** | runs on an always-on computer: your own PC that never sleeps, or a small cloud server/container | that computer: `APPROX_API_URL=https://approx-ai.vercel.app`, `VOICE_WORKER_KEY=<same>`, then `npm ci` and `npm start` (Node 20+) | $0 on your own PC; a small cloud server usually costs a few dollars a month |

**What you do**

1. Create the LiveKit project.
2. Add the 4 settings on Vercel and redeploy.
3. Install Node 20+ on the worker computer, copy `services/voice-worker`, set the two variables, and run
   `npm ci` then `npm start`.

**Real functional tests (all still to do)**

1. Admin → API Health: "Voice Rooms" shows **Configured**, then **Running** within 3 minutes of starting the worker.
2. Two people on two devices join one room and hear each other.
3. Each person agrees to transcription. A spoken sentence appears in the transcript under the right name.
4. Name an agent ("Ana, …"): the agent answers aloud. Start talking while it speaks: it stops (interruption).
5. Leave the room: the browser's microphone light turns off, and the notes are saved.
6. Stop the worker: within a few minutes, the app no longer says the agents are present.

## Plan B — Google Meet Agent (agents join a Meet call as one visible guest)

| Item | Status now | Where to get it | Where it goes | Cost |
|---|---|---|---|---|
| `MEET_BOT_KEY` | **missing** | you create it (random key) | Vercel **and** the Meet-agent computer | free |
| Google Cloud project, OAuth app or Meet API | **not needed** | — the agent joins like a normal guest through a browser, and the host admits it | — | free |
| A Google account for the agent (optional) | your choice | any Google account you control; `npm run login` signs it in once (kept in `./profile`) | the Meet-agent computer | free |
| Meet agent (`services/meet-agent`) | **not running** | your own computer (Windows, macOS or Linux) with Node 20+ | `npm install`, `npx playwright install chromium`, then `APPROX_URL=https://approx-ai.vercel.app` and `MEET_BOT_KEY=<same>`, then `npm start` | $0 |
| Agents' replies (text model) | configured (`GEMINI_API_KEY`) | — | Vercel | Gemini usage-based |

**What you do**

1. Create the key, add `MEET_BOT_KEY` on Vercel and redeploy.
2. Install and start the agent on your computer.
3. Keep that computer on during meetings.

**Real functional tests (all still to do)**

1. Admin → API Health: "Meet agent" shows **Running**.
2. In the Approx meeting panel, paste a real Meet link, read and accept the disclosure, and ask the agents to join.
3. In Meet, "Approx (AI agents)" asks to join. Its microphone and camera are off, and **the host admits it**. It does
   not get in without being admitted.
4. The disclosure message appears in the Meet chat. Live captions arrive in the Approx panel with speakers' names.
5. Say "Ana, …": Ana's reply appears in the Meet chat.
6. Click **Remove from the call** in Approx: the agent leaves Meet. Also test: the host removes it in Meet, and the
   panel shows it has left.

## Plan C — Multi-agent meeting panel (agents listen, discuss and answer in Approx)

| Item | Status now | Where to get it | Where it goes | Cost |
|---|---|---|---|---|
| Text model for the agents | configured (`GEMINI_API_KEY`, or `GAGA_API_KEY`) | https://aistudio.google.com/apikey | Vercel | Gemini usage-based; each agent reply is one model call |
| Speech-to-text | configured (`STT_KEY`, or the model key) | same | Vercel | usage-based |
| Agent voices | configured (`TTS_KEY`, or the model key; `VOICE_TTS=espeak` is free) | same | Vercel | usage-based |
| Worker or extra server | **not needed** | — runs in the browser and on Vercel | — | — |

**What you do:** nothing to configure. Only the real tests remain. They need a signed-in user, which works now that
Maintenance Mode is off.

**Real functional tests (all still to do)**

1. Open a meeting with 2–3 agents. Allow the microphone and say a sentence: it appears in the transcript.
2. Ask an agent by name: a sensible reply appears, and it is spoken aloud.
3. Ask "everyone": several agents answer one at a time, without talking over each other.
4. Talk while an agent is speaking: it stops (interruption).
5. Press **Stop**: the microphone light turns off and no more audio is sent.
6. Admin → Usage: the meeting's model calls appear, so you can see what one meeting costs.

---

## Monthly cost summary

| Setup | Fixed cost | Usage cost |
|---|---|---|
| Today (no workers) | $0 | Gemini calls for chat and Plan C |
| + Plan B | $0 (your computer) | Gemini calls for agent replies |
| + Plan A | $0 on your own always-on PC, or a few dollars a month for a small server; LiveKit free plan | Gemini speech and voice calls; LiveKit if you go over the free plan |

Look up current prices before relying on them: https://livekit.io/pricing and https://ai.google.dev/pricing. Set a
spending limit on the Gemini key (Google AI Studio → billing) before real tests.
