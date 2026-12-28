import { openScopedBlobStore } from "./lib/blob-store.mjs";
import { getRequestOrigin, isAllowedReturnOrigin } from "./auth.mjs";
import crypto from "node:crypto";

const USER_AGENT = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";

function buildOAuthHeader(params) {
  const parts = Object.entries(params).map(
    ([k, v]) => `${k}="${String(v).replace(/"/g, '\\"')}"`
  );
  return `OAuth ${parts.join(", ")}`;
}

function toBase64Url(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function redirectWithError(targetBase, msg) {
  const cleanBase = String(targetBase || "").split("#")[0].replace(/\/+$/, "");
  return new Response(null, {
    status: 302,
    headers: { Location: `${cleanBase}/#discogs_oauth_error=${encodeURIComponent(msg)}` }
  });
}

function resolveSafeReturnUrl(returnToRaw, currentOrigin) {
  try {
    if (!returnToRaw) return `${currentOrigin}/`;
    const parsed = new URL(returnToRaw);
    if (isAllowedReturnOrigin(parsed.origin, currentOrigin)) {
      return `${parsed.origin}${parsed.pathname}${parsed.search}`;
    }
  } catch {}
  return `${currentOrigin}/`;
}

export async function handleDiscogsOAuthRequest(
  req,
  { store: injectedStore = null, storeFactory = null, fetchImpl = null } = {}
) {
  const url = new URL(req.url);
  const origin = getRequestOrigin(req);
  const activeFetch = fetchImpl || fetch;
  const action = url.searchParams.get("action") || "start";
  const consumerKey = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
  const consumerSecret = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();

  if (!consumerKey || !consumerSecret) {
    return redirectWithError(
      origin,
      "Set DISCOGS_CONSUMER_KEY and DISCOGS_CONSUMER_SECRET in Netlify Environment Variables to enable Sign in with Discogs."
    );
  }

  const store = await openScopedBlobStore("endgroove-discogs-oauth", {
    reqUrl: req.url,
    injectedStore,
    storeFactory
  });

  if (action === "start") {
    const safeReturnTo = resolveSafeReturnUrl(url.searchParams.get("returnTo"), origin);
    const overrideCallback = (process.env.DISCOGS_CALLBACK_URL || "").trim();
    const callbackUrl = overrideCallback || `${origin}/.netlify/functions/discogs-oauth?action=callback`;
    const nonce = crypto.randomBytes(16).toString("hex");
    const timestamp = String(Math.floor(Date.now() / 1000));

    const authHeader = buildOAuthHeader({
      oauth_consumer_key: consumerKey,
      oauth_nonce: nonce,
      oauth_signature: `${consumerSecret}&`,
      oauth_signature_method: "PLAINTEXT",
      oauth_timestamp: timestamp,
      oauth_callback: callbackUrl
    });

    try {
      const res = await activeFetch("https://api.discogs.com/oauth/request_token", {
        method: "GET",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Authorization": authHeader,
          "User-Agent": USER_AGENT
        }
      });

      const text = await res.text();
      if (!res.ok) {
        return redirectWithError(safeReturnTo, `Discogs OAuth start failed (${res.status}): ${text.slice(0, 120)}`);
      }

      const parsed = new URLSearchParams(text);
      const reqToken = parsed.get("oauth_token");
      const reqSecret = parsed.get("oauth_token_secret");
      if (!reqToken || !reqSecret) {
        return redirectWithError(safeReturnTo, "Discogs did not return an OAuth request token.");
      }

      await store.setJSON(reqToken, {
        secret: reqSecret,
        returnTo: safeReturnTo,
        iosApp: url.searchParams.get("ios_oauth") === "1",
        createdAt: Date.now()
      });

      return new Response(null, {
        status: 302,
        headers: {
          Location: `https://www.discogs.com/oauth/authorize?oauth_token=${encodeURIComponent(reqToken)}`
        }
      });
    } catch (err) {
      return redirectWithError(safeReturnTo, `Could not reach Discogs OAuth (${err && err.message ? err.message : "network error"}).`);
    }
  }

  if (action === "callback") {
    const oauthToken = url.searchParams.get("oauth_token") || "";
    const oauthVerifier = url.searchParams.get("oauth_verifier") || "";
    const denied = url.searchParams.get("denied");

    let saved = null;
    if (oauthToken) {
      saved = await store.get(oauthToken, { type: "json" }).catch(() => null);
      if (typeof store.delete === "function") {
        await store.delete(oauthToken).catch(() => {});
      }
    }
    const safeReturn = (saved && saved.iosApp) ? "endgroove://auth" : resolveSafeReturnUrl(saved && saved.returnTo, origin);

    if (denied || !oauthToken || !oauthVerifier) {
      return redirectWithError(safeReturn, "Discogs sign-in was cancelled.");
    }

    if (!saved || !saved.secret) {
      return redirectWithError(safeReturn, "OAuth session expired—please try signing in again.");
    }

    try {
      const nonce = crypto.randomBytes(16).toString("hex");
      const timestamp = String(Math.floor(Date.now() / 1000));
      const accessHeader = buildOAuthHeader({
        oauth_consumer_key: consumerKey,
        oauth_nonce: nonce,
        oauth_token: oauthToken,
        oauth_signature: `${consumerSecret}&${saved.secret}`,
        oauth_signature_method: "PLAINTEXT",
        oauth_timestamp: timestamp,
        oauth_verifier: oauthVerifier
      });

      const accessRes = await activeFetch("https://api.discogs.com/oauth/access_token", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Authorization": accessHeader,
          "User-Agent": USER_AGENT
        }
      });

      const accessText = await accessRes.text();
      if (!accessRes.ok) {
        return redirectWithError(safeReturn, `Discogs token exchange failed (${accessRes.status}).`);
      }

      const accessParams = new URLSearchParams(accessText);
      const accessToken = accessParams.get("oauth_token");
      const accessSecret = accessParams.get("oauth_token_secret");
      if (!accessToken || !accessSecret) {
        return redirectWithError(safeReturn, "Discogs did not return access credentials.");
      }

      const idHeader = buildOAuthHeader({
        oauth_consumer_key: consumerKey,
        oauth_nonce: crypto.randomBytes(16).toString("hex"),
        oauth_token: accessToken,
        oauth_signature: `${consumerSecret}&${accessSecret}`,
        oauth_signature_method: "PLAINTEXT",
        oauth_timestamp: String(Math.floor(Date.now() / 1000))
      });

      const idRes = await activeFetch("https://api.discogs.com/oauth/identity", {
        headers: {
          "Authorization": idHeader,
          "User-Agent": USER_AGENT,
          "Accept": "application/vnd.discogs.v2.discogs+json"
        }
      });
      const idData = await idRes.json().catch(() => ({}));
      if (!idRes.ok || !idData.username) {
        return redirectWithError(safeReturn, "Connected to Discogs, but could not fetch username.");
      }

      const payload = toBase64Url({
        accessToken,
        accessSecret,
        username: idData.username
      });

      return new Response(null, {
        status: 302,
        headers: { Location: `${safeReturn.split("#")[0]}#discogs_oauth=${payload}` }
      });
    } catch (err) {
      return redirectWithError(safeReturn, `Discogs sign-in failed (${err && err.message ? err.message : "network error"}).`);
    }
  }

  return new Response("Bad Request", { status: 400 });
}

export default async (req) => handleDiscogsOAuthRequest(req);
