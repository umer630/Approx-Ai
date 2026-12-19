#!/usr/bin/env bash
# Signed-in startup test on a real emulator, against the local backend (local-backend.mjs, reached at 10.0.2.2).
# Drives the real UI with uiautomator + adb input. Every case also checks: process alive, no ANR, no crash.
#   session-test.sh <apk> <out-dir> <label> <backend-state-dir>
#  1 sign-in         type email + password, tap Sign in → home (neutral greeting: Good morning / afternoon / evening / Hello)
#  2 saved-session   cold start with the saved session (Keystore decrypt + /me + models + settings) → home
#  3 server-503      server answers 503 → "Can't reach Approx AI" + Try again (not stuck on the splash); recover
#  4 server-hang     server accepts but never answers → "Still connecting…" within ~12 s, app responsive; recover
#  5 offline         airplane mode with a saved session → "You're offline" + Try again; recover when back online
#  6 back-and-wait   leave with Back, wait past the background-check timer → the process must not crash
set -u
APK=$1; OUT=$2; LABEL=$3; ST=$4; PKG=com.approxtech.ai
R="$OUT/$LABEL-session"; mkdir -p "$R"; fail=0
note() { echo "[$LABEL session] $*" | tee -a "$R/summary.txt"; }
EMAIL=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['email'])" "$ST/account.json")
PASS=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['password'])" "$ST/account.json")
mode() { echo "$1" > "$ST/mode"; }
dump() { adb shell rm -f /sdcard/ui.xml >/dev/null 2>&1; adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml 2>/dev/null | tr -d '\r' > "$R/ui.xml"; }
texts() { grep -oE '(text|content-desc)="[^"]+"' "$R/ui.xml" 2>/dev/null | sed -E 's/^[a-z-]+=//' | head -30 | tr '\n' ' '; }
# wait_for <regex> <seconds>: poll the screen; prints the seconds it took; 1 if it never appeared.
wait_for() { local re=$1 t=$2 s=$(date +%s)
  while [ $(( $(date +%s) - s )) -lt "$t" ]; do dump; if grep -qE "$re" "$R/ui.xml"; then echo $(( $(date +%s) - s )); return 0; fi; sleep 1; done; return 1; }
# center <attr> <regex> [index]: centre of the matching node that is on screen (from the last dump).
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
start() { adb shell am start -W -n $PKG/.MainActivity 2>&1 | tr -d '\r' | grep -E "TotalTime" | tr -d ' '; }
health() {   # <case>
  local c=$1 pid; pid=$(adb shell pidof $PKG | tr -d '\r')
  adb logcat -d > "$R/$c-logcat.txt"; adb exec-out screencap -p > "$R/$c-screen.png" 2>/dev/null
  [ -z "$pid" ] && { note "$c: FAIL — process not running"; fail=1; }
  grep -q "ANR in $PKG" "$R/$c-logcat.txt" && { note "$c: FAIL — ANR"; grep -A12 "ANR in $PKG" "$R/$c-logcat.txt" | head -20; fail=1; }
  if grep -A3 "FATAL EXCEPTION" "$R/$c-logcat.txt" | grep -q "Process: $PKG"; then note "$c: FAIL — crash"; grep -A25 "FATAL EXCEPTION" "$R/$c-logcat.txt" | head -40; fail=1; fi
  grep -E "Skipped [0-9]{2,} frames" "$R/$c-logcat.txt" | head -3 | sed "s/^/[$LABEL session] $c: /"
}
fields() { python3 - "$R/ui.xml" <<'PY'
import sys, xml.etree.ElementTree as ET
try: print(' | '.join('%s[%s]focused=%s' % (n.get('class').split('.')[-1], n.get('text'), n.get('focused')) for n in ET.parse(sys.argv[1]).iter('node') if 'EditText' in n.get('class', '')))
except Exception as e: print('no dump', e)
PY
}
diag() {   # what the server saw and what the app logged
  echo "[$LABEL session] $1: local backend log (last 15):"; tail -15 "$ST/../local-backend.log" 2>/dev/null | sed "s/^/[$LABEL session] $1:   be: /"
  local apid; apid=$(adb shell pidof $PKG | tr -d '\r')
  [ -n "$apid" ] && adb logcat -d --pid="$apid" 2>/dev/null | grep -vE " (V|D) " | tail -20 | sed "s/^/[$LABEL session] $1:   app: /"
  echo "[$LABEL session] $1: on screen: $(texts)"
}
# Close the soft keyboard (adjustResize hides the rest of the form behind it). Back is sent only while the keyboard is
# showing, where the keyboard consumes it — never to the app.
hide_ime() { sleep 1
  if adb shell dumpsys input_method 2>/dev/null | tr -d '\r' | grep -qE "mInputShown=true|mIsInputViewShown=true|isInputViewShown=true"; then adb shell input keyevent KEYCODE_BACK; sleep 1; fi; }
