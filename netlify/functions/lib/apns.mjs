import crypto from "node:crypto";
import http2 from "node:http2";

const APNS_PROD_HOST = "https://api.push.apple.com";
const APNS_SANDBOX_HOST = "https://api.sandbox.push.apple.com";
const DEFAULT_BUNDLE_ID = "app.endgroove.ios";
const JWT_CACHE_TTL_SEC = 45 * 60; // Apple allows up to 60 min; rotate at 45 min

let cachedJwt = { cacheKey: "", token: "", issuedAt: 0 };

export function clearApnsJwtCache() {
  cachedJwt = { cacheKey: "", token: "", issuedAt: 0 };
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function normalizeApnsPrivateKey(rawKey) {
  const s = String(rawKey || "").trim();
  if (!s) return "";
  // Support single-line env vars with literal \n escapes
  return s.replace(/\\n/g, "\n");
}

export function getApnsConfig(env = process.env) {
  const keyId = String((env && env.APNS_KEY_ID) || "").trim();
  const teamId = String((env && env.APNS_TEAM_ID) || "").trim();
  const privateKeyPem = normalizeApnsPrivateKey((env && env.APNS_PRIVATE_KEY) || "");
  const bundleId = String((env && env.APNS_BUNDLE_ID) || DEFAULT_BUNDLE_ID).trim() || DEFAULT_BUNDLE_ID;
  const sandbox = String((env && env.APNS_SANDBOX) || "").trim().toLowerCase() === "true";
  const configured = Boolean(keyId && teamId && privateKeyPem);
  return { keyId, teamId, privateKeyPem, bundleId, sandbox, configured };
}

export function isValidApnsDeviceToken(token) {
  const clean = String(token || "").trim();
  return /^[a-fA-F0-9]{64,256}$/.test(clean);
}

export function buildApnsJwt({ keyId, teamId, privateKeyPem, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!keyId || !teamId || !privateKeyPem) {
    throw new Error("Missing APNs signing credentials (APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY).");
  }
  const cacheKey = `${keyId}:${teamId}:${privateKeyPem.slice(-24)}`;
  if (
    cachedJwt.token &&
    cachedJwt.cacheKey === cacheKey &&
    (nowSec - cachedJwt.issuedAt) >= 0 &&
    (nowSec - cachedJwt.issuedAt) < JWT_CACHE_TTL_SEC
  ) {
    return cachedJwt.token;
  }

  const header = base64UrlEncode(JSON.stringify({ alg: "ES256", kid: keyId }));
  const payload = base64UrlEncode(JSON.stringify({ iss: teamId, iat: nowSec }));
  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: privateKeyPem,
    dsaEncoding: "ieee-p1363"
  });
  const jwt = `${signingInput}.${base64UrlEncode(signature)}`;
  cachedJwt = { cacheKey, token: jwt, issuedAt: nowSec };
  return jwt;
}

export function buildApnsPayload({
  title = "Endgroove",
  subtitle = "",
  body = "",
  badge = null,
  sound = "default",
  category = "",
  threadId = "",
  deepLink = "",
  data = {}
} = {}) {
  const alert = { title: String(title || "Endgroove").slice(0, 120) };
  if (subtitle) alert.subtitle = String(subtitle).slice(0, 120);
  if (body) alert.body = String(body).slice(0, 400);
  const aps = { alert };
  if (sound !== null && sound !== "") aps.sound = sound;
  if (typeof badge === "number" && Number.isFinite(badge) && badge >= 0) aps.badge = Math.floor(badge);
  if (category) aps.category = String(category);
  if (threadId) aps["thread-id"] = String(threadId);
  const out = { aps, ...(data && typeof data === "object" ? data : {}) };
  if (deepLink) out.deepLink = String(deepLink);
  return out;
}

