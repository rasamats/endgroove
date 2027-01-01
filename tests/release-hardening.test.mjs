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


test("Hardening 7 (UX & iOS 26): Lookup/Records nav, learn-first story flow, neutral pills, cleanable Holding/History, and zero top glass blur", () => {
  const plist = fs.readFileSync(path.join(ROOT, "ios/Endgroove/Info.plist"), "utf8");
  const wv = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveWebView.swift"), "utf8");

  // iOS 26 Liquid Glass top blur removal
  assert.ok(plist.includes("<key>UIDesignRequiresCompatibility</key>"));
  assert.ok(wv.includes("contentInsetAdjustmentBehavior = .never"));
  assert.ok(wv.includes('for edgeKey in ["topEdgeEffect", "bottomEdgeEffect", "leftEdgeEffect", "rightEdgeEffect"]'));
  assert.ok(!INDEX_HTML.includes("backdrop-filter: blur(20px);"));

  // Bottom nav labels: Lookup & Records (icons intact)
  assert.ok(INDEX_HTML.includes('<i data-lucide="scan-search" class="w-5 h-5"></i>\n        <span data-i18n="tabScan" class="text-[10.5px] font-medium truncate">Lookup</span>'));
  assert.ok(INDEX_HTML.includes('<i data-lucide="library" class="w-5 h-5"></i>\n        </div>\n        <span data-i18n="tabCrate" class="text-[10.5px] font-medium truncate">Records</span>'));

  // Learn-first flow + simple neutral pills
  assert.ok(INDEX_HTML.includes('id="story-quick-decision-bar"'));
  assert.ok(INDEX_HTML.includes("function applyStoryQuickDecision("));
  assert.ok(INDEX_HTML.includes("function logLookupHistoryEntry("));
  assert.ok(INDEX_HTML.includes('id="decision-read-story-pill"'));

  // Plain-English Activity tabs (Holding / History) + cleanable History
  assert.ok(INDEX_HTML.includes('${t("tabHolding")} (${inHandItems.length})'));
  assert.ok(INDEX_HTML.includes('${t("tabHistory")} (${binLogItems.length})'));
  assert.ok(INDEX_HTML.includes('id="clear-history-log-btn"'));
  assert.ok(INDEX_HTML.includes("data-delete-history-log="));
  assert.ok(INDEX_HTML.includes("function clearAllHistoryLogs()"));
  assert.ok(INDEX_HTML.includes("function deleteHistoryLogEntry("));
});

