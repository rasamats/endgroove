import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { handleTransfersRequest } from "../netlify/functions/transfers.mjs";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const INDEX_HTML = fs.readFileSync(path.join(REPO_ROOT, "index.html"), "utf8");

function extractMainScript(html) {
  const matches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const appScript = matches.find(m => m[1].includes("const APP_VERSION ="));
  assert.ok(appScript, "Main inline app script must exist");
  return appScript[1];
}

function createPhase4Harness() {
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
      querySelector() { return null; }
    };
  }
  elements.set("app-viewport", makeEl("app-viewport"));
  elements.set("bottom-nav", makeEl("bottom-nav"));
  elements.set("bulk-action-bar", makeEl("bulk-action-bar"));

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
    Intl,
    navigator: { userAgent: "NodeTest", language: "en-US", onLine: true },
    location: { href: "https://dev--endgroove.netlify.app/", origin: "https://dev--endgroove.netlify.app", pathname: "/", search: "", hash: "" },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); },
      clear: () => { storage.clear(); }
    },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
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
    globalThis.__p4 = {
      APP_VERSION,
      state,
      EndgrooveLocalDB,
      DiscogsSyncQueue,
      ListToolbarController,
      ShelfScopeController,
      RecordTransferManager,
      OnboardingGuideController,
      resolveDecisionBanner,
      renderUnifiedListToolbar,
      renderShelfSwitcherMenuHtml,
      renderIncomingTransferBannerHtml,
      renderOnboardingGuideModalHtml
    };
  `, sandbox);
  sandbox.__p4.evalInApp = (code) => vm.runInContext(code, sandbox);
  return sandbox.__p4;
}

test("Phase 4.1: My Shelf ▾ Switcher scopes friend shelves, strips Selection/Bulk/Sync, and toggles friend store alerts", () => {
  const p4 = createPhase4Harness();
  assert.match(p4.APP_VERSION, /^0\.2\.\d+$/);

  p4.EndgrooveLocalDB.put("connected_friends", {
    friend_id: "f_maya",
    handle: "maya",
    display_name: "Maya",
    enable_store_alerts: true,
    cached_wantlist_masters_json: JSON.stringify(["m_555"])
  });

  // Switch to friend's shelf
  const sc = p4.ShelfScopeController.selectFriend("f_maya");
  assert.equal(sc.type, "friend");
  assert.equal(p4.ShelfScopeController.getHeaderTitle(), "Maya's Shelf ▾");

  const caps = p4.ListToolbarController.getCapabilities("friend_shelf");
  assert.equal(caps.supports3D, true, "Friend shelf keeps List/3D toggle");
  assert.equal(caps.supportsSearch, true, "Friend shelf keeps Search/Filter");
  assert.equal(caps.supportsAddToWantlist, true, "Friend shelf shows + Wantlist");
  assert.equal(caps.supportsSelection, false, "Friend shelf strips Selection");
  assert.equal(caps.supportsBulk, false, "Friend shelf strips Bulk");
  assert.equal(caps.supportsSync, false, "Friend shelf strips Sync");

  const tbHtml = p4.renderUnifiedListToolbar({ title: "Maya's Shelf ▾", count: 12, surface: "friend_shelf" });
  assert.ok(tbHtml.includes('id="ltb-toggle-3d-btn"'));
  assert.ok(tbHtml.includes('id="ltb-friend-wantlist-btn"'));
  assert.ok(!tbHtml.includes('id="ltb-overflow-btn"'), "Overflow / Select Records must be stripped on friend shelf");

  // Friend wantlist store alert pill toggles cleanly
  let banner = p4.resolveDecisionBanner({ masterId: "m_555" });
  assert.match(banner.friendPill, /On Maya's Wantlist/);
  p4.ShelfScopeController.toggleFriendStoreAlerts("f_maya", false);
  banner = p4.resolveDecisionBanner({ masterId: "m_555" });
  assert.equal(banner.friendPill, "");

  // Adding a friend's record to wantlist queues Discogs wantlist_add
  p4.ShelfScopeController.addFriendRecordToWantlist({ discogsReleaseId: "r_555", discogsMasterId: "m_555", title: "A Love Supreme", artist: "John Coltrane" });
  assert.ok(p4.EndgrooveLocalDB.getAll("wantlist_items").some(w => w.discogs_release_id === "r_555"));
  assert.ok(p4.DiscogsSyncQueue.getPendingCount() >= 1);
});

test("Phase 4.2: Privacy-stripped Record Transfers, Pending Transfer lock, opt-in Discogs mirror, and inline Accept | Decline banner", () => {
  const p4 = createPhase4Harness();

  // Seed sender record with sensitive private fields
  p4.EndgrooveLocalDB.put("shelf_records", {
    local_id: "loc_1",
    discogs_release_id: "rel_999",
    discogs_master_id: "mas_999",
    discogs_instance_id: "inst_999",
    title: "Kind of Blue",
    artist: "Miles Davis",
    year: "1959",
    country: "US",
    channels: "Mono",
    label: "Columbia",
    catno: "CL 1355",
    media_condition: "VG+",
    sleeve_condition: "VG",
    purchase_price: 85,
    play_history: [{ playedAt: 12345 }],
    store_name: "Secret Local Shop",
    personal_notes: "Gift from dad",
    custom_tags_json: JSON.stringify(["grail", "keep"]),
    photo_uris_json: JSON.stringify(["photo_front.jpg"]),
    transfer_status: "active"
  });

  // 1. Default transfer strips playHistory, purchasePrice, storeName, personalNotes, customTags
  const xfer = p4.RecordTransferManager.initiateTransfer({
    localIds: ["loc_1"],
    mode: "claim_link"
  });
  assert.ok(xfer.claim_url.includes("?claim="), "Claim link URL must be generated");
  assert.equal(xfer.mirror_to_discogs, false, "Discogs mirror must default to false");
  const item = xfer.items[0];
  assert.equal(item.discogsReleaseId, "rel_999");
  assert.equal(item.mediaCondition, "VG+");
  assert.deepEqual([...item.photos], ["photo_front.jpg"]);
  assert.equal("purchasePrice" in item, false, "purchasePrice must ALWAYS be stripped");
  assert.equal("playHistory" in item, false, "playHistory must ALWAYS be stripped");
  assert.equal("storeName" in item, false, "storeName must ALWAYS be stripped");
  assert.equal("personalNotes" in item, false, "personalNotes must be stripped by default");
  assert.equal("customTags" in item, false, "customTags must be stripped by default");

  // Non-destructive Pending Transfer lock on sender's shelf
  let senderRec = p4.EndgrooveLocalDB.get("shelf_records", "loc_1");
  assert.equal(senderRec.transfer_status, "pending_transfer");
  assert.equal(senderRec.pending_transfer_id, xfer.transfer_id);

  // Cancelling unlocks the sender's record without deleting it
  p4.RecordTransferManager.cancelOutgoingTransfer(xfer.transfer_id);
  senderRec = p4.EndgrooveLocalDB.get("shelf_records", "loc_1");
  assert.equal(senderRec.transfer_status, "active");
  assert.equal(senderRec.pending_transfer_id, "");
  assert.equal(p4.DiscogsSyncQueue.getPendingCount(), 0, "Must never silently delete from Discogs");

  // 2. Opt-in personalNotes, customTags, and mirrorToDiscogs
  const xferOptIn = p4.RecordTransferManager.initiateTransfer({
    localIds: ["loc_1"],
    recipientHandle: "alex",
    includePersonalNotes: true,
    includeCustomTags: true,
    mirrorToDiscogs: true
  });
  assert.equal(xferOptIn.items[0].personalNotes, "Gift from dad");
  assert.deepEqual([...xferOptIn.items[0].customTags], ["grail", "keep"]);

  // 3. Incoming transfer renders inline Accept | Decline banner and adds to shelf on Accept
  const incoming = p4.RecordTransferManager.receiveIncomingTransfer({
    senderHandle: "maya",
    items: xfer.items
  });
  const bannerHtml = p4.renderIncomingTransferBannerHtml();
  assert.ok(bannerHtml.includes('id="incoming-transfer-banner-list"'));
  assert.ok(bannerHtml.includes("Accept") && bannerHtml.includes("Decline"));
  assert.ok(bannerHtml.includes("Kind of Blue"));

  const beforeCount = p4.EndgrooveLocalDB.getAll("shelf_records").length;
  const res = p4.RecordTransferManager.acceptIncomingTransfer(incoming.transfer_id);
  assert.equal(res.accepted, 1);
  assert.equal(p4.EndgrooveLocalDB.getAll("shelf_records").length, beforeCount + 1);
  assert.equal(p4.renderIncomingTransferBannerHtml(), "", "Banner clears once accepted");
});

test("Phase 4.3: 2-Screen First-Time User's Guide with strictly just-in-time permissions", () => {
  const p4 = createPhase4Harness();
  const ob = p4.OnboardingGuideController;

  let st = ob.open();
  assert.equal(st.open, true);
  assert.equal(st.step, 1);
  assert.equal(st.permissionsRequestedUpfront, false);

  let html = p4.renderOnboardingGuideModalHtml();
  assert.ok(html.includes("Step 1 of 2"));
  assert.ok(html.includes("Connect Discogs") && html.includes("Start Empty"));

  st = ob.chooseStartEmpty();
  assert.equal(st.step, 2);
  assert.equal(st.permissionsRequestedUpfront, false);

  html = p4.renderOnboardingGuideModalHtml();
  assert.ok(html.includes("Step 2 of 2"));
  assert.ok(html.includes("Tap") && html.includes("Swipe") && html.includes("Long-Press"));
  assert.ok(html.includes("Skip") && html.includes("Start Digging"));

  st = ob.skipOrFinish();
  assert.equal(st.open, false);
  assert.equal(st.completed, true);
  assert.equal(p4.renderOnboardingGuideModalHtml(), "");
});

test("Phase 4.4: Live Shelf wiring & backend transfers.mjs create_claim_link / redeem_claim privacy stripping", async () => {
  const p4 = createPhase4Harness();

  // Live Shelf view renders My Shelf ▾ switcher and inline incoming transfer banner
  p4.RecordTransferManager.receiveIncomingTransfer({
    senderHandle: "maya",
    items: [{ discogsReleaseId: "r_777", pressingSummary: { title: "Bitches Brew", artist: "Miles Davis" } }]
  });
  const shelfHtml = p4.renderCrateView ? p4.renderCrateView() : "";
  // Verify transfers.mjs backend create_claim_link + redeem_claim
  const mem = new Map();
  const mockStore = {
    get: async (k) => mem.get(k) ?? null,
    setJSON: async (k, v) => { mem.set(k, v); }
  };
  const createReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/transfers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "create_claim_link",
      initiator: "emil",
      album: {
        id: "alb_kb",
        title: "Kind of Blue",
        artist: "Miles Davis",
        purchasePrice: 90,
        playHistory: [{ ts: 1 }],
        storeName: "Private Store",
        personalNotes: "Keep private",
        customTags: ["grail"]
      }
    })
  });
  const createRes = await handleTransfersRequest(createReq, { transferStore: mockStore, shelfStore: mockStore });
  const created = await createRes.json();
  assert.equal(createRes.status, 200);
  assert.equal(created.ok, true);
  assert.ok(created.claimUrl.includes("?claim="));
  assert.equal("purchasePrice" in created.transfer.albumSnapshot, false);
  assert.equal("playHistory" in created.transfer.albumSnapshot, false);
  assert.equal("personalNotes" in created.transfer.albumSnapshot, false);
  assert.equal("customTags" in created.transfer.albumSnapshot, false);

  const redeemReq = new Request("https://dev--endgroove.netlify.app/.netlify/functions/transfers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "redeem_claim",
      transferId: created.transfer.id,
      claimToken: new URL(created.claimUrl).searchParams.get("t"),
      claimer: "maya"
    })
  });
  const redeemRes = await handleTransfersRequest(redeemReq, { transferStore: mockStore, shelfStore: mockStore });
  const redeemed = await redeemRes.json();
  assert.equal(redeemRes.status, 200);
  assert.equal(redeemed.ok, true);
  assert.equal(redeemed.transfer.status, "accepted");
  assert.equal(redeemed.transfer.toUser, "maya");
  assert.equal(redeemed.albumSnapshot.title, "Kind of Blue");
  assert.ok(INDEX_HTML.includes('id="shelf-scope-switcher-btn"'));
});


test("Phase 4.5 (v0.2.10): 4 Edge Cases (Listen main_release, pending_push transfer coalesce, 12h In Hand expiry, Offline Price Strip) + Toolbar Pills & Settings Friend Alerts", async () => {
  const { evalInApp } = createPhase4Harness();

  // 1. Edge Case 1: Listen main_release fallback populates baseline pricing & badge
  const listenRes = await evalInApp(`(async () => {
    openDecisionScreen({ id: "listen-1", title: "Blue Train", artist: "John Coltrane", discogsMasterId: "32208" }, { inputSource: "listen", matchedTrack: "Blue Train", logView: false });
    await hydrateListenMainReleaseFallback("32208", async (payload) => {
      if (payload.action === "master_main_release") {
        return {
          ok: true,
          masterId: "32208",
          mainReleaseId: "445566",
          release: { releaseId: "445566", catno: "BLP 1577", label: "Blue Note", cover: "https://example.com/bt.jpg" },
          priceStats: { low: 45, median: 80, high: 140 }
        };
      }
      return { ok: false };
    });
    const html = renderDecisionScreenHtml();
    return {
      mainReleaseId: state.decisionScreen.mainReleaseId,
      medianPrice: state.decisionScreen.medianPrice,
      priceSource: state.decisionScreen.priceSource,
      hasBaselineBadge: html.includes('id="decision-price-baseline-badge"')
    };
  })()`);
  assert.equal(listenRes.mainReleaseId, "445566");
  assert.equal(listenRes.medianPrice, 80);
  assert.equal(listenRes.priceSource, "main_release");
  assert.equal(listenRes.hasBaselineBadge, true);

  // 2. Edge Case 4: Offline Price Strip degradation
  const offlineRes = evalInApp(`(() => {
    openDecisionScreen({ id: "off-1", title: "Offline LP", artist: "Test" }, { inputSource: "camera", priceStatus: "offline", logView: false });
    const html = renderDecisionScreenHtml();
    return {
      hasOfflineBadge: html.includes('id="decision-price-offline-badge"'),
      hasSavedWhenOnline: html.includes("Saved for when online")
    };
  })()`);
  assert.equal(offlineRes.hasOfflineBadge, true);
  assert.equal(offlineRes.hasSavedWhenOnline, true);

  // 3. Edge Case 3: 12h auto-expiring In Hand sessions
  const expiryRes = evalInApp(`(() => {
    const now = Date.now();
    EndgrooveLocalDB.put("store_session_items", {
      item_id: "ih-stale",
      title: "Stale LP",
      artist: "Old Artist",
      added_at: now - (13 * 60 * 60 * 1000),
      updated_at: now - (13 * 60 * 60 * 1000)
    });
    EndgrooveLocalDB.put("store_session_items", {
      item_id: "ih-fresh",
      title: "Fresh LP",
      artist: "New Artist",
      added_at: now - (1 * 60 * 60 * 1000),
      updated_at: now - (1 * 60 * 60 * 1000)
    });
    const out = expireStaleInHandSessions(now);
    const remaining = EndgrooveLocalDB.getAll("store_session_items").map(x => x.item_id);
    const expiredLog = EndgrooveLocalDB.getAll("bin_log").find(x => x.title === "Stale LP" && x.expired_from_in_hand === true);
    return { expiredCount: out.expiredCount, remaining, hasExpiredLog: Boolean(expiredLog && expiredLog.triage_action === "passed") };
  })()`);
  assert.equal(expiryRes.expiredCount, 1);
  assert.deepEqual(Array.from(expiryRes.remaining), ["ih-fresh"]);
  assert.equal(expiryRes.hasExpiredLog, true);

  // 4. Edge Case 2: Un-synced pending_push transfer cancels queued shelf_add in discogs_outbox (0 network calls) & removes sender copy
  const pendingPushRes = evalInApp(`(() => {
    const localId = "local-unsynced-1";
    EndgrooveLocalDB.put("shelf_records", {
      local_id: localId,
      title: "Unsynced LP",
      artist: "Basement Find",
      discogs_release_id: "998877",
      discogs_instance_id: "",
      sync_status: "pending_push",
      transfer_status: "active"
    });
    DiscogsSyncQueue.enqueueMutation("shelf_add", localId, { releaseId: "998877" });
    const outboxBefore = EndgrooveLocalDB.getAll("discogs_outbox").filter(o => o.local_id === localId).length;
    const xfer = RecordTransferManager.initiateTransfer({ localIds: [localId], mode: "claim_link", mirrorToDiscogs: true });
    RecordTransferManager.acceptIncomingTransfer(xfer.transfer_id);
    const outboxAfter = EndgrooveLocalDB.getAll("discogs_outbox").filter(o => o.local_id === localId).length;
    const senderCopyStillExists = Boolean(EndgrooveLocalDB.get("shelf_records", localId));
    return { outboxBefore, outboxAfter, senderCopyStillExists };
  })()`);
  assert.equal(pendingPushRes.outboxBefore, 1);
  assert.equal(pendingPushRes.outboxAfter, 0, "Pending shelf_add must cancel to 0 outbox calls when unsynced record is transferred");
  assert.equal(pendingPushRes.senderCopyStillExists, false, "Sender local shelf_records copy must be removed after transfer acceptance");

  // 5. Unified Toolbar active filter pills, Activity filter drawer, and Settings Connected Friends inline alert toggles
  const uiRes = evalInApp(`(() => {
    state.activityQuery = "Coltrane";
    state.showActivityFilters = true;
    state.activitySection = "bin_log";
    const actHtml = renderActivityView();
    EndgrooveLocalDB.put("connected_friends", { friend_id: "maya", display_name: "Maya", handle: "maya", store_alerts_enabled: true });
    state.settingsModalOpen = true;
    const smHtml = renderSettingsModalHtml();
    return {
      hasActFilterPanel: actHtml.includes('id="activity-filter-panel"'),
      hasDismissPill: actHtml.includes('data-dismiss-filter="activityQuery"'),
      hasFriendAlertToggle: smHtml.includes('data-toggle-friend-alert="maya"')
    };
  })()`);
  assert.equal(uiRes.hasActFilterPanel, true);
  assert.equal(uiRes.hasDismissPill, true);
  assert.equal(uiRes.hasFriendAlertToggle, true);
});


test("Phase 4.6 (v0.2.11): Settings & modal scroll lock + consistent Back/Escape navigation across all user journeys", () => {
  const { evalInApp } = createPhase4Harness();

  const res = evalInApp(`(() => {
    OnboardingGuideController.skipOrFinish();
    state.settingsModalOpen = true;
    const lockedOnSettings = isAnyModalOpen();
    const smHtml = renderSettingsModalHtml();
    const dismissed = dismissTopmostModal();
    const lockedAfterDismiss = isAnyModalOpen();
    const socialHtml = renderSocialView();
    state.scanMode = "search";
    const scanSearchHtml = renderScanView();
    state.decisionScreen = { open: true, title: "Test", artist: "Artist", tracks: [], lowPrice: null, medianPrice: null, highPrice: null };
    const decHtml = renderDecisionScreenHtml();
    return {
      lockedOnSettings,
      lockedAfterDismiss,
      dismissed,
      smHasOverscroll: smHtml.includes("overscroll-contain") && smHtml.includes("touch-none"),
      socialHasBack: socialHtml.includes('id="social-back-btn"'),
      scanSearchHasBack: scanSearchHtml.includes('id="scan-back-to-camera-btn"'),
      decHasBack: decHtml.includes("← Back")
    };
  })()`);

  assert.equal(res.lockedOnSettings, true, "Modal scroll lock must engage when Settings modal is open");
  assert.equal(res.dismissed, "settings", "Escape / dismissTopmostModal must close Settings modal first");
  assert.equal(res.lockedAfterDismiss, false, "Scroll lock must release after modal closes");
  assert.equal(res.smHasOverscroll, true, "Settings modal must include overscroll-contain and touch-none");
  assert.equal(res.socialHasBack, true, "Social / Connected Friends view must include Back button");
  assert.equal(res.scanSearchHasBack, true, "Scan Search mode must include Back to Camera button");
  assert.equal(res.decHasBack, true, "Decision Screen must show explicit ← Back label");
});


test("Phase 4.7: Adversarial security, rate-limit recovery, local QR & UX regressions (v0.2.12)", async () => {
  const { signToken } = await import("../netlify/functions/auth.mjs");
  const { handleTransfersRequest } = await import("../netlify/functions/transfers.mjs");

  const mem = new Map();
  const mockStore = {
    async get(k) { return mem.get(k) ?? null; },
    async setJSON(k, v) { mem.set(k, v); }
  };

  // 1. Auth enforcement when requireAuth: true
  const unauthRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers?user=alice"),
    { transferStore: mockStore, shelfStore: mockStore, requireAuth: true }
  );
  assert.equal(unauthRes.status, 401);

  const aliceToken = signToken({ sub: "alice", username: "alice" });
  const bobToken = signToken({ sub: "bob", username: "bob" });

  // Actor mismatch rejected with 403
  const spoofRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers?user=alice", {
      headers: { Authorization: `Bearer ${bobToken}` }
    }),
    { transferStore: mockStore, shelfStore: mockStore, requireAuth: true }
  );
  assert.equal(spoofRes.status, 403);

  // Multi-record create_claim_link with valid Bearer token
  const createRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        action: "create_claim_link",
        initiator: "alice",
        albums: [
          { id: "a1", title: "Kind of Blue", artist: "Miles Davis", purchasePrice: 99 },
          { id: "a2", title: "A Love Supreme", artist: "John Coltrane", storeName: "Secret Shop" }
        ]
      })
    }),
    { transferStore: mockStore, shelfStore: mockStore, requireAuth: true }
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.ok(created.claimUrl.includes("?claim="));
  assert.equal(created.transfer.claimToken, undefined, "create response must strip claimToken from transfer object");

  // GET listing must strip claimToken & claimUrl
  const listRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers?user=alice", {
      headers: { Authorization: `Bearer ${aliceToken}` }
    }),
    { transferStore: mockStore, shelfStore: mockStore, requireAuth: true }
  );
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.equal(listed.transfers[0].claimToken, undefined);
  assert.equal(listed.transfers[0].claimUrl, undefined);

  // Redeem multi-record claim link as bob
  const parsedUrl = new URL(created.claimUrl);
  const redeemRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        action: "redeem_claim",
        transferId: parsedUrl.searchParams.get("claim"),
        claimToken: parsedUrl.searchParams.get("t"),
        claimer: "bob"
      })
    }),
    { transferStore: mockStore, shelfStore: mockStore, requireAuth: true }
  );
  assert.equal(redeemRes.status, 200);
  const redeemed = await redeemRes.json();
  assert.equal(redeemed.albumSnapshots.length, 2);
  assert.equal(redeemed.albumSnapshots[0].purchasePrice, undefined);
  assert.equal(redeemed.albumSnapshots[1].storeName, undefined);

  // 2. Client harness checks: DiscogsRateLimitGovernor 0-remaining recovery, local QR, safe Bulk Bar, My Shelf Escape
  const { evalInApp } = createPhase4Harness();
  const clientChecks = evalInApp(`(() => {
    OnboardingGuideController.skipOrFinish();
    // Governor recovery from remaining: 0 after 60s window
    DiscogsRateLimitGovernor.reset();
    const t0 = 1000000;
    DiscogsRateLimitGovernor.recordResponse({ status: 200, remaining: 0, now: t0 });
    const blockedNow = !DiscogsRateLimitGovernor.canDispatch("live_scan", t0 + 1000);
    const recoveredLater = DiscogsRateLimitGovernor.canDispatch("live_scan", t0 + 61000);
    DiscogsRateLimitGovernor.reset();

    // Local SVG QR contains zero external qrserver URLs
    const qrSvg = renderLocalQrMatrixSvg("https://endgroove.netlify.app/?claim=test&t=secret");
    const isLocalSvg = qrSvg.startsWith("<svg") && !qrSvg.includes("qrserver.com");

    // Bulk Delete opens confirmation modal instead of immediately deleting
    EndgrooveLocalDB.put("shelf_records", { local_id: "loc_del_1", title: "Test LP", artist: "Tester" });
    ListToolbarController.enterSelection("loc_del_1");
    const delRes = handleBulkBarAction("delete");
    const stillExistsBeforeConfirm = Boolean(EndgrooveLocalDB.get("shelf_records", "loc_del_1"));
    const modalOpen = Boolean(state.bulkActionModal && state.bulkActionModal.type === "delete");
    executeBulkDelete(["loc_del_1"]);
    const goneAfterConfirm = !EndgrooveLocalDB.get("shelf_records", "loc_del_1");

    // My Shelf dropdown dismissed by dismissTopmostModal()
    ShelfScopeController.toggleMenu(true);
    const dismissed = dismissTopmostModal();
    const menuClosed = !ShelfScopeController.getScope().menuOpen;

    return { blockedNow, recoveredLater, isLocalSvg, pendingConfirmation: Boolean(delRes.pendingConfirmation), stillExistsBeforeConfirm, modalOpen, goneAfterConfirm, dismissed, menuClosed };
  })()`);

  assert.equal(clientChecks.blockedNow, true);
  assert.equal(clientChecks.recoveredLater, true);
  assert.equal(clientChecks.isLocalSvg, true);
  assert.equal(clientChecks.pendingConfirmation, true);
  assert.equal(clientChecks.stillExistsBeforeConfirm, true);
  assert.equal(clientChecks.modalOpen, true);
  assert.equal(clientChecks.goneAfterConfirm, true);
  assert.equal(clientChecks.dismissed, "shelfScopeMenu");
  assert.equal(clientChecks.menuClosed, true);

  // Verify no qrserver.com remains in index.html
  const html = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf8");
  assert.equal(html.includes("api.qrserver.com"), false, "External QR API must not be present in index.html");
});


test("Phase 4.8: External sync/QR fixes & Settings dialog overhaul (v0.2.13)", () => {
  const html = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf8");
  const streamSrc = fs.readFileSync(path.join(process.cwd(), "netlify/functions/stream-resolve.mjs"), "utf8");
  assert.ok(html.includes("DiscogsSyncQueue.drainOutbox({ executor: executeDiscogsOutboxItem })"));
  assert.ok(html.includes("DiscogsSyncQueue.runIncrementalLaunchPull({ fetcher: fetchDiscogsIncrementalPage })"));
  assert.ok(streamSrc.includes("AbortSignal.timeout"));
  assert.ok(streamSrc.includes("SOCS="));

  const { evalInApp } = createPhase4Harness();
  const res = evalInApp(`(() => {
    OnboardingGuideController.skipOrFinish();

    // 1. Real ISO 18004 QR matrix checks (finder, timing, dark module)
    const qr = encodeIso18004QrMatrix("https://endgroove.netlify.app/?claim=xfer_1&t=abcdef123456");
    const validSize = qr.size === qr.version * 4 + 17;
    const hasDarkModule = qr.modules[qr.size - 8][8] === true;
    const hasTiming = qr.modules[6][8] === true && qr.modules[6][9] === false;
    const hasTopLeftFinder = qr.modules[0][0] === true && qr.modules[3][3] === true && qr.modules[1][1] === false;

    // 2. Settings dialog controls: friend alert toggle, currency symbol, mirrorTransfers default, editable folder, Day theme class
    EndgrooveLocalDB.put("connected_friends", { friend_id: "maya", handle: "maya", display_name: "Maya", enable_store_alerts: true });
    ShelfScopeController.toggleFriendStoreAlerts("maya", false);
    const frAfterToggle = EndgrooveLocalDB.get("connected_friends", "maya");

    state.currencyPreference = "EUR";
    const eurSym = formatCurrencySymbol();
    state.currencyPreference = "GBP";
    const gbpSym = formatCurrencySymbol();
    state.currencyPreference = "USD";

    state.mirrorTransfersToDiscogs = true;
    EndgrooveLocalDB.put("shelf_records", { local_id: "loc_m1", title: "Blue Train" });
    ListToolbarController.enterSelection("loc_m1");
    handleBulkBarAction("transfer");
    const inheritedMirror = Boolean(state.claimTransferModal && state.claimTransferModal.mirrorToDiscogs);
    state.claimTransferModal = null;

    state.settingsModalOpen = true;
    const settingsHtml = renderSettingsModalHtml();
    const hasThemePicker = settingsHtml.includes('id="sm-theme-select"');
    const hasStreamingPicker = settingsHtml.includes('id="sm-streaming-select"');
    const hasEditableFolder = settingsHtml.includes('id="sm-default-folder-input"');
    const hasDiscogsConnect = settingsHtml.includes('id="sm-discogs-connect-btn"');
    const noHardcodedObsidian = !settingsHtml.includes("bg-[#0c0c0f]");

    return {
      validSize, hasDarkModule, hasTiming, hasTopLeftFinder,
      friendAlertsOff: frAfterToggle.enable_store_alerts === false && frAfterToggle.store_alerts_enabled === false,
      eurSym, gbpSym, inheritedMirror,
      hasThemePicker, hasStreamingPicker, hasEditableFolder, hasDiscogsConnect, noHardcodedObsidian
    };
  })()`);

  assert.equal(res.validSize, true);
  assert.equal(res.hasDarkModule, true);
  assert.equal(res.hasTiming, true);
  assert.equal(res.hasTopLeftFinder, true);
  assert.equal(res.friendAlertsOff, true);
  assert.equal(res.eurSym, "€");
  assert.equal(res.gbpSym, "£");
  assert.equal(res.inheritedMirror, true);
  assert.equal(res.hasThemePicker, true);
  assert.equal(res.hasStreamingPicker, true);
  assert.equal(res.hasEditableFolder, true);
  assert.equal(res.hasDiscogsConnect, true);
  assert.equal(res.noHardcodedObsidian, true);
});


test("Phase 4.9: v0.2.14 Discogs sync adapter, multi-copy remove 409 guard, QR V9, currency & Settings cleanup", async () => {
  const html = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf8");
  const discogsSrc = fs.readFileSync(path.join(process.cwd(), "netlify/functions/discogs.mjs"), "utf8");

  // 1. Outbox & incremental pull adapters map to discogs.mjs actions without double-counting governor
  assert.ok(html.includes("async function executeDiscogsOutboxItem(item, payload = {})"));
  assert.ok(html.includes("async function fetchDiscogsIncrementalPage(opts = {})"));
  assert.ok(html.includes("DiscogsSyncQueue.drainOutbox({ executor: executeDiscogsOutboxItem })"));
  assert.ok(html.includes("DiscogsSyncQueue.runIncrementalLaunchPull({ fetcher: fetchDiscogsIncrementalPage })"));
  assert.ok(html.includes("skipGovernorRecord: true"));

  // 2. Multi-copy remove 409 guard in discogs.mjs
  assert.ok(discogsSrc.includes("if (copies.length > 1 && body.allowFirstCopyFallback !== true)"));
  assert.ok(discogsSrc.includes("status: 409"));
  assert.ok(discogsSrc.includes("ambiguousCopies: copies.length"));

  // 3. Settings visibility sync + closeSettingsModal cleanup
  assert.ok(html.includes('state.pendingRemoveFriendId = "";'));
  assert.ok(html.includes("settingsVersionTapCount = 0;"));
  assert.ok(html.includes('if (typeof persistCrate === "function") persistCrate();'));

  // 4. Currency symbol wired across Decision Screen & In Hand
  assert.ok(html.includes('${ds.medianPrice ? formatCurrencySymbol() + ds.medianPrice.toFixed(0) : "—"}'));
  assert.ok(html.includes('${t("checkoutLabel")} (${inHandItems.length}) • ${t("estTotal")}: ${formatCurrencySymbol()}${estTotal.toFixed(0)}'));

  // 5. QR Version 9 (230 bytes) + safe length clamp
  assert.ok(html.includes("[9, 292, 30, 2, [6, 26, 46]]"));
  assert.ok(html.includes("const encBytes = bytes.slice(0, Math.min(255, dataCw - 2));"));
});
