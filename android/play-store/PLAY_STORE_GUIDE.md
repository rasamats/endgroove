# Publishing Endgroove to Google Play Store

This guide walks through generating your private upload keystore, configuring GitHub Actions to build signed `.aab` bundles, and completing your Google Play Console listing.

---

## Step 1: Generate Your Private Upload Keystore (Run Once Locally)

Google Play App Signing ties `app.endgroove` permanently to your private upload key — **generate it once on your own machine and back it up in a password manager** (never commit `.jks` or `keystore.properties` to Git).

```bash
chmod +x android/generate-upload-keystore.sh
./android/generate-upload-keystore.sh
```

This creates:
- `android/endgroove-upload.jks` (RSA 2048, 25-year validity, gitignored)
- `android/keystore.properties` (local Gradle/CLI signing config, gitignored)

---

## Step 2: Add GitHub Repository Secrets

In **GitHub → `rasamats/endgroove` → Settings → Secrets and variables → Actions → New repository secret**, add:

| Secret Name | Value | Required? |
| --- | --- | --- |
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | Base64 output of `endgroove-upload.jks` (`base64 -w 0` on Linux or `base64 -i android/endgroove-upload.jks \| tr -d '\n'` on macOS) | **Yes** |
| `ANDROID_KEYSTORE_PASSWORD` | Your keystore password | **Yes** |
| `ANDROID_KEY_ALIAS` | `endgroove-upload` | **Yes** |
| `ANDROID_KEY_PASSWORD` | Your key password | **Yes** |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Full JSON key of a Google Play Developer API Service Account (optional — enables 1-click track uploads after first manual upload) | Optional |

---

## Step 3: Build Your Signed Play Store `.aab` Bundle

### Option A — GitHub Actions (Recommended)
1. Open **GitHub → Actions → Google Play Release (.aab) → Run workflow**.
2. Set `version_code` = `1`, `version_name` = `1.0.0`, `play_track` = `none` (for your very first upload).
3. Download the signed `Endgroove-v1.0.0-c1.aab` artifact from the completed run.

### Option B — Local Android Studio / Gradle
```bash
cd android
gradle bundleProdRelease -PversionCode=1 -PversionName=1.0.0
# Output: android/app/build/outputs/bundle/prodRelease/app-prod-release.aab
```

### Option C — Fast Zero-Gradle CLI Build
```bash
ANDROID_HOME=/path/to/sdk BUNDLETOOL_JAR=/path/to/bundletool-all.jar \
  ./android/build-aab.sh android/build/Endgroove-v1.0.0-c1.aab 1 1.0.0
```

---

## Step 4: Google Play Console Store Listing (Copy & Paste)

- **App name**: `Endgroove`
- **Package name**: `app.endgroove`
- **Category**: `Music & Audio`
- **Contact email**: `emil.rasamat@gmail.com`
- **Website**: `https://endgroove.netlify.app`
- **Privacy Policy URL**: `https://endgroove.netlify.app/privacy.html` *(deploy `privacy.html` to `main` on Netlify first)*
- **App icon (512×512 PNG)**: `android/play-store/play-icon-512x512.png`
- **Feature graphic (1024×500 PNG)**: `android/play-store/feature-graphic-1024x500.png`

### Short Description (78 / 80 chars)
`Scan vinyl LPs, explore liner notes, organize crates, and sync with Discogs.`

### Full Description
```text
Endgroove is the vinyl collector's pocket companion — built for crate diggers, audiophiles, and everyday LP lovers.

SCAN ANY RECORD IN SECONDS
Point your camera at an album cover, center label, deadwax runout matrix, or UPC/EAN barcode — or search by artist, album, year, label, genre, and country with live autocomplete.

DEEP LINER NOTES & LATEST VINYL PRICES
Unlock the story behind every pressing: recording history, session personnel, pressing guides, tracklists with quick playback links, and live vinyl pricing across Discogs, eBay, Amazon, Turntable Lab, Rough Trade, Acoustic Sounds, Amoeba Music, and Bandcamp.

MY SHELF, CUSTOM CRATES & TWO-WAY DISCOGS SYNC
Organize your vinyl library into custom genre or mood crates, rate records privately on a 1–5 vinyl scale, import/export CSV backups, and keep your collection in sync with Discogs without creating duplicates.

COLLECTOR NETWORK & OFFLINE SHELF
Follow fellow collectors, share direct album links or 9:16 Instagram Story cards, switch seamlessly across 8 languages, and browse your saved shelf even inside basement record shops with no signal.
```

---

## Step 5: App Content & Data Safety Declarations

- **Play App Signing**: Accept Google-managed Play App Signing on your first release (Google signs Play Store APKs with a Play key while verifying your uploads with `endgroove-upload.jks`).
- **Camera Permission Justification**: Used on-demand when the user taps the Scanner viewfinder to identify vinyl covers, center labels, deadwax etchings, and barcodes.
- **Data Safety Summary**:
  - **Collects or shares data?** Yes (Account info when signed in; User-generated shelf/crates/posts; Photos/Camera frames processed ephemerally for vinyl identification).
  - **Encrypted in transit?** Yes (HTTPS/TLS enforced; `usesCleartextTraffic="false"`).
  - **Data sold or shared for ads?** No.
  - **Account & data deletion URL**: `https://endgroove.netlify.app/privacy.html` (also accessible via Settings / email request to `emil.rasamat@gmail.com`).
- **First Upload Note**: Google Play requires uploading your first `.aab` manually to **Internal testing** or **Closed testing** in Play Console. After that initial draft exists, set `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` to let GitHub Actions publish subsequent releases automatically.