test("Hardening 8 (v0.2.16): 3D Carousel parity, working price links, no duplicate Discogs Market button, direct streaming links, strict video auto-scan, and Landscape/iPad mode", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const pricesSrc = fs.readFileSync(path.join(ROOT, "netlify/functions/prices.mjs"), "utf8");
  const streamSrc = fs.readFileSync(path.join(ROOT, "netlify/functions/stream-resolve.mjs"), "utf8");
  const contentView = fs.readFileSync(path.join(ROOT, "ios/Endgroove/ContentView.swift"), "utf8");
  const appSwift = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveApp.swift"), "utf8");

  // 1. 3D Carousel metadata parity
  assert.ok(html.includes("function renderCrateFlowBadgesHtml(album"), "3D Carousel and List View must share unified badges helper");
  assert.ok(html.includes('id="shelf-crate-artist"'), "3D Carousel caption must render artist line");
  assert.ok(html.includes("badgesEl.innerHTML = renderCrateFlowBadgesHtml(active);"), "applyCrateFlowIndex must reuse renderCrateFlowBadgesHtml");

  // 2. Price links replaced & duplicate Discogs Market button removed
  assert.ok(pricesSrc.includes("discogsReleaseStats: discogsReleaseStatsUrl"), "prices.mjs must expose discogsReleaseStats");
  assert.ok(pricesSrc.includes("ebaySold: ebaySoldFallbackUrl"), "prices.mjs must expose ebaySold");
  assert.ok(html.includes("Discogs Price History") && html.includes("eBay Sold Vinyl"), "UI must show working Discogs Price History and eBay Sold Vinyl links");
  assert.ok(!html.includes(">Discogs Sales History<") && !html.includes(">CamelCamelCamel<"), "Broken Discogs Sales History and CamelCamelCamel UI links must be removed");
  assert.ok(!html.includes('<span class="text-[10px] font-semibold text-zinc-200 leading-tight">Market</span>'), "Duplicate Discogs -> Market button must be removed");

  // 3. Direct streaming resolution
  assert.ok(streamSrc.includes('split("?")[0].replace("https://itunes.apple.com", "https://music.apple.com")'), "stream-resolve.mjs must normalize Apple Music URLs for Odesli");
  assert.ok(html.includes('const isSearchFallback = /\\/search\\b'), "open-full-album-stream-btn must intercept search fallback URLs");

  // 4. Strict live video auto-scan (coherent 4-side edges + 8-frame hold + rejects random clutter)
  assert.ok(html.includes("liveQualityGoodStreak >= 8"), "Auto-capture must require 8 steady locked frames");
  assert.ok(html.includes("sidesDetected < 4 || centerStdDev < 22"), "Cover mode must require all 4 coherent edges and interior artwork variance");

  // Verify analyzeCanvasFrameQuality behavior via extracted function
  const fnStart = html.indexOf("function analyzeCanvasFrameQuality(");
  const fnEnd = html.indexOf("function startLiveFrameAnalyzer()", fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, "analyzeCanvasFrameQuality must be extractable");
  const fnSrc = html.slice(fnStart, fnEnd);
  const sandbox = { state: { cameraAutoCapture: true }, Math };
  const analyze = new Function("state", fnSrc + "; return analyzeCanvasFrameQuality;")(sandbox.state);

  const W = 96, H = 96;
  const makeCtx = (fn) => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const v = Math.max(0, Math.min(255, Math.round(fn(x, y))));
        const i = (y * W + x) * 4;
        data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
      }
    }
    return { getImageData: () => ({ data }) };
  };

  // Random cluttered desk texture (no straight 4-side jacket borders) -> MUST NOT LOCK
  let seed = 1337;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const clutterCtx = makeCtx((x, y) => 80 + rand() * 110);
  const qClutter = analyze(clutterCtx, W, H, "cover");
  assert.equal(qClutter.locked, false, "Random noisy scene must NOT lock in cover mode");

  // Blank doorframe (4 edges but flat interior) -> MUST NOT LOCK
  const blankBoxCtx = makeCtx((x, y) => (x >= 12 && x <= 84 && y >= 12 && y <= 84) ? 180 : 40);
  const qBlankBox = analyze(blankBoxCtx, W, H, "cover");
  assert.equal(qBlankBox.locked, false, "Blank interior rectangle must NOT lock in cover mode");

  // Real crisp square record jacket (4 straight edges + high-contrast artwork inside) -> MUST LOCK
  const jacketCtx = makeCtx((x, y) => {
    if (x < 12 || x > 84 || y < 12 || y > 84) return 35;
    return ((Math.floor(x / 6) + Math.floor(y / 6)) % 2 === 0) ? 205 : 95;
  });
  const qJacket = analyze(jacketCtx, W, H, "cover");
  assert.equal(qJacket.locked, true, "Crisp 4-edge square jacket with artwork must lock in cover mode");

  // Moving jacket (large delta from previous frame) -> MUST NOT LOCK
  const shiftedCtx = makeCtx((x, y) => {
    const sx = x + 6;
    if (sx < 12 || sx > 84 || y < 12 || y > 84) return 35;
    return ((Math.floor(sx / 6) + Math.floor(y / 6)) % 2 === 0) ? 205 : 95;
  });
  const qMoving = analyze(shiftedCtx, W, H, "cover", { prevGray: qJacket.gray });
  assert.equal(qMoving.locked, false, "Moving camera must NOT lock in cover mode");

  // 5. Restored Landscape & iPad mode
  assert.ok(contentView.includes(".ignoresSafeArea(edges: [.bottom, .leading, .trailing])"), "ContentView must allow edge-to-edge landscape/iPad rendering");
  assert.ok(appSwift.includes("supportedInterfaceOrientationsFor") && appSwift.includes("return .allButUpsideDown"), "EndgrooveAppDelegate must explicitly allow landscape & iPad orientations");
  assert.ok(!html.includes("@media (min-width: 768px) and (min-height: 541px) and (pointer: coarse)"), "iPad media query must not exclude pointer:fine keyboards/trackpads");
  assert.ok(html.includes('document.body.classList.toggle("is-landscape"'), "detectTabletShell must dynamically toggle is-landscape");
});

test("Hardening 9 (v0.2.17): Changing language immediately translates bottom nav, Settings Modal, Activity, Unified Toolbar, and Quick Decision pills across all 8 languages", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(html.includes('data-i18n="tabScan"'), "Bottom nav Lookup tab must carry data-i18n=tabScan");
  assert.ok(html.includes('data-i18n="tabActivity"'), "Bottom nav Activity tab must carry data-i18n=tabActivity");
  assert.ok(html.includes('data-i18n="tabCrate"'), "Bottom nav Records tab must carry data-i18n=tabCrate");
  assert.ok(html.includes('id="sm-language-select"'), "Settings Modal must include direct Language selector");
  assert.ok(html.includes('setLanguage(e.target.value)'), "Settings Modal Language selector must call setLanguage immediately");

  // Verify all 8 bundled languages have the new UI keys
  const requiredKeys = ["tabScan", "tabActivity", "tabCrate", "tabHolding", "tabHistory", "settingsTitle", "secAccount", "secDefaults", "actPass", "actHold", "actWant", "actBought", "clearHistory"];
  const langs = ["en", "ru", "es", "fr", "de", "it", "pt", "ja"];
  const i18nStart = html.indexOf("const I18N = {");
  const i18nEnd = html.indexOf("function t(key)", i18nStart);
  assert.ok(i18nStart > 0 && i18nEnd > i18nStart, "I18N block must be extractable");
  const I18N = new Function(html.slice(i18nStart, i18nEnd) + "; return I18N;")();
  for (const code of langs) {
    assert.ok(I18N[code], `I18N must define ${code}`);
    for (const key of requiredKeys) {
      assert.ok(typeof I18N[code][key] === "string" && I18N[code][key].length > 0, `I18N.${code}.${key} must be non-empty`);
    }
    if (code !== "en") {
      assert.notEqual(I18N[code].tabActivity, "Activity", `${code} tabActivity must be translated`);
      assert.notEqual(I18N[code].tabHolding, "Holding", `${code} tabHolding must be translated`);
      assert.notEqual(I18N[code].clearHistory, "Clear History", `${code} clearHistory must be translated`);
    }
  }
});

