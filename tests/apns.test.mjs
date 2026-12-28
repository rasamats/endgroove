import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  buildApnsPayload,
  buildApnsJwt,
  isValidApnsDeviceToken,
  sendApnsNotification,
  clearApnsJwtCache
} from "../netlify/functions/lib/apns.mjs";
import {
  dispatchPushToUser,
  handleNotificationsRequest
} from "../netlify/functions/notifications.mjs";
import { handleTransfersRequest } from "../netlify/functions/transfers.mjs";
import { handleSocialRequest } from "../netlify/functions/social.mjs";

const ROOT = path.resolve(process.cwd());

function createMemoryStore() {
  const map = new Map();
  return {
    _map: map,
    async get(key, opts) {
      if (!map.has(key)) return null;
      const val = map.get(key);
      if (opts && opts.type === "json") {
        return typeof val === "string" ? JSON.parse(val) : structuredClone(val);
      }
      return val;
    },
    async setJSON(key, value) {
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
    }
  };
}

// Generate an ephemeral P-256 EC keypair for authentic ES256 JWT tests
const { privateKey: TEST_PRIV_KEY_OBJ, publicKey: TEST_PUB_KEY_OBJ } = crypto.generateKeyPairSync("ec", {
  namedCurve: "P-256"
});
const TEST_PRIVATE_PEM = TEST_PRIV_KEY_OBJ.export({ type: "pkcs8", format: "pem" });
const TEST_ENV = {
  APNS_KEY_ID: "ABC123DEF4",
  APNS_TEAM_ID: "TEAM987654",
  APNS_BUNDLE_ID: "app.endgroove.ios",
  APNS_PRIVATE_KEY: TEST_PRIVATE_PEM
};

const VALID_TOKEN_A = "a".repeat(64);
const VALID_TOKEN_B = "b".repeat(64);

test("APNs 1: ES256 JWT signs with real P-256 key, verifies cryptographically, and caches", () => {
  clearApnsJwtCache();
  const jwt1 = buildApnsJwt({
    keyId: TEST_ENV.APNS_KEY_ID,
    teamId: TEST_ENV.APNS_TEAM_ID,
    privateKeyPem: TEST_PRIVATE_PEM,
    nowSec: 1_700_000_000
  });
  const parts = jwt1.split(".");
  assert.equal(parts.length, 3, "JWT should have 3 dot-separated segments");

  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  const sigBuf = Buffer.from(parts[2], "base64url");

  assert.equal(header.alg, "ES256");
  assert.equal(header.kid, TEST_ENV.APNS_KEY_ID);
  assert.equal(claims.iss, TEST_ENV.APNS_TEAM_ID);
  assert.equal(claims.iat, 1_700_000_000);
  assert.equal(sigBuf.length, 64, "ES256 IEEE-P1363 signature must be 64 bytes");

  const verified = crypto.verify(
    "sha256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    { key: TEST_PUB_KEY_OBJ, dsaEncoding: "ieee-p1363" },
    sigBuf
  );
  assert.equal(verified, true, "ES256 JWT signature must verify against public key");

  // Within 45-min cache window -> identical token returned
  const jwt2 = buildApnsJwt({
    keyId: TEST_ENV.APNS_KEY_ID,
    teamId: TEST_ENV.APNS_TEAM_ID,
    privateKeyPem: TEST_PRIVATE_PEM,
    nowSec: 1_700_000_000 + 10 * 60
  });
  assert.equal(jwt2, jwt1, "JWT should be reused from cache within 45 minutes");

  // Past 45-min cache window -> freshly minted JWT
  const jwt3 = buildApnsJwt({
    keyId: TEST_ENV.APNS_KEY_ID,
    teamId: TEST_ENV.APNS_TEAM_ID,
    privateKeyPem: TEST_PRIVATE_PEM,
    nowSec: 1_700_000_000 + 50 * 60
  });
  assert.notEqual(jwt3, jwt1, "JWT should rotate after 45 minutes");
});

