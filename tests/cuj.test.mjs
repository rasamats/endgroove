import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { handleAuthRequest } from "../netlify/functions/auth.mjs";
import { handleShelfRequest } from "../netlify/functions/shelf.mjs";
import { handleSocialRequest } from "../netlify/functions/social.mjs";
import { handleIdentifyRequest, resetQuotaMemoryForTests } from "../netlify/functions/identify.mjs";
import { resolveBlobStoreName } from "../netlify/functions/lib/blob-store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

/**
 * Shared in-memory Netlify Blobs mock for full-stack CUJ journeys
 * (persists across simulated app restarts, TestFlight updates, and second-device installs).
 */
function createCloudBlobBackend() {
  const stores = new Map();
  function getStore(name) {
    if (!stores.has(name)) {
      const m = new Map();
      stores.set(name, {
        _map: m,
        async get(key, opts) {
          if (!m.has(key)) return null;
          const raw = m.get(key);
          if (opts && opts.type === "json") {
            return typeof raw === "string" ? JSON.parse(raw) : structuredClone(raw);
          }
          return raw;
        },
        async setJSON(key, val) {
          m.set(key, structuredClone(val));
        },
        async set(key, val) {
          m.set(key, String(val));
        },
        async delete(key) {
          m.delete(key);
        }
      });
    }
    return stores.get(name);
  }
  return { getStore, stores };
}

/**
 * Boot Endgroove client wired to real Netlify Functions + simulated iOS Keychain.
 * Pass the same `cloud` and `iosKeychain` across two launches to simulate a TestFlight
 * update (where localStorage is cleared) or a new device install (empty localStorage + empty Keychain).
 */
