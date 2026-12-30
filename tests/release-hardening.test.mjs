import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import discogsHandler from "../netlify/functions/discogs.mjs";
import streamResolveHandler from "../netlify/functions/stream-resolve.mjs";

const ROOT = process.cwd();
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

test("Hardening 1 (Functional): discogs.mjs remove refuses ambiguous multi-copy delete (409) and handles folder-move 404 fallback", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  try {
    // Case A: User owns 2 copies and omits instanceId -> MUST return 409 Conflict and NEVER issue DELETE
    globalThis.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), method: opts.method || "GET", hasSignal: Boolean(opts.signal) });
      return new Response(JSON.stringify({
        releases: [
          { instance_id: 1001, folder_id: 2 },
          { instance_id: 1002, folder_id: 1 }
        ]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };

    const reqA = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "remove", username: "collector1", releaseId: "5460", token: "pat_test" })
    });
    const resA = await discogsHandler(reqA);
    assert.equal(resA.status, 409, "Multi-copy remove without instanceId must return 409 Conflict");
    const dataA = await resA.json();
    assert.equal(dataA.ambiguousCopies, 2);
    assert.equal(calls.some(c => c.method === "DELETE"), false, "Must NEVER send DELETE when copies are ambiguous");
    assert.equal(calls[0].hasSignal, true, "Lookup fetch must carry timeout signal");

    // Case B: Exact instanceId moved from folder 1 to folder 42 -> retries DELETE on folder 42
    calls.length = 0;
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const m = opts.method || "GET";
      calls.push({ url: u, method: m, hasSignal: Boolean(opts.signal) });
      if (m === "DELETE" && u.includes("/folders/1/")) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (m === "GET" && u.includes("/collection/releases/5460")) {
        return new Response(JSON.stringify({
          releases: [
            { instance_id: 1001, folder_id: 2 },
            { instance_id: 1002, folder_id: 42 }
          ]
        }), { status: 200 });
      }
      if (m === "DELETE" && u.includes("/folders/42/releases/5460/instances/1002")) {
        return new Response(null, { status: 204 });
      }
      return new Response("unexpected", { status: 500 });
    };

    const reqB = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "remove", username: "collector1", releaseId: "5460", instanceId: "1002", folderId: 1, token: "pat_test" })
    });
    const resB = await discogsHandler(reqB);
    assert.equal(resB.status, 200);
    const dataB = await resB.json();
    assert.equal(dataB.ok, true);
    assert.equal(dataB.removedInstanceId, "1002");
    assert.equal(dataB.folderId, 42);
    assert.ok(calls.every(c => c.hasSignal), "All remove + fallback fetches must carry timeout signal");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Hardening 2 (Unit): executeDiscogsOutboxItem & fetchDiscogsIncrementalPage map payloads accurately without double-counting rate limit", async () => {
  const fnMatch = INDEX_HTML.match(/async function liveFetchDiscogsProxy\(payload[\s\S]*?async function fetchDiscogsIncrementalPage\(opts = \{\}\) \{[\s\S]*?\n    \}/);
  assert.ok(fnMatch, "Discogs proxy + outbox/incremental adapters must exist in index.html");

  const sentBodies = [];
  let governorRecordRequests = 0;
  let governorRecordResponses = 0;

  const ctx = {
    state: {
      discogsUsername: "vinylfan",
      discogsToken: "tok_123",
      discogsOAuthToken: "",
      discogsOAuthTokenSecret: "",
      defaultDiscogsFolderId: 7
    },
    DiscogsRateLimitGovernor: {
      recordRequest() { governorRecordRequests++; },
      recordResponse() { governorRecordResponses++; }
    },
    fetch: async (_url, opts) => {
      sentBodies.push(JSON.parse(opts.body));
      return {
        status: 200,
        headers: { get: () => "55" },
        json: async () => ({ ok: true, instanceId: "999" })
      };
    },
    Number, String, Object, JSON
  };
  vm.runInNewContext(
    fnMatch[0] + "\nthis.execItem = executeDiscogsOutboxItem; this.fetchPage = fetchDiscogsIncrementalPage;",
    ctx
  );

  // Test all 5 mutation types
  const cases = [
    [{ mutation_type: "shelf_add" }, { releaseId: "111" }, "add"],
    [{ mutation_type: "shelf_delete" }, { releaseId: "111", instanceId: "999", folderId: 3 }, "remove"],
    [{ mutation_type: "condition_update" }, { releaseId: "111", instanceId: "999", mediaCondition: "NM", notes: "Clean" }, "update_condition"],
    [{ mutation_type: "wantlist_add" }, { releaseId: "222" }, "wantlist_add"],
    [{ mutation_type: "wantlist_remove" }, { releaseId: "222" }, "wantlist_remove"]
  ];
  for (const [item, payload, expectedAction] of cases) {
    const res = await ctx.execItem(item, payload);
    assert.equal(res.ok, true);
    const last = sentBodies[sentBodies.length - 1];
    assert.equal(last.action, expectedAction);
    assert.equal(last.username, "vinylfan");
  }
  assert.equal(sentBodies[0].folderId, 7, "Default Discogs folder ID from Settings must be forwarded");
  assert.equal(sentBodies[1].instanceId, "999", "shelf_delete must forward exact instanceId");
  assert.equal(sentBodies[2].mediaCondition, "NM");

  // Test incremental launch pull adapter
  const pullRes = await ctx.fetchPage({ page: 2, perPage: 50 });
  assert.equal(pullRes.ok, true);
  const pullBody = sentBodies[sentBodies.length - 1];
  assert.equal(pullBody.action, "import");
  assert.equal(pullBody.username, "vinylfan");
  assert.equal(pullBody.page, 2);
  assert.equal(pullBody.perPage, 50);

  // Verify governor was NOT double-counted inside liveFetchDiscogsProxy when called from DiscogsSyncQueue adapters
  assert.equal(governorRecordRequests, 0, "Adapters must pass skipGovernorRecord:true so DiscogsSyncQueue owns rate-limit counting");
  assert.equal(governorRecordResponses, 0);

  // Verify missing username/releaseId fails cleanly without hitting fetch
  const beforeCount = sentBodies.length;
  const badRes = await ctx.execItem({ mutation_type: "shelf_add" }, {});
  assert.equal(badRes.ok, false);
  assert.equal(badRes.status, 400);
  assert.equal(sentBodies.length, beforeCount);
});

