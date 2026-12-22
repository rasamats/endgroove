# Endgroove

Mobile-first (iPhone & native Android) vinyl record scanner, liner-notes companion, My Shelf & Crates organizer, Social collector network, in-app suggestion mailer, and two-way Discogs Collection sync app.

## Highlights

- **4-Mode Scanner** with mode-specific camera viewfinders:
  - **Cover Art** (LP sleeve target)
  - **Label & Deadwax** (circular center-label & runout reticle)
  - **Barcode** (UPC/EAN scanline target)
  - **Search** with autocomplete across Album/Keyword, Artist, Year, Genre/Style, Label, and Country (shelf + catalog + live Discogs suggestions)
- **Album Story & Latest Vinyl Prices**: Full liner notes, pressing guide, session personnel, tracklist playback links, plus live **Discogs Offerings**, **eBay Vinyl** (Active & Sold Comps), **Amazon Vinyl**, and major vinyl retailers (**Turntable Lab**, **Rough Trade**, **Acoustic Sounds**, **Amoeba Music**, **Bandcamp**).
- **Accounts & Profiles**: Sign in with **Apple**, **Google**, **Facebook**, or **Email & Password** — customize your **Nickname** and **Avatar** across My Shelf, Public Profile, and Social posts.
- **Bring Your Own Discogs Key**: Paste your personal Discogs token under **Settings → Accounts → Discogs Account** (with a built-in 4-step guide linking to [discogs.com/settings/developers](https://www.discogs.com/settings/developers)) or configure Discogs OAuth.
- **Settings & Support**: User accounts grouped under **Accounts**, automatic GitHub commit SHA-1 link, and a **Send Feedback** dialog for both **Report a Bug** (with optional non-sensitive commit diagnostics) and **Send a Suggestion**.

## Deploy to Netlify from GitHub

1. Push this repository to GitHub.
2. Create a new Netlify site connected to your GitHub repo (`netlify.toml` runs `npm run build` automatically to stamp your commit SHA-1 and GitHub commit link).
3. Add the environment variables you want in **Netlify → Site configuration → Environment variables**:

### Core & Vision
| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Enables Cover Art, Label/Deadwax, and AI liner-notes generation (`identify.mjs`) |

### User Accounts & Netlify Identity User Management

Endgroove integrates directly with **Netlify Identity** (free on all Netlify plans):

1. Open **Netlify Dashboard → Project configuration → Identity** and click **Enable Identity**.
2. **Email & Password** sign-up, login, email confirmation links (`#confirmation_token`), **Forgot Password** resets (`#recovery_token`), **Invite-Only** onboarding (`#invite_token`), role badges (`app_metadata.roles`), and **Nickname / Avatar** updates (`user_metadata`) automatically route through Netlify Identity — manage all users directly in **Netlify Dashboard → Identity**.
3. **Google Sign-In**: Enable **Google** under **Netlify Dashboard → Identity → External providers** (zero env vars needed), or set `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` for custom Google OAuth.
4. **Apple & Facebook Sign-In**: Configure the OAuth env vars below — signed-in Apple & Facebook users are **automatically mirrored into Netlify Identity** via `@netlify/identity`'s `admin` API so every collector appears in your Netlify Users dashboard.

| Variable | Purpose |
| --- | --- |
| `AUTH_SESSION_SECRET` | Secret for signing session/OAuth state tokens (`auth.mjs`) |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Enables **Continue with Apple** (Callback: `https://<your-site>/.netlify/functions/auth?action=callback&provider=apple`) |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Enables **Continue with Facebook** (Callback: `https://<your-site>/.netlify/functions/auth?action=callback&provider=facebook`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional custom Google OAuth override (not needed if Google is enabled inside Netlify Identity) |

### Discogs & Live Vinyl Prices (Optional)
| Variable | Purpose |
| --- | --- |
| `DISCOGS_CONSUMER_KEY`, `DISCOGS_CONSUMER_SECRET` | Optional server-wide Discogs OAuth / search credentials (each user can also enter their own Personal Access Token directly in Settings) |
| `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | Optional eBay Browse API credentials for live lowest eBay vinyl prices (Active & Sold search links always work without keys) |
| `ENDGROOVE_GITHUB_REPO` | Optional `owner/repo` fallback for the GitHub commit SHA-1 & feedback issue links (auto-detected on Netlify via `REPOSITORY_URL`) |

### In-App Suggestions & Feedback Emails (`feedback.mjs`)

Users can send suggestions or bug reports right inside Endgroove (from the **Suggest** button on the Scan header or **Settings → Send Feedback**), addressed to `emil.rasamat@gmail.com`. Every submission is archived in branch-scoped Netlify Blobs (`endgroove-feedback`) and includes a pre-addressed `mailto:` fallback if no email API key is configured. To deliver emails automatically server-side without opening the user's Mail app, set **one** of the options below in Netlify Environment Variables:

| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Recommended (free tier): sends suggestions directly via Resend REST API to `emil.rasamat@gmail.com` |
| `FEEDBACK_FROM_EMAIL` | Optional sender header (defaults to `Endgroove <onboarding@resend.dev>`) |
| `FEEDBACK_TO_EMAIL` | Optional recipient override (defaults to `emil.rasamat@gmail.com`) |
| `SENDGRID_API_KEY` | Alternative: sends suggestions via SendGrid v3 Mail API |
| `FEEDBACK_WEBHOOK_URL` | Alternative: posts formatted email JSON to a custom webhook (e.g., Apps Script, Zapier, Make, Formspree) |

## Non-Production Branch Deploys (Isolated Data, 0 Deploy Credits)

Enable **Branch deploys** in **Netlify → Site configuration → Build & deploy → Branches and deploy contexts** (for example, `dev` or `staging`) to get a free HTTPS URL like `https://dev--<your-site>.netlify.app` that installs alongside prod on your iPhone.

- **Automatic Blobs Isolation**: `netlify/functions/lib/blob-store.mjs` automatically namespaces Netlify Blobs stores by branch/PR (e.g., `endgroove-users--branch-dev`, `endgroove-shelves--branch-dev`, `endgroove-social-feed--branch-dev`, `endgroove-discogs-oauth--branch-dev`, or `--pr-<N>` on Deploy Previews), while production keeps the original store names (`endgroove-users`, `endgroove-shelves`, etc.).
- **OAuth Callbacks on Fixed Branches**: Add `https://dev--<your-site>.netlify.app/.netlify/functions/auth?provider=<google|facebook|apple>&action=callback` (and `discogs-oauth?action=callback`) to your OAuth apps once to test social sign-in on `dev`.

## Android App (`android/`)

Endgroove includes a zero-dependency native Android project (`minSdk 24` / Android 7.0+, `targetSdk 34`) with two side-by-side installable flavors:

| Flavor | Application ID | App Name | Target Backend |
| --- | --- | --- | --- |
| `prod` | `app.endgroove` | **Endgroove** | `https://endgroove.netlify.app` |
| `dev` | `app.endgroove.dev` | **Endgroove Dev** | `https://dev--endgroove.netlify.app` |

### Native Android Capabilities
- **Live Camera Scanner & Native Capture**: Runtime `CAMERA` permission + WebRTC `getUserMedia` viewfinder, plus native Android Camera & CSV FileChooser via `EndgrooveFileProvider`.
- **OAuth via Chrome Custom Tabs**: Google, Apple, Facebook, and Discogs logins open in Android Chrome Custom Tabs so Google Sign-In never hits WebView user-agent blocks.
- **Native Share & Exports (`window.EndgrooveAndroid`)**: Hands album links, 9:16 Instagram Story PNG cards, and shelf CSV backups directly to Android's system share/save sheet.
- **In-App Suggestions & Deep Links**: Routes `mailto:` links to the device's email app and handles `https://endgroove.netlify.app`, `https://dev--endgroove.netlify.app`, and `endgroove://` deep links.
- **Offline Shelf Fallback**: Bundles `assets/www/index.html` inside the APK so you can browse your saved shelf offline in basement record shops with no signal.

### Building APKs Locally or in CI
- **Fast SDK 34 CLI build** (no Maven downloads required):
  ```bash
  ANDROID_HOME=/path/to/android-sdk ./android/build-apk.sh prod
  ANDROID_HOME=/path/to/android-sdk ./android/build-apk.sh dev
  ```
- **Android Studio / Gradle**: Open the `android/` folder in Android Studio and build `assembleProdRelease` or `assembleDevDebug`.
- **GitHub Actions**: `.github/workflows/android-apk.yml` automatically builds and uploads both `Endgroove-android.apk` and `Endgroove-dev-android.apk` on push or manual dispatch.
- **Google Play Store Release (`.aab`)**:
  - Generate your private upload keystore once locally with `./android/generate-upload-keystore.sh` (writes gitignored `android/keystore.properties`).
  - Add the 4 `ANDROID_*` signing secrets in GitHub Actions and run **Google Play Release (.aab)** (`.github/workflows/android-play-release.yml`) — or build locally with `gradle bundleProdRelease` / `./android/build-aab.sh`.
  - Store assets (`play-icon-512x512.png`, `feature-graphic-1024x500.png`), live Privacy Policy (`privacy.html`), and copy-paste Play Console checklist live in `android/play-store/PLAY_STORE_GUIDE.md`.

## Local Build & Tests

Requires Node.js 20+ (zero live network or Discogs writes in tests):

```bash
npm run build
npm test
```