function bootEndgrooveApp({
  cloud = createCloudBlobBackend(),
  iosKeychain = new Map(),
  initialStorage = {},
  isIOS = true,
  origin = "https://dev--endgroove.netlify.app",
  search = "",
  hash = "",
  customFetchOverride = null
} = {}) {
  const m = INDEX_HTML.match(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, "index.html must contain the main inline script block");

  const storage = new Map(Object.entries(initialStorage).map(([k, v]) => [k, String(v)]));
  const noop = () => {};
  const elements = new Map();
  const hapticsFired = [];
  const locationRequests = [];

  function getMockEl(id = "") {
    if (id && elements.has(id)) return elements.get(id);
    const listeners = {};
    const el = {
      id,
      innerHTML: "",
      textContent: "",
      value: "",
      style: {},
      dataset: {},
      scrollTop: 0,
      classList: { add: noop, remove: noop, toggle: noop },
      addEventListener: (ev, fn) => {
        // Real DOM replaces child nodes on innerHTML render; keep latest listener per event
        listeners[ev] = [fn];
      },
      _clearListeners: () => {
        Object.keys(listeners).forEach(k => delete listeners[k]);
      },
      querySelectorAll: () => [],
      setAttribute: noop,
      focus: noop,
      click: () => {
        const list = (listeners.click || []).slice();
        list.forEach(fn => fn({ preventDefault: noop, stopPropagation: noop, target: el, currentTarget: el }));
      },
      scrollIntoView: noop,
      setSelectionRange: noop
    };
    if (id) elements.set(id, el);
    return el;
  }

  const storeFactory = (name) => cloud.getStore(name);

  async function routedFetch(rawUrl, options = {}) {
    const urlStr = String(rawUrl);
    if (customFetchOverride) {
      const override = await customFetchOverride(urlStr, options);
      if (override) return override;
    }
    const fullUrl = urlStr.startsWith("http") ? urlStr : `${origin}${urlStr.startsWith("/") ? "" : "/"}${urlStr}`;
    const req = new Request(fullUrl, {
      method: (options.method || "GET").toUpperCase(),
      headers: options.headers || {},
      body: options.body || undefined
    });
    const pathname = new URL(fullUrl).pathname;

    if (pathname === "/.netlify/functions/auth") {
      return handleAuthRequest(req, { storeFactory });
    }
    if (pathname === "/.netlify/functions/shelf") {
      return handleShelfRequest(req, { storeFactory });
    }
    if (pathname === "/.netlify/functions/social") {
      return handleSocialRequest(req, { storeFactory });
    }
    if (pathname === "/.netlify/functions/identify") {
      const prevGemKey = process.env.GEMINI_API_KEY;
      const prevFetch = global.fetch;
      process.env.GEMINI_API_KEY = "mock-server-gemini-key";
      const quotaStore = cloud.getStore(resolveBlobStoreName("endgroove-quotas", { reqUrl: fullUrl }));
      global.fetch = async (targetUrl) => {
        const u = String(targetUrl);
        if (u.includes("generativelanguage.googleapis.com") || u.includes("api.openai.com") || u.includes("api.anthropic.com") || u.includes("custom-llm.example")) {
          const identified = JSON.stringify({
            title: "Kind of Blue",
            artist: "Miles Davis",
            year: "1959",
            label: "Columbia",
            catalogNo: "CL 1355",
            confidence: 0.96
          });
          return new Response(JSON.stringify({
            candidates: [{ content: { parts: [{ text: identified }] } }],
            choices: [{ message: { content: identified } }],
            content: [{ type: "text", text: identified }]
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      };
      try {
        return await handleIdentifyRequest(req, { storeFactory, quotaStore });
      } finally {
        global.fetch = prevFetch;
        if (prevGemKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGemKey;
      }
    }
    if (pathname === "/.netlify/functions/discogs") {
      const body = options.body ? JSON.parse(options.body) : {};
      if (body.action === "identity") {
        return new Response(JSON.stringify({ ok: true, username: "emil_vinyl", id: 4242 }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ ok: true, releases: [], results: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ ok: false, error: `Unmocked ${pathname}` }), { status: 404 });
  }

  const parsedOrigin = new URL(origin);
  const ctx = {
    console,
    setTimeout: (fn) => {
      // Execute 0ms timers immediately if needed, ignore long debounce in tests
      return 0;
    },
    clearTimeout: noop,
    URL,
    URLSearchParams,
    Intl,
    JSON,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Set,
    Map,
    Promise,
    Image: function MockImage() {},
    encodeURIComponent,
    decodeURIComponent,
    TextEncoder,
    TextDecoder,
    btoa: (s) => Buffer.from(s, "latin1").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("latin1"),
    fetch: routedFetch,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    navigator: {
      userAgent: isIOS ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) EndgrooveiOS/0.1.58" : "Mozilla/5.0",
      language: "en-US",
      languages: ["en-US"]
    },
    lucide: { createIcons: noop },
    window: {
      location: {
        protocol: parsedOrigin.protocol,
        hostname: parsedOrigin.hostname,
        origin: parsedOrigin.origin,
        pathname: "/",
        search,
        hash
      },
      history: { replaceState: noop },
      matchMedia: () => ({ matches: false, addEventListener: noop })
    },
    document: {
      documentElement: { style: {}, lang: "en" },
      body: { classList: { toggle: noop, add: noop, remove: noop }, appendChild: noop, removeChild: noop },
      getElementById: (id) => getMockEl(id),
      querySelector: () => getMockEl(),
      querySelectorAll: () => [],
      createElement: () => getMockEl()
    }
  };

  if (isIOS) {
    ctx.window.webkit = {
      messageHandlers: {
        EndgrooveiOS: {
          postMessage(msg) {
            if (!msg || typeof msg !== "object") return;
            const kind = msg.action || msg.type || "";
            if (kind === "haptic") {
              hapticsFired.push(msg.style || "medium");
            } else if (kind === "requestLocation") {
              locationRequests.push(true);
            } else if (kind === "setSecret") {
              if (msg.value) iosKeychain.set(msg.key, String(msg.value));
              else iosKeychain.delete(msg.key);
            } else if (kind === "deleteSecret") {
              iosKeychain.delete(msg.key);
            } else if (kind === "getSecret") {
              const val = iosKeychain.has(msg.key) ? iosKeychain.get(msg.key) : "";
              if (msg.callbackId && typeof ctx.window.__endgrooveNativeSecretCallback === "function") {
                ctx.window.__endgrooveNativeSecretCallback(msg.callbackId, val);
              }
            }
          }
        }
      }
    };
  }

  ctx.window.document = ctx.document;
  ctx.window.navigator = ctx.navigator;
  vm.createContext(ctx);
  vm.runInContext(m[1], ctx);

  return {
    evalInApp: (code) => vm.runInContext(code, ctx),
    storage,
    iosKeychain,
    cloud,
    hapticsFired,
    locationRequests
  };
}

// ============================================================================
// CUJ 1: Brand-New First-Time User Onboarding & 6-Step Interactive Guide
// ============================================================================
test("CUJ 1: Brand-new user auto-opens Interactive Guide, creates account first, connects Discogs inline, picks streaming, tries classic album, and re-runs from Settings", async () => {
  const cloud = createCloudBlobBackend();
  const iosKeychain = new Map();
  const app = bootEndgrooveApp({ cloud, iosKeychain });
  await new Promise(r => setTimeout(r, 10));

  // 1. Fresh launch auto-opens 2-screen OnboardingGuideController (not legacy 6-step Guided Tour)
  const boot = app.evalInApp(`({ obOpen: OnboardingGuideController.getState().open, obStep: OnboardingGuideController.getState().step, legacyTour: state.showGuidedTour })`);
  assert.equal(boot.obOpen, true, "First-time user must see 2-screen Onboarding Guide automatically");
  assert.equal(boot.obStep, 1);
  assert.equal(boot.legacyTour, false, "Legacy 6-step Guided Tour must not auto-open");

  // 2. Step 1 offers Endgroove Account creation FIRST before Discogs/Streaming
  const step1Html = app.evalInApp(`(() => { state.showGuidedTour = true; state.guidedTourStep = 1; return renderGuidedTourModalHtml(); })()`);
  assert.ok(step1Html.includes("tour-create-account-btn"), "Step 1 must offer Create / Sign In button");

  // User clicks Create Account from Guide Step 1 -> signs up -> auto-returns to Guide Step 2
  const afterSignup = await app.evalInApp(`(async () => {
    state.returnToTourStep = 1;
    state.showGuidedTour = false;
    state.showAuthModal = true;
    const res = await fetch("/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "signup", email: "emil@vinyl.test", password: "StrongPassword123!", nickname: "Emil" })
    });
    const data = await res.json();
    applySignedInUser(data.user, data.token, { silent: true });
    return { ok: res.ok, handle: state.username, showTour: state.showGuidedTour, step: state.guidedTourStep };
  })()`);
  assert.equal(afterSignup.ok, true);
  assert.equal(afterSignup.showTour, true, "Signing up from Step 1 must automatically return to the Interactive Guide");
  assert.equal(afterSignup.step, 2, "Must advance automatically to Step 2 (Discogs)");

  // 3. Step 2 provides dedicated in-guide Discogs OAuth + PAT dialog (never dumps to Settings)
  const step2Html = app.evalInApp(`renderGuidedTourModalHtml()`);
  assert.ok(step2Html.includes("tour-discogs-oauth-btn") && step2Html.includes("tour-discogs-pat-form"));
  const connected = await app.evalInApp(`connectDiscogsToken("pat_discogs_cuj_123456")`);
  assert.equal(connected, true);
  assert.equal(app.evalInApp(`state.discogsUsername`), "emil_vinyl");

  // 4. Step 3 picks Streaming Service, Step 4 checks Haptics & Location, Step 5 shows 3 classic test albums
  const finalSteps = app.evalInApp(`(() => {
    state.streamingService = "spotify";
    state.guidedTourStep = 4;
    const s4 = renderGuidedTourModalHtml();
    state.guidedTourStep = 5;
    const s5 = renderGuidedTourModalHtml();
    return {
      hasHapticTip: s4.includes("System Haptics") && s4.includes("tour-test-haptic-btn"),
      hasLocationBtn: s4.includes("tour-enable-location-btn"),
      has3Classics: s5.includes("Kind of Blue") && s5.includes("Rumours") && s5.includes("The Dark Side of the Moon")
    };
  })()`);
  assert.equal(finalSteps.hasHapticTip, true);
  assert.equal(finalSteps.hasLocationBtn, true);
  assert.equal(finalSteps.has3Classics, true);

  // 5. Completing guide marks it done, persists to Keychain + Cloud, and Settings header allows re-running anytime
  await app.evalInApp(`(() => { closeGuidedTour(true); })()`);
  assert.equal(app.storage.get("endgroove_tour_done_v1"), "1");
  const settingsHtml = app.evalInApp(`(() => { state.activeTab = "settings"; return renderSettingsView(); })()`);
  assert.ok(settingsHtml.includes("settings-header-tour-btn"), "Settings header must provide 1-tap Interactive Guide button");
  app.evalInApp(`openGuidedTour(0)`);
  assert.equal(app.evalInApp(`state.showGuidedTour`), true, "User must be able to re-run guide anytime");
});

// ============================================================================
// CUJ 2: Free Tier (15 AI Scans/mo) -> HTTP 402 -> Multi-Provider BYOK Unlock
// ============================================================================
test("CUJ 2: Free tier allows 15 scans, blocks #16 with HTTP 402 Plan Modal, and unlocks unlimited with any of the 4 BYOK providers", async () => {
  resetQuotaMemoryForTests();
  const cloud = createCloudBlobBackend();
  const app = bootEndgrooveApp({ cloud });

  // Exhaust 15 free scans on iOS
  const quotaResults = await app.evalInApp(`(async () => {
    const statuses = [];
    for (let i = 0; i < 16; i++) {
      const res = await fetch("/.netlify/functions/identify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "cover",
          imageBase64: "/9j/4AAQSkZJRg==", mimeType: "image/jpeg",
          ...getUserAiPayload()
        })
      });
      statuses.push(res.status);
    }
    return statuses;
  })()`);
  assert.equal(quotaResults.slice(0, 15).every(s => s === 200), true, `First 15 free scans must succeed (got: ${JSON.stringify(quotaResults)})`);
  assert.equal(quotaResults[15], 402, "16th free scan must return HTTP 402 quotaExceeded");

  // Plan Modal exposes all 4 providers (Gemini, OpenAI, Anthropic, Custom OpenAI-compatible)
  const modalHtml = app.evalInApp(`(() => {
    openPlanModal("quota");
    state.planByokProviderDraft = "custom";
    return renderPlanModalHtml();
  })()`);
  assert.ok(modalHtml.includes('value="gemini"'));
  assert.ok(modalHtml.includes('value="openai"'));
  assert.ok(modalHtml.includes('value="anthropic"'));
  assert.ok(modalHtml.includes('value="custom"'));
  assert.ok(modalHtml.includes("plan-byok-baseurl-input"), "Custom provider must expose Base URL field");
  assert.ok(modalHtml.includes("plan-byok-model-input"), "Plan Modal must expose optional Model field");

  // Saving an OpenAI BYOK key unlocks scan #17 immediately
  const byokStatus = await app.evalInApp(`(async () => {
    state.chatProvider = "openai";
    state.chatApiKey = "sk-cuj-test-key-12345";
    state.chatUseForLookup = true;
    const res = await fetch("/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "cover",
        imageBase64: "/9j/4AAQSkZJRg==", mimeType: "image/jpeg",
        ...getUserAiPayload()
      })
    });
    return res.status;
  })()`);
  assert.equal(byokStatus, 200, "BYOK key must unlock unlimited scans after free quota is exhausted");
});

// ============================================================================
// CUJ 3: Live Camera Deadwax / Barcode Lock & Immediate Clear on Motion
// ============================================================================
test("CUJ 3: Live viewfinder rejects flat/blank scenes, locks on real circular deadwax & vertical barcodes, and clears immediately on camera motion", () => {
  const app = bootEndgrooveApp();

  const results = app.evalInApp(`(() => {
    const W = 96, H = 96;
    const mkCtx = (fn) => {
      const data = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const v = Math.max(0, Math.min(255, Math.round(fn(x, y))));
          const idx = (y * W + x) * 4;
          data[idx] = v; data[idx + 1] = v; data[idx + 2] = v; data[idx + 3] = 255;
        }
      }
      return { getImageData: () => ({ data }) };
    };

    // 1. Blank wall -> must NOT lock
    liveQualityPrevGray = null;
    const flatCtx = mkCtx(() => 130);
    const flatRes = analyzeCanvasFrameQuality(flatCtx, W, H, "label");

    // 2. Round vinyl label + dark outer deadwax -> must lock
    liveQualityPrevGray = null;
    const deadwaxCtx = mkCtx((x, y) => {
      const r = Math.hypot(x - W / 2, y - H / 2);
      if (r < 4) return 20;
      if (r < 24) return 190 + ((x + y) % 2 === 0 ? 18 : -18);
      return 28;
    });
    analyzeCanvasFrameQuality(deadwaxCtx, W, H, "label");
    const labelRes = analyzeCanvasFrameQuality(deadwaxCtx, W, H, "label");

    // 3. Sudden camera movement -> must clear lock immediately
    const movedCtx = mkCtx((x, y) => (x < W / 2 ? 220 : 25));
    const movedRes = analyzeCanvasFrameQuality(movedCtx, W, H, "label", { prevGray: labelRes.gray });

    // 4. Vertical barcode stripes -> must lock in barcode mode
    liveQualityPrevGray = null;
    const barcodeCtx = mkCtx((x, y) => {
      if (y > 26 && y < 70 && x > 14 && x < 82) {
        return (Math.floor(x / 2) % 2 === 0) ? 20 : 235;
      }
      return 225;
    });
    analyzeCanvasFrameQuality(barcodeCtx, W, H, "barcode");
    const barcodeRes = analyzeCanvasFrameQuality(barcodeCtx, W, H, "barcode");

    return {
      flatReady: flatRes.locked,
      labelReady: labelRes.locked,
      movedReady: movedRes.locked,
      barcodeReady: barcodeRes.locked
    };
  })()`);

  assert.equal(results.flatReady, false, "Blank scene must never trigger Good to Snap");
  assert.equal(results.labelReady, true, "Real round deadwax label must lock");
  assert.equal(results.movedReady, false, "Camera movement must immediately clear Good to Snap");
  assert.equal(results.barcodeReady, true, "Real vertical barcode must lock");
});

// ============================================================================
// CUJ 4: TestFlight App Update & Second-Device Persistence (Zero Re-Login)
// ============================================================================
test("CUJ 4: User stays signed in with Discogs & preferences intact across TestFlight update (localStorage wiped) and second device sign-in", async () => {
  const cloud = createCloudBlobBackend();
  const iosKeychain = new Map();

  // Launch 1 (Device A, Build 57): Sign up, set preferences, connect Discogs, complete tour
  const deviceA1 = bootEndgrooveApp({ cloud, iosKeychain });
  await deviceA1.evalInApp(`(async () => {
    const res = await fetch("/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "signup", email: "collector-a@vinyl.test", password: "StrongPassword123!", nickname: "VinylA" })
    });
    const data = await res.json();
    applySignedInUser(data.user, data.token, { silent: true });
    state.themeMode = "night";
    state.language = "ru";
    state.streamingService = "tidal";
    await connectDiscogsToken("pat_persist_across_updates_999");
    closeGuidedTour(true);
    await syncUserPreferencesToCloud({ debounceMs: 0 });
  })()`);

  assert.ok(iosKeychain.has("endgroove_auth_session_v1"), "Auth session must be mirrored in iOS Keychain");
  assert.ok(iosKeychain.has("endgroove_discogs_creds_v1"), "Discogs creds must be mirrored in iOS Keychain");
  assert.ok(iosKeychain.has("endgroove_user_prefs_v1"), "Preferences must be mirrored in iOS Keychain");

  // Launch 2 (Device A, Build 58 TestFlight update): localStorage is completely wiped, iOS Keychain survives!
  const deviceA2 = bootEndgrooveApp({ cloud, iosKeychain, initialStorage: {} });
  // Allow async Keychain + cloud restoration promises to settle
  await new Promise(r => setTimeout(r, 30));

  const restored = deviceA2.evalInApp(`({
    signedIn: Boolean(state.authUser && state.authToken),
    handle: state.username,
    discogsUser: state.discogsUsername,
    discogsToken: state.discogsToken,
    theme: state.themeMode,
    lang: state.language,
    streaming: state.streamingService,
    tourOpen: state.showGuidedTour
  })`);

  assert.equal(restored.signedIn, true, "User must remain signed in after app update wipes localStorage");
  assert.equal(restored.handle, "vinyla");
  assert.equal(restored.discogsUser, "emil_vinyl", "Discogs username must persist across updates");
  assert.equal(restored.discogsToken, "pat_persist_across_updates_999", "Discogs token must persist across updates");
  assert.equal(restored.theme, "night");
  assert.equal(restored.lang, "ru");
  assert.equal(restored.streaming, "tidal");
  assert.equal(restored.tourOpen, false, "Guided Tour must NOT re-open after update for returning user");

  // Launch 3 (Device B — brand-new phone, empty localStorage AND empty Keychain): Sign in -> cloud restores everything
  const deviceB = bootEndgrooveApp({ cloud, iosKeychain: new Map(), initialStorage: {} });
  await deviceB.evalInApp(`(async () => {
    const res = await fetch("/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "login", email: "collector-a@vinyl.test", password: "StrongPassword123!" })
    });
    const data = await res.json();
    applySignedInUser(data.user, data.token, { silent: true });
    await restoreUserPreferencesFromCloud();
    await restoreAccountApiKeysFromCloud();
  })()`);
  const deviceBState = deviceB.evalInApp(`({
    theme: state.themeMode,
    lang: state.language,
    streaming: state.streamingService,
    discogsToken: state.discogsToken,
    tourOpen: state.showGuidedTour
  })`);
  assert.equal(deviceBState.theme, "night");
  assert.equal(deviceBState.lang, "ru");
  assert.equal(deviceBState.streaming, "tidal");
  assert.equal(deviceBState.discogsToken, "pat_persist_across_updates_999");
  assert.equal(deviceBState.tourOpen, false);
});

// ============================================================================
// CUJ 5: My Shelf, Discogs Import Gating, Crates, Ratings & Record Store Mode
// ============================================================================
test("CUJ 5: Discogs import buttons stay disabled until Discogs is connected; shelf crates, ratings, and Record Store Mode work end-to-end", async () => {
  const cloud = createCloudBlobBackend();
  const app = bootEndgrooveApp({ cloud });

  // Before Discogs is connected -> both Import buttons must be disabled
  const beforeHtml = app.evalInApp(`(() => {
    state.discogsToken = "";
    state.discogsOAuthToken = "";
    state.discogsOAuthSecret = "";
    state.discogsUsername = "";
    state.crateIds = [];
    return renderCrateView();
  })()`);
  assert.ok(beforeHtml.includes('id="empty-import-discogs-btn" disabled'));
  assert.ok(!beforeHtml.includes('id="shelf-sync-discogs-btn"'), "Permanent Sync Discogs button removed from Shelf header");

  // Connect Discogs -> both Import buttons become enabled
  await app.evalInApp(`connectDiscogsToken("pat_shelf_cuj_789")`);
  const afterHtml = app.evalInApp(`renderCrateView()`);
  assert.ok(afterHtml.includes('id="empty-import-discogs-btn"') && !afterHtml.includes('id="empty-import-discogs-btn" disabled'));
  assert.ok(afterHtml.includes('id="unified-list-toolbar"'), "Shelf renders unified list toolbar");

  // Load a classic test album onto shelf, create a crate, move it, rate it 5/5, and verify Record Store Mode Already Own It
  const shelfFlow = app.evalInApp(`(() => {
    openTourTestAlbum("kind-of-blue");
    if (!state.crateIds.includes("kind-of-blue")) state.crateIds.push("kind-of-blue");
    const crate = createUserCrate("Late Night Jazz");
    moveAlbumToCrate("kind-of-blue", crate.id);
    setAlbumRating("kind-of-blue", 5);
    state.recordStoreMode = true;
    state.selectedAlbumId = "kind-of-blue";
    const storyHtml = renderStoryView();
    return {
      onShelf: state.crateIds.includes("kind-of-blue"),
      crateAssigned: getAlbumCrateId("kind-of-blue") === crate.id,
      rating: state.albumRatings["kind-of-blue"],
      alreadyOwnBanner: storyHtml.includes("Already") || storyHtml.includes("Own")
    };
  })()`);

  assert.equal(shelfFlow.onShelf, true);
  assert.equal(shelfFlow.crateAssigned, true);
  assert.equal(shelfFlow.rating, 5);
  assert.equal(shelfFlow.alreadyOwnBanner, true);
});

// ============================================================================
// CUJ 6: Community Feed, Collectors Directory & Garbage Collector Hygiene
// ============================================================================
test("CUJ 6: Community displays real collectors & posts while blocking and pruning anonymous/garbage accounts", async () => {
  const cloud = createCloudBlobBackend();
  // Seed polluted blobs simulating legacy garbage collector entries
  const shelfStore = cloud.getStore(resolveBlobStoreName("endgroove-shelves", { reqUrl: "https://dev--endgroove.netlify.app/.netlify/functions/social" }));
  const feedStore = cloud.getStore(resolveBlobStoreName("endgroove-social-feed", { reqUrl: "https://dev--endgroove.netlify.app/.netlify/functions/social" }));
  await shelfStore.setJSON("_public_directory", {
    emilrasamat: { username: "emilrasamat", nickname: "Emil Rasamat", profilePublic: true, recordCount: 356, updatedAt: 500 },
    collector: { username: "collector", nickname: "collector", profilePublic: true, recordCount: 2, updatedAt: 600 },
    collector_a1b2: { username: "collector_a1b2", nickname: "Collector", profilePublic: true, recordCount: 1, updatedAt: 550 },
    testuser: { username: "testuser", nickname: "Test User", profilePublic: true, recordCount: 1, updatedAt: 540 }
  });
  await feedStore.setJSON("recent_posts", [
    { id: "p-real", username: "maximzalkind", nickname: "Maxim Zalkind", title: "Buckshot LeFonque", createdAt: 400 },
    { id: "p-garbage-1", username: "collector", nickname: "collector", title: "Abbey Road", createdAt: 300 },
    { id: "p-garbage-2", username: "guest", nickname: "guest", title: "Wish You Were Here", createdAt: 200 }
  ]);

  const app = bootEndgrooveApp({ cloud });
  const community = await app.evalInApp(`(async () => {
    const dirRes = await fetch("/.netlify/functions/social?action=directory");
    const dir = await dirRes.json();
    const feedRes = await fetch("/.netlify/functions/social?action=feed");
    const feed = await feedRes.json();
    // Attempt anonymous share -> must be rejected
    const badShare = await fetch("/.netlify/functions/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "share", username: "", album: { title: "Spam LP" } })
    });
    return {
      dirUsers: (dir.users || []).map(u => u.username),
      feedUsers: (feed.posts || []).map(p => p.username),
      badShareStatus: badShare.status
    };
  })()`);

  assert.deepEqual(community.dirUsers, ["emilrasamat"], "Directory must exclude and prune garbage collectors");
  assert.deepEqual(community.feedUsers, ["maximzalkind"], "Feed must exclude and prune anonymous 'collector' & 'guest' posts");
  assert.equal(community.badShareStatus, 400, "Anonymous community shares must be rejected");
});

// ============================================================================
// CUJ 7: Settings Basic vs Advanced Declutter & Easy Return to Interactive Guide
// ============================================================================
test("CUJ 7: Settings uses 5 underline tabs with Accounts active by default, Interactive Guide shortcut, and routes openAiKeySettings to Accounts", () => {
  const app = bootEndgrooveApp();

  const basicHtml = app.evalInApp(`(() => {
    state.settingsTab = "accounts";
    state.activeTab = "settings";
    return renderSettingsView();
  })()`);
  assert.ok(basicHtml.includes("settings-header-tour-btn"), "Settings must have Interactive Guide shortcut");
  assert.ok(!basicHtml.includes('id="settings-advanced-drawer"'), "Duplicate Advanced Settings drawer must be removed");
  assert.ok(basicHtml.includes('data-settings-tab="accounts"') && basicHtml.includes('data-settings-tab="appearance"') && basicHtml.includes('data-settings-tab="records"') && basicHtml.includes('data-settings-tab="defaults"') && basicHtml.includes('data-settings-tab="about"'), "Settings must render all 5 underline tabs");
  assert.ok(basicHtml.includes('data-settings-panel="accounts" class=""'), "Accounts panel must be visible by default");
  assert.ok(basicHtml.includes('data-settings-panel="appearance" class="hidden"'), "Inactive tabs must be hidden");

  const aiHtml = app.evalInApp(`(() => {
    state.settingsTab = "defaults";
    openAiKeySettings();
    return { tab: state.settingsTab, html: renderSettingsView() };
  })()`);
  assert.equal(aiHtml.tab, "accounts", "openAiKeySettings() must switch to Accounts tab");
  assert.ok(aiHtml.html.includes('id="settings-ai-chat-card"'), "Accounts tab must contain AI Accounts card");
});

// ============================================================================
// CUJ 8: Clicking Create Account / Sign In in Interactive Guide + Close Return + CI Build Hygiene
// ============================================================================
test("CUJ 8: Clicking Create Account / Sign In button in Interactive Guide opens Auth modal, closing returns to Guide, and guide notes settings can be changed later", () => {
  const app = bootEndgrooveApp();

  // Open Step 1 of Interactive Guide and render + bindEvents
  const step1Html = app.evalInApp(`(() => {
    openGuidedTour(1);
    return renderGuidedTourModalHtml();
  })()`);
  assert.ok(step1Html.includes('id="tour-create-account-btn"'));
  assert.ok(step1Html.includes("All settings can be reviewed and changed later in Settings."), "Guide must explain all settings can be reviewed and changed later");

  // Actually click the real #tour-create-account-btn listener registered by bindEvents()
  const afterClick = app.evalInApp(`(() => {
    document.getElementById("tour-create-account-btn").click();
    return {
      showAuthModal: state.showAuthModal,
      authPanelMode: state.authPanelMode,
      showGuidedTour: state.showGuidedTour,
      returnToTourStep: state.returnToTourStep
    };
  })()`);
  assert.equal(afterClick.showAuthModal, true, "Clicking Create Account / Sign In in guide must open Auth modal");
  assert.equal(afterClick.authPanelMode, "signup", "Auth modal must open in signup mode");
  assert.equal(afterClick.showGuidedTour, false, "Guide must temporarily hide while Auth modal is open");
  assert.equal(afterClick.returnToTourStep, 1, "Must remember Step 1 to return to");

  // Closing Auth modal without signing in must return the user right back to Guide Step 1
  const afterClose = app.evalInApp(`(() => {
    document.getElementById("close-auth-modal-btn").click();
    return {
      showAuthModal: state.showAuthModal,
      showGuidedTour: state.showGuidedTour,
      guidedTourStep: state.guidedTourStep,
      returnToTourStep: state.returnToTourStep
    };
  })()`);
  assert.equal(afterClose.showAuthModal, false);
  assert.equal(afterClose.showGuidedTour, true, "Closing Auth modal must return to Interactive Guide");
  assert.equal(afterClose.guidedTourStep, 1);
  assert.equal(afterClose.returnToTourStep, null);

  // Step 2: Verify Discogs Personal Access Token hint links to Discogs Developer Settings
  const step2Html = app.evalInApp(`(() => { openGuidedTour(2); return renderGuidedTourModalHtml(); })()`);
  assert.ok(step2Html.includes('id="tour-discogs-pat-hint"'), "Step 2 must render Discogs PAT hint");
  assert.ok(step2Html.includes("https://www.discogs.com/settings/developers"), "Step 2 hint must link to Discogs Developer Settings");

  // Step 4: Actually click #tour-test-haptic-btn and #tour-enable-location-btn and verify both fire native iOS bridge calls
  app.evalInApp(`(() => {
    openGuidedTour(4);
    document.getElementById("tour-test-haptic-btn").click();
    document.getElementById("tour-enable-location-btn").click();
  })()`);
  assert.ok(app.hapticsFired.length >= 1, "Clicking Test Haptic Pulse in guide must trigger native haptic bridge");
  assert.ok(app.locationRequests.length >= 1, "Clicking Enable Location in guide must call detectNearbyRecordStore() and request iOS location");

  // Verify Codemagic uses numeric App Apple ID (6851972877) and GHA workflow does not duplicate ios-v* tag uploads
  const cm = fs.readFileSync(path.join(ROOT, "codemagic.yaml"), "utf8");
  const gha = fs.readFileSync(path.join(ROOT, ".github/workflows/ios-testflight.yml"), "utf8");
  assert.ok(cm.includes('APP_STORE_APPLE_ID: "6851972877"') && cm.includes('get-latest-testflight-build-number "$APP_STORE_APPLE_ID"'));
  assert.ok(!/tags:\s*\n\s*-\s*"ios-v\*"/.test(gha), "GitHub Actions iOS workflow must not duplicate Codemagic ios-v* tag uploads");
});

// ============================================================================
// CUJ 9: Lookup Screen Compact Tip Button & Clean Flat Settings (No Rubrics)
// ============================================================================
test("CUJ 9: Lookup Tip button toggles tips panel with real clicks and Settings has no pseudo-rubrics", () => {
  const { evalInApp } = bootEndgrooveApp();

  evalInApp(`
    state.activeTab = "scan";
    state.scanMode = "sound";
    state.showLookupTips = false;
    render();
  `);
  const collapsedHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(collapsedHtml.includes('id="lookup-tips-btn"'), "Compact Tip button must render on Lookup screen");
  assert.ok(!collapsedHtml.includes('id="lookup-tips-panel"'), "Lookup tips panel must be hidden by default");

  // Click Tip button -> opens panel synced to current scanMode ("sound")
  evalInApp(`document.getElementById("lookup-tips-btn").click();`);
  assert.equal(evalInApp(`state.showLookupTips`), true, "Clicking Tip button must open Lookup tips panel");
  assert.equal(evalInApp(`state.settingsTipMode`), "sound", "Opening tips must default to active scan mode");
  const openHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(openHtml.includes('id="lookup-tips-panel"'), "Lookup tips panel must render after click");

  // Click Next Tip -> rotates tip text
  const beforeIdx = evalInApp(`state.lookupTipIndex`);
  evalInApp(`document.getElementById("lookup-tip-next-btn").click();`);
  const afterIdx = evalInApp(`state.lookupTipIndex`);
  assert.notEqual(afterIdx, beforeIdx, "Clicking Next tip must advance to the next tip");

  // Click Close button -> closes panel
  evalInApp(`document.getElementById("close-lookup-tips-btn").click();`);
  assert.equal(evalInApp(`state.showLookupTips`), false, "Clicking close button must close Lookup tips panel");
  const closedHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(!closedHtml.includes('id="lookup-tips-panel"'), "Lookup tips panel must disappear after closing");

  // Settings view: no pseudo-rubrics and no settings-tips-card
  evalInApp(`state.activeTab = "settings"; render();`);
  const settingsHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(!settingsHtml.includes('id="settings-tips-card"'), "Settings must not render Lookup Tips card");
  assert.ok(!/<h2[^>]*>(Accounts|App &amp; Support|About)<\/h2>/.test(settingsHtml), "Settings must not render decorative pseudo-rubric headings");
});

// ============================================================================
// CUJ 10: Caching, Zero-AI Shortcuts & Refresh Context (Force Cache Reload)
// ============================================================================
test("CUJ 10: Shared cache hits skip AI, forceRefresh reloads fresh, deterministic local shelf chat works with 0 AI, and Refresh Context UI is wired", async () => {
  const { readCacheEntry, writeCacheEntry, clearMemoryCache, hashCacheKey } = await import("../netlify/functions/lib/cache.mjs");
  const { handleChatRequest } = await import("../netlify/functions/chat.mjs");

  clearMemoryCache();
  const backing = createCloudBlobBackend();
  const store = backing.getStore("endgroove-cache");
  const key = `story:v1:en:${hashCacheKey("miles davis", "kind of blue")}`;

  // Miss -> Write -> Hit -> forceRefresh bypass
  assert.equal((await readCacheEntry(store, key, { useMemoryL1: false })).hit, false);
  await writeCacheEntry(store, key, { ok: true, album: { title: "Kind of Blue" } }, { ttlMs: 60_000, useMemoryL1: false });
  const hit = await readCacheEntry(store, key, { useMemoryL1: false });
  assert.equal(hit.hit, true);
  assert.equal(hit.value.album.title, "Kind of Blue");
  const bypassed = await readCacheEntry(store, key, { forceRefresh: true, useMemoryL1: false });
  assert.equal(bypassed.hit, false, "forceRefresh must bypass cache");

  // Chat server cache test (mock global fetch to count real AI invocations)
  const origFetch = globalThis.fetch;
  let aiCalls = 0;
  globalThis.fetch = async () => {
    aiCalls += 1;
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: `Fresh AI reply #${aiCalls}` }] } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const makeReq = (forceRefresh = false) => new Request("https://dev--endgroove.netlify.app/.netlify/functions/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "gemini",
        apiKey: "test-key",
        messages: [{ role: "user", text: "Best pressing of Miles Davis Kind of Blue?" }],
        forceRefresh
      })
    });
    const r1 = await (await handleChatRequest(makeReq(false), { cacheStore: store })).json();
    assert.equal(r1.ok, true);
    assert.equal(r1.cached, false);
    assert.equal(aiCalls, 1);

    const r2 = await (await handleChatRequest(makeReq(false), { cacheStore: store })).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.cached, true, "Second identical chat question must hit shared cache");
    assert.equal(aiCalls, 1, "Cached chat hit must make 0 additional AI calls");

    const r3 = await (await handleChatRequest(makeReq(true), { cacheStore: store })).json();
    assert.equal(r3.ok, true);
    assert.equal(r3.cached, false, "forceRefresh must bypass chat cache");
    assert.equal(aiCalls, 2, "forceRefresh must invoke AI fresh");
  } finally {
    globalThis.fetch = origFetch;
  }

  // Client-side: Deterministic local shelf chat (0 AI) + Refresh Context buttons
  const { evalInApp } = bootEndgrooveApp();
  const localChecks = evalInApp(`(() => {
    ALBUMS["test-kob"] = { id: "test-kob", artist: "Miles Davis", title: "Kind of Blue", year: "1959", genre: "Jazz", label: "Columbia", catalogNo: "CL 1355", discogsLowestPrice: "$45.00", tracks: [], story: ["Classic"], pressing: {} };
    state.crateIds = ["test-kob"];
    state.wantlistIds = [];
    const countAns = tryLocalShelfChatAnswer("How many records do I have on my shelf?");
    const ownAns = tryLocalShelfChatAnswer("Do I own Miles Davis?");
    const openEnded = tryLocalShelfChatAnswer("Recommend a moody 1970s Japanese jazz fusion LP");
    state.selectedAlbumId = "test-kob";
    state.activeTab = "story";
    render();
    const storyHtml = document.getElementById("app-viewport").innerHTML;
    state.activeTab = "settings";
    state.showAdvancedSettings = true;
    render();
    const settingsHtml = document.getElementById("app-viewport").innerHTML;
    return {
      countAns,
      ownAns,
      openEnded,
      hasRefreshContextBtn: storyHtml.includes('id="refresh-album-context-btn"'),
      hasSettingsClearCacheBtn: settingsHtml.includes('id="settings-clear-cache-btn"')
    };
  })()`);
  assert.ok(localChecks.countAns && localChecks.countAns.includes("1 record"), "Local shelf chat must answer collection count with 0 AI");
  assert.ok(localChecks.ownAns && localChecks.ownAns.includes("Miles Davis - Kind of Blue"), "Local shelf chat must answer ownership queries with 0 AI");
  assert.equal(localChecks.openEnded, null, "Open-ended discovery questions must still go to AI");
  assert.equal(localChecks.hasRefreshContextBtn, true, "Record View must render Refresh Context button");
  assert.equal(localChecks.hasSettingsClearCacheBtn, true, "Advanced Settings must render Clear Local Cache button");
});

