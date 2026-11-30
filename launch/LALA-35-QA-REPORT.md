# Lala 3.5 — QA report

Date: 2026-11-30 · Approx commit: see `git log` (this report is committed with the change it describes).

**Status: Lala 3.5 is NOT fixed yet.** The blocker is the Ollama installation on the owner's Windows laptop
(`llama-server binary not found` = the Ollama runtime files are missing). That cannot be repaired from the Approx
cloud environment, which has no access to the laptop. Approx now reports this error honestly and recovers automatically
once Ollama works. Every item below that needs the laptop is **NOT EXECUTED** until the owner runs the steps at the end.

Legend: PASS / FAIL / BLOCKED / NOT EXECUTED. "Mock" = automated test against a local stand-in that speaks Ollama's
HTTP API — it proves Approx's behaviour, never that the real model works.

| Item | Real (owner's laptop) | Mock (automated) | Notes |
|---|---|---|---|
| Ollama version | NOT EXECUTED | — | Owner previously reported ~0.40.x |
| Ollama executable | NOT EXECUTED | — | `node approx-device.mjs doctor` prints every `ollama` on PATH, `llama-server` and the runtime dir |
| Ollama server | NOT EXECUTED | PASS | Agent reports reachable/version/models |
| Base model (`phi4-mini`) | NOT EXECUTED | — | Must generate before Lala can |
| Lala model (`lala-3.5`) exists | NOT EXECUTED | — | Owner reported it was created from `phi4-mini` |
| Modelfile | NOT EXECUTED | — | Check with `ollama show lala-3.5 --modelfile` |
| Lala inference | **FAIL** (last owner report: `llama-server binary not found`) | PASS | Real: broken Ollama runtime |
| Approx routing (Lala → local Ollama) | NOT EXECUTED | PASS | Chat answered by Lala 3.5 via the device agent; never sent to another provider when Lala is Ready |
| Device agent | NOT EXECUTED | PASS | Self-check = real generation; reports Ollama's exact error |
| UI readiness (Ready = real inference) | NOT EXECUTED | PASS | Ready only after `LALA_35_OLLAMA_OK` through the whole chain |
| Broken runtime reported with exact error | — | PASS | Simulated `llama-server binary not found` → status **Error** with that text |
| Offline test (Ollama/agent stopped → Unavailable) | NOT EXECUTED | PASS | Old Ready proof is cleared |
| Recovery test (back → Ready after a NEW real check) | NOT EXECUTED | PASS | Automatic check through the chain; agent retries a failed self-check after 60 s |

## What changed in Approx (this commit)
- **Device agent** (`web/tools/approx-device.mjs`)
  - `doctor`: Ollama path(s), version, `llama-server` / runtime dir, server, installed models, real generations
    (`phi4-mini`, `lala-3.5`).
  - Self-check: a real `Reply exactly with: LALA_35_OLLAMA_OK` generation of the mapped model, sent with the heartbeat,
    including Ollama's exact error text. Repeated every 10 min, or 1 min after a failure.
  - Starts `ollama serve` once if Ollama is not answering (at most every 5 min, never a second server;
    `APPROX_OLLAMA_AUTOSTART=0` turns it off).
- **Backend** (`backend/src/providers/ollama.js`, `routes/hub.js`, `routes/modelrouter.js`, `models.js`)
  - Ready only after the exact-reply check passes through backend → agent → Ollama → model → back. It is queued
    automatically when Lala is reachable but not proven.
  - An outage clears the proof; the self-check error wins until a newer real check succeeds. A new model mapping
    needs a new check.
  - Status words in the model list and admin: **Not Installed · Starting · Checking · Ready · Unavailable · Error**.
  - Model id stays `lala-3.5`, name "Lala 3.5"; Nick 4.8 / Hike 6.5 / Sona 9.0 / FAB 100X / FAB 500X unchanged.

## Automated tests run for this change
backend 191 pass / 0 fail / 3 skipped (incl. `lala.test.js`: mapping → automatic check → Ready; broken runtime →
Error with exact text → recovery; outage clears proof) · web regression 254/254 · Android Robolectric 7/7 (picker shows
"Lala 3.5 — Unavailable · Training: Trained") · Vercel simulation 13/13.

## Owner steps on the Windows laptop (PowerShell)
1. Find every Ollama on PATH (a stale or partial copy can shadow the real install):
   ```
   Get-Command ollama -All
   where.exe ollama
   ollama --version
   ```
   A normal per-user install has `ollama.exe` and a `lib\ollama\` folder (with `llama-server.exe`) next to it.
   Also check Windows Security → Protection history: antivirus sometimes quarantines `llama-server.exe`.
2. Repair Ollama: quit Ollama (tray icon → Quit), then reinstall over the existing install with the official
   installer from https://ollama.com/download/windows (or `winget install --id Ollama.Ollama -e`).
   Downloaded models live in `%USERPROFILE%\.ollama\models` and are kept by a reinstall. Do not delete that folder.
3. Base model first:
   ```
   ollama run phi4-mini "Reply exactly with: LALA_35_OLLAMA_OK"
   ```
4. Then Lala:
   ```
   ollama list
   ollama show lala-3.5 --modelfile
   ollama run lala-3.5 "Reply exactly with: LALA_35_OLLAMA_OK"
   ```
   If `phi4-mini` works but `lala-3.5` does not, rebuild it from a Modelfile starting with `FROM phi4-mini`:
   `ollama create lala-3.5 -f Modelfile`.
5. Approx side: download the updated agent (Approx Code → Add device shows the command, or
   `Invoke-WebRequest -UseBasicParsing https://approx-ai.vercel.app/tools/approx-device.mjs -OutFile approx-device.mjs`),
   then:
   ```
   node approx-device.mjs doctor
   node approx-device.mjs run
   ```
   Admin → Models → Model router: device + `lala-3.5:latest` → **Use for Lala 3.5**. Status goes
   **Checking → Ready** by itself when the real reply comes back, or **Error** with Ollama's exact message.
6. Send the `doctor` output and the status line from the admin page; this report is then updated with real results.
