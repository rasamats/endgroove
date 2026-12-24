# Endgroove iOS App

Lightweight native SwiftUI + `WKWebView` wrapper for **Endgroove** (matching the native Android shell in `android/`), with zero external dependencies.

## Targets
- **Endgroove** (`app.endgroove.ios`) → loads `https://endgroove.netlify.app`
- **EndgrooveDev** (`app.endgroove.ios.dev`) → loads `https://dev--endgroove.netlify.app`

## Features
- Dark theme (`#0C0C0F`) with warm-amber (`#F59E0B`) progress bar and native offline fallback overlay (bundled `offline/index.html`).
- Live camera & microphone permission handling (`NSCameraUsageDescription`, `NSMicrophoneUsageDescription`, `WKUIDelegate` media capture auto-grant for Endgroove origins).
- `SFSafariViewController` routing for Google/Apple/Facebook/Discogs OAuth and external store/streaming links.
- Universal Links (`applinks:endgroove.netlify.app`, `applinks:dev--endgroove.netlify.app`) and custom `endgroove://` URL scheme.
- Native Share Sheet & CSV/PNG export bridge via `window.webkit.messageHandlers.EndgrooveiOS`.
- 1024×1024 RGB `AppIcon` generated from `icon-512.png`.

## Automated CI Build (No Mac Required)
Every push to `main` or `dev` touching `ios/**`, `index.html`, or `icon-512.png` runs `.github/workflows/ios-ipa.yml` on `macos-latest` and uploads unsigned Simulator builds (`Endgroove` + `EndgrooveDev`) as the `endgroove-ios-apps` artifact.

## Local Build & TestFlight / App Store (Mac + Xcode)
1. Install XcodeGen: `brew install xcodegen`
2. Sync the offline bundle and generate the Xcode project:
   ```bash
   mkdir -p ios/Endgroove/offline && cp index.html ios/Endgroove/offline/index.html
   cd ios && xcodegen generate
   open Endgroove.xcodeproj
   ```
3. In Xcode, select your Apple Developer **Team** under **Signing & Capabilities** for `Endgroove` (and `EndgrooveDev` if desired).
4. Run on an iPhone or Simulator, or choose **Product → Archive** to upload to **TestFlight / App Store Connect**.