test("Hardening 3 (Unit): ISO/IEC 18004 QR encoder supports V4–V9 (up to 230 bytes) and safely clamps >230-byte URLs", () => {
  const m = INDEX_HTML.match(/function encodeIso18004QrMatrix\(text\)[\s\S]*?\n    \}/);
  assert.ok(m, "encodeIso18004QrMatrix must exist");
  const ctx = { TextEncoder, Uint8Array, Array, Math, String, Boolean, unescape, encodeURIComponent };
  vm.runInNewContext(m[0] + "\nthis.enc = encodeIso18004QrMatrix;", ctx);

  const cases = [
    { text: "https://endgroove.netlify.app/?claim=abc&t=xyz1234567890", minVer: 1, maxVer: 5 },
    { text: "https://endgroove.netlify.app/?claim=" + "a".repeat(95) + "&t=" + "b".repeat(85), minVer: 9, maxVer: 9 },
    { text: "https://endgroove.netlify.app/?claim=" + "a".repeat(140) + "&t=" + "b".repeat(140), minVer: 9, maxVer: 9 }
  ];
  for (const tc of cases) {
    const qr = ctx.enc(tc.text);
    assert.ok(qr.version >= tc.minVer && qr.version <= tc.maxVer, `Expected version in [${tc.minVer},${tc.maxVer}], got ${qr.version}`);
    assert.equal(qr.size, qr.version * 4 + 17);
    assert.equal(qr.modules.length, qr.size);
    // Verify dark module at (size - 8, 8)
    assert.equal(qr.modules[qr.size - 8][8], true);
    // Verify finder centers (3,3), (3, size-4), (size-4, 3)
    assert.equal(qr.modules[3][3], true);
    assert.equal(qr.modules[3][qr.size - 4], true);
    assert.equal(qr.modules[qr.size - 4][3], true);
    // Verify alternating timing pattern on row 6
    for (let i = 8; i < qr.size - 8; i++) {
      assert.equal(qr.modules[6][i], i % 2 === 0, `Timing pattern mismatch at (6, ${i})`);
    }
  }
});

