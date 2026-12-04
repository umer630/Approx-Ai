# Voice input — manual test on a real device

Automated checks cover everything except one thing: a **real microphone on a real phone or computer** speaking to the
**production** speech model. That last step needs a person and a device. Do it once per release.

What is already verified automatically:

| Check | How | Result |
|---|---|---|
| Production speech model transcribes real speech | `GET https://approx-ai.vercel.app/api/voice/selftest` sends a recorded spoken sentence to the production model | PASS (word match 1.0) |
| Web recorder: text goes into the composer, typed text kept, nothing sent, Retry, Record again, microphone released | Real Chromium with a recorded voice on its fake microphone (`web/test/voice-e2e.cjs`), local speech-model stand-in | PASS |
| Android app: recorder, controls, silence never turned into text, no crash or ANR | Android emulators API 29/33/34 (`android/launchtest/voice-test.sh`) | PASS |
| Android: real speech reaching the model | Emulator microphone delivers silence | **BLOCKED — needs a real device** |

Voice is shown as **Ready** only when the self-test above passes. Nothing on this page changes that.

## Before you start

1. Production self-test: open `https://approx-ai.vercel.app/api/voice/selftest` in a browser.
   * Expected: `"status": "pass"` and a `transcript` matching the `expected` sentence.
   * `"unavailable"` means the speech model is not configured on the server; stop and fix that first.
2. Sign in to Approx with your own account (web and the Android app `Approx.apk`).

## A. Web (phone browser and desktop browser)

1. Open a new chat. Type `Note:` in the composer (do not send).
2. Tap the **microphone**. Allow microphone access when the browser asks.
   * Expected: the recorder appears with a running timer and a moving waveform.
3. Say clearly: **"Please summarise the quarterly report for the board meeting on Thursday."** Tap **Stop**.
   * Expected within a few seconds: the composer reads `Note: Please summarise the quarterly report…`.
   * Expected: **nothing is sent** — no new message appears in the chat.
4. Edit a word in the composer, then send it yourself. Expected: the edited text is what is sent.
5. Record again and tap **Cancel** instead of Stop. Expected: no text added; the recorder closes.
6. Record, and while it is recording navigate to **Approx Doc** from the menu.
   * Expected: recording stops. The browser's microphone indicator (tab dot or status bar) turns off within about 2 seconds.
7. Turn on airplane mode, record a few words and tap Stop.
   * Expected: an error with **Retry**.
   * Turn the network back on and tap **Retry**. Expected: the transcript appears, from the same recording.
8. Tap **Record again** on an error. Expected: a new recording starts.
9. Stay silent for 3 seconds and tap Stop. Expected: "No speech was detected" (or "No sound was recorded"), and **no invented text**.

## B. Android app (real phone)

1. Install the signed `Approx.apk` from the latest release and sign in.
2. Repeat A.1–A.5 and A.9 using the microphone button in the composer.
   * The first time, Android asks for microphone permission. Allow it.
3. Deny permission test: Settings → Apps → Approx → Permissions → Microphone → Don't allow. Tap the mic in Approx.
   * Expected: a clear message explaining how to allow the microphone. No crash.
4. Release check: record, then press the Home button.
   * Expected: the green microphone indicator in the status bar disappears within about 2 seconds.
5. Optional, for developers: `adb logcat -s ApproxVoice:I` shows `recorded <ms> ms, peak <n>`.
   * A peak well above 1000 means real sound was captured.

## Reporting

For each step, note **PASS** or **FAIL**, plus the device, OS version and browser. Note the transcript text you got.

* Do not paste account passwords or keys into the report.
* If a step fails, include a screenshot and the time. That time is the key to finding the server log entry.
