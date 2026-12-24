# Endgroove iOS — TestFlight & App Store Connect Checklist

## 1. Apple Developer Portal (`developer.apple.com`)
1. Ensure your Apple Developer Program membership is active and copy your **Team ID**.
2. Create an **App Group**: `group.app.endgroove.ios`.
3. Create **two App IDs**:
   - Main app: `app.endgroove.ios` (enable **App Groups** → `group.app.endgroove.ios`, **Associated Domains**, and **Sign in with Apple** if enabling Apple login).
   - Widget extension: `app.endgroove.ios.widget` (enable **App Groups** → `group.app.endgroove.ios`).
4. Create an **Apple Distribution** certificate and export it as `.p12` with a password.
5. Create **two App Store provisioning profiles**:
   - One for `app.endgroove.ios`
   - One for `app.endgroove.ios.widget`

## 2. App Store Connect (`appstoreconnect.apple.com`)
1. Create a new iOS app record:
   - **Name**: `Endgroove`
   - **Bundle ID**: `app.endgroove.ios`
   - **SKU**: `endgroove-ios`
   - **Primary Language**: English (U.S.)
2. Go to **Users and Access → Integrations → App Store Connect API** and create a key (Admin/App Manager role). Save:
   - `AuthKey_<KEY_ID>.p8`
   - **Key ID**
   - **Issuer ID**

## 3. GitHub Repository Secrets (`Settings → Secrets and variables → Actions`)
Add these secrets to `rasamats/endgroove`:
- `APPLE_TEAM_ID`
- `IOS_DIST_CERT_P12_BASE64` (`base64 -i dist.p12 | tr -d '\n'`)
- `IOS_DIST_CERT_PASSWORD`
- `IOS_KEYCHAIN_PASSWORD` (any random string for the temp CI keychain)
- `IOS_APP_PROFILE_BASE64` (`base64 -i endgroove_app.mobileprovision | tr -d '\n'`)
- `IOS_WIDGET_PROFILE_BASE64` (`base64 -i endgroove_widget.mobileprovision | tr -d '\n'`)
- `ASC_KEY_ID`
- `ASC_ISSUER_ID`
- `ASC_KEY_BASE64` (`base64 -i AuthKey_<KEY_ID>.p8 | tr -d '\n'`)

## 4. Run the Build & Upload to TestFlight
1. Merge `dev` → `main` via Pull Request when ready for production.
2. Open **Actions → Deploy iOS to TestFlight → Run workflow**.
3. Once uploaded, open **App Store Connect → TestFlight**, complete export compliance (`ITSAppUsesNonExemptEncryption: NO` is already ready to confirm), and invite testers.

## 5. App Store Review Checklist (Already Built In)
- Privacy manifest: `ios/Endgroove/PrivacyInfo.xcprivacy`
- In-app Account Deletion (`Settings → Delete Account`)
- Content Report / Block & moderation policy (`/privacy.html#moderation`)
- Opt-in **Try Demo Lookup** button in Settings
- Native iOS Keychain storage for user AI keys (`setSecret` / `getSecret` / `deleteSecret`)
- Landscape & iPad multitasking (`UIRequiresFullScreen: false`)