test("APNs 2: buildApnsPayload and device token validation", () => {
  assert.equal(isValidApnsDeviceToken(VALID_TOKEN_A), true);
  assert.equal(isValidApnsDeviceToken("not-a-hex-token"), false);
  assert.equal(isValidApnsDeviceToken("abcd"), false);

  const payload = buildApnsPayload({
    title: "Wantlist Price Drop",
    subtitle: "Kind of Blue",
    body: "VG+ copy listed at $38",
    badge: 2,
    category: "wantlistPrices",
    deepLink: "endgroove://?tab=collection",
    data: { releaseId: "12345" }
  });
  assert.equal(payload.aps.alert.title, "Wantlist Price Drop");
  assert.equal(payload.aps.alert.subtitle, "Kind of Blue");
  assert.equal(payload.aps.alert.body, "VG+ copy listed at $38");
  assert.equal(payload.aps.badge, 2);
  assert.equal(payload.aps.category, "wantlistPrices");
  assert.equal(payload.aps.sound, "default");
  assert.equal(payload.deepLink, "endgroove://?tab=collection");
  assert.equal(payload.releaseId, "12345");
});

test("APNs 3: sendApnsNotification routes sandbox vs production hosts and flags 410 dead tokens", async () => {
  const calls = [];
  const mockTransport = async (req) => {
    calls.push(req);
    if (req.path.endsWith(VALID_TOKEN_B)) {
      return { status: 410, apnsId: "apns-dead-1", reason: "Unregistered" };
    }
    return { status: 200, apnsId: "apns-ok-1", reason: "" };
  };

  const okRes = await sendApnsNotification({
    deviceToken: VALID_TOKEN_A,
    sandbox: true,
    title: "Spin Alert",
    body: "Test body",
    collapseId: "test-1",
    env: TEST_ENV,
    transport: mockTransport
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(calls[0].authority, "https://api.sandbox.push.apple.com");
  assert.equal(calls[0].headers["apns-topic"], "app.endgroove.ios");
  assert.equal(calls[0].headers["apns-collapse-id"], "test-1");
  assert.ok(calls[0].headers.authorization.startsWith("bearer "));

  const deadRes = await sendApnsNotification({
    deviceToken: VALID_TOKEN_B,
    sandbox: false,
    title: "Spin Alert",
    body: "Test body",
    env: TEST_ENV,
    transport: mockTransport
  });
  assert.equal(deadRes.ok, false);
  assert.equal(deadRes.status, 410);
  assert.equal(deadRes.invalidToken, true);
  assert.equal(deadRes.reason, "Unregistered");
  assert.equal(calls[1].authority, "https://api.push.apple.com");
});

test("APNs 4: notifications endpoint handles register, status, prefs, test, and unregister", async () => {
  const store = createMemoryStore();
  const sentCalls = [];
  const transport = async (req) => {
    sentCalls.push(req);
    return { status: 200, apnsId: "test-apns-id", reason: "" };
  };

  // Register device
  const regReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "register",
      userId: "vinylfan",
      deviceToken: VALID_TOKEN_A,
      environment: "production",
      appVersion: "0.1.64"
    })
  });
  const regRes = await handleNotificationsRequest(regReq, { store, env: TEST_ENV, transport });
  assert.equal(regRes.status, 200);
  const regData = await regRes.json();
  assert.equal(regData.ok, true);
  assert.equal(regData.deviceCount, 1);

  // POST status
  const statusReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "status", userId: "vinylfan" })
  });
  const statusRes = await handleNotificationsRequest(statusReq, { store, env: TEST_ENV });
  const statusData = await statusRes.json();
  assert.equal(statusData.ok, true);
  assert.equal(statusData.configured, true);
  assert.equal(statusData.registered, true);
  assert.equal(statusData.deviceCount, 1);

  // Update prefs (disable crateTransfers)
  const prefsReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "prefs",
      userId: "vinylfan",
      prefs: { wantlistPrices: true, communityActivity: true, crateTransfers: false, discogsSync: true }
    })
  });
  const prefsRes = await handleNotificationsRequest(prefsReq, { store, env: TEST_ENV });
  const prefsData = await prefsRes.json();
  assert.equal(prefsData.ok, true);
  assert.equal(prefsData.prefs.crateTransfers, false);

  // Send test push
  const testReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "test", userId: "vinylfan" })
  });
  const testRes = await handleNotificationsRequest(testReq, { store, env: TEST_ENV, transport });
  const testData = await testRes.json();
  assert.equal(testData.ok, true);
  assert.equal(testData.sent, 1);
  assert.equal(sentCalls.length, 1);

  // Unregister device
  const unregReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "unregister", userId: "vinylfan", deviceToken: VALID_TOKEN_A })
  });
  const unregRes = await handleNotificationsRequest(unregReq, { store, env: TEST_ENV });
  const unregData = await unregRes.json();
  assert.equal(unregData.ok, true);
  assert.equal(unregData.deviceCount, 0);
});

