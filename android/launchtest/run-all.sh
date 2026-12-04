#!/usr/bin/env bash
# Runs both emulator tests (android-emulator-runner runs each script line in its own shell, so one entry point).
#   run-all.sh <prod-apk> <local-apk> <out> <label> <backend-state-dir> [speech.wav]
set -u
bash "$(dirname "$0")/launch-test.sh" "$1" "$3" "$4"; a=$?
bash "$(dirname "$0")/session-test.sh" "$2" "$3" "$4" "$5"; b=$?
c=0; if [ -n "${6:-}" ]; then bash "$(dirname "$0")/voice-test.sh" "$2" "$3" "$4" "$5" "$6"; c=$?; fi
echo "[$4] launch-test exit $a, session-test exit $b, voice-test exit $c"
[ $a = 0 ] && [ $b = 0 ] && [ $c = 0 ]
