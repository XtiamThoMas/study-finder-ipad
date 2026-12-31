#!/bin/bash
# check.sh <www folder> <new output folder>   Runs the app and its checks in an iPad simulator, twice, and takes pictures.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); out=$2; mkdir -p "$out"
bash "$here/build.sh" iphonesimulator "$1" "$out/sim" || exit 1
app=$out/sim/Payload/StudyFinder.app; codesign -s - --force "$app"
id=$(xcrun simctl list devices available -j | python3 -c "
import json,sys;d=json.load(sys.stdin)['devices'];print([x['udid'] for r in sorted(d) if 'iOS' in r for x in d[r] if 'iPad Pro' in x['name'] or 'iPad Air' in x['name']][-1])")
xcrun simctl list devices | grep "$id"; xcrun simctl bootstatus "$id" -b >/dev/null; xcrun simctl install "$id" "$app"; data=$(xcrun simctl get_app_container "$id" app.studyfinder.ipad data)
for run in 1 2; do
  log=$out/run$run.txt; touch "$log"
  xcrun simctl launch --console-pty --terminate-running-process "$id" app.studyfinder.ipad > "$log" 2>&1 & pid=$!
  finished=; seen=0
  for i in $(seq 600); do
    n=$(grep -ac "^SHOT" "$log")
    while [ $seen -lt $n ]; do seen=$((seen+1)); xcrun simctl io "$id" screenshot "$out/$run-$(grep -a "^SHOT" "$log" | sed -n ${seen}p | tr -d '\r' | cut -d' ' -f2).png" >/dev/null 2>&1; touch "$data/tmp/$(grep -a "^SHOT" "$log" | sed -n ${seen}p | tr -d '\r' | cut -d' ' -f2)"; done
    grep -aq "^DONE" "$log" && { finished=1; break; }; kill -0 $pid 2>/dev/null || break; sleep .4
  done
  kill $pid 2>/dev/null; echo "== run $run"; grep -aE "^(PASS|FAIL|INFO|DONE|LOG)" "$log" | tr -d '\r'
  [ "$finished" ] || { echo "STOPPED EARLY"; tail -40 "$log"; find ~/Library/Logs/DiagnosticReports -name "StudyFinder*" -exec head -c 6000 {} \; ; exit 1; }
done
! grep -aq "^FAIL" "$out"/run*.txt
