import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { handleDiscogsRequest } from "../netlify/functions/discogs.mjs";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const INDEX_HTML = fs.readFileSync(path.join(REPO_ROOT, "index.html"), "utf8");

function extractMainScript(html) {
  const matches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const appScript = matches.find(m => m[1].includes("const APP_VERSION ="));
  assert.ok(appScript, "Main inline app script must exist");
  return appScript[1];
}

function createPhase3Harness() {
  const elements = new Map();
  function makeEl(id = "") {
    return {
      id,
      innerHTML: "",
      textContent: "",
      value: "",
      dataset: {},
      style: {},
      classList: {
        _set: new Set(),
        add(...cls) { cls.forEach(c => this._set.add(c)); },
        remove(...cls) { cls.forEach(c => this._set.delete(c)); },
        toggle(c, force) { if (force === undefined) { if (this._set.has(c)) this._set.delete(c); else this._set.add(c); } else if (force) this._set.add(c); else this._set.delete(c); },
        contains(c) { return this._set.has(c); }
      },
      setAttribute() {},
      getAttribute() { return null; },
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll() { return []; },
      querySelector() { return null; },
      focus() {},
      blur() {}
    };
  }
  const viewport = makeEl("app-viewport");
  const bottomNav = makeEl("bottom-nav");
  const bulkBar = makeEl("bulk-action-bar");
  elements.set("app-viewport", viewport);
  elements.set("bottom-nav", bottomNav);
  elements.set("bulk-action-bar", bulkBar);

  const storage = new Map();
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Date,
    Math,
    JSON,
    Promise,
    URL,
    URLSearchParams,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Uint8Array,
    Uint8ClampedArray,
    Float32Array,
    Intl,
    navigator: { userAgent: "NodeTest", language: "en-US", onLine: true, clipboard: { writeText: async () => {} } },
    location: { href: "https://dev--endgroove.netlify.app/", origin: "https://dev--endgroove.netlify.app", pathname: "/", search: "", hash: "" },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); },
      clear: () => { storage.clear(); }
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    },
    document: {
      documentElement: { setAttribute() {}, classList: makeEl().classList, style: {} },
      body: makeEl("body"),
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => makeEl(),
      addEventListener: () => {}
    },
    window: null,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: (fn) => fn(),
    fetch: async () => ({ ok: true, json: async () => ({}), headers: { get: () => null } }),
    lucide: { createIcons() {} }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(extractMainScript(INDEX_HTML), sandbox);
  vm.runInContext(`
    globalThis.__p3 = {
      APP_VERSION,
      state,
      EndgrooveLocalDB,
      DiscogsSyncQueue,
      DiscogsRateLimitGovernor,
      StoreLocationResolver,
      PressingDisambiguator,
      CaptureStudioController,
      resolveDecisionBanner,
      openDecisionScreen,
      closeDecisionScreen,
      updateDecisionStickerPrice,
      handleDecisionAction,
      renderDecisionScreenHtml,
      openPressingDisambiguationSheet,
      selectPressingCandidate,
      renderPressingDisambiguationSheetHtml,
      renderActivityView,
      renderScanView,
      putBackInHandItem,
      checkoutInHandCart,
      renderCaptureStudioModalHtml
    };
  `, sandbox);
  return { p3: sandbox.__p3, viewport };
}

