#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$repository_root"
python3 apps/native/prepare.py macos
xcodebuild -workspace apps/macos/Doompile.xcworkspace -scheme Doompile \
  -configuration Release -destination 'generic/platform=macOS' \
  -derivedDataPath apps/macos/build CODE_SIGNING_ALLOWED=NO build
mkdir -p apps/macos/dist
ditto apps/macos/build/Build/Products/Release/Doompile.app apps/macos/dist/Doompile.app
codesign --force --deep --sign - --timestamp=none apps/macos/dist/Doompile.app
codesign --verify --deep --strict apps/macos/dist/Doompile.app
