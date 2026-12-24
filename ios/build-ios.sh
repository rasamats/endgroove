#!/usr/bin/env bash
set -euo pipefail

# Build Endgroove iOS Simulator app (macOS with Xcode + XcodeGen required).
# Usage: ./ios/build-ios.sh [prod|dev]

FLAVOR="${1:-prod}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/ios"

if [ "$FLAVOR" = "dev" ]; then
  SCHEME="EndgrooveDev"
  APP_NAME="EndgrooveDev.app"
else
  SCHEME="Endgroove"
  APP_NAME="Endgroove.app"
fi

echo "==> Syncing offline index.html bundle..."
mkdir -p "$IOS_DIR/Endgroove/offline"
cp "$ROOT_DIR/index.html" "$IOS_DIR/Endgroove/offline/index.html"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "ERROR: xcodegen is required. Install with: brew install xcodegen" >&2
  exit 1
fi

echo "==> Generating Endgroove.xcodeproj..."
cd "$IOS_DIR"
xcodegen generate

OUT_DIR="$IOS_DIR/build/$FLAVOR"
mkdir -p "$OUT_DIR"

echo "==> Building $SCHEME for iOS Simulator (unsigned)..."
xcodebuild \
  -project "$IOS_DIR/Endgroove.xcodeproj" \
  -scheme "$SCHEME" \
  -configuration Release \
  -sdk iphonesimulator \
  -derivedDataPath "$OUT_DIR/DerivedData" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  build

echo "==> Done: $OUT_DIR/DerivedData/Build/Products/Release-iphonesimulator/$APP_NAME"
