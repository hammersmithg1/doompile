#!/bin/bash
# Keep the job's disposable simulator busy while Actions restores the shell.
# XCTest may run only after this exact simulator has accepted the local fixture.
set -euo pipefail

simulator=${PREVIEW_SIMULATOR:?}
state="${RUNNER_TEMP:?}/doompile-photo-$simulator"

case "${1:-}" in
  start)
    mkdir "$state"
    nohup bash "$0" prepare </dev/null >"$state/output" 2>&1 &
    echo "$!" >"$state/pid"
    ;;
  prepare)
    trap 'echo "$?" >"$state/result"' EXIT
    xcrun simctl bootstatus "$simulator" -b
    xcrun simctl addmedia "$simulator" apps/web/public/brand/app-192.png
    ;;
  check)
    worker=$(cat "$state/pid")
    while [ ! -s "$state/result" ] && kill -0 "$worker" 2>/dev/null; do
      sleep 1
    done
    cat "$state/output"
    if [ ! -s "$state/result" ] || [ "$(cat "$state/result")" != 0 ]; then
      echo "Could not seed the selected Simulator's photo library." >&2
      exit 1
    fi
    ;;
  *) exit 2 ;;
esac