// ============================================================================
// CUJ 11: Recently Viewed Record History & Configurable Depth (Default 1 week / 100)
// ============================================================================
test("CUJ 11: Opening records logs Recent History, prunes by configurable days/count (default 7d / 100), and renders Recent tab + Settings controls", async () => {
  const { evalInApp } = bootEndgrooveApp();

  const res = evalInApp(`(() => {
    state.recentHistory = [];
    const defaultDays = state.historyRetentionDays;
    const defaultMax = state.historyMaxCount;

    ALBUMS["rec-1"] = { id: "rec-1", artist: "Bill Evans", title: "Sunday at the Village Vanguard", year: "1961", label: "Riverside", catalogNo: "RLP 376", tracks: [], story: [], pressing: {} };
    ALBUMS["rec-2"] = { id: "rec-2", artist: "John Coltrane", title: "A Love Supreme", year: "1965", label: "Impulse!", catalogNo: "A-77", tracks: [], story: [], pressing: {} };

    openAlbumStory("rec-1");
    openAlbumStory("rec-2");

    // Inject an expired 10-day-old item and verify default 7-day pruning removes it
    const tenDaysAgo = Date.now() - 10 * 24 * 60 * 60 * 1000;
    state.recentHistory.push({ id: "rec-old", artist: "Old Artist", title: "Expired Record", viewedAt: tenDaysAgo });
    saveRecentHistory();
    const afterPruneIds = state.recentHistory.map(x => x.id);

    // Check Recent tab in Collection
    state.activeTab = "crate";
    state.shelfSection = "recent";
    render();
    const recentHtml = document.getElementById("app-viewport").innerHTML;

    // Update depth via Settings config helper and verify preference persistence
    setHistoryDepthConfig({ retentionDays: 30, maxCount: 50 });
    const prefs = collectUserPreferences();

    state.activeTab = "settings";
    render();
    const settingsHtml = document.getElementById("app-viewport").innerHTML;

    return {
      defaultDays,
      defaultMax,
      afterPruneIds,
      hasRecentPanel: recentHtml.includes('id="recent-history-panel"'),
      showsColtrane: recentHtml.includes("A Love Supreme"),
      showsBillEvans: recentHtml.includes("Sunday at the Village Vanguard"),
      prefsDays: prefs.historyRetentionDays,
      prefsMax: prefs.historyMaxCount,
      hasHistorySettingsCard: settingsHtml.includes('id="settings-history-card"')
    };
  })()`);

  assert.equal(res.defaultDays, 7, "Default history retention must be 7 days (1 week)");
  assert.equal(res.defaultMax, 100, "Default history max count must be 100 records");
  assert.deepEqual(Array.from(res.afterPruneIds), ["rec-2", "rec-1"], "Most recent record must appear first and 10-day-old entry must be pruned under 1-week default");
  assert.equal(res.hasRecentPanel, true, "Recent tab in Collection must render recent history panel");
  assert.equal(res.showsColtrane, true);
  assert.equal(res.showsBillEvans, true);
  assert.equal(res.prefsDays, 30, "Updated retention days must serialize in user preferences");
  assert.equal(res.prefsMax, 50, "Updated max count must serialize in user preferences");
  assert.equal(res.hasHistorySettingsCard, true, "Settings must render Recent Record History depth controls");
  await new Promise(r => setTimeout(r, 30));
});