test("Hardening 10 (v0.2.18): 5-tab full-page Settings accessible everywhere, Back button return, all system languages & stores dropdowns, and instant apply", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const offlineHtml = fs.readFileSync(path.join(ROOT, "ios/Endgroove/offline/index.html"), "utf8");
  assert.equal(html, offlineHtml, "ios/Endgroove/offline/index.html must match index.html byte-for-byte");

  // 1. 5 underline tabs & no duplicate Advanced drawer
  assert.ok(html.includes('id="settings-tab-bar" role="tablist"'), "Settings must render underline tablist");
  assert.ok(html.includes('data-settings-tab="${tab.id}"'), "Settings tabs must render data-settings-tab");
  for (const tab of ["accounts", "appearance", "records", "defaults", "about"]) {
    assert.ok(html.includes(`id: "${tab}"`), `Settings tabs array must include ${tab}`);
    assert.ok(html.includes(`data-settings-panel="${tab}"`), `Settings must include ${tab} tabpanel`);
  }
  assert.ok(!html.includes('id="settings-advanced-drawer"'), "Duplicate Advanced Settings drawer must be removed");

  // 2. Full-page replacement with Back button (no Done button) and return tab tracking
  assert.ok(html.includes("function openSettingsPage("), "Must define openSettingsPage()");
  assert.ok(html.includes("state.settingsReturnTab"), "Must track originating tab for Settings Back button");
  assert.ok(html.includes('id="legacy-settings-back-btn"'), "Settings page must render top-left Back button");

  // 3. Settings gear accessible from Lookup, Activity, and Records (omitted from Record View per v0.2.19)
  const gearCount = (html.match(/id="open-settings-modal-btn"/g) || []).length;
  assert.ok(gearCount >= 2, `Settings gear button must appear in Lookup and Unified List Toolbar headers (found ${gearCount})`);
  assert.ok(!html.includes("supportsSettings: false"), "ListToolbarController must enable Settings across all surfaces");

  // 4. System languages catalog (40+ languages) & dropdowns for Language, Streaming, and Online Vinyl Stores
  assert.ok(html.includes("SYSTEM_LANG_CATALOG") && html.includes("getClientSystemLanguages"), "Must expose full system languages catalog");
  assert.ok(html.includes('id="settings-language-select"'), "Appearance tab must use a dropdown for Languages");
  assert.ok(html.includes('id="settings-streaming-select"'), "Defaults tab must use a dropdown for Default Streaming Service");
  assert.ok(html.includes('id="settings-retailer-select"'), "Defaults tab must use a dropdown for Online Vinyl Stores");
  assert.ok(html.includes("data-disable-retailer="), "Defaults tab must render removable chips for enabled stores");
});

test("Hardening 11 (v0.2.19): iOS 26 top blur permanently eliminated across WebKit PWA and native WKWebView", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const wv = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveWebView.swift"), "utf8");

  // Web / PWA layer: pinned root viewport + default status bar style + all-orientation top-edge guard
  assert.ok(html.includes('<meta name="apple-mobile-web-app-status-bar-style" content="default" />'), "Status bar style must be default (not black/black-translucent)");
  assert.ok(html.includes("html {\n      overflow: hidden;\n      height: 100%;"), "Root html must be overflow:hidden so iOS 26 WebKit never creates a root scroll pocket");
  assert.ok(html.includes("position: fixed;\n      inset: 0;\n      width: 100%;\n      height: 100%;\n      overflow: hidden;"), "Body must be pinned to viewport");
  assert.ok(html.includes("body.is-ipad #ios-top-edge-guard"), "Opaque top-edge guard must also apply on iPad & landscape");

  // Native iOS layer: EndgrooveWKWebView subclass continuously suppresses ScrollEdgeEffect & ScrollPocket
  assert.ok(wv.includes("final class EndgrooveWKWebView: WKWebView"), "Must subclass WKWebView to re-suppress scroll edge effects on layout");
  assert.ok(wv.includes("override func layoutSubviews()"), "EndgrooveWKWebView must override layoutSubviews");
  assert.ok(wv.includes("override func safeAreaInsetsDidChange()"), "EndgrooveWKWebView must override safeAreaInsetsDidChange");
  assert.ok(wv.includes("hideScrollPocketViewIfNeeded"), "Must hide re-attached WebKit ScrollPocket/ScrollEdgeEffect subviews");
  assert.ok(wv.includes("webView.isOpaque = true"), "WKWebView must be opaque to prevent translucent bleed-through");
  assert.ok(wv.includes("func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!)"), "Must re-suppress scroll edge effects on didCommit");
});