cold() { adb shell am force-stop $PKG; adb logcat -c; note "$1: launch $(start)"; }
expect() {   # <case> <regex> <seconds> <what>
  local took; if took=$(wait_for "$2" "$3"); then note "$1: PASS — $4 after ${took}s"; else note "$1: FAIL — $4 not shown within $3s; on screen: $(texts)"; fail=1; diag "$1"; return 1; fi
}

adb uninstall $PKG >/dev/null 2>&1
adb install "$APK" > "$R/install.txt" 2>&1 || { note "INSTALL FAILED: $(cat "$R/install.txt")"; exit 1; }
mode ok

# 1 — real sign-in through the UI
cold sign-in
if expect sign-in 'text="Sign in"' 40 "sign-in screen (UI idle, inspectable)"; then
  tap class android.widget.EditText 0 && adb shell input text "$EMAIL"; hide_ime
  dump; note "sign-in: after email: $(fields)"
  tap class android.widget.EditText 1 && adb shell input text "$PASS"; hide_ime
  dump; note "sign-in: after password: $(fields)"
  for i in 1 2 3 4; do dump; if xy=$(center text 'Sign in'); then note "sign-in: tapping Sign in at $xy"; adb shell input tap $xy; break; fi; adb shell input swipe 540 1400 540 500 300; done
  sleep 3; dump; note "sign-in: 3 s after tapping: $(texts)"
  expect sign-in '(Good (morning|afternoon|evening)|Hello)(, |"|<)' 40 "home screen with the greeting" || diag sign-in
fi
health sign-in

# 2 — cold start with the saved session
cold saved-session; expect saved-session '(Good (morning|afternoon|evening)|Hello)(, |"|<)' 25 "home restored from the saved session"; health saved-session

# 3 — server error at startup
mode 503; cold server-503
expect server-503 'reach Approx AI' 25 "server-problem screen"; grep -q 'text="Try again"' "$R/ui.xml" || { note "server-503: FAIL — no Try again"; fail=1; }
health server-503
mode ok; dump; tap text 'Try again'; expect server-503 '(Good (morning|afternoon|evening)|Hello)(, |"|<)' 30 "recovered after Try again"; health server-503-recover

# 4 — server accepts the connection but never answers
mode hang; cold server-hang
expect server-hang 'Still connecting' 25 "\"Still connecting…\" instead of a frozen splash"
adb shell input keyevent KEYCODE_UNKNOWN; sleep 6; health server-hang
mode ok; dump; tap text 'Try again'; expect server-hang '(Good (morning|afternoon|evening)|Hello)(, |"|<)' 30 "recovered after Try again"; health server-hang-recover

# 5 — no network at all, with a saved session
adb shell cmd connectivity airplane-mode enable >/dev/null 2>&1; adb shell svc wifi disable; adb shell svc data disable; sleep 3
cold offline; expect offline "You.{1,8}re offline" 25 "offline screen"; health offline
adb shell cmd connectivity airplane-mode disable >/dev/null 2>&1; adb shell svc wifi enable; adb shell svc data enable; sleep 8
dump; tap text 'Try again'; expect offline '(Good (morning|afternoon|evening)|Hello)(, |"|<)' 40 "recovered when back online"; health offline-recover

# 6 — leave with Back, the process stays cached; the background-check timer (15 s) must not crash it
adb logcat -c; adb shell input keyevent KEYCODE_BACK; sleep 25
adb logcat -d > "$R/back-and-wait-logcat.txt"
if grep -A3 "FATAL EXCEPTION" "$R/back-and-wait-logcat.txt" | grep -q "Process: $PKG"; then note "back-and-wait: FAIL — crash after leaving"; grep -A25 "FATAL EXCEPTION" "$R/back-and-wait-logcat.txt" | head -40; fail=1
else note "back-and-wait: PASS — no crash 25 s after leaving"; fi

note "RESULT: $([ $fail = 0 ] && echo PASS || echo FAIL)"
exit $fail
