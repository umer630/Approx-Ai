#!/usr/bin/env bash
# Runs both emulator tests (android-emulator-runner runs each script line in its own shell, so one entry point).
#   run-all.sh <prod-apk> <local-apk> <out> <label> <backend-state-dir>
set -u
bash "$(dirname "$0")/launch-test.sh" "$1" "$3" "$4"; a=$?
bash "$(dirname "$0")/session-test.sh" "$2" "$3" "$4" "$5"; b=$?
echo "[$4] launch-test exit $a, session-test exit $b"
[ $a = 0 ] && [ $b = 0 ]
