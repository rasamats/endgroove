# Endgroove

iPhone-first vinyl record scanner, liner-notes companion, My Shelf & Crates organizer, Social collector network, and two-way Discogs Collection sync PWA.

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

### User Accounts (Apple, Google, Facebook & Email/Password)
| Variable | Purpose |
| --- | --- |
| `AUTH_SESSION_SECRET` | Secret for signing 30-day HMAC-SHA256 session tokens (`auth.mjs`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Enables **Continue with Google** (Callback: `https://<your-site>/.netlify/functions/auth?action=callback&provider=google`) |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Enables **Continue with Facebook** (Callback: `https://<your-site>/.netlify/functions/auth?action=callback&provider=facebook`) |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Enables **Continue with Apple** (Callback: `https://<your-site>/.netlify/functions/auth?action=callback&provider=apple`) |

> Email & Password sign-in/sign-up works immediately on Netlify with zero extra OAuth configuration.

### Discogs & Live Vinyl Prices (Optional)
| Variable | Purpose |
| --- | --- |
| `DISCOGS_CONSUMER_KEY`, `DISCOGS_CONSUMER_SECRET` | Optional server-wide Discogs OAuth / search credentials (each user can also enter their own Personal Access Token directly in Settings) |
| `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | Optional eBay Browse API credentials for live lowest eBay vinyl prices (Active & Sold search links always work without keys) |
| `ENDGROOVE_GITHUB_REPO` | Optional `owner/repo` fallback for the GitHub commit SHA-1 & feedback issue links (auto-detected on Netlify via `REPOSITORY_URL`) |

## Non-Production Branch Deploys (Isolated Data, 0 Deploy Credits)

Enable **Branch deploys** in **Netlify → Site configuration → Build & deploy → Branches and deploy contexts** (for example, `dev` or `staging`) to get a free HTTPS URL like `https://dev--<your-site>.netlify.app` that installs alongside prod on your iPhone.

- **Automatic Blobs Isolation**: `netlify/functions/lib/blob-store.mjs` automatically namespaces Netlify Blobs stores by branch/PR (e.g., `endgroove-users--branch-dev`, `endgroove-shelves--branch-dev`, `endgroove-social-feed--branch-dev`, `endgroove-discogs-oauth--branch-dev`, or `--pr-<N>` on Deploy Previews), while production keeps the original store names (`endgroove-users`, `endgroove-shelves`, etc.).
- **OAuth Callbacks on Fixed Branches**: Add `https://dev--<your-site>.netlify.app/.netlify/functions/auth?provider=<google|facebook|apple>&action=callback` (and `discogs-oauth?action=callback`) to your OAuth apps once to test social sign-in on `dev`.

## Local Build & Tests

Requires Node.js 20+ (zero live network or Discogs writes in tests):

```bash
npm run build
npm test
```