test("CUJ 12: Popup toast messages wrap cleanly inside viewport, sit above modals, and scale display duration", () => {
  const toastMatch = INDEX_HTML.match(/<div id="toast"[^>]*>/);
  assert.ok(toastMatch, "#toast element should exist");
  const tag = toastMatch[0];
  assert.ok(!tag.includes("whitespace-nowrap"), "#toast must not use whitespace-nowrap");
  assert.ok(tag.includes("whitespace-normal") && tag.includes("break-words"), "#toast should wrap long text");
  assert.ok(tag.includes("max-w-[calc(100vw-2rem)]"), "#toast should stay within mobile viewport margins");
  assert.ok(tag.includes("z-[100]"), "#toast should layer above z-50 modals");
  assert.ok(INDEX_HTML.includes("Math.min(6000, Math.max(2400"), "showToast should extend reading duration for longer messages");
  assert.ok(INDEX_HTML.includes("function renderStreamingServiceIcon"), "Streaming service icon helper should exist");
  assert.ok(INDEX_HTML.includes("renderStreamingServiceIcon(sc.id"), "Choose Your Streaming Service buttons should render icons next to service names");
  assert.ok(!INDEX_HTML.includes("Google Gemini (Free or Paid)"), "Gemini label should omit (Free or Paid)");
  assert.ok(INDEX_HTML.includes("function requestLocationPermissionOnly()"), "Enable Location button should request permission without immediate store lookup");
});