test("Hardening 12 (v0.2.19): List↔3D toggle sync, no Settings in Record View, exact scroll/3D restoration, smooth list scroll & auto-loading Story/Ratings/Prices", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

  // 1. List <-> 3D toggle maps "3d" <-> "crate" cleanly (never sets state.crateViewMode = "3d")
  assert.ok(!html.includes('state.crateViewMode = current.viewMode === "3d" ? "3d" : "list"'), "ListToolbarController must never write '3d' into state.crateViewMode");
  assert.ok(html.includes('state.crateViewMode = current.viewMode === "3d" ? "crate" : "list"'), "ListToolbarController must map '3d' to 'crate'");
  assert.ok(html.includes('const nextCrateMode = state.crateViewMode === "crate" ? "list" : "crate";'), "3D toggle button must derive next state directly from state.crateViewMode");

  // 2. Settings gear removed from Record View (renderStoryView)
  const storyStart = html.indexOf("function renderStoryView()");
  const storyEnd = html.indexOf("function renderSocialView()", storyStart);
  assert.ok(storyStart > 0 && storyEnd > storyStart, "renderStoryView boundaries must be found");
  const storySlice = html.slice(storyStart, storyEnd);
  assert.ok(!storySlice.includes('id="open-settings-modal-btn"'), "Record View must not render the Settings gear button");

  // 3. Exact List scroll & 3D carousel index restoration when returning from Record View
  assert.ok(html.includes("state.storyReturnScrollTop"), "openAlbumStory must save #app-viewport scrollTop before navigating");
  assert.ok(html.includes("state.storyReturnCrateIndex"), "openAlbumStory must save 3D carousel index before navigating");
  assert.ok(html.includes("state.storyReturnViewMode"), "openAlbumStory must save list/crate viewMode before navigating");
  assert.ok(html.includes("vpNow.scrollTop = savedScrollTop"), "Record View Back button must restore exact List scrollTop");

  // 4. Smooth list scroll optimizations (content-visibility, delegated swipe handler, lazy images, O(N) renderCtx)
  assert.ok(html.includes("content-visibility: auto;"), "List rows must use CSS content-visibility: auto");
  assert.ok(html.includes("function mountDelegatedSwipeRows()"), "Swipe rows must use a single delegated touch handler on #app-viewport");
  assert.ok(html.includes('loading="lazy" decoding="async"'), "List row cover images must decode lazily and asynchronously");
  assert.ok(html.includes("renderShelfAlbumCard(album, renderCtx)"), "Shelf list must pass O(N) renderCtx instead of per-row full DB scans");

  // 5. Auto-load Story, Historic/Audiophile ratings & live Prices in Record View without manual Refresh
  assert.ok(html.includes("function hasLivePriceData(priceData)"), "loadAlbumPrices must check hasLivePriceData before trusting cached price entries");
  assert.ok(html.includes("function needsAlbumStoryLoad(album"), "loadFullStoryForAlbum must check needsAlbumStoryLoad including missing Historic/Audiophile scores");
  assert.ok(html.includes("function ensureRecordViewDataLoaded(albumId)"), "openAlbumStory must invoke ensureRecordViewDataLoaded for both Story/Ratings and Prices");
});

