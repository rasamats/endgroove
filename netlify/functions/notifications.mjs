import { openScopedBlobStore } from "./lib/blob-store.mjs";
import { getApnsConfig, isValidApnsDeviceToken, sendApnsNotification } from "./lib/apns.mjs";

export const DEFAULT_PUSH_PREFS = {
  wantlistPrices: true,
  feedUpdates: true,
  communityActivity: true,
  crateTransfers: true,
  discogsSync: true
};

const MAX_DEVICES_PER_USER = 8;

function sanitizeUserKey(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9._@-]+/g, "")
    .slice(0, 80);
}

export function sanitizePushPrefs(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    wantlistPrices: src.wantlistPrices !== false,
    feedUpdates: src.feedUpdates !== false,
    communityActivity: src.communityActivity !== false,
    crateTransfers: src.crateTransfers !== false,
    discogsSync: src.discogsSync !== false
  };
}

function userBlobKey(userKey) {
  return `push-user:${userKey}`;
}

async function openPushStore(reqUrl, injectedStore = null, storeFactory = null) {
  return openScopedBlobStore("endgroove-push", { reqUrl, injectedStore, storeFactory });
}

async function readUserPushRecord(store, userKey) {
  if (!store || !userKey) return { userKey, devices: [], prefs: { ...DEFAULT_PUSH_PREFS }, updatedAt: 0 };
  try {
    const rec = await store.get(userBlobKey(userKey), { type: "json" });
    if (rec && typeof rec === "object") {
      return {
        userKey,
        devices: Array.isArray(rec.devices) ? rec.devices.filter(d => d && isValidApnsDeviceToken(d.token)) : [],
        prefs: sanitizePushPrefs(rec.prefs),
        updatedAt: Number(rec.updatedAt) || 0
      };
    }
  } catch {}
  return { userKey, devices: [], prefs: { ...DEFAULT_PUSH_PREFS }, updatedAt: 0 };
}

async function writeUserPushRecord(store, rec) {
  if (!store || !rec || !rec.userKey) return false;
  await store.setJSON(userBlobKey(rec.userKey), {
    userKey: rec.userKey,
    devices: (rec.devices || []).slice(0, MAX_DEVICES_PER_USER),
    prefs: sanitizePushPrefs(rec.prefs),
    updatedAt: Date.now()
  });
  return true;
}

/**
 * Reusable server-side helper to dispatch an APNs push to all registered iOS
 * devices for a user, honoring per-category opt-in preferences and auto-pruning
 * any dead/unregistered device tokens (HTTP 410 / BadDeviceToken).
 */
export async function dispatchPushToUser({
  reqUrl = "",
  store = null,
  storeFactory = null,
  userId = "",
  category = "",
  title = "Endgroove",
  subtitle = "",
  body = "",
  deepLink = "",
  collapseId = "",
  data = {},
  env = process.env,
  transport = null
} = {}) {
  const userKey = sanitizeUserKey(userId);
  if (!userKey) return { ok: false, skipped: true, reason: "missing_user" };

  const cfg = getApnsConfig(env);
  if (!cfg.configured && typeof transport !== "function") {
    return { ok: false, skipped: true, notConfigured: true, reason: "apns_not_configured" };
  }

  const pushStore = await openPushStore(reqUrl, store, storeFactory);
  const rec = await readUserPushRecord(pushStore, userKey);
  if (!rec.devices.length) {
    return { ok: true, sent: 0, skipped: true, reason: "no_registered_devices" };
  }

  if (category && Object.prototype.hasOwnProperty.call(rec.prefs, category) && rec.prefs[category] === false) {
    return { ok: true, sent: 0, skipped: true, reason: "category_disabled" };
  }

  let sent = 0;
  let failed = 0;
  let pruned = 0;
  const survivingDevices = [];
  const results = [];

  for (const dev of rec.devices) {
    const res = await sendApnsNotification({
      deviceToken: dev.token,
      title,
      subtitle,
      body,
      category,
      deepLink,
      collapseId,
      data: { ...data, category },
      sandbox: dev.environment === "sandbox" ? true : (dev.environment === "production" ? false : cfg.sandbox),
      bundleId: dev.bundleId || cfg.bundleId,
      env,
      transport
    });
    results.push({ ok: res.ok, status: res.status, reason: res.reason || "", invalidToken: Boolean(res.invalidToken) });
    if (res.ok) {
      sent += 1;
      survivingDevices.push(dev);
    } else if (res.invalidToken) {
      pruned += 1;
    } else {
      failed += 1;
      survivingDevices.push(dev);
    }
  }

  if (pruned > 0) {
    rec.devices = survivingDevices;
    await writeUserPushRecord(pushStore, rec);
  }

  return { ok: sent > 0 || failed === 0, sent, failed, pruned, results };
}

