import crypto from "node:crypto";
import { openScopedBlobStore } from "./lib/blob-store.mjs";
import {
  fetchIdentitySettings,
  identitySignup,
  identityLogin,
  identityRefresh,
  identityGetUser,
  identityUpdateUser,
  identityRecover,
  identityVerify,
  identityLogout,
  syncOAuthUserToNetlifyIdentity
} from "./lib/netlify-identity.mjs";

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const STATE_TTL_MS = 1000 * 60 * 15; // 15 minutes

function getSecret() {
  return (
    process.env.AUTH_SESSION_SECRET ||
    process.env.NETLIFY_SITE_ID ||
    process.env.DISCOGS_CONSUMER_SECRET ||
    "endgroove-dev-session-secret-change-in-prod"
  );
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(str) {
  const norm = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
  return Buffer.from(norm + pad, "base64").toString("utf8");
}

export function signToken(payload, ttlMs = SESSION_TTL_MS) {
  const body = base64UrlEncode(JSON.stringify({ ...payload, exp: Date.now() + ttlMs }));
  const sig = base64UrlEncode(
    crypto.createHmac("sha256", getSecret()).update(body).digest()
  );
  return `${body}.${sig}`;
}

export function verifyToken(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expected = base64UrlEncode(
      crypto.createHmac("sha256", getSecret()).update(body).digest()
    );
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(base64UrlDecode(body));
    if (!parsed || (parsed.exp && Date.now() > parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function hashPassword(password, saltHex = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(String(password), saltHex, 64).toString("hex");
  return `${saltHex}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  try {
    const [saltHex, expectedHex] = String(storedHash || "").split(":");
    if (!saltHex || !expectedHex) return false;
    const actualHex = crypto.scryptSync(String(password), saltHex, 64).toString("hex");
    const a = Buffer.from(actualHex, "hex");
    const b = Buffer.from(expectedHex, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function sanitizeHandle(raw) {
  const clean = String(raw || "")
    .toLowerCase()
    .replace(/@.*$/, "")
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 24);
  return clean || `collector_${crypto.randomBytes(3).toString("hex")}`;
}

export function sanitizeNickname(raw) {
  return String(raw || "").trim().replace(/\s+/g, " ").slice(0, 40);
}

export function sanitizeAvatarUrl(raw) {
  const val = String(raw || "").trim();
  if (!val) return "";
  if (val.length > 260000) return "";
  if (/^https?:\/\//i.test(val) || /^data:image\/(png|jpeg|jpg|webp|svg\+xml);/i.test(val)) {
    return val;
  }
  return "";
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim());
}

export function getRequestOrigin(req) {
  const url = new URL(req.url);
  const fwdHost = String(req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host || "")
    .split(",")[0]
    .trim();
  const host = fwdHost || url.host;
  const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const rawFwdProto = String(req.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const proto = rawFwdProto === "http" || rawFwdProto === "https"
    ? (isLocal ? rawFwdProto : "https")
    : (isLocal ? url.protocol.replace(":", "") : "https");
  return `${proto}://${host}`;
}

export function isAllowedReturnOrigin(candidate, currentOrigin) {
  try {
    if (!candidate) return false;
    const cand = new URL(candidate);
    const curr = new URL(currentOrigin);
    if (cand.origin === curr.origin) return true;
    if (cand.protocol === "https:" && cand.hostname.endsWith(".netlify.app") && curr.hostname.endsWith(".netlify.app")) {
      // Allow same Netlify site across branch deploys (e.g. dev--mysite.netlify.app <-> mysite.netlify.app)
      const baseCurr = curr.hostname.split("--").pop();
      const baseCand = cand.hostname.split("--").pop();
      return Boolean(baseCurr && baseCurr === baseCand);
    }
    return false;
  } catch {
    return false;
  }
}

function looksLikeJwt(token) {
  const parts = String(token || "").trim().split(".");
  return parts.length === 3 && parts.every(p => p.length > 0);
}

function getProviderConfig(provider, origin) {
  const callbackBase = `${origin}/.netlify/functions/auth`;
  if (provider === "google") {
    const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
    const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
    const overrideRedirect = (process.env.GOOGLE_REDIRECT_URI || "").trim();
    return {
      configured: Boolean(clientId && clientSecret),
      clientId,
      clientSecret,
      redirectUri: overrideRedirect || `${callbackBase}?provider=google&action=callback`,
      requiredEnv: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]
    };
  }
  if (provider === "facebook") {
    const clientId = (process.env.FACEBOOK_APP_ID || "").trim();
    const clientSecret = (process.env.FACEBOOK_APP_SECRET || "").trim();
    const overrideRedirect = (process.env.FACEBOOK_REDIRECT_URI || "").trim();
    return {
      configured: Boolean(clientId && clientSecret),
      clientId,
      clientSecret,
      redirectUri: overrideRedirect || `${callbackBase}?provider=facebook&action=callback`,
      requiredEnv: ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"]
    };
  }
  if (provider === "apple") {
    const clientId = (process.env.APPLE_CLIENT_ID || "").trim();
    const teamId = (process.env.APPLE_TEAM_ID || "").trim();
    const keyId = (process.env.APPLE_KEY_ID || "").trim();
    const rawKey = (process.env.APPLE_PRIVATE_KEY || "").trim().replace(/^["']|["']$/g, "");
    const privateKey = rawKey.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").trim();
    const overrideRedirect = (process.env.APPLE_REDIRECT_URI || "").trim();
    return {
      configured: Boolean(clientId && teamId && keyId && privateKey),
      clientId,
      teamId,
      keyId,
      privateKey,
      redirectUri: overrideRedirect || `${callbackBase}?provider=apple&action=callback`,
      requiredEnv: ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"]
    };
  }
  return { configured: false, requiredEnv: [] };
}

export function buildOAuthAuthorizeUrl(provider, origin, stateToken) {
  const cfg = getProviderConfig(provider, origin);
  if (!cfg.configured) return { ok: false, requiredEnv: cfg.requiredEnv };

  if (provider === "google") {
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state: stateToken,
      prompt: "select_account"
    });
    return { ok: true, url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` };
  }

  if (provider === "facebook") {
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: "code",
      scope: "email,public_profile",
      state: stateToken
    });
    return { ok: true, url: `https://www.facebook.com/v19.0/dialog/oauth?${params.toString()}` };
  }

  if (provider === "apple") {
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: "code",
      response_mode: "form_post",
      scope: "name email",
      state: stateToken
    });
    return { ok: true, url: `https://appleid.apple.com/auth/authorize?${params.toString()}` };
  }

  return { ok: false, requiredEnv: [] };
}

function buildAppleClientSecret(cfg) {
  const header = base64UrlEncode(JSON.stringify({ alg: "ES256", kid: cfg.keyId }));
  const now = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: cfg.teamId,
      iat: now,
      exp: now + 60 * 10,
      aud: "https://appleid.apple.com",
      sub: cfg.clientId
    })
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: cfg.privateKey,
    dsaEncoding: "ieee-p1363"
  });
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    identityId: u.identityId || "",
    provider: u.provider,
    email: u.email || "",
    name: u.name || u.nickname || "",
    nickname: u.nickname || u.name || u.handle || "Collector",
    handle: u.handle || "collector",
    avatarUrl: u.avatarUrl || "",
    roles: Array.isArray(u.roles) ? u.roles : [],
    managedBy: u.managedBy || "endgroove-blobs"
  };
}