test("Hardening 13 (v0.2.20): Discogs price history direct link, swipe-back on Record & Settings, shelf switcher icons + Find Collectors, enlarged Record cover, full top refresh & complete immediate localization", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const pricesSrc = fs.readFileSync(path.join(ROOT, "netlify", "functions", "prices.mjs"), "utf8");

  // 1. Direct Discogs Price History URL (/sell/history/<releaseId>)
  assert.ok(pricesSrc.includes("https://www.discogs.com/release/${encodeURIComponent(discogs.releaseId)}#release-stats"), "prices.mjs must point historyLinks.discogsReleaseStats directly to /release/<releaseId>#release-stats");
  assert.ok(html.includes("https://www.discogs.com/release/${encodeURIComponent(discogsRelId)}#release-stats"), "index.html must point Discogs Price History directly to /release/<releaseId>#release-stats");

  // 2. Swipe left on Record View and in Settings returns to parent
  assert.ok(html.includes("function returnFromStoryView()"), "Record View back navigation must use returnFromStoryView()");
  assert.ok(html.includes("function returnFromSettingsView()"), "Settings back navigation must use returnFromSettingsView()");
  assert.ok(html.includes('if (state.activeTab === "story") {\n        return returnFromStoryView();'), "Swiping on Record View must return to parent");
  assert.ok(html.includes('if (state.activeTab === "settings") {\n        return returnFromSettingsView();'), "Swiping in Settings must return to parent");

  // 3. Icons in My Shelf / Wantlist dropdown + Find Collectors shortcut
  assert.ok(html.includes('id="shelf-switcher-find-collectors-btn"'), "Shelf switcher menu must include Find Collectors & Shelves shortcut");
  const switcherStart = html.indexOf("function renderShelfSwitcherMenuHtml()");
  const switcherSlice = html.slice(switcherStart, switcherStart + 3500);
  assert.ok(switcherSlice.includes('data-lucide="library"'), "My Shelf menu option must have library icon");
  assert.ok(switcherSlice.includes('data-lucide="bookmark"'), "My Wantlist menu option must have bookmark icon");
  assert.ok(switcherSlice.includes('data-lucide="users"'), "Find Collectors menu option must have users icon");

  // 4. Record View hero cover: no protruding vinyl disc, enlarged w-36 h-36 thumbnail
  const heroStart = html.indexOf('id="record-hero-cover"');
  const heroSlice = html.slice(heroStart, heroStart + 900);
  assert.ok(heroSlice.includes("w-36 h-36"), "Record View hero cover must be enlarged to w-36 h-36");
  assert.ok(!heroSlice.includes("vinyl-grooves"), "Record View hero cover must not render the protruding vinyl disc");

  // 5. Top Refresh button on Record View reloads metadata, story, ratings & prices
  assert.ok(html.includes("if (state.storyLoadingId === albumId) state.storyLoadingId = null;"), "refreshAlbumContext must clear any stuck storyLoadingId");
  assert.ok(html.includes("if (relData.cover && (forceRefresh ||"), "loadFullStoryForAlbum must overwrite cover/metadata when forceRefresh is true");
  assert.ok(html.includes("if (relData.communityRating && (forceRefresh ||"), "loadFullStoryForAlbum must refresh ratings when forceRefresh is true");

  // 6. Immediate multi-language localization for Record View & Shelf switcher
  assert.ok(html.includes('"discogsPriceHistory": "История цен Discogs"'), "Russian translation for Discogs Price History must be present");
  assert.ok(html.includes('"latestVinylPrices": "Актуальные цены на винил"'), "Russian translation for Latest Vinyl Prices must be present");
  assert.ok(html.includes('"findCollectors": "Найти коллекционеров"'), "Russian translation for Find Collectors must be present");
  assert.ok(html.includes('${t("addToShelfFull")}'), "Record View Add to Shelf button must be localized");
  assert.ok(html.includes('${t("latestVinylPrices")}'), "Latest Vinyl Prices heading must be localized");
});

// ---------------------------------------------------------------------------
// Hardening 14 (v0.2.21): Direct Discogs Price History ID extraction, anchored
// List scroll restoration, Safari-style interactive swipe-back, auto-hiding
// bottom nav with zero dead zone, unified List/3D item view with copy actions
// moved to Record View, disc/sleeve condition icons, 3-scope Record View, and
// 3-scope Wantlist selector
// ---------------------------------------------------------------------------
test("Hardening 14 (v0.2.21): Direct Discogs price history, anchored scroll restore, interactive swipe-back, unstuck nav, unified List/3D cards, condition icons & 3-scope Record/Wantlist", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

  // 1. Live unit verification of resolveDiscogsReleaseId() on curated releaseUrl / releaseLabel / id
  const relFnMatch = html.match(/function resolveDiscogsReleaseId\(album, discogsObj\) \{[\s\S]*?\n    \}/);
  assert.ok(relFnMatch, "resolveDiscogsReleaseId must be defined");
  const ctx = {};
  vm.runInNewContext(relFnMatch[0] + "\nthis.resolveDiscogsReleaseId = resolveDiscogsReleaseId;", ctx);
  assert.equal(
    ctx.resolveDiscogsReleaseId({ discogs: { releaseUrl: "https://www.discogs.com/release/2252871-Miles-Davis-Kind-Of-Blue" } }, null),
    "2252871",
    "resolveDiscogsReleaseId extracts numeric ID from releaseUrl"
  );
  assert.equal(
    ctx.resolveDiscogsReleaseId({ discogs: { releaseLabel: "1959 US Mono LP [r2252871]" } }, null),
    "2252871",
    "resolveDiscogsReleaseId extracts numeric ID from [rID] releaseLabel"
  );
  assert.equal(
    ctx.resolveDiscogsReleaseId({ id: "discogs-998877" }, null),
    "998877",
    "resolveDiscogsReleaseId extracts numeric ID from discogs-<id>"
  );
  assert.ok(
    html.includes("const discogsRelId = resolveDiscogsReleaseId(album, discogs);") &&
    html.includes('cachedHistoryUrl.includes("#release-stats")'),
    "Discogs Price History link resolves numeric releaseId and ignores stale non-/sell/history/ cache"
  );

  // 2. Anchored List View scroll restoration & contain-intrinsic-size: auto 92px
  assert.ok(html.includes("contain-intrinsic-size: auto 92px;"), "Swipe rows use auto intrinsic height for stable scroll restoration");
  assert.ok(html.includes("state.storyReturnRowOffset") && html.includes("setTimeout(() => restoreScroll(true), 80)"), "openAlbumStory & returnFromStoryView anchor tapped row offset across layout frames");

  // 3. Safari-style interactive swipe-back animation
  assert.ok(html.includes('indicator.id = "swipe-back-indicator"') && html.includes('vp.addEventListener("touchmove"'), "Interactive swipe-back drag & indicator must be wired");

  // 4. Bottom nav unstuck + zero dead zone
  assert.ok(html.includes("#bottom-nav.eg-nav-hidden") && !html.includes('id="bottom-nav" class="shrink-0 glass-bar border-t border-zinc-800/80 px-2 pt-2 pb-5'), "Bottom nav must drop pb-5 dead zone and support auto-hide");
  assert.ok(html.includes('const hideOnDrilldown = state.activeTab === "story" || state.activeTab === "settings";'), "Bottom nav hides automatically on full-screen Record & Settings views");

  // 5 & 6. Unified List & 3D item view + disc/sleeve SVG condition icons
  const shelfCardMatch = html.match(/function renderShelfAlbumCard\(album, renderCtx = null\) \{[\s\S]*?\n    \}/);
  assert.ok(shelfCardMatch, "renderShelfAlbumCard must exist");
  assert.ok(shelfCardMatch[0].includes("renderCrateFlowBadgesHtml(album, renderCtx)"), "List View and 3D View must share renderCrateFlowBadgesHtml");
  assert.ok(!shelfCardMatch[0].includes("data-share-crate-album") && !shelfCardMatch[0].includes("data-remove-crate") && !shelfCardMatch[0].includes("data-offer-transfer-album"), "Transfer, Share, and Delete must be removed from List View cards");
  assert.ok(html.includes("EG_MEDIA_COND_ICON_SVG") && html.includes("EG_SLEEVE_COND_ICON_SVG") && html.includes('data-condition-icons="true"'), "Compact disc and sleeve SVG icons must replace M:/S: letters");

  // 7 & 8. Record View 3 scopes (This Copy / This Pressing / Overall Record Story) + 3-scope Wantlist
  assert.ok(html.includes('id="record-scope-copy"') && html.includes('id="record-scope-pressing"') && html.includes('id="record-scope-album"'), "Record View must clearly separate This Copy, This Pressing, and Overall Record Story");
  assert.ok(html.includes('id="story-wantlist-scope-bar"') && html.includes('data-want-scope="') && html.includes('"wantScopeAlbum"') && html.includes('"wantScopePressing"') && html.includes('"wantScopeCopy"'), "Wantlist must support all 3 scopes (Any Pressing / This Pressing / This Copy)");
});