test("APNs 5: dispatchPushToUser honors category opt-out and auto-prunes 410 dead tokens", async () => {
  const store = createMemoryStore();
  await store.setJSON("push-user:cratehead", {
    userKey: "cratehead",
    devices: [
      { token: VALID_TOKEN_A, environment: "production" },
      { token: VALID_TOKEN_B, environment: "production" }
    ],
    prefs: { wantlistPrices: true, communityActivity: false, crateTransfers: true, discogsSync: true },
    updatedAt: Date.now()
  });

  const sentPaths = [];
  const transport = async (req) => {
    sentPaths.push(req.path);
    if (req.path.endsWith(VALID_TOKEN_B)) {
      return { status: 410, apnsId: "dead", reason: "Unregistered" };
    }
    return { status: 200, apnsId: "alive", reason: "" };
  };

  // Disabled category -> skipped without hitting transport
  const skipped = await dispatchPushToUser({
    store,
    userId: "cratehead",
    category: "communityActivity",
    title: "New Post",
    body: "Should be skipped",
    env: TEST_ENV,
    transport
  });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "category_disabled");
  assert.equal(sentPaths.length, 0);

  // Enabled category -> delivers to TOKEN_A, prunes TOKEN_B
  const delivered = await dispatchPushToUser({
    store,
    userId: "cratehead",
    category: "crateTransfers",
    title: "Record Transfer Offer",
    body: "Miles Davis",
    env: TEST_ENV,
    transport
  });
  assert.equal(delivered.ok, true);
  assert.equal(delivered.sent, 1);
  assert.equal(delivered.pruned, 1);
  assert.deepEqual(sentPaths, [`/3/device/${VALID_TOKEN_A}`, `/3/device/${VALID_TOKEN_B}`]);

  // Verify TOKEN_B was removed from Blob store
  const persisted = await store.get("push-user:cratehead", { type: "json" });
  assert.equal(persisted.devices.length, 1);
  assert.equal(persisted.devices[0].token, VALID_TOKEN_A);
});