function redirectToApp(origin, payload) {
  let safePayload = payload;
  if (payload && payload.user && typeof payload.user.avatarUrl === "string" && payload.user.avatarUrl.startsWith("data:") && payload.user.avatarUrl.length > 2048) {
    safePayload = { ...payload, user: { ...payload.user, avatarUrl: "" } };
  }
  const encoded = base64UrlEncode(JSON.stringify(safePayload));
  return new Response(null, {
    status: 302,
    headers: { Location: `${origin}/#auth=${encoded}` }
  });
}

async function getUserStore(injectedStore, reqUrl = "", storeFactory = null) {
  return openScopedBlobStore("endgroove-users", { reqUrl, injectedStore, storeFactory });
}

export async function handleAuthRequest(
  req,
  { store: injectedStore = null, storeFactory = null, fetchImpl = null, identitySettings = null, identityAdmin = null } = {}
) {
  const url = new URL(req.url);
  const origin = getRequestOrigin(req);
  const providerParam = String(url.searchParams.get("provider") || "").toLowerCase();
  const queryAction = String(url.searchParams.get("action") || "").toLowerCase();

  if (req.method === "GET" && queryAction === "ios_identity_start") {
    const prov = String(url.searchParams.get("provider") || "google").trim().toLowerCase();
    const safeProv = /^[a-z0-9_-]{2,24}$/.test(prov) ? prov : "google";
    const redirectTarget = `${origin}/?ios_oauth=1`;
    const authorizeUrl = `${origin}/.netlify/identity/authorize?provider=${encodeURIComponent(safeProv)}&redirect_to=${encodeURIComponent(redirectTarget)}`;
    const headers = new Headers({
      Location: authorizeUrl,
      "Cache-Control": "no-store"
    });
    headers.append("Set-Cookie", "eg_ios_oauth=1; Path=/; Max-Age=600; SameSite=Lax; Secure");
    return new Response(null, { status: 302, headers });
  }
  const activeFetch = fetchImpl || fetch;

  async function resolveIdentity() {
    if (identitySettings) return identitySettings;
    // When running offline unit tests with injected store and no explicit fetchImpl/identitySettings, skip live probe
    if ((injectedStore || storeFactory) && !fetchImpl) {
      return { enabled: false, autoconfirm: false, disableSignup: false, external: {} };
    }
    return fetchIdentitySettings(origin, { fetchImpl: activeFetch });
  }

  // Provider configuration status endpoint
  if (req.method === "GET" && queryAction === "providers") {
    const idCfg = await resolveIdentity();
    const customGoogle = getProviderConfig("google", origin).configured;
    const identityGoogle = Boolean(idCfg.enabled && idCfg.external && idCfg.external.google);
    return Response.json({
      ok: true,
      identity: {
        enabled: Boolean(idCfg.enabled),
        autoconfirm: Boolean(idCfg.autoconfirm),
        disableSignup: Boolean(idCfg.disableSignup),
        google: identityGoogle
      },
      providers: {
        apple: getProviderConfig("apple", origin).configured,
        google: customGoogle || identityGoogle,
        facebook: getProviderConfig("facebook", origin).configured,
        email: true
      }
    });
  }

  // OAuth Start (Apple / Google / Facebook)
  if (req.method === "GET" && queryAction === "start" && ["apple", "google", "facebook"].includes(providerParam)) {
    // Prefer Netlify Identity's native Google provider when enabled (unless custom GOOGLE_CLIENT_ID is set)
    if (providerParam === "google") {
      const idCfg = await resolveIdentity();
      const customGoogle = getProviderConfig("google", origin).configured;
      if (idCfg.enabled && idCfg.external && idCfg.external.google && !customGoogle) {
        return new Response(null, {
          status: 302,
          headers: { Location: `${origin}/.netlify/identity/authorize?provider=google` }
        });
      }
    }

    const requestedReturn = String(url.searchParams.get("returnOrigin") || "").trim();
    const safeReturnOrigin = isAllowedReturnOrigin(requestedReturn, origin) ? requestedReturn : origin;
    const iosApp = url.searchParams.get("ios_oauth") === "1";
    const stateToken = signToken({ nonce: crypto.randomBytes(12).toString("hex"), provider: providerParam, returnOrigin: safeReturnOrigin, iosApp }, STATE_TTL_MS);
    const built = buildOAuthAuthorizeUrl(providerParam, origin, stateToken);
    if (!built.ok) {
      const hint = providerParam === "google"
        ? "Enable Google under Netlify Dashboard -> Identity -> External providers, or set GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET."
        : `${providerParam} OAuth is not configured yet on this Netlify site.`;
      return Response.json(
        {
          ok: false,
          configured: false,
          provider: providerParam,
          error: hint,
          requiredEnv: built.requiredEnv
        },
        { status: 501 }
      );
    }
    return new Response(null, { status: 302, headers: { Location: built.url } });
  }

  // OAuth Callback (Google & Facebook use GET; Apple uses POST form_post)
  if (queryAction === "callback" && ["apple", "google", "facebook"].includes(providerParam)) {
    let code = url.searchParams.get("code") || "";
    let stateToken = url.searchParams.get("state") || "";
    let appleUserRaw = "";
    let oauthErr = url.searchParams.get("error_description") || url.searchParams.get("error_message") || url.searchParams.get("error") || "";

    if (req.method === "POST") {
      const form = await req.formData().catch(() => null);
      if (form) {
        code = String(form.get("code") || code);
        stateToken = String(form.get("state") || stateToken);
        appleUserRaw = String(form.get("user") || "");
        oauthErr = String(form.get("error_description") || form.get("error") || oauthErr);
      }
    }

    const verifiedState = verifyToken(stateToken);
    const errTargetOrigin = (verifiedState && verifiedState.iosApp) ? "endgroove://auth" : ((verifiedState && isAllowedReturnOrigin(verifiedState.returnOrigin, origin)) ? verifiedState.returnOrigin : origin);
    if (oauthErr) {
      return redirectToApp(errTargetOrigin, { error: `${providerParam} sign-in cancelled (${oauthErr})` });
    }
    if (!verifiedState || verifiedState.provider !== providerParam || !code) {
      return redirectToApp(errTargetOrigin, { error: "Invalid or expired sign-in session. Please try again." });
    }

    const cfg = getProviderConfig(providerParam, origin);
    if (!cfg.configured) {
      return redirectToApp(origin, { error: `${providerParam} OAuth is not configured.` });
    }

    try {
      let profile = null;
      if (providerParam === "google") {
        const tokRes = await activeFetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: cfg.clientId,
            client_secret: cfg.clientSecret,
            redirect_uri: cfg.redirectUri,
            grant_type: "authorization_code"
          })
        });
        const tokData = await tokRes.json().catch(() => ({}));
        if (!tokRes.ok || !tokData.access_token) {
          const detail = tokData.error_description || tokData.error || `HTTP ${tokRes.status}`;
          throw new Error(`Google token exchange failed (${detail})`);
        }
        const uRes = await activeFetch("https://www.googleapis.com/oauth2/v3/userinfo", {
          headers: { Authorization: `Bearer ${tokData.access_token}` }
        });
        const uData = await uRes.json().catch(() => ({}));
        if (!uRes.ok || !uData.sub) {
          throw new Error("Could not load Google account profile.");
        }
        profile = {
          providerId: `google:${uData.sub}`,
          email: String(uData.email || "").toLowerCase(),
          name: uData.name || uData.given_name || (uData.email ? String(uData.email).split("@")[0] : "Collector"),
          avatarUrl: uData.picture || "",
          provider: "google"
        };
      } else if (providerParam === "facebook") {
        const tokParams = new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: cfg.redirectUri,
          code
        });
        const tokRes = await activeFetch(`https://graph.facebook.com/v19.0/oauth/access_token?${tokParams.toString()}`);
        const tokData = await tokRes.json().catch(() => ({}));
        if (!tokRes.ok || !tokData.access_token) {
          const detail = (tokData.error && tokData.error.message) || tokData.error_description || `HTTP ${tokRes.status}`;
          throw new Error(`Facebook token exchange failed (${detail})`);
        }
        const uRes = await activeFetch(
          `https://graph.facebook.com/v19.0/me?fields=id,name,email,picture.type(large)&access_token=${encodeURIComponent(tokData.access_token)}`
        );
        const uData = await uRes.json().catch(() => ({}));
        if (!uRes.ok || !uData.id) {
          const detail = (uData.error && uData.error.message) || `HTTP ${uRes.status}`;
          throw new Error(`Could not load Facebook account profile (${detail}).`);
        }
        profile = {
          providerId: `facebook:${uData.id}`,
          email: String(uData.email || "").toLowerCase(),
          name: uData.name || (uData.email ? String(uData.email).split("@")[0] : "Collector"),
          avatarUrl: uData.picture && uData.picture.data ? uData.picture.data.url : "",
          provider: "facebook"
        };
      } else if (providerParam === "apple") {
        let clientSecret = "";
        try {
          clientSecret = buildAppleClientSecret(cfg);
        } catch (keyErr) {
          throw new Error("Apple Sign-In private key (APPLE_PRIVATE_KEY) is invalid. Check PEM formatting in Netlify Environment Variables.");
        }
        const tokRes = await activeFetch("https://appleid.apple.com/auth/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: cfg.clientId,
            client_secret: clientSecret,
            code,
            grant_type: "authorization_code",
            redirect_uri: cfg.redirectUri
          })
        });
        const tokData = await tokRes.json().catch(() => ({}));
        if (!tokRes.ok || !tokData.id_token) {
          const detail = tokData.error_description || tokData.error || `HTTP ${tokRes.status}`;
          throw new Error(`Apple token exchange failed (${detail})`);
        }
        let idPayload = null;
        try {
          const jwtParts = String(tokData.id_token).split(".");
          if (jwtParts.length === 3) {
            idPayload = JSON.parse(base64UrlDecode(jwtParts[1]));
          }
        } catch {}
        if (!idPayload || !idPayload.sub) {
          throw new Error("Apple returned an invalid identity token.");
        }
        let appleName = "";
        if (appleUserRaw) {
          try {
            const parsedUser = JSON.parse(appleUserRaw);
            appleName = [parsedUser?.name?.firstName, parsedUser?.name?.lastName].filter(Boolean).join(" ").trim();
          } catch {}
        }
        profile = {
          providerId: `apple:${idPayload.sub}`,
          email: String(idPayload.email || "").toLowerCase(),
          name: appleName || (idPayload.email ? String(idPayload.email).split("@")[0] : "Apple Collector"),
          avatarUrl: "",
          provider: "apple"
        };
      }

      const store = await getUserStore(injectedStore, req.url, storeFactory);
      const userKey = `oauth_${crypto.createHash("sha256").update(profile.providerId).digest("hex").slice(0, 24)}`;
      const existing = (await store.get(userKey, { type: "json" })) || null;
      const user = existing
        ? {
            ...existing,
            email: profile.email || existing.email,
            name: profile.name || existing.name,
            nickname: existing.nickname || profile.name || existing.name,
            avatarUrl: existing.avatarUrl || profile.avatarUrl || "",
            updatedAt: Date.now()
          }
        : {
            id: userKey,
            providerId: profile.providerId,
            provider: profile.provider,
            email: profile.email,
            name: profile.name,
            nickname: sanitizeNickname(profile.name) || "Collector",
            handle: sanitizeHandle(profile.name || profile.email),
            avatarUrl: sanitizeAvatarUrl(profile.avatarUrl),
            createdAt: Date.now(),
            updatedAt: Date.now()
          };

      // Mirror Apple/Facebook/custom Google users into Netlify Identity dashboard when enabled
      const synced = await syncOAuthUserToNetlifyIdentity(user, { adminClient: identityAdmin });
      if (synced && synced.synced) {
        user.identityId = synced.identityId || user.identityId || "";
        user.roles = Array.isArray(synced.roles) ? synced.roles : (user.roles || []);
        user.managedBy = "netlify-identity";
      }

      await store.setJSON(userKey, user);

      const sessionToken = signToken({ sub: user.id, handle: user.handle, provider: user.provider });
      const targetOrigin = (verifiedState && verifiedState.iosApp) ? "endgroove://auth" : (isAllowedReturnOrigin(verifiedState.returnOrigin, origin) ? verifiedState.returnOrigin : origin);
      return redirectToApp(targetOrigin, { ok: true, user: publicUser(user), token: sessionToken });
    } catch (err) {
      const targetOrigin = (verifiedState && verifiedState.iosApp) ? "endgroove://auth" : (isAllowedReturnOrigin(verifiedState.returnOrigin, origin) ? verifiedState.returnOrigin : origin);
      return redirectToApp(targetOrigin, { error: err.message || `${providerParam} sign-in failed` });
    }
  }

  // JSON API actions: signup, login, me, updateProfile, recover, verify, logout
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const action = String(body.action || "").toLowerCase();

  if (action === "signup") {
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const nickname = sanitizeNickname(body.nickname || body.name || "");
    const avatarUrl = sanitizeAvatarUrl(body.avatarUrl || "");

    if (!isValidEmail(email)) {
      return Response.json({ error: "Please enter a valid email address." }, { status: 400 });
    }
    if (password.length < 8) {
      return Response.json({ error: "Password must be at least 8 characters." }, { status: 400 });
    }

    const displayNick = nickname || email.split("@")[0];
    const handle = sanitizeHandle(displayNick || email.split("@")[0]);

    // Primary path: Netlify Identity user management
    const idCfg = await resolveIdentity();
    if (idCfg.enabled) {
      if (idCfg.disableSignup) {
        return Response.json({ error: "Sign-ups are invite-only on this site. Ask the admin for an invite link." }, { status: 403 });
      }
      const signupRes = await identitySignup(
        origin,
        { email, password, nickname: displayNick, avatarUrl, handle },
        { fetchImpl: activeFetch }
      );
      if (!signupRes.ok) {
        return Response.json({ error: signupRes.error }, { status: signupRes.status || 400 });
      }
      // If autoconfirm is enabled or user is already confirmed, sign in right away
      if (signupRes.confirmed || idCfg.autoconfirm) {
        const loginRes = await identityLogin(origin, { email, password }, { fetchImpl: activeFetch });
        if (loginRes.ok) {
          return Response.json(
            {
              ok: true,
              user: loginRes.user,
              token: loginRes.token,
              refreshToken: loginRes.refreshToken,
              managedBy: "netlify-identity"
            },
            { status: 201 }
          );
        }
      }
      return Response.json(
        {
          ok: true,
          confirmationRequired: true,
          email,
          user: signupRes.user,
          managedBy: "netlify-identity",
          message: "Check your email inbox for a confirmation link to activate your account."
        },
        { status: 201 }
      );
    }

    // Fallback path when Netlify Identity is not enabled yet: branch-scoped Netlify Blobs
    const store = await getUserStore(injectedStore, req.url, storeFactory);
    const emailKey = `email_${crypto.createHash("sha256").update(email).digest("hex").slice(0, 28)}`;
    const existing = await store.get(emailKey, { type: "json" });
    if (existing) {
      return Response.json({ error: "An account with this email already exists. Sign in instead." }, { status: 409 });
    }

    const user = {
      id: emailKey,
      provider: "email",
      email,
      name: displayNick,
      nickname: displayNick,
      handle,
      avatarUrl,
      passwordHash: hashPassword(password),
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    await store.setJSON(emailKey, user);
    const token = signToken({ sub: user.id, handle: user.handle, provider: "email" });
    return Response.json({ ok: true, user: publicUser(user), token }, { status: 201 });
  }

  if (action === "login") {
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!isValidEmail(email) || !password) {
      return Response.json({ error: "Enter both email and password." }, { status: 400 });
    }

    const idCfg = await resolveIdentity();
    if (idCfg.enabled) {
      const loginRes = await identityLogin(origin, { email, password }, { fetchImpl: activeFetch });
      if (!loginRes.ok) {
        return Response.json({ error: loginRes.error }, { status: loginRes.status || 401 });
      }
      return Response.json({
        ok: true,
        user: loginRes.user,
        token: loginRes.token,
        refreshToken: loginRes.refreshToken,
        managedBy: "netlify-identity"
      });
    }

    const store = await getUserStore(injectedStore, req.url, storeFactory);
    const emailKey = `email_${crypto.createHash("sha256").update(email).digest("hex").slice(0, 28)}`;
    const existing = await store.get(emailKey, { type: "json" });
    if (!existing || !existing.passwordHash || !verifyPassword(password, existing.passwordHash)) {
      return Response.json({ error: "Incorrect email or password." }, { status: 401 });
    }

    const token = signToken({ sub: existing.id, handle: existing.handle, provider: "email" });
    return Response.json({ ok: true, user: publicUser(existing), token });
  }

  if (action === "me") {
    const token = String(body.token || req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const refreshToken = String(body.refreshToken || "").trim();

    // 1. Check Endgroove signed session token (Apple/Facebook OAuth or Blobs email fallback)
    const verified = verifyToken(token);
    if (verified && verified.sub) {
      const store = await getUserStore(injectedStore, req.url, storeFactory);
      const user = await store.get(verified.sub, { type: "json" });
      if (!user) {
        return Response.json({ error: "Account not found." }, { status: 404 });
      }
      return Response.json({ ok: true, user: publicUser(user) });
    }

    // 2. Otherwise verify as a Netlify Identity JWT (with automatic refresh fallback).
    // Note: Do not gate behind /.netlify/identity/settings probe when a JWT or refreshToken is already present,
    // so Google / Identity callbacks succeed even if the settings self-fetch fails or is uncached.
    const isOfflineMockOnly = Boolean((injectedStore || storeFactory) && !fetchImpl && !identitySettings);
    if (!isOfflineMockOnly && (token || refreshToken)) {
      const idCfg = identitySettings ? identitySettings : (looksLikeJwt(token) || refreshToken ? { enabled: true } : await resolveIdentity());
      if (idCfg.enabled) {
        if (token) {
          const idUserRes = await identityGetUser(origin, token, { fetchImpl: activeFetch });
          if (idUserRes.ok) {
            return Response.json({ ok: true, user: idUserRes.user, token, refreshToken, managedBy: "netlify-identity" });
          }
        }
        if (refreshToken) {
          const refRes = await identityRefresh(origin, refreshToken, { fetchImpl: activeFetch });
          if (refRes.ok) {
            return Response.json({
              ok: true,
              user: refRes.user,
              token: refRes.token,
              refreshToken: refRes.refreshToken,
              managedBy: "netlify-identity"
            });
          }
        }
      }
    }

    return Response.json({ error: "Session expired or invalid." }, { status: 401 });
  }

  if (action === "updateprofile") {
    const token = String(body.token || req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const verified = verifyToken(token);

    if (verified && verified.sub) {
      const store = await getUserStore(injectedStore, req.url, storeFactory);
      const existing = await store.get(verified.sub, { type: "json" });
      if (!existing) {
        return Response.json({ error: "Account not found." }, { status: 404 });
      }
      const nextNick = body.nickname !== undefined ? sanitizeNickname(body.nickname) : existing.nickname;
      const nextAvatar = body.avatarUrl !== undefined ? sanitizeAvatarUrl(body.avatarUrl) : existing.avatarUrl;
      const updated = {
        ...existing,
        nickname: nextNick || existing.name || existing.handle,
        avatarUrl: nextAvatar,
        updatedAt: Date.now()
      };
      // Keep mirrored Netlify Identity user_metadata in sync too
      if (updated.email) {
        await syncOAuthUserToNetlifyIdentity(updated, { adminClient: identityAdmin });
      }
      await store.setJSON(verified.sub, updated);
      return Response.json({ ok: true, user: publicUser(updated) });
    }

    // Netlify Identity JWT profile update (persists nickname & avatar_url directly into Identity user_metadata)
    const isOfflineMockOnly = Boolean((injectedStore || storeFactory) && !fetchImpl && !identitySettings);
    const idCfg = isOfflineMockOnly
      ? { enabled: false }
      : (identitySettings ? identitySettings : (looksLikeJwt(token) ? { enabled: true } : await resolveIdentity()));
    if (idCfg.enabled && token) {
      const updRes = await identityUpdateUser(
        origin,
        token,
        { nickname: body.nickname, avatarUrl: body.avatarUrl, handle: body.handle },
        { fetchImpl: activeFetch }
      );
      if (!updRes.ok) {
        return Response.json({ error: updRes.error }, { status: updRes.status || 401 });
      }
      return Response.json({ ok: true, user: updRes.user, managedBy: "netlify-identity" });
    }

    return Response.json({ error: "Sign in to update your profile." }, { status: 401 });
  }

  if (action === "recover") {
    const email = String(body.email || "").trim().toLowerCase();
    if (!isValidEmail(email)) {
      return Response.json({ error: "Enter a valid email address." }, { status: 400 });
    }
    const idCfg = await resolveIdentity();
    if (!idCfg.enabled) {
      return Response.json(
        { error: "Enable Netlify Identity in your Netlify dashboard to send password recovery emails." },
        { status: 501 }
      );
    }
    const recRes = await identityRecover(origin, email, { fetchImpl: activeFetch });
    if (!recRes.ok) {
      return Response.json({ error: recRes.error }, { status: recRes.status || 400 });
    }
    return Response.json({
      ok: true,
      managedBy: "netlify-identity",
      message: "If an account exists for that email, a password reset link has been sent."
    });
  }

  if (action === "verify") {
    const type = String(body.type || "signup").toLowerCase();
    const verifyTokenVal = String(body.token || "").trim();
    const password = body.password !== undefined ? String(body.password) : "";
    const nickname = body.nickname !== undefined ? sanitizeNickname(body.nickname) : "";

    if (!verifyTokenVal) {
      return Response.json({ error: "Missing verification token." }, { status: 400 });
    }
    if ((type === "recovery" || type === "invite") && password && password.length < 8) {
      return Response.json({ error: "New password must be at least 8 characters." }, { status: 400 });
    }

    const idCfg = await resolveIdentity();
    if (!idCfg.enabled) {
      return Response.json({ error: "Netlify Identity is not enabled on this site." }, { status: 501 });
    }
    const verRes = await identityVerify(
      origin,
      { type, token: verifyTokenVal, password: password || undefined, nickname: nickname || undefined },
      { fetchImpl: activeFetch }
    );
    if (!verRes.ok) {
      return Response.json({ error: verRes.error }, { status: verRes.status || 400 });
    }
    return Response.json({
      ok: true,
      user: verRes.user,
      token: verRes.token,
      refreshToken: verRes.refreshToken,
      managedBy: "netlify-identity"
    });
  }

  if (action === "deleteaccount") {
    const token = String(body.token || req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return Response.json({ error: "Sign in to delete your account." }, { status: 401 });
    }
    const verified = verifyToken(token);
    if (verified && verified.sub) {
      const rawSub = String(verified.sub).trim();
      const lowerSub = rawSub.toLowerCase();
      const store = await getUserStore(injectedStore, req.url, storeFactory);
      const keysToClear = [...new Set([
        rawSub, lowerSub,
        `discogs:${lowerSub}`, `apikeys:${lowerSub}`, `prefs:${lowerSub}`,
        `discogs:${rawSub}`, `apikeys:${rawSub}`, `prefs:${rawSub}`
      ])];
      for (const k of keysToClear) {
        if (typeof store.delete === "function") {
          await store.delete(k);
        } else {
          await store.setJSON(k, null);
        }
      }
      return Response.json({ ok: true, deleted: true, accountId: lowerSub });
    }
    const isOfflineMockOnly = Boolean((injectedStore || storeFactory) && !fetchImpl && !identitySettings);
    const idCfg = isOfflineMockOnly
      ? { enabled: false }
      : (identitySettings ? identitySettings : (looksLikeJwt(token) ? { enabled: true } : await resolveIdentity()));
    if (idCfg.enabled && looksLikeJwt(token)) {
      const meRes = await identityGetUser(origin, token, { fetchImpl: activeFetch });
      if (!meRes.ok || !meRes.user) {
        return Response.json({ error: meRes.error || "Invalid session." }, { status: 401 });
      }
      if (identityAdmin && typeof identityAdmin.deleteUser === "function" && meRes.user.id) {
        try {
          await identityAdmin.deleteUser(meRes.user.id);
        } catch {
          // Non-fatal if admin endpoint is unavailable
        }
      }
      const idAccountId = String(meRes.user.id || meRes.user.email || "").trim().toLowerCase();
      if (idAccountId) {
        try {
          const store = await getUserStore(injectedStore, req.url, storeFactory);
          if (typeof store.delete === "function") {
            await store.delete(`discogs:${idAccountId}`);
            await store.delete(`apikeys:${idAccountId}`);
            await store.delete(`prefs:${idAccountId}`);
          } else {
            await store.setJSON(`discogs:${idAccountId}`, null);
            await store.setJSON(`apikeys:${idAccountId}`, null);
          }
        } catch {}
      }
      return Response.json({ ok: true, deleted: true, accountId: meRes.user.id || meRes.user.email, managedBy: "netlify-identity" });
    }
    return Response.json({ error: "Sign in to delete your account." }, { status: 401 });
  }

  if (
    action === "savediscogscreds" || action === "getdiscogscreds" || action === "cleardiscogscreds" ||
    action === "saveapikeys" || action === "getapikeys" || action === "clearapikeys" ||
    action === "saveprefs" || action === "getprefs"
  ) {
    const token = String(body.token || req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return Response.json({ error: "Sign in to sync account API keys and credentials." }, { status: 401 });
    }
    let accountId = "";
    let rawAccountId = "";
    const verified = verifyToken(token);
    if (verified && verified.sub) {
      rawAccountId = String(verified.sub).trim();
      accountId = rawAccountId.toLowerCase();
    } else {
      const isOfflineMockOnly = Boolean((injectedStore || storeFactory) && !fetchImpl && !identitySettings);
      const idCfg = isOfflineMockOnly
        ? { enabled: false }
        : (identitySettings ? identitySettings : (looksLikeJwt(token) ? { enabled: true } : await resolveIdentity()));
      if (idCfg.enabled && looksLikeJwt(token)) {
        const meRes = await identityGetUser(origin, token, { fetchImpl: activeFetch });
        if (meRes.ok && meRes.user) {
          rawAccountId = String(meRes.user.id || meRes.user.email || "").trim();
          accountId = rawAccountId.toLowerCase();
        }
      }
    }
    if (!accountId) {
      return Response.json({ error: "Invalid or expired session." }, { status: 401 });
    }
    const store = await getUserStore(injectedStore, req.url, storeFactory);
    const credKey = `discogs:${accountId}`;
    const apiKeysKey = `apikeys:${accountId}`;
    const prefsKey = `prefs:${accountId}`;
    const legacyCredKey = rawAccountId && rawAccountId !== accountId ? `discogs:${rawAccountId}` : "";
    const legacyApiKeysKey = rawAccountId && rawAccountId !== accountId ? `apikeys:${rawAccountId}` : "";

    if (action === "getprefs") {
      const storedPrefs = (await store.get(prefsKey, { type: "json" })) || null;
      return Response.json({ ok: true, prefs: storedPrefs });
    }
    if (action === "saveprefs") {
      const incoming = body.prefs && typeof body.prefs === "object" ? body.prefs : {};
      const existing = (await store.get(prefsKey, { type: "json" })) || {};
      const cleanPrefs = {
        ...existing,
        themeMode: ["auto", "day", "night"].includes(incoming.themeMode) ? incoming.themeMode : (existing.themeMode || "auto"),
        language: typeof incoming.language === "string" && incoming.language.trim() ? incoming.language.trim().slice(0, 20) : (existing.language || "auto"),
        streamingService: ["apple", "spotify", "tidal", "youtube"].includes(incoming.streamingService) ? incoming.streamingService : (existing.streamingService || "apple"),
        cameraAutoCapture: typeof incoming.cameraAutoCapture === "boolean" ? incoming.cameraAutoCapture : Boolean(existing.cameraAutoCapture),
        crateViewMode: ["list", "crate"].includes(incoming.crateViewMode) ? incoming.crateViewMode : (existing.crateViewMode || "list"),
        shelfGroupBy: typeof incoming.shelfGroupBy === "string" ? incoming.shelfGroupBy.slice(0, 24) : (existing.shelfGroupBy || "none"),
        shelfSortBy: typeof incoming.shelfSortBy === "string" ? incoming.shelfSortBy.slice(0, 24) : (existing.shelfSortBy || "recent"),
        chatProvider: typeof incoming.chatProvider === "string" ? incoming.chatProvider.slice(0, 24) : (existing.chatProvider || "gemini"),
        chatModel: typeof incoming.chatModel === "string" ? incoming.chatModel.slice(0, 80) : (existing.chatModel || ""),
        chatVoiceReplies: typeof incoming.chatVoiceReplies === "boolean" ? incoming.chatVoiceReplies : Boolean(existing.chatVoiceReplies),
        chatUseForLookup: typeof incoming.chatUseForLookup === "boolean" ? incoming.chatUseForLookup : (existing.chatUseForLookup !== false),
        guidedTourDone: typeof incoming.guidedTourDone === "boolean" ? incoming.guidedTourDone : Boolean(existing.guidedTourDone),
        blockedUsers: Array.isArray(incoming.blockedUsers) ? incoming.blockedUsers.slice(0, 100).map(u => String(u).trim().slice(0, 60)).filter(Boolean) : (Array.isArray(existing.blockedUsers) ? existing.blockedUsers : []),
        githubRepoUrl: typeof incoming.githubRepoUrl === "string" ? incoming.githubRepoUrl.trim().slice(0, 160) : (existing.githubRepoUrl || ""),
        updatedAt: Number(incoming.updatedAt) || Date.now()
      };
      await store.setJSON(prefsKey, cleanPrefs);
      return Response.json({ ok: true, saved: true, prefs: cleanPrefs });
    }
    if (action === "getdiscogscreds") {
      let stored = await store.get(credKey, { type: "json" });
      if (!stored && legacyCredKey) stored = await store.get(legacyCredKey, { type: "json" });
      if (stored) return Response.json({ ok: true, credentials: stored });
      let bundle = await store.get(apiKeysKey, { type: "json" });
      if (!bundle && legacyApiKeysKey) bundle = await store.get(legacyApiKeysKey, { type: "json" });
      return Response.json({ ok: true, credentials: (bundle && bundle.discogs) || null });
    }
    if (action === "cleardiscogscreds") {
      if (typeof store.delete === "function") {
        await store.delete(credKey);
      } else {
        await store.setJSON(credKey, null);
      }
      const existingBundle = await store.get(apiKeysKey, { type: "json" });
      if (existingBundle && typeof existingBundle === "object") {
        existingBundle.discogs = null;
        existingBundle.updatedAt = Date.now();
        await store.setJSON(apiKeysKey, existingBundle);
      }
      return Response.json({ ok: true, cleared: true });
    }
    if (action === "savediscogscreds") {
      const creds = {
        username: String(body.discogsUsername || "").trim().slice(0, 80),
        token: String(body.discogsToken || "").trim().slice(0, 240),
        oauthToken: String(body.discogsOAuthToken || "").trim().slice(0, 240),
        oauthSecret: String(body.discogsOAuthSecret || "").trim().slice(0, 240),
        updatedAt: Date.now()
      };
      await store.setJSON(credKey, creds);
      const existingBundle = (await store.get(apiKeysKey, { type: "json" })) || {};
      await store.setJSON(apiKeysKey, {
        ...existingBundle,
        discogs: creds,
        updatedAt: creds.updatedAt
      });
      return Response.json({ ok: true, saved: true, updatedAt: creds.updatedAt });
    }
    if (action === "getapikeys") {
      let bundle = (await store.get(apiKeysKey, { type: "json" })) || null;
      if (!bundle && legacyApiKeysKey) {
        bundle = (await store.get(legacyApiKeysKey, { type: "json" })) || null;
      }
      bundle = bundle || {};
      let discogs = bundle.discogs || null;
      if (!discogs) {
        discogs = (await store.get(credKey, { type: "json" })) || null;
      }
      if (!discogs && legacyCredKey) {
        discogs = (await store.get(legacyCredKey, { type: "json" })) || null;
      }
      const ai = bundle.ai || null;
      const hasAny = Boolean(discogs || ai);
      return Response.json({
        ok: true,
        apiKeys: hasAny ? { discogs, ai, updatedAt: bundle.updatedAt || (discogs && discogs.updatedAt) || 0 } : null
      });
    }
    if (action === "clearapikeys") {
      const scope = String(body.scope || "all").trim().toLowerCase();
      if (scope === "ai") {
        const existingBundle = (await store.get(apiKeysKey, { type: "json" })) || {};
        existingBundle.ai = null;
        existingBundle.updatedAt = Date.now();
        await store.setJSON(apiKeysKey, existingBundle);
      } else if (scope === "discogs") {
        if (typeof store.delete === "function") await store.delete(credKey);
        else await store.setJSON(credKey, null);
        const existingBundle = (await store.get(apiKeysKey, { type: "json" })) || {};
        existingBundle.discogs = null;
        existingBundle.updatedAt = Date.now();
        await store.setJSON(apiKeysKey, existingBundle);
      } else {
        if (typeof store.delete === "function") {
          await store.delete(apiKeysKey);
          await store.delete(credKey);
        } else {
          await store.setJSON(apiKeysKey, null);
          await store.setJSON(credKey, null);
        }
      }
      return Response.json({ ok: true, cleared: true, scope });
    }
    // action === "saveapikeys"
    const existingBundle = (await store.get(apiKeysKey, { type: "json" })) || {};
    const now = Date.now();
    const nextBundle = { ...existingBundle, updatedAt: now };
    if (body.discogs && typeof body.discogs === "object") {
      const d = {
        username: String(body.discogs.username || "").trim().slice(0, 80),
        token: String(body.discogs.token || "").trim().slice(0, 240),
        oauthToken: String(body.discogs.oauthToken || "").trim().slice(0, 240),
        oauthSecret: String(body.discogs.oauthSecret || "").trim().slice(0, 240),
        updatedAt: now
      };
      nextBundle.discogs = d;
      await store.setJSON(credKey, d);
    }
    if (body.ai && typeof body.ai === "object") {
      const rawProv = String(body.ai.provider || "gemini").trim().toLowerCase();
      const allowedProvs = new Set(["gemini", "openai", "anthropic", "custom"]);
      nextBundle.ai = {
        provider: allowedProvs.has(rawProv) ? rawProv : "gemini",
        apiKey: String(body.ai.apiKey || "").trim().slice(0, 320),
        model: String(body.ai.model || "").trim().slice(0, 120),
        baseUrl: String(body.ai.baseUrl || "").trim().slice(0, 240),
        voiceReplies: Boolean(body.ai.voiceReplies),
        useForLookup: body.ai.useForLookup !== false,
        updatedAt: now
      };
    }
    await store.setJSON(apiKeysKey, nextBundle);
    return Response.json({ ok: true, saved: true, updatedAt: now });
  }

  if (action === "logout") {
    const token = String(body.token || req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (token && !verifyToken(token)) {
      const idCfg = await resolveIdentity();
      if (idCfg.enabled) {
        await identityLogout(origin, token, { fetchImpl: activeFetch });
      }
    }
    return Response.json({ ok: true });
  }

  return Response.json({ error: "Unknown auth action" }, { status: 400 });
}

export default async (req) => handleAuthRequest(req);