test("CUJ 13: Community feed tracks unread count badge, supports Mark Read / Mark All Read, and locks native page zoom outside sleeve lightbox", () => {
  const { evalInApp } = bootEndgrooveApp();
  evalInApp(`
    state.username = "emil";
    state.following = ["alice", "bob"];
    state.activeTab = "social";
    state.socialSection = "feed";
    state.readFeedIds = [];
    state.feedClearedAt = 0;
    state.sharedFeed = [
      { id: "p1", username: "alice", nickname: "Alice", albumId: "kind-of-blue", type: "spin", title: "Blue Train", artist: "John Coltrane", createdAt: Date.now() - 1000 },
      { id: "p2", username: "bob", nickname: "Bob", albumId: "kind-of-blue", type: "share", title: "Kind of Blue", artist: "Miles Davis", createdAt: Date.now() - 2000 },
      { id: "p3", username: "emil", nickname: "Emil", albumId: "kind-of-blue", type: "spin", title: "Own Post", artist: "Self", createdAt: Date.now() - 3000 }
    ];
    render();
  `);
  assert.equal(evalInApp(`getUnreadFeedCount()`), 2, "Should count only unread posts from other collectors");
  assert.equal(evalInApp(`document.getElementById("social-unread-badge").textContent`), "2");
  assert.ok(evalInApp(`document.getElementById("app-viewport").innerHTML`).includes("Mark All Read (2)"));

  evalInApp(`markFeedPostRead("p1", true);`);
  assert.equal(evalInApp(`getUnreadFeedCount()`), 1);
  assert.equal(evalInApp(`document.getElementById("social-unread-badge").textContent`), "1");

  evalInApp(`markAllFeedPostsRead();`);
  assert.equal(evalInApp(`getUnreadFeedCount()`), 0);
  assert.ok(!evalInApp(`document.getElementById("app-viewport").innerHTML`).includes("social-mark-all-read-btn"));

  assert.ok(INDEX_HTML.includes("user-scalable=no"), "Viewport meta should lock webpage zoom");
  const wvSwift = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(wvSwift.includes("func viewForZooming(in scrollView: UIScrollView)"), "WKWebView should lock native page zoom via UIScrollViewDelegate");
  assert.ok(wvSwift.includes("bouncesZoom = false"), "WKWebView should disable zoom bounce");
});

