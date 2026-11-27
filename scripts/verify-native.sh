#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repository_root"
if [[ "$(uname -s)" != Darwin ]]; then
  python3 apps/native/prepare.py ios --skip-pods
  python3 apps/native/prepare.py macos --skip-pods
  printf 'Both immutable native JS bundles generated. Apple compilation and captures run in hosted macOS CI.\n'
  exit 0
fi
test_root="$(mktemp -d "${TMPDIR:-/tmp}/doompile-native-verify.XXXXXX")"
trap 'rm -rf "$test_root"' EXIT
python3 apps/native/prepare.py ios
simulator_id=$(python3 .agents/ci/select_ios_simulator.py)
xcodebuild -workspace apps/ios/Doompile.xcworkspace -scheme Doompile \
  -configuration Release ONLY_ACTIVE_ARCH=YES \
  -destination "platform=iOS Simulator,id=$simulator_id" \
  -derivedDataPath "$test_root/ios" -resultBundlePath "$test_root/iOS-Notes.xcresult" \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- test
python3 apps/native/prepare.py macos
xcodebuild -workspace apps/macos/Doompile.xcworkspace -scheme Doompile \
  -configuration Release ONLY_ACTIVE_ARCH=YES \
  -destination 'platform=macOS' -derivedDataPath "$test_root/mac" \
  -resultBundlePath "$test_root/Mac-Notes.xcresult" -parallel-testing-enabled NO \
  CODE_SIGN_IDENTITY=- CODE_SIGN_ENTITLEMENTS= test