function sendViaHttp2({ authority, path, headers, bodyStr, timeoutMs = 8000 }) {
  return new Promise((resolve) => {
    let client;
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      try { if (client) client.close(); } catch {}
      resolve(res);
    };

    try {
      client = http2.connect(authority);
    } catch (err) {
      return finish({ status: 0, apnsId: "", reason: err?.message || "HTTP/2 connect failed" });
    }

    const timer = setTimeout(() => {
      finish({ status: 0, apnsId: "", reason: "APNs request timed out" });
    }, timeoutMs);

    client.on("error", (err) => {
      clearTimeout(timer);
      finish({ status: 0, apnsId: "", reason: err?.message || "HTTP/2 client error" });
    });

    const req = client.request({
      ":method": "POST",
      ":path": path,
      ...headers
    });

    let status = 0;
    let apnsId = "";
    const chunks = [];

    req.on("response", (resHeaders) => {
      status = Number(resHeaders[":status"]) || 0;
      apnsId = String(resHeaders["apns-id"] || "");
    });
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("error", (err) => {
      clearTimeout(timer);
      finish({ status: 0, apnsId, reason: err?.message || "APNs stream error" });
    });
    req.on("end", () => {
      clearTimeout(timer);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let reason = "";
      try {
        const parsed = rawBody ? JSON.parse(rawBody) : null;
        if (parsed && parsed.reason) reason = String(parsed.reason);
      } catch {}
      finish({ status, apnsId, reason });
    });

    req.end(bodyStr);
  });
}

export async function sendApnsNotification({
  deviceToken,
  title,
  subtitle = "",
  body = "",
  badge = null,
  sound = "default",
  category = "",
  threadId = "",
  deepLink = "",
  data = {},
  collapseId = "",
  bundleId,
  sandbox,
  keyId,
  teamId,
  privateKeyPem,
  env = process.env,
  transport = null
} = {}) {
  const cleanToken = String(deviceToken || "").trim().toLowerCase();
  if (!isValidApnsDeviceToken(cleanToken)) {
    return { ok: false, status: 400, reason: "BadDeviceToken", invalidToken: true };
  }

  const cfg = getApnsConfig(env);
  const effKeyId = keyId || cfg.keyId;
  const effTeamId = teamId || cfg.teamId;
  const effPrivateKey = normalizeApnsPrivateKey(privateKeyPem || cfg.privateKeyPem);
  const effBundleId = bundleId || cfg.bundleId;
  const effSandbox = typeof sandbox === "boolean" ? sandbox : cfg.sandbox;

  if (!effKeyId || !effTeamId || !effPrivateKey) {
    return { ok: false, status: 501, notConfigured: true, reason: "APNs credentials not configured" };
  }

  let jwt;
  try {
    jwt = buildApnsJwt({ keyId: effKeyId, teamId: effTeamId, privateKeyPem: effPrivateKey });
  } catch (err) {
    return { ok: false, status: 500, reason: err?.message || "Failed to sign APNs JWT" };
  }

  const authority = effSandbox ? APNS_SANDBOX_HOST : APNS_PROD_HOST;
  const path = `/3/device/${encodeURIComponent(cleanToken)}`;
  const payload = buildApnsPayload({ title, subtitle, body, badge, sound, category, threadId, deepLink, data });
  const bodyStr = JSON.stringify(payload);
  const headers = {
    authorization: `bearer ${jwt}`,
    "apns-topic": effBundleId,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "content-type": "application/json"
  };
  if (collapseId) headers["apns-collapse-id"] = String(collapseId).slice(0, 64);

  const sender = typeof transport === "function" ? transport : sendViaHttp2;
  const res = await sender({ authority, path, headers, bodyStr, payload });
  const status = Number(res && res.status) || 0;
  const reason = String((res && res.reason) || "");
  const invalidToken =
    status === 410 ||
    reason === "Unregistered" ||
    reason === "BadDeviceToken" ||
    reason === "DeviceTokenNotForTopic";

  return {
    ok: status === 200,
    status,
    apnsId: String((res && res.apnsId) || ""),
    reason,
    invalidToken
  };
}
