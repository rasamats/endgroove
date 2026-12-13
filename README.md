# Endgroove

Vinyl record photo scanner, liner-notes companion, cross-device `@username` shelf, and multi-user **Sign in with Discogs** (OAuth 1.0a) sync & import.

## 1. Deploy to Netlify
Upload the contents of `endgroove/` to your public GitHub repo and connect it to Netlify. Never commit keys or tokens to GitHub.

## 2. Enable Real Album Photo Recognition (1-Time Setup)
1. Get a free Gemini API key at https://aistudio.google.com/apikey.
2. In Netlify, go to **Site configuration → Environment variables** and add:
   - `GEMINI_API_KEY` = your Gemini API key
3. Redeploy. Taking a photo of any LP cover, center label, or runout sends it to `netlify/functions/identify.mjs` (Gemini Vision + Discogs + Apple Music enrichment) and generates the full story in your selected language.

## 3. Enable "Sign in with Discogs" for All Users (1-Time Setup)
1. Create an app at https://www.discogs.com/settings/developers and copy your Consumer Key & Secret.
2. Add `DISCOGS_CONSUMER_KEY` and `DISCOGS_CONSUMER_SECRET` to Netlify Environment Variables and redeploy.

## 4. Run Integration Tests (Zero Discogs Writes)
Run `npm test` locally (uses Node 20's built-in test runner—no extra packages needed). Every outbound call to Discogs and Gemini is mocked behind a strict write-blocking firewall, and GitHub Actions (`.github/workflows/test.yml`) runs the suite automatically on every push.
