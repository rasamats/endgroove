#!/bin/sh
# Apple Xcode Cloud post-clone script
# Automatically installs XcodeGen and generates Endgroove.xcodeproj on Apple's cloud build fleet
# (Zero local Mac required; Xcode Cloud handles automatic code signing & TestFlight upload)
set -euo pipefail

echo "=== Endgroove Xcode Cloud: Installing XcodeGen ==="
brew install xcodegen

echo "=== Endgroove Xcode Cloud: Generating Endgroove.xcodeproj from ios/project.yml ==="
cd "$CI_PRIMARY_REPOSITORY_PATH/ios"
xcodegen generate

echo "=== Endgroove Xcode Cloud: Ready to archive ==="