// ---------------------------------------------------------------------------
// Hardening 15 (v0.2.23): Record View UX overhaul — context-aware This Copy
// across 4 real-world states (owned, store/scanned, transfer, friend read-only),
// deduplicated Pressing/Deadwax & slim hero, underline 5-tab bar, and startup
// empty-shelf / onboarding sync-race fix
// ---------------------------------------------------------------------------
test("Hardening 15 (v0.2.23): Context-aware This Copy (4 modes), Record View UX cleanup & startup sync-race guard", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

  // 1. Context-aware This Copy helper & 4 real-world copy contexts
  assert.ok(html.includes("function getRecordCopyContext(album)"), "getRecordCopyContext helper must exist");
  for (const key of ["copyCtxOwned", "copyCtxTransfer", "copyCtxFriend", "copyCtxStore", "copyCtxScanned"]) {
    assert.ok(html.includes(key), `i18n key ${key} must be defined`);
  }
  assert.ok(html.includes('id="record-hero-status-strip"'), "Compact hero status strip must exist");
  assert.ok(html.includes('data-story-section="copy"'), "Underline tab bar must include This Copy tab");
  assert.ok(html.includes('const RECORD_SWIPE_SECTIONS = ["copy", "pressing", "story", "personnel", "tracks"];'), "Horizontal swipe must include copy tab");

  // 2. Startup empty-shelf / onboarding sync-race protection
  assert.ok(html.includes("bootCloudSyncPending: false,"), "bootCloudSyncPending state flag must exist");
  assert.ok(html.includes('id="shelf-initial-sync-state"'), "Shelf must render calm syncing state instead of empty-shelf box while hydrating from cloud");
  assert.ok(html.includes("const maybeOpenFirstRunOnboarding = () => {"), "First-run onboarding must wait for native auth restoration & skip when signed in or syncing");
});


// ---------------------------------------------------------------------------
// Hardening 16 (v0.2.24): Unified Profile & Shelf Visibility control (removes
// duplicate Public Profile switch) and unified AI Provider & API Key card
// ---------------------------------------------------------------------------
test("Hardening 16 (v0.2.24): Settings unifies Profile & Shelf Visibility and clarifies single AI Provider & API Key card", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(html.includes("Profile &amp; Shelf Visibility"), "Settings must show unified Profile & Shelf Visibility control");
  assert.ok(!html.includes('id="toggle-profile-public-btn"'), "Duplicate Public Profile toggle must be removed from Settings");
  assert.ok(html.includes("Direct share links and record transfers still work."), "Private visibility must clarify that direct links & transfers still work");
  assert.ok(html.includes("AI Provider &amp; API Key"), "AI key card must use unified AI Provider & API Key title");
  assert.ok(html.includes("Apply to Lookup, Story &amp; Surface Grading"), "AI key card must clarify one key powers Lookup, Story & Surface Grading");
  assert.ok(html.includes('"settingsTabAppearance": "Interface"'), "Settings Appearance tab must be renamed to Interface");
});

