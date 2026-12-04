#!/usr/bin/env bash
# Real launch test on an Android emulator/device (adb): install the APK, cold-start it like a tap on the icon,
# keep it running, and collect the evidence — process alive, ANR, FATAL EXCEPTION, startup time, what is on screen.
#   launch-test.sh <apk> <out-dir> <label>
set -u
APK=$1; OUT=$2; LABEL=$3; PKG=com.approxtech.ai
mkdir -p "$OUT"; R="$OUT/$LABEL"; mkdir -p "$R"
fail=0
note() { echo "[$LABEL] $*" | tee -a "$R/summary.txt"; }
adb root >/dev/null 2>&1 || true
adb install -r "$APK" > "$R/install.txt" 2>&1 || { note "INSTALL FAILED: $(cat "$R/install.txt")"; exit 1; }
run_case() {   # $1 = case name, $2 = seconds to keep running
  local c=$1 secs=$2
  adb shell am force-stop $PKG; adb logcat -c; adb shell rm -rf /data/anr/* >/dev/null 2>&1
  local t=$(adb shell am start -W -n $PKG/.MainActivity 2>&1 | tr -d '\r')
  echo "$t" > "$R/$c-am-start.txt"
  note "$c: launch $(echo "$t" | grep -E 'Status|TotalTime|WaitTime' | tr '\n' ' ')"
  # Responsiveness probe while it runs: input events must be handled (an ANR fires if the main thread is blocked 5 s).
  for i in $(seq 1 "$secs"); do sleep 1; [ $((i % 4)) -eq 0 ] && adb shell input keyevent KEYCODE_UNKNOWN >/dev/null 2>&1; done
  local pid=$(adb shell pidof $PKG | tr -d '\r')
  adb logcat -d > "$R/$c-logcat.txt"
  adb shell dumpsys activity processes > "$R/$c-processes.txt" 2>&1
  adb exec-out screencap -p > "$R/$c-screen.png" 2>/dev/null
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && adb pull /sdcard/ui.xml "$R/$c-ui.xml" >/dev/null 2>&1
  adb pull /data/anr "$R/$c-anr" >/dev/null 2>&1
  local texts=$(grep -o 'text="[^"]\+"' "$R/$c-ui.xml" 2>/dev/null | head -12 | sed 's/text=//' | tr '\n' ' ')
  note "$c: on screen after ${secs}s → $texts"
  if [ -z "$pid" ]; then note "$c: FAIL — process is not running after ${secs}s"; fail=1; else note "$c: process alive (pid $pid)"; fi
  if grep -q "ANR in $PKG" "$R/$c-logcat.txt"; then note "$c: FAIL — ANR"; grep -A12 "ANR in $PKG" "$R/$c-logcat.txt" | head -30 | tee -a "$R/summary.txt"; fail=1; fi
  if grep -q "FATAL EXCEPTION" "$R/$c-logcat.txt"; then note "$c: FAIL — crash"; grep -A25 "FATAL EXCEPTION" "$R/$c-logcat.txt" | head -40 | tee -a "$R/summary.txt"; fail=1; fi
  grep -E "Skipped [0-9]+ frames|StrictMode|Choreographer" "$R/$c-logcat.txt" | grep -i "$PKG\|Skipped" | head -5 | tee -a "$R/summary.txt"
  [ -z "$texts" ] && { note "$c: FAIL — nothing visible on screen"; fail=1; }
}
run_case online-cold 25
run_case online-relaunch 15
# No network: the app must show a connection message, not freeze.
adb shell svc wifi disable; adb shell svc data disable; adb shell cmd connectivity airplane-mode enable >/dev/null 2>&1
run_case offline 20
adb shell cmd connectivity airplane-mode disable >/dev/null 2>&1; adb shell svc wifi enable; adb shell svc data enable
note "RESULT: $([ $fail = 0 ] && echo PASS || echo FAIL)"
exit $fail
