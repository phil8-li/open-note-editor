#!/usr/bin/env bash
# Run directly from build-for-testing on the same Mac. Keep test selection
# identical across devices and fail before xcodebuild if discovery is empty.
set -euo pipefail
app=$1
device=$2
shard=$3
case "$app:$device" in
  NotesStandalone:iPhone) test ! -d open-design-system; udid=${IPHONE_UDID:?} ;;
  NotesLab:iPhone) udid=${IPHONE_UDID:?} ;;
  NotesLab:iPad) udid=${SIM_UDID:?} ;;
  *) exit 2 ;;
esac
derived="${RUNNER_TEMP:?}/DerivedData/$app"
products="$derived/Build/Products"
run=$(find "$products" -maxdepth 1 -name '*.xctestrun' -print -quit)
test -n "$run"
tests=$(python3 - "$app" "$shard" "$products" <<'PY'
from pathlib import Path
import re, sys
app, shard, products = sys.argv[1:]
if app == "NotesLab":
    tests = (Path(products) / "noteslab-tests.txt").read_text().splitlines()
    minimum = 6
else:
    source = Path("ios/Examples/NotesStandalone/NotesStandaloneUITests/NotesStandaloneUITests.swift").read_text()
    names = re.findall(r"\bfunc\s+(test[A-Za-z0-9_]+)\s*\(\s*\)(?:\s+async)?(?:\s+throws)?", source)
    tests = [f"NotesStandaloneUITests/NotesStandaloneUITests/{name}" for name in names]
    minimum = 18
if shard not in ("1", "2") or len(tests) < minimum or len(set(tests)) != len(tests):
    sys.exit(f"Invalid {app} shard {shard} or test list ({len(tests)} tests)")
selected = tests[int(shard)-1::2]
print(f"{app} shard {shard}/2: {len(selected)}/{len(tests)} tests", file=sys.stderr)
print(*selected, sep="\n")
PY
)
only=()
while IFS= read -r test_id; do
  test -n "$test_id"
  only+=("-only-testing:$test_id")
done <<< "$tests"
xcodebuild test-without-building \
  -xctestrun "$run" \
  -destination "platform=iOS Simulator,id=$udid" \
  -derivedDataPath "$derived" \
  -parallel-testing-enabled NO \
  "${only[@]}" \
  -resultBundlePath "$RUNNER_TEMP/xcresults/$app-$device-shard-$shard.xcresult" \
  CODE_SIGNING_REQUIRED=NO DEVELOPMENT_TEAM=""