// -----------------------------------------------------------------------------
// Hardening 17 (v0.2.25): Accurate Amazon/Turntable Lab/Discogs links, hide
// Hold/Bought/Pass on owned copies, tighter radii & deep landscape layout
// -----------------------------------------------------------------------------
test("Hardening 17 (v0.2.25): Amazon per-card vinyl matching, Turntable Lab Shopify variant matching, Discogs #release-stats, owned triage hidden & landscape rail", async () => {
  const { parseAmazonSearchHtml, extractShopifySearchVariants } = await import("../netlify/functions/prices.mjs");

  // 1. Amazon per-card parser skips sponsored ads & CDs and binds price + /dp/ASIN from the SAME matched vinyl card
  const amazonHtml = `
    <div data-asin="B000SPONSR" data-component-type="s-search-result"><span class="puis-sponsored-label-text">Sponsored</span><h2>Miles Davis Kind of Blue Vinyl LP</h2><span class="a-offscreen">$14.99</span></div>
    <div data-asin="B000CDONLY" data-component-type="s-search-result"><h2>Miles Davis Kind of Blue Audio CD</h2><span class="a-offscreen">$9.99</span></div>
    <div data-asin="B0041TM5OU" data-component-type="s-search-result"><h2>Miles Davis - Kind of Blue [180g Vinyl LP]</h2><span class="a-offscreen">$27.98</span></div>
  `;
  const amzMatch = parseAmazonSearchHtml(amazonHtml, { artist: "Miles Davis", title: "Kind of Blue" });
  assert.equal(amzMatch.formatted, "$27.98", "Amazon must pick the matched non-sponsored vinyl card price");
  assert.equal(amzMatch.productUrl, "https://www.amazon.com/dp/B0041TM5OU", "Amazon link must match the exact ASIN of the priced vinyl card");

  const amzMismatch = parseAmazonSearchHtml(
    `<div data-asin="B000OTHER1" data-component-type="s-search-result"><h2>Taylor Swift Midnights Vinyl LP</h2><span class="a-offscreen">$29.99</span></div>`,
    { artist: "Miles Davis", title: "Kind of Blue" }
  );
  assert.equal(amzMismatch.formatted, "", "Amazon must return empty price when no vinyl card matches the album");

  // 2. Turntable Lab Shopify search_submitted parser extracts exact product URL & price
  const ttlHtml = `<script>webPixelsManagerAPI.publish("search_submitted",{\"searchResult\":{\"query\":\"Miles Davis Kind of Blue\",\"productVariants\":[{\"price\":{\"amount\":26.95,\"currencyCode\":\"USD\"},\"product\":{\"title\":\"Miles Davis: Kind Of Blue (Stereo 180g) Vinyl LP\",\"vendor\":\"Miles Davis\",\"url\":\"\/products\/miles-davis-kind-of-blue-stereo-180g-pressing-vinyl-lp?_pos=1\"}}]}});</script>`;
  const ttlRes = extractShopifySearchVariants(ttlHtml, {
    artist: "Miles Davis",
    title: "Kind of Blue",
    domain: "www.turntablelab.com"
  });
  assert.equal(ttlRes.foundPayload, true);
  assert.ok(ttlRes.match);
  assert.equal(ttlRes.match.formatted, "$26.95");
  assert.equal(ttlRes.match.productUrl, "https://www.turntablelab.com/products/miles-davis-kind-of-blue-stereo-180g-pressing-vinyl-lp");

  // 3. UI & layout assertions in index.html
  assert.ok(
    INDEX_HTML.includes('copyCtx.kind === "scanned" ? `'),
    "Hold / Bought / Pass quick decision bar must only show for scanned/unowned copies"
  );
  assert.ok(
    INDEX_HTML.includes("https://www.turntablelab.com/search?type=product&options%5Bprefix%5D=last&q="),
    "Turntable Lab fallback search URL must include type=product&options[prefix]=last"
  );
  assert.ok(
    INDEX_HTML.includes(".rounded-3xl { border-radius: 12px !important; }"),
    "Global corner radius reduction must be applied"
  );
  assert.ok(
    INDEX_HTML.includes("flex-direction: row-reverse !important;") &&
    INDEX_HTML.includes("width: clamp(210px, 34vw, 290px);"),
    "Landscape mode must place nav on left rail and Carousel metadata on right panel"
  );
});