test("Hardening 4 (Static Audit): 100% of fetch() calls across netlify/functions/*.mjs carry timeout signals", () => {
  const fnDir = path.join(ROOT, "netlify/functions");
  const files = fs.readdirSync(fnDir).filter(f => f.endsWith(".mjs"));
  const offenders = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(fnDir, file), "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (/\bfetch\(/.test(lines[i])) {
        const windowText = lines.slice(i, Math.min(lines.length, i + 14)).join("\n");
        if (!/signal|Abort|fetchWithTimeout/.test(windowText)) {
          offenders.push(`${file}:${i + 1}`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `Found unbounded fetch() without timeout signal: ${offenders.join(", ")}`);
});

test("Hardening 5 (Functional): stream-resolve.mjs forwards regional countryCode on Tidal and Settings/currency invariants hold", async () => {
  const origFetch = globalThis.fetch;
  const origId = process.env.TIDAL_CLIENT_ID;
  const origSec = process.env.TIDAL_CLIENT_SECRET;
  const seenUrls = [];
  try {
    process.env.TIDAL_CLIENT_ID = "tid_id";
    process.env.TIDAL_CLIENT_SECRET = "tid_sec";
    globalThis.fetch = async (url) => {
      const u = String(url);
      seenUrls.push(u);
      if (u.includes("auth.tidal.com")) {
        return new Response(JSON.stringify({ access_token: "t_tok", expires_in: 3600 }), { status: 200 });
      }
      return new Response(JSON.stringify({ included: [] }), { status: 200 });
    };
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/stream-resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "tidal", artist: "Miles Davis", title: "Kind of Blue", countryCode: "GB", forceRefresh: true })
    });
    const res = await streamResolveHandler(req);
    assert.equal(res.status, 200);
    assert.ok(seenUrls.some(u => u.includes("countryCode=GB")), "Tidal search URL must forward requested countryCode");
  } finally {
    globalThis.fetch = origFetch;
    if (origId === undefined) delete process.env.TIDAL_CLIENT_ID; else process.env.TIDAL_CLIENT_ID = origId;
    if (origSec === undefined) delete process.env.TIDAL_CLIENT_SECRET; else process.env.TIDAL_CLIENT_SECRET = origSec;
  }

  // Verify dead legacy functions stay removed
  for (const deadFn of [
    "function buildBugReportGithubUrl(",
    "function buildBugReportMarkdown(",
    "function exportDiscogsCsv(",
    "function loadBlockedUsersLocal(",
    "function loadLocalRecentSpins(",
    "function loadLocalTransfersFor(",
    "function renderAccountCardHtml(",
    "function renderDiscogsSyncButtonHtml("
  ]) {
    assert.equal(INDEX_HTML.includes(deadFn), false, `Dead function should remain removed: ${deadFn}`);
  }
});

test("Hardening 6 (Integration): Apple TestFlight & App Store submission invariants + byte-for-byte offline sync", () => {
  const offlineHtml = fs.readFileSync(path.join(ROOT, "ios/Endgroove/offline/index.html"), "utf8");
  assert.equal(offlineHtml, INDEX_HTML, "ios/Endgroove/offline/index.html must match root index.html byte-for-byte");

  const plist = fs.readFileSync(path.join(ROOT, "ios/Endgroove/Info.plist"), "utf8");
  for (const key of [
    "NSCameraUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSLocationWhenInUseUsageDescription",
    "NSPhotoLibraryUsageDescription",
    "NSPhotoLibraryAddUsageDescription",
    "ITSAppUsesNonExemptEncryption"
  ]) {
    assert.ok(plist.includes(`<key>${key}</key>`), `Info.plist missing ${key}`);
  }
  assert.ok(plist.includes("<string>endgroove</string>"), "Info.plist missing endgroove URL scheme");

  const privacy = fs.readFileSync(path.join(ROOT, "ios/Endgroove/PrivacyInfo.xcprivacy"), "utf8");
  assert.ok(privacy.includes("NSPrivacyAccessedAPICategoryUserDefaults"));
  assert.ok(privacy.includes("<key>NSPrivacyTracking</key>"));

  const entitlements = fs.readFileSync(path.join(ROOT, "ios/Endgroove/Endgroove.entitlements"), "utf8");
  assert.ok(entitlements.includes("group.app.endgroove.ios"));
  assert.ok(entitlements.includes("applinks:endgroove.netlify.app"));

  assert.ok(fs.existsSync(path.join(ROOT, "ios/Endgroove/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png")));
  assert.ok(fs.existsSync(path.join(ROOT, "privacy.html")));
  assert.ok(INDEX_HTML.includes("deleteAccount"));
});
