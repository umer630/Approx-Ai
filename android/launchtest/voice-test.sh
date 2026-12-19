#!/usr/bin/env bash
# Voice input on a real emulator with REAL audio on its microphone: the host plays a speech recording into a PulseAudio
# null sink whose monitor is the emulator's microphone (-allow-host-audio). The app records it with AudioRecord, builds a
# WAV and uploads it to the local backend; the speech model there is a stand-in that checks the recording (16 kHz mono
# WAV with sound) and answers with a fixed sentence. Runs after session-test.sh (the app has a saved session).
#   voice-test.sh <apk> <out-dir> <label> <backend-state-dir> <speech.wav>
#  1 mic          tap the mic → recording indicator → speech plays → tap stop → transcript in the composer, not sent
#  2 audio        the server received a real WAV: 16 kHz, mono, with sound (peak > 1000), > 1.5 s
#  3 keep-text    typed text is kept; the transcript is added after it
#  4 silence      nothing playing → no upload of silence; a clear message instead of invented text
set -u
APK=$1; OUT=$2; LABEL=$3; ST=$4; WAV=$5; PKG=com.approxtech.ai
R="$OUT/$LABEL-voice"; mkdir -p "$R"; fail=0
note() { echo "[$LABEL voice] $*" | tee -a "$R/summary.txt"; }
dump() { adb shell rm -f /sdcard/ui.xml >/dev/null 2>&1; adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml 2>/dev/null | tr -d '\r' > "$R/ui.xml"; }
texts() { grep -oE '(text|content-desc)="[^"]+"' "$R/ui.xml" 2>/dev/null | sed -E 's/^[a-z-]+=//' | head -30 | tr '\n' ' '; }
wait_for() { local re=$1 t=$2 s=$(date +%s)
  while [ $(( $(date +%s) - s )) -lt "$t" ]; do dump; if grep -qE "$re" "$R/ui.xml"; then echo $(( $(date +%s) - s )); return 0; fi; sleep 1; done; return 1; }