// -----------------------------------------------------------------------------
// Hardening 18 (v0.2.26): Camera | Mic toggle, unified Settings gear icon,
// Shelf/Wantlist labels without "My", friend shelf isolation & bottom spacing
// -----------------------------------------------------------------------------
test("Hardening 18 (v0.2.26): Camera | Mic toggle, unified Settings gear icon, Shelf/Wantlist labels, friend shelf isolation & compact bottom spacing", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

  // 1. Camera | Mic toggle uses camera + mic icons and labels
  assert.match(html, /id="scan-thumb-mode-toggle"[\s\S]*?data-lucide="camera"[\s\S]*?<span>Camera<\/span>[\s\S]*?data-lucide="mic"[\s\S]*?<span>Mic<\/span>/);

  // 2. Settings icon uses sliders-horizontal consistently on Lookup, Records, and Activity
  const toolbarIdx = html.indexOf("function renderUnifiedListToolbar(");
  const toolbarSlice = html.slice(toolbarIdx, toolbarIdx + 6000);
  assert.ok(toolbarSlice.includes('id="open-settings-modal-btn"') && toolbarSlice.includes('data-lucide="sliders-horizontal"'), "Unified toolbar Settings button must use sliders-horizontal icon");
  const scanIdx = html.indexOf("function renderScanView()");
  const scanSlice = html.slice(scanIdx, scanIdx + 6000);
  assert.ok(scanSlice.includes('id="open-settings-modal-btn"') && scanSlice.includes('data-lucide="sliders-horizontal"'), "Lookup Settings button must use sliders-horizontal icon");
  assert.ok(!html.includes("border-bottom: 1px solid rgba(63, 63, 70, 0.55);"), "Records list item .eg-card-main-btn must not render a leftover thin grey bottom line");

  // 3. No "My " prefix on Shelf / Wantlist switcher labels in English
  assert.ok(html.includes('"myShelfCollection": "Shelf"'));
  assert.ok(html.includes('"myWantlist": "Wantlist"'));
  assert.ok(html.includes('"backToMyShelf": "Back to Shelf"'));

  // 4. Friend shelf returns early without falling through to own shelf/wantlist
  const crateFnIdx = html.indexOf("function renderCrateView()");
  const crateSlice = html.slice(crateFnIdx, crateFnIdx + 7000);
  assert.ok(crateSlice.includes("const isFriendScope =") && crateSlice.includes("if (isFriendScope) {"), "Friend shelf must return early so own shelf never renders below it");
  assert.ok(html.includes("async function hydrateFriendShelfScope(friendId)"), "Friend shelf scope must hydrate live cloud profile records");

  // 5. Compact bottom spacing & safe-area cap
  assert.ok(html.includes("padding-bottom: 0.1rem !important;"), "Bottom nav must have zero extra bottom safe-area padding");
  assert.ok(!crateSlice.includes("pb-8"), "Shelf view must not have oversized pb-8 bottom padding");
});


// -----------------------------------------------------------------------------
// Hardening 19 (v0.2.28): Remove Refresh Story button, zero nav bottom padding,
// persistent landscape left rail on scroll, Lookup landscape left controls &
// full-fit viewfinder, Record View 2-col split & Records 2-col grid in landscape
// -----------------------------------------------------------------------------
test("Hardening 19 (v0.2.28): Refresh Story removed, zero nav bottom padding, persistent landscape rail & full landscape audit", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

  // 1. Redundant Refresh Story button removed completely
  assert.ok(!html.includes('id="refresh-story-btn"'), "Refresh Story button must be removed");

  // 2. Zero bottom safe-area padding below navigation bar
  assert.ok(html.includes("#bottom-nav {") && html.includes("padding-bottom: 0.1rem !important;"), "Bottom nav must have minimal bottom padding without safe-area dead space");
  assert.ok(!html.includes("env(safe-area-inset-bottom, 0px) * 0.25"), "No leftover safe-area-inset-bottom multiplier on nav bars");

  // 3. Landscape navigation rail never auto-hides during scrolling
  assert.ok(html.includes("const isSideRail = Boolean(") && html.includes("if (isSideRail) {"), "Scroll listener must keep side rail visible in landscape/iPad mode");

  // 4. Lookup landscape fits on screen & moves bottom controls to left of viewfinder
  assert.ok(html.includes('id="lookup-screen"') && html.includes('id="lookup-bottom-controls"') && html.includes('id="lookup-stage-wrap"'), "Lookup screen must expose landscape grid containers");
  assert.ok(html.includes("grid-template-columns: minmax(210px, 1fr) auto !important;") && html.includes("height: calc(100dvh - 1.15rem) !important;"), "Lookup landscape must place controls on left and fit viewfinder to viewport height");

  // 5. Record View 2-column split and Records List 2-column grid in landscape
  assert.ok(html.includes('id="record-hero-header"') && html.includes('id="record-detail-pane"'), "Record View must expose 2-column landscape containers");
  assert.ok(html.includes("grid-template-columns: minmax(235px, 38%) 1fr !important;"), "Record View must split hero left and content right in landscape");
  assert.ok(html.includes(".eg-records-list-grid") && html.includes("grid-template-columns: repeat(2, minmax(0, 1fr)) !important;"), "Records list view must use 2-column grid in landscape");
});
