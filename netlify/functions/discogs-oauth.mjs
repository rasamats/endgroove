import { openScopedBlobStore } from "./lib/blob-store.mjs";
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
    .replace(/=+$/, "");
}

function redirectWithError(origin, msg) {
  return Response.redirect(
    `${origin}/#discogs_oauth_error=${encodeURIComponent(msg)}`,
    302
  );
}

export default async (req) => {
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "start";
  const consumerKey = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
  const consumerSecret = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();

  if (!consumerKey || !consumerSecret) {
    return redirectWithError(
      url.origin,
      "Set DISCOGS_CONSUMER_KEY and DISCOGS_CONSUMER_SECRET in Netlify Environment Variables to enable Sign in with Discogs."
    );
  }

  const store = await openScopedBlobStore("endgroove-discogs-oauth", { reqUrl: req.url });

  if (action === "start") {
    const returnTo = url.searchParams.get("returnTo") || `${url.origin}/`;
    const callbackUrl = `${url.origin}/.netlify/functions/discogs-oauth?action=callback`;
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

    const res = await fetch("https://api.discogs.com/oauth/request_token", {
      method: "GET",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": authHeader,
        "User-Agent": USER_AGENT
      }
    });

    const text = await res.text();
    if (!res.ok) {
      return redirectWithError(url.origin, `Discogs OAuth start failed (${res.status}): ${text.slice(0, 120)}`);
    }

    const parsed = new URLSearchParams(text);
    const reqToken = parsed.get("oauth_token");
    const reqSecret = parsed.get("oauth_token_secret");
    if (!reqToken || !reqSecret) {
      return redirectWithError(url.origin, "Discogs did not return an OAuth request token.");
    }

    await store.setJSON(reqToken, {
      secret: reqSecret,
      returnTo,
      createdAt: Date.now()
    });

    return Response.redirect(
      `https://www.discogs.com/oauth/authorize?oauth_token=${encodeURIComponent(reqToken)}`,
      302
    );
  }

  if (action === "callback") {
    const oauthToken = url.searchParams.get("oauth_token") || "";
    const oauthVerifier = url.searchParams.get("oauth_verifier") || "";
    const denied = url.searchParams.get("denied");

    if (denied || !oauthToken || !oauthVerifier) {
      return redirectWithError(url.origin, "Discogs sign-in was cancelled.");
    }

    const saved = await store.get(oauthToken, { type: "json" });
    await store.delete(oauthToken);

    if (!saved || !saved.secret) {
      return redirectWithError(url.origin, "OAuth session expired—please try signing in again.");
    }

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

    const accessRes = await fetch("https://api.discogs.com/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": accessHeader,
        "User-Agent": USER_AGENT
      }
    });

    const accessText = await accessRes.text();
    if (!accessRes.ok) {
      return redirectWithError(url.origin, `Discogs token exchange failed (${accessRes.status}).`);
    }

    const accessParams = new URLSearchParams(accessText);
    const accessToken = accessParams.get("oauth_token");
    const accessSecret = accessParams.get("oauth_token_secret");
    if (!accessToken || !accessSecret) {
      return redirectWithError(url.origin, "Discogs did not return access credentials.");
    }

    // Fetch authenticated user's Discogs username
    const idHeader = buildOAuthHeader({
      oauth_consumer_key: consumerKey,
      oauth_nonce: crypto.randomBytes(16).toString("hex"),
      oauth_token: accessToken,
      oauth_signature: `${consumerSecret}&${accessSecret}`,
      oauth_signature_method: "PLAINTEXT",
      oauth_timestamp: String(Math.floor(Date.now() / 1000))
    });

    const idRes = await fetch("https://api.discogs.com/oauth/identity", {
      headers: {
        "Authorization": idHeader,
        "User-Agent": USER_AGENT,
        "Accept": "application/vnd.discogs.v2.discogs+json"
      }
    });
    const idData = await idRes.json().catch(() => ({}));
    if (!idRes.ok || !idData.username) {
      return redirectWithError(url.origin, "Connected to Discogs, but could not fetch username.");
    }

    const payload = toBase64Url({
      accessToken,
      accessSecret,
      username: idData.username
    });

    const safeReturn = (saved.returnTo && saved.returnTo.startsWith(url.origin))
      ? saved.returnTo.split("#")[0]
      : `${url.origin}/`;

    return Response.redirect(`${safeReturn}#discogs_oauth=${payload}`, 302);
  }

  return new Response("Bad Request", { status: 400 });
};