test("APNs 6: transfers create & accept and social share automatically trigger APNs pushes", async () => {
  const transferStore = createMemoryStore();
  const shelfStore = createMemoryStore();
  const feedStore = createMemoryStore();
  const pushStore = createMemoryStore();

  // Register push tokens for alice & bob
  await pushStore.setJSON("push-user:alice", {
    userKey: "alice",
    devices: [{ token: VALID_TOKEN_A, environment: "production" }],
    prefs: { wantlistPrices: true, feedUpdates: true, communityActivity: true, crateTransfers: true, discogsSync: true },
    updatedAt: Date.now()
  });
  await pushStore.setJSON("push-user:bob", {
    userKey: "bob",
    devices: [{ token: VALID_TOKEN_B, environment: "production" }],
    prefs: { wantlistPrices: true, feedUpdates: true, communityActivity: true, crateTransfers: true, discogsSync: true },
    updatedAt: Date.now()
  });

  // Set up follow graph: bob follows alice
  await shelfStore.setJSON("_follow_graph", { bob: ["alice"] });

  const delivered = [];
  const pushTransport = async (req) => {
    delivered.push({ path: req.path, payload: req.payload });
    return { status: 200, apnsId: "ok", reason: "" };
  };

  // 1. Alice offers a record to Bob -> Bob should receive crateTransfers push
  const createReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/transfers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "create",
      type: "offer",
      initiator: "alice",
      counterparty: "bob",
      album: { id: "alb1", title: "Blue Train", artist: "John Coltrane" }
    })
  });
  const createRes = await handleTransfersRequest(createReq, { transferStore, shelfStore, pushStore, pushTransport, pushEnv: TEST_ENV });
  const createData = await createRes.json();
  assert.equal(createData.ok, true);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].path, `/3/device/${VALID_TOKEN_B}`);
  assert.equal(delivered[0].payload.aps.category, "crateTransfers");
  assert.match(delivered[0].payload.aps.alert.body, /Blue Train/);

  // 2. Bob accepts the transfer -> Alice should receive crateTransfers push
  const acceptReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/transfers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "respond",
      transferId: createData.transfer.id,
      actor: "bob",
      decision: "accept"
    })
  });
  const acceptRes = await handleTransfersRequest(acceptReq, { transferStore, shelfStore, pushStore, pushTransport, pushEnv: TEST_ENV });
  assert.equal((await acceptRes.json()).ok, true);
  assert.equal(delivered.length, 2);
  assert.equal(delivered[1].path, `/3/device/${VALID_TOKEN_A}`);
  assert.equal(delivered[1].payload.aps.alert.title, "Transfer Accepted");

  // 3. Alice shares a post in Community -> follower Bob should receive communityActivity push
  const shareReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "share",
      username: "alice",
      nickname: "Alice",
      album: { id: "alb2", title: "A Love Supreme", artist: "John Coltrane" }
    })
  });
  const shareRes = await handleSocialRequest(shareReq, { shelfStore, feedStore, pushStore, pushTransport, pushEnv: TEST_ENV });
  assert.equal((await shareRes.json()).ok, true);
  assert.equal(delivered.length, 3);
  assert.equal(delivered[2].path, `/3/device/${VALID_TOKEN_B}`);
  assert.equal(delivered[2].payload.aps.category, "feedUpdates");
  assert.match(delivered[2].payload.aps.alert.body, /A Love Supreme/);

  // 4. Alice logs a spin -> follower Bob should receive feedUpdates push
  const spinReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "spin",
      username: "alice",
      nickname: "Alice",
      albumTitle: "Kind of Blue",
      albumArtist: "Miles Davis"
    })
  });
  const spinRes = await handleSocialRequest(spinReq, { shelfStore, feedStore, pushStore, pushTransport, pushEnv: TEST_ENV });
  assert.equal((await spinRes.json()).ok, true);
  assert.equal(delivered.length, 4);
  assert.equal(delivered[3].path, `/3/device/${VALID_TOKEN_B}`);
  assert.equal(delivered[3].payload.aps.category, "feedUpdates");
  assert.match(delivered[3].payload.aps.alert.body, /Kind of Blue/);
});

test("APNs 7: iOS entitlements, Info.plist, Swift delegates, and Settings UI contract", () => {
  const entitlements = fs.readFileSync(path.join(ROOT, "ios/Endgroove/Endgroove.entitlements"), "utf8");
  // Temporarily disabled while "endgroove app profile" lacks Push Notifications capability; re-enable after regenerating profile.
  assert.equal(/<key>aps-environment<\/key>/.test(entitlements), false);

  const plist = fs.readFileSync(path.join(ROOT, "ios/Endgroove/Info.plist"), "utf8");
  assert.match(plist, /<string>remote-notification<\/string>/);

  const appSwift = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveApp.swift"), "utf8");
  assert.match(appSwift, /class EndgroovePushManager/);
  assert.match(appSwift, /didRegisterForRemoteNotificationsWithDeviceToken/);
  assert.match(appSwift, /UNUserNotificationCenterDelegate/);

  const webViewSwift = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveWebView.swift"), "utf8");
  assert.match(webViewSwift, /case "requestPushPermission":/);
  assert.match(webViewSwift, /case "getPushStatus":/);
  assert.match(webViewSwift, /__endgrooveOnApnsToken/);

  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const offlineHtml = fs.readFileSync(path.join(ROOT, "ios/Endgroove/offline/index.html"), "utf8");
  assert.equal(html, offlineHtml, "offline/index.html must stay synced with index.html");
  assert.match(html, /id="settings-notifications-card"/);
  assert.match(html, /id="settings-push-enable-btn"/);
  assert.match(html, /id="settings-push-test-btn"/);
  assert.match(html, /key:\s*"wantlistPrices"/);
  assert.match(html, /key:\s*"feedUpdates"/);
  assert.match(html, /key:\s*"crateTransfers"/);
  assert.match(html, /key:\s*"communityActivity"/);
  assert.match(html, /key:\s*"discogsSync"/);
});