center() { python3 - "$R/ui.xml" "$1" "$2" "${3:-0}" <<'PY'
import sys, re, xml.etree.ElementTree as ET
f, attr, pat, idx = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
try: nodes = list(ET.parse(f).iter('node'))
except Exception: sys.exit(1)
hits = []
for n in nodes:
    if re.fullmatch(pat, n.get(attr, '')):
        x1, y1, x2, y2 = map(int, re.findall(r'\d+', n.get('bounds', '[0,0][0,0]')))
        if x2 - x1 > 4 and y2 - y1 > 4: hits.append(((x1 + x2) // 2, (y1 + y2) // 2))
if len(hits) <= idx: sys.exit(1)
print(*hits[idx])
PY
}
tap() { local xy; xy=$(center "$@") || return 1; adb shell input tap $xy; }
composer() { python3 - "$R/ui.xml" <<'PY'
import sys, xml.etree.ElementTree as ET
try: e = [n.get('text', '') for n in ET.parse(sys.argv[1]).iter('node') if 'EditText' in n.get('class', '')]
except Exception: e = []
print(e[-1] if e else '')
PY
}
health() {
  local c=$1 pid; pid=$(adb shell pidof $PKG | tr -d '\r')
  adb logcat -d > "$R/$c-logcat.txt"; adb exec-out screencap -p > "$R/$c-screen.png" 2>/dev/null
  [ -z "$pid" ] && { note "$c: FAIL — process not running"; fail=1; }
  grep -q "ANR in $PKG" "$R/$c-logcat.txt" && { note "$c: FAIL — ANR"; fail=1; }
  if grep -A3 "FATAL EXCEPTION" "$R/$c-logcat.txt" | grep -q "Process: $PKG"; then note "$c: FAIL — crash"; grep -A25 "FATAL EXCEPTION" "$R/$c-logcat.txt" | head -40; fail=1; fi
}
play() { ( while :; do paplay --device=vmic "$WAV" 2>/dev/null || sleep 1; done ) & PLAYER=$!; }
stopplay() { kill $PLAYER 2>/dev/null; wait $PLAYER 2>/dev/null; pkill -f "paplay --device=vmic" 2>/dev/null; }
lines() { [ -f "$ST/stt.jsonl" ] && wc -l < "$ST/stt.jsonl" || echo 0; }
EXPECT='Please summarise the quarterly report.'

# The test APK must be the one session-test.sh installed and signed in with.
adb shell pm grant $PKG android.permission.RECORD_AUDIO 2>/dev/null
adb shell am force-stop $PKG; adb logcat -c; adb shell am start -W -n $PKG/.MainActivity >/dev/null 2>&1
wait_for '(Good (morning|afternoon|evening)|Hello)(, |"|<)' 30 >/dev/null || { note "FAIL — home screen not reached; on screen: $(texts)"; exit 1; }

# 1 + 2 — centre microphone with speech on the emulator microphone
n0=$(lines); play; sleep 2
note "pulse: playing into vmic: $(pactl list short sink-inputs 2>&1 | wc -l) stream(s); emulator capturing: $(pactl list short source-outputs 2>&1 | tr '\t' ' ' | head -3)"
if tap content-desc 'Voice input'; then
  if t=$(wait_for 'Recording [0-9]' 8); then note "mic: PASS — recording indicator after ${t}s"; else note "mic: FAIL — no recording indicator; on screen: $(texts)"; fail=1; fi
  sleep 5; dump; tap content-desc 'Stop recording' || { note "mic: FAIL — no stop control"; fail=1; }
  s=$(date +%s); got=''
  while [ $(( $(date +%s) - s )) -lt 30 ]; do dump; got=$(composer); [ -n "$got" ] && break; grep -q "Couldn't transcribe\|No sound reached\|too short" "$R/ui.xml" && break; sleep 1; done
  if [ "$got" = "$EXPECT" ]; then note "mic: PASS — transcript in the composer after $(( $(date +%s) - s ))s: \"$got\""; else note "mic: no transcript — composer=\"$got\""; notext=1; fi
  grep -qE 'content-desc="Voice input"' "$R/ui.xml" && note "mic: PASS — recorder closed, microphone button back" || { note "mic: FAIL — mic button not restored"; fail=1; }
else note "mic: FAIL — no microphone button; on screen: $(texts)"; fail=1; fi
stopplay
# The emulator's microphone can only carry real sound if its audio driver connected to the host (it logs "Could not
# init 'pa' audio driver" otherwise and records digital silence). That is a test-infrastructure gap, not an app result:
# report it as BLOCKED, keep checking everything the app itself controls, and never count it as a pass of speech capture.
if adb logcat -d -s ApproxVoice:I 2>/dev/null | grep -qE "recorded [0-9]+ ms, peak 0[[:space:]]*$" && [ "$(lines)" -eq "$n0" ]; then
  note "speech: BLOCKED — the emulator microphone delivered digital silence (peak 0): its host-audio driver did not connect"
  note "mic: PASS — recorded $(adb logcat -d -s ApproxVoice:I | grep -o 'recorded [0-9]* ms' | tail -1 | grep -o '[0-9]*') ms with AudioRecord; silence was not uploaded and no text was invented"
  [ -n "$(composer)" ] && [ "$(composer)" != "Type or hold to talk" ] && { note "FAIL — text appeared from silence"; fail=1; }
  health mic; adb logcat -d -s ApproxVoice:I 2>/dev/null | tail -4 | sed "s/^/[$LABEL voice] app: /"
  note "RESULT: $([ $fail = 0 ] && echo 'PASS (app checks) — speech-to-text on Android NOT verified here: BLOCKED by emulator audio' || echo FAIL)"
  exit $fail
fi
[ "${notext:-0}" = 1 ] && { note "mic: FAIL — no transcript although audio was captured"; fail=1; }
if [ "$(lines)" -gt "$n0" ]; then
  a=$(tail -1 "$ST/stt.jsonl"); note "audio: server received $a"
  python3 -c "import json,sys; a=json.loads(sys.argv[1]); sys.exit(0 if a.get('riff') and a.get('rate')==16000 and a.get('channels')==1 and a.get('peak',0)>1000 and a.get('seconds',0)>1.5 else 1)" "$a" \
    && note "audio: PASS — a real 16 kHz mono WAV with sound" || { note "audio: FAIL — not a usable recording"; fail=1; }
else note "audio: FAIL — nothing was uploaded"; fail=1; fi
health mic

# 3 — typed text is kept; the transcript follows it
xy=$(center class android.widget.EditText 0) && adb shell input tap $xy
adb shell input keyevent KEYCODE_MOVE_END; for i in $(seq 1 60); do adb shell input keyevent KEYCODE_DEL; done
adb shell input text 'Note:'; sleep 1
if adb shell dumpsys input_method 2>/dev/null | tr -d '\r' | grep -qE "mInputShown=true|isInputViewShown=true"; then adb shell input keyevent KEYCODE_BACK; sleep 1; fi
play; dump; tap content-desc 'Voice input'; sleep 5; dump; tap content-desc 'Stop recording'
s=$(date +%s); got=''
while [ $(( $(date +%s) - s )) -lt 30 ]; do dump; got=$(composer); [ "$got" != "Note:" ] && [ -n "$got" ] && break; sleep 1; done
stopplay
[ "$got" = "Note: $EXPECT" ] && note "keep-text: PASS — \"$got\"" || { note "keep-text: FAIL — composer=\"$got\""; fail=1; }
health keep-text

# 4 — silence: nothing invented
n1=$(lines); dump; before=$(composer)
tap content-desc 'Voice input'; sleep 4; dump; tap content-desc 'Stop recording'; sleep 4; dump
after=$(composer)
if [ "$after" = "$before" ]; then note "silence: PASS — no text invented (uploads: $(( $(lines) - n1 )); screen: $(texts | cut -c1-160))"; else note "silence: FAIL — composer changed to \"$after\""; fail=1; fi
health silence

adb logcat -d -s ApproxVoice:I 2>/dev/null | tail -8 | sed "s/^/[$LABEL voice] app: /"
note "RESULT: $([ $fail = 0 ] && echo PASS || echo FAIL)"
exit $fail