test("CUJ 14: Pressing hallmarks deduplicate, Historic Value curve avoids >9.0 clustering, and Visual Surface Check renders & saves play grade", async () => {
  const { calibrateDiscogsRatingTo10, formatDiscogsIdentifiers, handleIdentifyRequest } = await import("../netlify/functions/identify.mjs");
  const deduped = formatDiscogsIdentifiers([
    { type: "Barcode", value: "075992728317" },
    { type: "Barcode", value: "075992728317" },
    { type: "Barcode", description: "Text", value: "075992728317" },
    { type: "Barcode", description: "Scanned", value: "075992728317" }
  ]);
  assert.equal(deduped.length, 3, "Should dedupe identical type:value while preserving distinct descriptions");
  assert.ok(deduped.some(s => s.includes("(Text)")));
  assert.ok(deduped.some(s => s.includes("(Scanned)")));

  const s44 = calibrateDiscogsRatingTo10(4.4);
  const s46 = calibrateDiscogsRatingTo10(4.6);
  const s49 = calibrateDiscogsRatingTo10(4.9);
  assert.ok(s44 >= 7.2 && s44 <= 7.8, `Expected 4.4/5 to calibrate ~7.5, got ${s44}`);
  assert.ok(s46 < 8.5, `Expected 4.6/5 to stay below 8.5, got ${s46}`);
  assert.ok(s49 >= 9.0, `Expected 4.9/5 to reach >=9.0, got ${s49}`);

  const { evalInApp } = bootEndgrooveApp();
  const pressingHtml = evalInApp(`
    ALBUMS["test-kob"] = normalizeAlbum({
      id: "test-kob", title: "Kind of Blue", artist: "Miles Davis", year: "1959",
      label: "Columbia", catalogNo: "CL 1355",
      pressing: { hallmarks: ["Columbia 6-Eye", "Columbia 6-Eye", "DG Side A"] }
    });
    state.activeTab = "story";
    state.selectedAlbumId = "test-kob";
    state.activeAlbumId = "test-kob";
    state.storySection = "pressing";
    render();
    document.getElementById("app-viewport").innerHTML;
  `);
  const sixEyeCount = (pressingHtml.match(/Columbia 6-Eye/g) || []).length;
  assert.equal(sixEyeCount, 1, "Pressing hallmarks UI must deduplicate identical lines");
  const copyHtml = evalInApp(`
    state.storySection = "copy";
    render();
    document.getElementById("app-viewport").innerHTML;
  `);
  assert.ok(copyHtml.includes('id="vinyl-surface-grader-card"'), "This Copy tab should render Visual Surface Check card");
  assert.ok(copyHtml.includes('id="surface-play-grade-select"'), "This Copy tab should render manual play-grade selector");

  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = "test-gem-key";
  globalThis.fetch = async (url) => {
    if (String(url).includes("generativelanguage.googleapis.com")) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          visualGrade: "VG+",
          confidence: "medium",
          summary: "Light paper scuffs under angled light, strong gloss.",
          findings: ["Minor sleeve hairline on outer band", "Clean center label"],
          playGradeNote: "Visual pre-grade only — play-grade to verify noise floor."
        }) }] } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return prevFetch(url);
  };
  try {
    const req = new Request("https://dev--endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "gradeVinyl", imageBase64: "QUJD".repeat(120), mimeType: "image/jpeg" })
    });
    const res = await handleIdentifyRequest(req, { quotaStore: new Map() });
    const json = await res.json();
    assert.equal(res.status, 200);
    assert.equal(json.ok, true);
    assert.equal(json.grade.visualGrade, "VG+");
    assert.equal(json.grade.confidence, "medium");
    assert.equal(json.grade.findings.length, 2);
  } finally {
    process.env.GEMINI_API_KEY = prevKey;
    globalThis.fetch = prevFetch;
  }
});