export async function handleNotificationsRequest(req, options = {}) {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (req.method !== "POST") {
    return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const action = String(body?.action || "").trim().toLowerCase();
  const userKey = sanitizeUserKey(body?.userId || body?.username || body?.accountId || "");
  if (!userKey) {
    return Response.json({ ok: false, error: "Sign in to your Endgroove account first to manage push notifications." }, { status: 400 });
  }

  const env = options.env || process.env;
  const cfg = getApnsConfig(env);
  const store = await openPushStore(req.url, options.store || null, options.storeFactory || null);

  if (action === "status") {
    const rec = await readUserPushRecord(store, userKey);
    return Response.json({
      ok: true,
      configured: cfg.configured,
      registered: rec.devices.length > 0,
      deviceCount: rec.devices.length,
      prefs: rec.prefs
    });
  }

  if (action === "register") {
    const deviceToken = String(body?.deviceToken || "").trim().toLowerCase();
    if (!isValidApnsDeviceToken(deviceToken)) {
      return Response.json({ ok: false, error: "Invalid APNs device token." }, { status: 400 });
    }
    const environment = body?.environment === "sandbox" ? "sandbox" : "production";
    const bundleId = String(body?.bundleId || cfg.bundleId).trim() || cfg.bundleId;
    const rec = await readUserPushRecord(store, userKey);
    const filtered = rec.devices.filter(d => d.token !== deviceToken);
    filtered.unshift({
      token: deviceToken,
      platform: "ios",
      environment,
      bundleId,
      registeredAt: Date.now()
    });
    rec.devices = filtered.slice(0, MAX_DEVICES_PER_USER);
    if (body?.prefs && typeof body.prefs === "object") {
      rec.prefs = sanitizePushPrefs({ ...rec.prefs, ...body.prefs });
    }
    await writeUserPushRecord(store, rec);
    return Response.json({
      ok: true,
      registered: true,
      configured: cfg.configured,
      deviceCount: rec.devices.length,
      prefs: rec.prefs
    });
  }

  if (action === "unregister") {
    const deviceToken = String(body?.deviceToken || "").trim().toLowerCase();
    const rec = await readUserPushRecord(store, userKey);
    rec.devices = deviceToken
      ? rec.devices.filter(d => d.token !== deviceToken)
      : [];
    await writeUserPushRecord(store, rec);
    return Response.json({
      ok: true,
      registered: rec.devices.length > 0,
      deviceCount: rec.devices.length,
      prefs: rec.prefs
    });
  }

  if (action === "prefs") {
    const rec = await readUserPushRecord(store, userKey);
    rec.prefs = sanitizePushPrefs({ ...rec.prefs, ...(body?.prefs || {}) });
    await writeUserPushRecord(store, rec);
    return Response.json({
      ok: true,
      registered: rec.devices.length > 0,
      deviceCount: rec.devices.length,
      prefs: rec.prefs
    });
  }

  if (action === "test") {
    if (!cfg.configured && typeof options.transport !== "function") {
      return Response.json({
        ok: false,
        notConfigured: true,
        error: "APNs credentials (APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY) are not configured in Netlify Environment Variables yet."
      }, { status: 501 });
    }
    const rec = await readUserPushRecord(store, userKey);
    if (!rec.devices.length) {
      return Response.json({ ok: false, error: "No iOS device registered for push notifications yet." }, { status: 400 });
    }
    const result = await dispatchPushToUser({
      reqUrl: req.url,
      store,
      userId: userKey,
      title: "Endgroove Push Ready",
      body: "You'll get alerts for Wantlist drops, Community replies, and crate transfers.",
      deepLink: "endgroove://settings",
      env,
      transport: options.transport || null
    });
    return Response.json({ ok: result.sent > 0, ...result }, { status: result.sent > 0 ? 200 : 502 });
  }

  return Response.json({ ok: false, error: "Unknown notifications action" }, { status: 400 });
}

export default async (req) => handleNotificationsRequest(req);