test("Phase 3: 5-Second Decision Screen banner priority, Listen default, Sticker delta, and sticky actions", () => {
  const { p3 } = createPhase3Harness();
  assert.match(p3.APP_VERSION, /^0\.2\.\d+$/);

  // 1. Default NOT IN COLLECTION + friend wantlist secondary pill
  p3.EndgrooveLocalDB.upsert("connected_friends", {
    friend_id: "f_alex",
    handle: "alex",
    display_name: "Alex",
    enable_store_alerts: true,
    cached_wantlist_masters_json: JSON.stringify(["m_101"])
  });
  let banner = p3.resolveDecisionBanner({ masterId: "m_101", releaseId: "r_101", albumId: "a_101" });
  assert.equal(banner.status, "not_in_collection");
  assert.equal(banner.label, "NOT IN COLLECTION");
  assert.match(banner.friendPill, /On Alex's Wantlist/);

  // 2. Listen source defaults Pressing Pill to Any Pressing (Select ▾)
  p3.openDecisionScreen(
    { id: "a_101", title: "Blue Train", artist: "John Coltrane", discogsMasterId: "m_101", discogsReleaseId: "r_101", medianPrice: 40 },
    { inputSource: "listen", matchedTrack: "Moment's Notice" }
  );
  let html = p3.renderDecisionScreenHtml();
  assert.ok(html.includes("Any Pressing (Select ▾)"), "Listen mode must default pressing pill to Any Pressing");
  assert.match(html, /Moment(&#39;|')s Notice/, "Listen mode must display matched track");
  assert.match(html, /On Alex(&#39;|')s Wantlist/, "Friend wantlist pill must render alongside primary banner");

  // 3. Sticker $ live delta vs. Median
  p3.updateDecisionStickerPrice(32);
  html = p3.renderDecisionScreenHtml();
  assert.ok(html.includes("Sticker $32"), "Sticker price chip should update");
  assert.ok(html.includes("-$8"), "Live dollar delta vs median should render");
  assert.ok(html.includes("-20% Good deal"), "Live percentage deal badge should render");

  // 4. Pass action logs to Bin Log and feeds back into PASSED banner
  p3.state.storeModeName = "Newbury Comics";
  p3.handleDecisionAction("passed");
  banner = p3.resolveDecisionBanner({ masterId: "m_101", releaseId: "r_101", albumId: "a_101", currentStoreName: "Newbury Comics" });
  assert.equal(banner.status, "passed_previously");
  assert.match(banner.label, /PASSED HERE .* \(\$32\)/);

  // 5. Want action overrides PASSED banner and enqueues Discogs wantlist_add
  p3.openDecisionScreen({ id: "a_101", title: "Blue Train", artist: "John Coltrane", discogsMasterId: "m_101", discogsReleaseId: "r_101", medianPrice: 40 });
  p3.handleDecisionAction("want");
  banner = p3.resolveDecisionBanner({ masterId: "m_101", releaseId: "r_101", albumId: "a_101" });
  assert.equal(banner.status, "on_wantlist");
  assert.equal(banner.label, "ON YOUR WANTLIST");

  // 6. Bought action overrides WANTLIST banner with IN YOUR SHELF
  p3.openDecisionScreen({ id: "a_101", title: "Blue Train", artist: "John Coltrane", discogsMasterId: "m_101", discogsReleaseId: "r_101", year: "1957", channels: "Mono", medianPrice: 40 });
  p3.handleDecisionAction("bought");
  banner = p3.resolveDecisionBanner({ masterId: "m_101", releaseId: "r_101", albumId: "a_101" });
  assert.equal(banner.status, "in_shelf");
  assert.match(banner.label, /IN YOUR SHELF \(1957 • Mono • VG\+\)/);
});

test("Phase 3: Diff-Only PressingDisambiguator (forgiving filter, Shannon entropy, 80% deadwax suppression, 2-step hydration)", async () => {
  const { p3 } = createPhase3Harness();
  const pd = p3.PressingDisambiguator;

  const candidates = [
    { id: "1", releaseId: "1", year: "1958", decade: "1950s", country: "US", channels: "Mono", pressingType: "Original / Standard", label: "Blue Note", catno: "BLP 1577", runouts: ["BN-LP-1577-A", "RVG", "EAR"], medianPrice: 250 },
    { id: "2", releaseId: "2", year: "1958", decade: "1950s", country: "US", channels: "Stereo", pressingType: "Original / Standard", label: "Blue Note", catno: "BST 1577", runouts: ["BN-LP-1577-A", "RVG", "STEREO"], medianPrice: 180 },
    { id: "3", releaseId: "3", year: "1966", decade: "1960s", country: "US", channels: "Mono", pressingType: "Reissue", label: "Blue Note", catno: "BLP 1577", runouts: ["BN-LP-1577-A", "VAN GELDER"], medianPrice: 95 },
    { id: "4", releaseId: "4", year: "1977", decade: "1970s", country: "Japan", channels: "Stereo", pressingType: "Reissue", label: "Blue Note", catno: "GXK 8043", runouts: ["BN-LP-1577-A", "KING"], medianPrice: 55 },
    { id: "5", releaseId: "5", year: "2014", decade: "2010s", country: "US", channels: "Mono", pressingType: "180g", label: "Blue Note", catno: "BLP 1577", runouts: ["BN-LP-1577-A", "MMJ-33"], medianPrice: 120 },
    { id: "6", releaseId: "6", year: "2022", decade: "2020s", country: "US", channels: "Mono", pressingType: "180g", label: "Blue Note", catno: "BLP 1577", runouts: ["BN-LP-1577-A", "TP-KG"], medianPrice: 38 }
  ];

  // Forgiving matrix/catno filter strips spaces/hyphens/case
  const matched = pd.filterCandidates(candidates, { query: "blp-1577" });
  assert.equal(matched.length, 4);
  const matrixMatched = pd.filterCandidates(candidates, { query: "vangelder" });
  assert.equal(matrixMatched.length, 1);
  assert.equal(matrixMatched[0].id, "3");

  // Shannon entropy: label has 0 entropy (all Blue Note) so excluded; varying facets ranked descending by entropy
  const facets = pd.computeDynamicFacets(candidates, {});
  assert.ok(!facets.some(f => f.key === "label"), "Zero-variance attribute (label) must be omitted");
  for (let i = 1; i < facets.length; i++) {
    assert.ok(facets[i - 1].entropy >= facets[i].entropy, "Facets must be sorted descending by Shannon entropy");
  }

  // Active chip stays pinned even when variance drops to 0
  const japanOnly = pd.filterCandidates(candidates, { activeFilters: { country: "Japan" } });
  const pinnedFacets = pd.computeDynamicFacets(japanOnly, { country: "Japan" });
  assert.ok(pinnedFacets.some(f => f.key === "country" && f.pinned), "Active facet chip must remain pinned at 0 variance");

  // Diff-only cards suppress deadwax token shared by >=80% (BN-LP-1577-A is in 6/6 = 100%)
  const diffCards = pd.computeDiffCards(candidates);
  for (const card of diffCards) {
    assert.ok(!card.distinctiveRunouts.includes("BN-LP-1577-A"), "Token shared by >=80% of candidates must be suppressed");
  }
  assert.ok(diffCards[0].distinctiveRunouts.includes("EAR"), "Distinctive deadwax token must remain");

  // 2-Step Discogs Hydration: skips release fetch when >5 candidates, hydrates when <=5
  const fetchedIds = [];
  const mockFetcher = async ({ action, releaseId }) => {
    if (action === "release") {
      fetchedIds.push(releaseId);
      return { ok: true, release: { identifiers: ["Matrix / Runout: RVG-TEST"], notes: "Hydrated note", lowestPrice: "$44.00" } };
    }
    return { ok: true, versions: [] };
  };
  await pd.hydrateStep2IfNeeded(candidates, mockFetcher);
  assert.equal(fetchedIds.length, 0, "Must NOT lazy-hydrate when >5 candidates remain");

  await pd.hydrateStep2IfNeeded(candidates.slice(0, 3), mockFetcher);
  assert.equal(fetchedIds.length, 3, "Must lazy-hydrate when narrowed to <=5 candidates");
  assert.equal(candidates[0].hydrated, true);
});

test("Phase 3: Backend discogs.mjs action=master_versions fetches Vinyl versions and normalizes facets", async () => {
  const origFetch = globalThis.fetch;
  let calledUrl = "";
  globalThis.fetch = async (url) => {
    calledUrl = String(url);
    return new Response(JSON.stringify({
      pagination: { page: 1, pages: 1, items: 2 },
      versions: [
        { id: 111, title: "Blue Train", released: "1958", country: "US", label: "Blue Note", catno: "BLP 1577", format: "LP, Album, Mono", major_formats: ["Vinyl"], thumb: "" },
        { id: 222, title: "Blue Train", released: "1977", country: "Japan", label: "Blue Note", catno: "GXK 8043", format: "LP, Album, Reissue, Stereo", major_formats: ["Vinyl"], thumb: "" }
      ]
    }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "X-Discogs-Ratelimit": "60",
        "X-Discogs-Ratelimit-Used": "4",
        "X-Discogs-Ratelimit-Remaining": "56"
      }
    });
  };
  try {
    const req = new Request("https://dev--endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "master_versions", masterId: "32208", forceRefresh: true })
    });
    const res = await handleDiscogsRequest(req);
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.ok, true);
    assert.match(calledUrl, /\/masters\/32208\/versions\?format=Vinyl/);
    assert.equal(data.versions.length, 2);
    assert.equal(data.versions[0].channels, "Mono");
    assert.equal(data.versions[0].decade, "1950s");
    assert.equal(data.versions[1].pressingType, "Reissue");
    assert.equal(data.rateLimit.remaining, 56);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Phase 3: Activity In Hand cart (Est. Total, Put Back, Checkout to Shelf + Discogs queue)", () => {
  const { p3 } = createPhase3Harness();
  p3.state.storeModeName = "Reckless Records";

  // Hold 2 records (one with sticker price, one falling back to median)
  p3.openDecisionScreen({ id: "a_1", title: "Kind of Blue", artist: "Miles Davis", discogsMasterId: "m_1", discogsReleaseId: "r_1", medianPrice: 50 }, { stickerPrice: 40 });
  p3.handleDecisionAction("held");
  p3.openDecisionScreen({ id: "a_2", title: "Time Out", artist: "Dave Brubeck", discogsMasterId: "m_2", discogsReleaseId: "r_2", medianPrice: 30 });
  p3.handleDecisionAction("held");

  let actHtml = p3.renderActivityView();
  assert.ok(actHtml.includes("2 Records • Est. Total: $70"), "Est. Total must sum sticker ($40) + median fallback ($30)");
  assert.ok(actHtml.includes("Reckless Records"), "Store pill must render current store");
  assert.ok(actHtml.includes("Checkout (2)"), "Sticky Checkout button must show count");

  // Put Back 1 record -> moves out of In Hand and logs passed in Bin Log
  const heldItems = p3.EndgrooveLocalDB.getAll("store_session_items");
  p3.putBackInHandItem(heldItems[1].item_id);
  assert.equal(p3.EndgrooveLocalDB.getAll("store_session_items").length, 1);
  assert.ok(p3.EndgrooveLocalDB.getAll("bin_log").some(e => e.discogs_release_id === "r_2" && e.triage_action === "passed"));

  // Checkout remaining record -> moves to shelf_records, queues shelf_add, archives session
  const result = p3.checkoutInHandCart();
  assert.equal(result.checkedOut, 1);
  assert.equal(result.queued, 1);
  assert.equal(p3.EndgrooveLocalDB.getAll("store_session_items").length, 0);
  assert.ok(p3.EndgrooveLocalDB.getAll("shelf_records").some(r => r.discogs_release_id === "r_1"));
  assert.ok(p3.EndgrooveLocalDB.getAll("store_sessions").some(s => s.status === "checked_out"));
  assert.ok(p3.DiscogsSyncQueue.getPendingCount() >= 1);
});

test("Phase 3: Privacy-First StoreLocationResolver (60m urban drift, 2h TTL, offline basement stash discarded)", async () => {
  const { p3 } = createPhase3Harness();
  const slr = p3.StoreLocationResolver;
  slr.reset();

  // 1. >60m stays unresolved (urban drift protection)
  let st = await slr.latchForSession({
    getPosition: async () => ({ lat: 42.33, lng: -71.2 }),
    lookupNearby: async () => [{ name: "Far Vinyl", distanceMeters: 85 }],
    isOnline: true,
    now: 1000
  });
  assert.equal(st.status, "unresolved");
  assert.equal(st.storeName, "");
  assert.equal(st.pendingCoords, null);

  // 2. <=60m auto-picks and latches for 2h TTL
  let calls = 0;
  st = await slr.latchForSession({
    getPosition: async () => { calls++; return { lat: 42.33, lng: -71.2 }; },
    lookupNearby: async () => [{ name: "Close Wax", distanceMeters: 42 }],
    isOnline: true,
    now: 2000
  });
  assert.equal(st.status, "resolved");
  assert.equal(st.storeName, "Close Wax");
  assert.equal(st.pendingCoords, null);

  // Re-calling within 2h TTL reuses latch without re-querying GPS
  await slr.latchForSession({
    getPosition: async () => { calls++; return { lat: 42.33, lng: -71.2 }; },
    lookupNearby: async () => [],
    isOnline: true,
    now: 2000 + 60 * 60 * 1000
  });
  assert.equal(calls, 1, "Must latch GPS once per 2h session");

  // 3. Offline basement fallback stashes coords locally, then discards immediately on resolution
  slr.reset();
  st = await slr.latchForSession({
    getPosition: async () => ({ lat: 40.71, lng: -74.0 }),
    isOnline: false,
    now: 5000
  });
  assert.equal(st.status, "pending_offline");
  assert.deepEqual({ ...st.pendingCoords }, { lat: 40.71, lng: -74.0 });

  st = await slr.resolvePendingOffline({
    lookupNearby: async () => [{ name: "Basement Diggers", distanceMeters: 30 }],
    isOnline: true,
    now: 9000
  });
  assert.equal(st.status, "resolved");
  assert.equal(st.storeName, "Basement Diggers");
  assert.equal(st.pendingCoords, null, "Raw GPS coordinates MUST be discarded immediately upon resolution");

  // Never export raw coords or transfer storeName
  const transferSafe = slr.exportSafeSessionSummary({ forTransfer: true });
  assert.equal(transferSafe.storeName, "");
  assert.equal("pendingCoords" in transferSafe, false);
});

test("Phase 3: Secondary 4-stage CaptureStudio pipeline and thumb-level Camera | Listen toggle", () => {
  const { p3 } = createPhase3Harness();
  const cs = p3.CaptureStudioController;

  let st = cs.open("alb_1");
  assert.equal(st.stage, "camera");
  assert.equal(st.activeSlot, "front");
  assert.equal(st.torchRequested, false);

  // Auto-advance front -> back -> label -> surface (auto-torch ON)
  cs.captureFrame({ dataUrl: "data:image/jpeg;base64,a" });
  assert.equal(cs.getState().activeSlot, "back");
  cs.captureFrame({ dataUrl: "data:image/jpeg;base64,b" });
  assert.equal(cs.getState().activeSlot, "label");
  cs.captureFrame({ dataUrl: "data:image/jpeg;base64,c" });
  assert.equal(cs.getState().activeSlot, "surface");
  assert.equal(cs.getState().torchRequested, true, "Auto-torch must engage on surface slot");

  // camera -> review <-> crop_editor -> submitting
  st = cs.goToReview();
  assert.equal(st.stage, "review");
  assert.equal(st.torchRequested, false);

  st = cs.openCropEditor("front");
  assert.equal(st.stage, "crop_editor");
  const customCorners = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
  st = cs.updateCropCorners("front", customCorners);
  assert.equal(st.stage, "review");
  assert.equal(st.captures.front.corners[0].x, 0.1);

  const sub = cs.submit();
  assert.equal(sub.count, 3);
  assert.equal(cs.getState().open, false);

  // Thumb-level Camera | Listen toggle renders on Scan
  const scanHtml = p3.renderScanView();
  assert.ok(scanHtml.includes('id="scan-thumb-mode-toggle"'), "Scan view must include thumb-level Camera | Listen toggle");
  assert.ok(scanHtml.includes('data-thumb-scan-mode="cover"') && scanHtml.includes('data-thumb-scan-mode="sound"'));
});
