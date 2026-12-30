import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { TEST_ALBUMS_SCRIPT } from "./fixtures/test-albums.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const MANIFEST_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

/**
 * Boot Endgroove's inline client script inside an isolated VM with a strict
 * mock fetch firewall — ZERO real network calls or Discogs writes can occur.
 */
function createClientHarness({ htmlSource = INDEX_HTML, fetchHandler, protocol = "https:", hostname = "endgroove.netlify.app", search = "", hash = "", initialStorage = null, seedTestFixtures = false } = {}) {
  const m = htmlSource.match(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, "index.html must contain the main inline script block");

  const storage = new Map();
  if (initialStorage && typeof initialStorage === "object") {
    for (const [k, v] of Object.entries(initialStorage)) storage.set(k, String(v));
  }
  const noop = () => {};
  const elements = new Map();

  function getMockEl(id = "") {
    if (id && elements.has(id)) return elements.get(id);
    const el = {
      id,
      innerHTML: "",
      textContent: "",
      style: {},
      dataset: {},
      scrollTop: 0,
      classList: { add: noop, remove: noop, toggle: noop },
      addEventListener: noop,
      querySelectorAll: () => [],
      setAttribute: noop,
      focus: noop,
      click: noop,
      scrollIntoView: noop,
      setSelectionRange: noop
    };
    if (id) elements.set(id, el);
    return el;
  }

  const recordedRequests = [];
  const safeFetch = async (url, options = {}) => {
    const method = (options.method || "GET").toUpperCase();
    const urlStr = String(url);
    recordedRequests.push({ url: urlStr, method, body: options.body || null });

    // Hard firewall: NEVER allow real outbound writes or live network requests
    if (urlStr.startsWith("https://api.discogs.com") && method !== "GET") {
      throw new Error(`FIREWALL BLOCKED live Discogs write: ${method} ${urlStr}`);
    }

    if (fetchHandler) {
      return fetchHandler(urlStr, options);
    }
    return { ok: false, status: 404, json: async () => ({ error: "Unmocked endpoint" }) };
  };

  const ctx = {
    console,
    setTimeout: () => 0,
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
    encodeURIComponent,
    decodeURIComponent,
    TextEncoder,
    TextDecoder,
    btoa: (s) => Buffer.from(s, "latin1").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("latin1"),
    fetch: safeFetch,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    navigator: { language: "en-US", languages: ["en-US", "ru-RU"] },
    lucide: { createIcons: noop },
    window: {
      location: { protocol, hostname, origin: `${protocol}//${hostname}`, pathname: "/", search, hash },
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
  ctx.window.document = ctx.document;
  vm.createContext(ctx);
  const scriptToRun = seedTestFixtures
    ? m[1].replace(
        "const ALBUM_TRANSLATIONS = {};",
        "const ALBUM_TRANSLATIONS = {};\n" + TEST_ALBUMS_SCRIPT + `
      function addSampleClassicsToCrate(ids) {
        const validIds = (ids || []).filter(id => Boolean(ALBUMS[id]));
        let added = 0;
        validIds.forEach(id => {
          if (!state.crateIds.includes(id)) { state.crateIds.push(id); added += 1; }
        });
        persistCrate();
        render();
        return added;
      }
    `
      )
    : m[1];
  vm.runInContext(scriptToRun, ctx);

  return {
    ctx,
    evalInApp: (code) => vm.runInContext(code, ctx),
    recordedRequests,
    storage,
    elements
  };
}

// ============================================================================
// 1. Clean Default Experience (No Classics Pre-Loaded) + Settings 10-LP Picker
// ============================================================================
test("Default startup has empty crate, no preloaded classic on Scan, and clean Story empty state", () => {
  const { evalInApp } = createClientHarness();

  assert.equal(evalInApp(`state.crateIds.length`), 0, "Crate must start empty by default");
  assert.equal(evalInApp(`state.selectedAlbumId`), null, "No classic album should be preloaded on startup");

  const scanHtml = evalInApp(`renderScanView()`);
  assert.ok(scanHtml.includes('id="cover-vf-guide"'), "Scan viewfinder should show Cover Art LP sleeve guide");
  assert.ok(scanHtml.includes("Tap viewfinder to start camera"), "Idle viewfinder should show tap-to-start hint");
  assert.equal(evalInApp(`I18N.en.tabScan`), "Lookup", "Main Scan tab must be renamed to Lookup");
  assert.ok(scanHtml.includes('id="vf-scan-submodes"'), "Cover Art, Label & Deadwax, and Barcode must live inside viewfinder");
  assert.ok(!scanHtml.includes('id="shutter-btn"'), "Camera shutter button must be removed");
  assert.ok(!scanHtml.includes('alt="Endgroove scanner ready"'), "Viewfinder must not display the generic Endgroove app icon");
  assert.ok(!scanHtml.includes("Test with a Classic LP"), "Default Scan view must not show bottom demo LP strip");
  assert.ok(!scanHtml.includes("Kind of Blue"), "Default Scan view must not preload Kind of Blue");

  const crateHtml = evalInApp(`renderCrateView()`);
  assert.ok(!crateHtml.includes("load-demo-shelf-btn"), "Crate must not expose old Load 3 Demo LPs button");
  assert.ok(!crateHtml.includes("empty-open-samples-btn"), "Empty crate must not show Sample Classic LPs button");
  assert.ok(!scanHtml.includes("scan-open-samples-btn"), "Scan view must not show Sample Classics shortcut");
  assert.ok(!scanHtml.includes("scan-open-crate-btn"), "Scan view must not show My Shelf quick-action button");
  assert.ok(!scanHtml.includes("toggle-live-camera-btn"), "Scan view must not render duplicate Live button next to shutter");
  assert.ok(!scanHtml.includes("start-live-camera-btn"), "Scan view must not render yellow Start Live Viewfinder button");

  // Opening an album from My Shelf must NOT populate the Scan viewfinder or Identified card
  evalInApp(`ALBUMS["shelf-only-lp"] = { id: "shelf-only-lp", title: "Shelf Only LP", artist: "Test Artist", year: "1970", cover: "https://example.com/cover.jpg" }; state.selectedAlbumId = "shelf-only-lp"; state.lastIdentifiedAlbumId = null; state.customPhotoUrl = null;`);
  const scanAfterShelf = evalInApp(`renderScanView()`);
  assert.ok(!scanAfterShelf.includes('id="scan-photo-preview-img"'), "Scan viewfinder must stay empty when an album is only selected from Shelf");
  assert.ok(!scanAfterShelf.includes('id="identified-album-card"'), "Identified card must stay empty when an album is only selected from Shelf");
  assert.ok(!scanAfterShelf.includes("Shelf Only LP"), "Scan view must not display shelf-selected album details");


  // Entering Scan via openFreshScanTab() always yields a fresh Cover Art scan view
  evalInApp(`
    state.scanMode = "barcode";
    state.customPhotoUrl = "data:image/jpeg;base64,abc";
    state.customPhotoBase64 = "abc";
    state.lastIdentifiedAlbumId = "shelf-only-lp";
    state.scanError = { title: "Err", message: "Bad scan" };
    state.cameraError = "Cam error";
    state.barcodeQuery = "012345678901";
    state.manualLookupQuery = "Miles Davis";
    state.activeTab = "crate";
    openFreshScanTab();
  `);
  assert.equal(evalInApp(`state.activeTab`), "scan");
  assert.equal(evalInApp(`state.scanMode`), "cover");
  assert.equal(evalInApp(`state.customPhotoUrl`), null);
  assert.equal(evalInApp(`state.lastIdentifiedAlbumId`), null);
  assert.equal(evalInApp(`state.scanError`), null);
  assert.equal(evalInApp(`state.cameraError`), "");
  assert.equal(evalInApp(`state.barcodeQuery`), "");
  assert.equal(evalInApp(`state.manualLookupQuery`), "");
  evalInApp(`state.selectedAlbumId = null; delete ALBUMS["shelf-only-lp"];`);

  const storyHtml = evalInApp(`renderStoryView()`);
  assert.ok(storyHtml.includes("No record selected yet"), "Story tab should render a clean empty state when nothing is selected");
  assert.ok(!storyHtml.includes(">undefined<"), "Empty Story state must not leak undefined");
});

test("Production app ships with zero test collectors, zero seeded feed posts, and zero test albums", () => {
  const { evalInApp } = createClientHarness();

  assert.equal(evalInApp(`Object.keys(ALBUMS).length`), 0, "ALBUMS must start with zero hardcoded test albums");
  assert.equal(evalInApp(`ALBUM_ORDER.length`), 0, "ALBUM_ORDER must be empty in production");
  assert.equal(evalInApp(`CLASSIC_ALBUM_IDS.length`), 0, "CLASSIC_ALBUM_IDS must be empty in production");
  assert.equal(evalInApp(`COMMUNITY_COLLECTORS.length`), 0, "COMMUNITY_COLLECTORS must contain zero test collectors");
  assert.equal(evalInApp(`getAllSocialPosts().length`), 0, "Social feed must contain zero seeded test posts");
  assert.equal(evalInApp(`getSocialDirectoryUsers().length`), 0, "Collector directory must contain zero test collectors");

  const settingsHtml = evalInApp(`renderSettingsView()`);
  assert.ok(!settingsHtml.includes("settings-sample-classics"), "Settings must not render Sample Classic LPs section");

  const storyHtml = evalInApp(`renderStoryView()`);
  assert.ok(!storyHtml.includes("story-empty-samples"), "Record empty state must not render Sample Classics button");

  const socialFeedHtml = evalInApp(`state.socialSection = "feed"; renderSocialView();`);
  assert.ok(socialFeedHtml.includes("No feed activity yet"), "Empty Network feed must show clean empty state");
  assert.ok(!socialFeedHtml.includes("social-share-composer"), "Network tab must not include Share an Album composer");
  assert.ok(!socialFeedHtml.includes("bluenote_maya"), "Social feed must not show test collector bluenote_maya");
  assert.ok(!socialFeedHtml.includes("crate_digger_leo"), "Social feed must not show test collector crate_digger_leo");

  const socialPeopleHtml = evalInApp(`state.socialSection = "people"; renderSocialView();`);
  assert.ok(socialPeopleHtml.includes("No matching public collectors"), "Empty collector directory must show clean empty state");
  assert.ok(!socialPeopleHtml.includes("tokyo_wax_kenji"), "Collector directory must not show test collector tokyo_wax_kenji");
});

// ============================================================================
// 2. First Page Commit SHA-1 Display & Build-Time Stamper Verification
// ============================================================================
test("Settings -> About displays build commit SHA-1 (removed from Scan page) and stamp-build-sha.mjs stamps Netlify COMMIT_REF accurately", async () => {
  const { evalInApp } = createClientHarness();
  const initialSha = evalInApp(`BUILD_COMMIT_SHA`);
  assert.match(initialSha, /^[0-9a-f]{40}$/, "BUILD_COMMIT_SHA must be a valid 40-character hex SHA-1");

  const scanHtml = evalInApp(`renderScanView()`);
  assert.ok(!scanHtml.includes('id="build-commit-sha"'), "Scan page must stay clean without #build-commit-sha");

  const settingsHtml = evalInApp(`renderSettingsView()`);
  assert.ok(settingsHtml.includes('id="settings-about-section"'), "Settings must contain an About section");
  assert.ok(settingsHtml.includes('id="build-commit-sha"'), "Settings -> About must contain #build-commit-sha element");
  assert.ok(settingsHtml.includes(initialSha), "Settings -> About must display the stamped commit SHA-1");

  // Test stamp-build-sha.mjs against a temporary copy of index.html using a mocked COMMIT_REF
  const { stampBuildSha } = await import(path.join(ROOT, "scripts/stamp-build-sha.mjs"));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "endgroove-sha-"));
  const tmpHtml = path.join(tmpDir, "index.html");
  fs.copyFileSync(path.join(ROOT, "index.html"), tmpHtml);

  const origCommitRef = process.env.COMMIT_REF;
  const mockSha = "a1b2c3d4e5f6789012345678901234567890abcd";
  process.env.COMMIT_REF = mockSha;
  try {
    const res = stampBuildSha(tmpHtml);
    assert.equal(res.sha, mockSha);
    assert.equal(res.source, "netlify");

    const stampedHtml = fs.readFileSync(tmpHtml, "utf8");
    const { evalInApp: evalStamped } = createClientHarness({ htmlSource: stampedHtml });
    assert.equal(evalStamped(`BUILD_COMMIT_SHA`), mockSha);
    assert.ok(evalStamped(`renderSettingsView()`).includes(mockSha), "Stamped COMMIT_REF SHA-1 must appear in Settings -> About");
  } finally {
    if (origCommitRef === undefined) delete process.env.COMMIT_REF;
    else process.env.COMMIT_REF = origCommitRef;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. Crate -> Click Imported Discogs Album -> Story Tab & Async Hydration
// ============================================================================
test("Crate click on Discogs-imported record opens Story tab cleanly across all 4 sections and loads full story", async () => {
  const { evalInApp, recordedRequests } = createClientHarness({
    fetchHandler: async (url, options) => {
      const body = options.body ? JSON.parse(options.body) : {};
      if (url === "/.netlify/functions/discogs" && body.action === "import") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pagination: { pages: 1, items: 1 },
            releases: [
              {
                id: 1187429,
                instance_id: 987654,
                basic_information: {
                  id: 1187429,
                  master_id: 21520,
                  title: "In Rainbows",
                  year: 2007,
                  artists: [{ name: "Radiohead" }],
                  labels: [{ name: "XL Recordings", catno: "XLLP 324" }],
                  genres: ["Electronic", "Rock"],
                  styles: ["Alternative Rock"],
                  formats: [{ name: "Vinyl", descriptions: ["LP", "Album"] }],
                  cover_image: "https://example.invalid/in-rainbows.jpg"
                }
              }
            ]
          })
        };
      }
      if (url === "/.netlify/functions/discogs" && body.action === "release") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            release: {
              tracks: [
                { side: "A1", title: "15 Step", length: "3:57" },
                { side: "A2", title: "Bodysnatchers", length: "4:02" }
              ],
              personnel: [
                { name: "Nigel Godrich", role: "Producer", note: "Produced & mixed" }
              ],
              country: "UK",
              released: "Dec 2007",
              notes: "Mastered by Bob Ludwig at Gateway Mastering.",
              identifiers: ["Matrix / Runout (Side A): XLLP 324 A-1"],
              lowestPrice: "$28.00",
              numForSale: 42,
              communityRating: 4.72
            }
          })
        };
      }
      if (url === "/.netlify/functions/identify" && body.action === "story") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            album: {
              tagline: "Self-released pay-what-you-want landmark cut warm and dynamic on vinyl.",
              story: [
                "Radiohead recorded In Rainbows with Nigel Godrich across Tottenham House and Hospital Studios.",
                "Its surprise digital release reshaped the music industry before the acclaimed vinyl edition arrived."
              ],
              sessionFacts: [
                { label: "Recorded", value: "2005–2007" },
                { label: "Producer", value: "Nigel Godrich" }
              ],
              historicalImportance: "Pioneered direct-to-fan digital distribution alongside a flagship physical box set.",
              titleOrigin: "Named after the album's vivid emotional palette and recurring motif in Reckoner.",
              genreInfluence: "Bridged art-rock orchestration with warm analog drum machines.",
              recordingNotes: "Mixed to analog tape with rich midrange dynamics.",
              bestPressings: [{ name: "2007 2×12\" 45 RPM Discbox", note: "Reference audiophile cut." }],
              ratings: {
                historic: { score: 9.6, note: "21st-century milestone." },
                audiophile: { score: 9.2, note: "Clean, wide dynamics on the 45 RPM pressing." }
              },
              similarAlbums: [{ artist: "Thom Yorke", title: "The Eraser", year: "2006", reason: "Shared rhythmic DNA." }]
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ results: [] }) };
    }
  });

  await evalInApp(`importDiscogsCollection("vinyl_collector")`);
  const crateIds = evalInApp(`state.crateIds`);
  assert.ok(crateIds.includes("discogs-1187429"), "Imported album must be added to My Crate");

  const crateHtml = evalInApp(`renderCrateView()`);
  assert.ok(crateHtml.includes('data-open-crate-album="discogs-1187429"'), "Crate row must carry data-open-crate-album");
  assert.ok(crateHtml.includes("In Rainbows"), "Crate row must render album title");

  evalInApp(`openAlbumStory("discogs-1187429")`);
  assert.equal(evalInApp(`state.activeTab`), "story", "Clicking crate album must switch activeTab to 'story'");
  assert.equal(evalInApp(`state.selectedAlbumId`), "discogs-1187429", "Clicking crate album must select that album");

  await new Promise((r) => setTimeout(r, 25));

  for (const sec of ["story", "personnel", "tracks", "pressing", "discogs"]) {
    const html = evalInApp(`state.storySection = "${sec}"; renderStoryView();`);
    assert.ok(html.includes("In Rainbows"), `Section '${sec}' must render album title`);
    assert.ok(!html.includes(">undefined<"), `Section '${sec}' must not leak 'undefined'`);
    assert.ok(!html.includes(">NaN<"), `Section '${sec}' must not leak 'NaN'`);
  }

  const tracksHtml = evalInApp(`state.storySection = "tracks"; renderStoryView();`);
  assert.ok(tracksHtml.includes("15 Step"), "Hydrated Discogs tracklist must appear in Tracks tab");
  const storyHtml = evalInApp(`state.storySection = "story"; renderStoryView();`);
  assert.ok(storyHtml.includes("Tottenham House"), "Hydrated AI liner story must appear in Story tab");

  const pressHtml = evalInApp(`state.storySection = "pressing"; renderStoryView();`);
  assert.ok(pressHtml.includes("9.6"), "Hydrated numeric rating score must render cleanly");
  assert.ok(pressHtml.includes("XLLP 324 A-1"), "Hydrated matrix/runout identifier must render cleanly");

  const discogsWrites = recordedRequests.filter(
    (r) => r.url.includes("api.discogs.com") && r.method !== "GET"
  );
  assert.equal(discogsWrites.length, 0, "Test must NEVER write to real Discogs");
});

// ============================================================================
// 4. Multilingual Story & UI Translation Across All 10 Curated Classics & 8 Languages
// ============================================================================
test("All 10 curated classic albums render across all 4 Story tabs and all 8 bundled languages without errors", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  const langs = ["en", "ru", "es", "fr", "de", "it", "pt", "ja"];
  const albumIds = evalInApp(`ALBUM_ORDER`);
  assert.equal(albumIds.length, 10, "ALBUM_ORDER must include all 10 curated classics");

  const enStory = evalInApp(`state.language = "en"; state.selectedAlbumId = "kind-of-blue"; state.storySection = "story"; renderStoryView();`);
  const ruStory = evalInApp(`state.language = "ru"; state.selectedAlbumId = "kind-of-blue"; state.storySection = "story"; renderStoryView();`);
  assert.notEqual(enStory, ruStory, "Switching language from EN to RU must immediately change produced album story text");
  assert.ok(ruStory.includes("Модальный джаз"), "Russian translation must apply to album metadata/prose");

  for (const lang of langs) {
    for (const albumId of albumIds) {
      for (const sec of ["story", "personnel", "pressing", "discogs"]) {
        const out = evalInApp(`
          state.language = "${lang}";
          state.selectedAlbumId = "${albumId}";
          state.storySection = "${sec}";
          renderStoryView();
        `);
        assert.ok(out.length > 200, `Empty render for ${albumId} / ${lang} / ${sec}`);
        assert.ok(!out.includes(">undefined<"), `Leaked undefined for ${albumId} / ${lang} / ${sec}`);
      }
    }
  }
});

// ============================================================================
// 5. Discogs Add / Remove Contract (Mocked — Zero Live Writes)
// ============================================================================
test("Single Discogs Collection sync sends exact proxy payloads without touching live Discogs", async () => {
  const proxyCalls = [];
  const { evalInApp } = createClientHarness({ seedTestFixtures: true, 
    fetchHandler: async (url, options) => {
      if (url === "/.netlify/functions/discogs") {
        const body = JSON.parse(options.body);
        proxyCalls.push(body);
        if (body.action === "add") {
          return { ok: true, status: 200, json: async () => ({ ok: true, instanceId: "inst-777" }) };
        }
        if (body.action === "remove") {
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  evalInApp(`
    state.discogsOAuthToken = "mock-oauth-tok";
    state.discogsOAuthSecret = "mock-oauth-sec";
    state.discogsUsername = "test_spinner";
  `);

  await evalInApp(`toggleDiscogsCollection("kind-of-blue")`);
  assert.equal(proxyCalls.length, 1);
  assert.equal(proxyCalls[0].action, "add");
  assert.equal(proxyCalls[0].releaseId, "2252871");
  assert.equal(proxyCalls[0].folderId, 1);
  assert.equal(proxyCalls[0].oauthToken, "mock-oauth-tok");
  assert.ok(evalInApp(`state.discogsCollectionIds.includes("kind-of-blue")`));
  assert.equal(evalInApp(`state.discogsInstanceMap["kind-of-blue"]`), "inst-777");

  await evalInApp(`toggleDiscogsCollection("kind-of-blue")`);
  assert.equal(proxyCalls.length, 2);
  assert.equal(proxyCalls[1].action, "remove");
  assert.equal(proxyCalls[1].instanceId, "inst-777");
  assert.ok(!evalInApp(`state.discogsCollectionIds.includes("kind-of-blue")`));
});

// ============================================================================
// 6. Netlify Functions Integration Tests (Strict Outbound Fetch Firewall)
// ============================================================================
test("Netlify function discogs.mjs constructs exact read/write/release Discogs API calls (mocked fetch)", async () => {
  const { default: discogsHandler } = await import(path.join(ROOT, "netlify/functions/discogs.mjs"));
  const origFetch = globalThis.fetch;
  const intercepted = [];

  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    intercepted.push({ url: urlStr, method: (init.method || "GET").toUpperCase(), headers: init.headers || {} });
    if (urlStr === "https://api.discogs.com/users/lena/collection/releases/2252871" && (init.method || "GET") === "GET") {
      return new Response(JSON.stringify({ releases: [] }), { status: 200 });
    }
    if (urlStr.includes("/collection/folders/1/releases/2252871") && init.method === "POST") {
      return new Response(JSON.stringify({ instance_id: 55501, resource_url: "https://api.discogs.com/mock" }), { status: 201 });
    }
    if (urlStr.includes("/releases/2252871")) {
      return new Response(JSON.stringify({
        tracklist: [{ position: "A1", title: "So What", duration: "9:22" }],
        extraartists: [{ name: "Bill Evans (2)", role: "Piano" }],
        country: "US",
        year: 1959,
        identifiers: [{ type: "Matrix / Runout", value: "XLP-47324-1A" }],
        lowest_price: 39.0,
        num_for_sale: 12,
        community: { rating: { average: 4.8 } }
      }), { status: 200 });
    }
    throw new Error(`Unexpected outbound fetch in test: ${urlStr}`);
  };

  try {
    const addReq = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add", token: "fake-pat", username: "lena", releaseId: "2252871", folderId: 1 })
    });
    const addRes = await discogsHandler(addReq);
    assert.equal(addRes.status, 200);
    const addJson = await addRes.json();
    assert.equal(addJson.ok, true);
    assert.equal(addJson.alreadyInCollection, false);
    assert.equal(addJson.instanceId, 55501);
    assert.equal(intercepted[0].method, "GET");
    assert.equal(intercepted[0].url, "https://api.discogs.com/users/lena/collection/releases/2252871");
    assert.equal(intercepted[1].method, "POST");
    assert.equal(intercepted[1].url, "https://api.discogs.com/users/lena/collection/folders/1/releases/2252871");
    assert.equal(intercepted[1].headers["Authorization"], "Discogs token=fake-pat");
    assert.ok(intercepted[1].headers["User-Agent"].startsWith("EndgrooveApp/"));

    const relReq = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release", releaseId: "2252871" })
    });
    const relRes = await discogsHandler(relReq);
    const relJson = await relRes.json();
    assert.equal(relJson.ok, true);
    assert.equal(relJson.release.tracks[0].title, "So What");
    assert.equal(relJson.release.personnel[0].name, "Bill Evans");
    assert.equal(relJson.release.country, "US");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Netlify function identify.mjs story mode returns normalized schema safe for Story view", async () => {
  const { default: identifyHandler } = await import(path.join(ROOT, "netlify/functions/identify.mjs"));
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "mock-gemini-key";

  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes("generativelanguage.googleapis.com")) {
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                artist: "Portishead",
                title: "Dummy",
                year: "1994",
                label: "Go! Beat",
                catalogNo: "828 522-1",
                genre: "Trip Hop",
                tagline: "Bristol noir sculpted from vinyl crackle and torch vocals.",
                story: ["Recorded in Bristol by Geoff Barrow, Beth Gibbons, and Adrian Utley."],
                sessionFacts: [{ label: "Studio", value: "State of Art, Bristol" }],
                historicalImportance: "Defined trip-hop and won the 1995 Mercury Prize.",
                titleOrigin: "Named after the surrealist mannequin imagery.",
                genreInfluence: "Shaped 90s downtempo and cinematic pop.",
                recordingNotes: "Samples were pressed to acetate and re-sampled for authentic vinyl grit.",
                personnel: [{ name: "Beth Gibbons", role: "Vocals", note: "Lead vocals" }],
                tracks: [{ side: "A1", title: "Mysterons", length: "5:02" }],
                bestPressings: [{ name: "1994 UK Original 828 522-1", note: "Warm analog punch." }],
                ratings: {
                  historic: { score: 9.5, note: "Genre-defining debut." },
                  audiophile: { score: 8.9, note: "Rich low end on UK first press." }
                },
                pressing: {
                  editionName: "1994 UK Original LP",
                  runoutSample: "828 522-1 A-1",
                  plants: "Go! Beat UK",
                  country: "UK",
                  hallmarks: ["Matte sleeve", "Printed inner sleeve"],
                  marketRange: "$45–$120",
                  versionsCount: "180+ versions"
                },
                similarAlbums: [{ artist: "Massive Attack", title: "Blue Lines", year: "1991", reason: "Fellow Bristol pioneer." }]
              })
            }]
          }
        }]
      }), { status: 200 });
    }
    if (urlStr.includes("itunes.apple.com")) {
      return new Response(JSON.stringify({
        results: [{ collectionId: 1440839882, artistId: 866756, collectionViewUrl: "https://music.apple.com/us/album/dummy/1440839882", artistViewUrl: "https://music.apple.com/us/artist/portishead/866756" }]
      }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "story", artist: "Portishead", title: "Dummy", year: "1994", releaseId: "999111", language: "en" })
    });
    const res = await identifyHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.album.story), "album.story must be an array");
    assert.ok(Array.isArray(data.album.pressing.hallmarks), "album.pressing.hallmarks must be an array");
    assert.equal(typeof data.album.ratings.historic.score, "number", "historic rating score must be numeric");
    assert.equal(typeof data.album.ratings.audiophile.score, "number", "audiophile rating score must be numeric");
    assert.ok(data.album.appleMusic.albumUrl.includes("music.apple.com/us/album/"));
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  }
});

// ============================================================================
// 7. Day Theme CSS Coverage, Apple Music Universal Links & Brand Hygiene
// ============================================================================
test("Day theme covers all translucent zinc backgrounds and language buttons with cool-neutral palette", () => {
  const styleMatch = INDEX_HTML.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, "index.html must contain <style> block");
  const css = styleMatch[1];

  const bodyOnly = INDEX_HTML.slice(INDEX_HTML.indexOf("</style>"));
  const usedDarkBg = new Set(bodyOnly.match(/bg-zinc-(?:900|950)(?:\/\d+)?/g) || []);
  for (const cls of usedDarkBg) {
    const escaped = cls.replace("/", "\\/");
    assert.ok(
      css.includes(`body.theme-day .${escaped}`),
      `Missing Day theme override for '${cls}' (causes grey/dark buttons in Day mode)`
    );
  }
  assert.ok(css.includes("body.theme-day .lang-pick-btn"), "Language buttons must have explicit Day theme styling");
  assert.ok(css.includes("body.theme-day .sample-classic-toggle-btn"), "Sample classic toggle rows must have Day theme styling");
  assert.ok(css.includes("#f4f6f9"), "Day theme must use crisp cool-neutral daylight background");
  assert.ok(!css.includes("#f7f5f0"), "Old warm-cream Day background must be removed");
});

test("Apple Music links avoid broken iOS /us/search fallback for all 10 curated classic albums", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  const ids = evalInApp(`CLASSIC_ALBUM_IDS`);
  assert.equal(ids.length, 10);
  for (const id of ids) {
    const albUrl = evalInApp(`streamingAlbumUrl(ALBUMS["${id}"])`);
    const artUrl = evalInApp(`streamingArtistUrl(ALBUMS["${id}"])`);
    const trkUrl = evalInApp(`streamingTrackUrl(ALBUMS["${id}"], ALBUMS["${id}"].tracks[0].title)`);
    const relId = evalInApp(`ALBUMS["${id}"].discogs.releaseId`);
    assert.ok(albUrl.includes("music.apple.com/us/album/"), `${id} album URL must be direct`);
    assert.ok(artUrl.includes("music.apple.com/us/artist/"), `${id} artist URL must be direct`);
    assert.ok(!trkUrl.includes("/us/search?term="), `${id} track fallback must not drop iOS users to Apple Music Home`);
    assert.match(String(relId), /^\d+$/, `${id} must have a numeric Discogs releaseId`);
  }
});

test("Brand hygiene: Endgroove everywhere across HTML, manifest, package.json, build scripts, and Netlify functions", () => {
  assert.equal(MANIFEST_JSON.name, "Endgroove");
  assert.equal(MANIFEST_JSON.short_name, "Endgroove");
  assert.equal(PACKAGE_JSON.name, "endgroove");
  assert.ok(PACKAGE_JSON.scripts && PACKAGE_JSON.scripts.build, "package.json must define build script for commit SHA-1 stamping");
  assert.ok(INDEX_HTML.includes("<title>Endgroove"));

  const filesToCheck = [
    "index.html",
    "manifest.json",
    "package.json",
    "README.md",
    "netlify.toml",
    "scripts/stamp-build-sha.mjs",
    "netlify/functions/shelf.mjs",
    "netlify/functions/discogs.mjs",
    "netlify/functions/discogs-oauth.mjs",
    "netlify/functions/identify.mjs"
  ];
  const staleTokens = ["why kneel", "why_kneel", "why-kneel", "grooveliner", "RunoutApp", "runout.netlify"];
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8").toLowerCase();
    for (const tok of staleTokens) {
      assert.ok(!content.includes(tok.toLowerCase()), `Stale brand token '${tok}' found in ${rel}`);
    }
  }
});

// ============================================================================
// 8. Round Camera Shutter (No Yellow Photo Button) & Track Autoplay Deep Links
// ============================================================================
test("Scan tab removes yellow Photo button and wires round camera shutter directly to capture=environment input", () => {
  const { evalInApp } = createClientHarness();
  const scanHtml = evalInApp(`renderScanView()`);
  assert.ok(!scanHtml.includes("Take LP Photo"), "Redundant yellow Take LP Photo button must be removed");
  assert.ok(!scanHtml.includes('<span>Photo</span>'), "Yellow top-right Photo button must be removed");
  assert.ok(!scanHtml.includes('id="shutter-btn"'), 'Camera shutter button must be removed in favor of tapping the viewfinder');
  assert.ok(
    scanHtml.includes('<button type="button" id="photo-library-btn" data-scan-mode="upload"') && scanHtml.includes('<span>Upload</span>') && !scanHtml.includes('<span>Library</span>'),
    'Upload button must sit in the top Lookup bar next to Scan'
  );
  assert.ok(
    scanHtml.includes('id="photo-library-input" type="file" accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.gif,.mp3,.m4a,.wav,.ogg,.flac,.aac,.webm"') && !scanHtml.match(/id="photo-library-input"[^>]*capture=/),
    'Upload file input must accept explicit image and audio MIME types without capture'
  );
  assert.ok(
    scanHtml.includes('<input id="photo-upload-input" type="file" accept="image/*" capture="environment"'),
    'Camera file input must use capture="environment"'
  );
});

test("Track Play links include Apple Music autoplay=true and resolve Spotify direct ?go=1 autoplay via stream-resolve.mjs", async () => {
  // 1. Verify Apple Music track hydration appends autoplay=true onto ?i=<songId>
  const { evalInApp } = createClientHarness({ seedTestFixtures: true, 
    fetchHandler: async (url, options) => {
      if (url.startsWith("https://itunes.apple.com/lookup?id=268443092")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              { wrapperType: "collection", collectionId: 268443092 },
              {
                wrapperType: "track",
                trackName: "So What",
                trackViewUrl: "https://music.apple.com/us/album/so-what/268443092?i=268443097"
              }
            ]
          })
        };
      }
      if (url === "/.netlify/functions/stream-resolve") {
        const body = JSON.parse(options.body);
        if (body.service === "spotify") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              service: "spotify",
              configured: true,
              albumUrl: "https://open.spotify.com/album/1weenld61qoidwYuZ1GESA",
              tracks: { "so what": "https://open.spotify.com/track/4vLYewWIvqHfKtJDk8c8tq?go=1" }
            })
          };
        }
      }
      return { ok: true, status: 200, json: async () => ({ results: [] }) };
    }
  });

  await evalInApp(`hydrateAppleMusicLinks(ALBUMS["kind-of-blue"])`);
  const appleTrackUrl = evalInApp(`state.streamingService = "apple"; streamingTrackUrl(ALBUMS["kind-of-blue"], "So What")`);
  assert.equal(
    appleTrackUrl,
    "https://music.apple.com/us/album/so-what/268443092?i=268443097&autoplay=true",
    "Apple Music track play URL must target exact ?i=<songId> with &autoplay=true"
  );

  // 2. Switch to Spotify and verify direct track autoplay URL (?go=1)
  await evalInApp(`hydrateCrossPlatformTrackLinks(ALBUMS["kind-of-blue"], "spotify")`);
  const spotifyTrackUrl = evalInApp(`state.streamingService = "spotify"; streamingTrackUrl(ALBUMS["kind-of-blue"], "So What")`);
  assert.equal(
    spotifyTrackUrl,
    "https://open.spotify.com/track/4vLYewWIvqHfKtJDk8c8tq?go=1",
    "Spotify track play URL must use direct track link with ?go=1 for iOS autoplay"
  );

  // 3. Test Netlify function stream-resolve.mjs directly with mocked Spotify API
  const { default: resolveHandler } = await import(path.join(ROOT, "netlify/functions/stream-resolve.mjs"));
  const origFetch = globalThis.fetch;
  const origId = process.env.SPOTIFY_CLIENT_ID;
  const origSecret = process.env.SPOTIFY_CLIENT_SECRET;
  process.env.SPOTIFY_CLIENT_ID = "mock-sp-id";
  process.env.SPOTIFY_CLIENT_SECRET = "mock-sp-secret";

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("accounts.spotify.com/api/token")) {
      return new Response(JSON.stringify({ access_token: "sp-tok", expires_in: 3600 }), { status: 200 });
    }
    if (u.includes("api.spotify.com/v1/search")) {
      return new Response(JSON.stringify({
        albums: { items: [{ id: "1weenld61qoidwYuZ1GESA", artists: [{ id: "0kbYTNQb4Pb1rPbbaF0pT4" }] }] }
      }), { status: 200 });
    }
    if (u.includes("api.spotify.com/v1/albums/1weenld61qoidwYuZ1GESA/tracks")) {
      return new Response(JSON.stringify({
        items: [{ id: "4vLYewWIvqHfKtJDk8c8tq", name: "So What" }]
      }), { status: 200 });
    }
    throw new Error(`Unexpected outbound URL: ${u}`);
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/stream-resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "spotify", artist: "Miles Davis", title: "Kind of Blue", tracks: ["So What"] })
    });
    const res = await resolveHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.tracks["so what"], "https://open.spotify.com/track/4vLYewWIvqHfKtJDk8c8tq?go=1");
  } finally {
    globalThis.fetch = origFetch;
    if (origId === undefined) delete process.env.SPOTIFY_CLIENT_ID;
    else process.env.SPOTIFY_CLIENT_ID = origId;
    if (origSecret === undefined) delete process.env.SPOTIFY_CLIENT_SECRET;
    else process.env.SPOTIFY_CLIENT_SECRET = origSecret;
  }
});

// ============================================================================
// 9. My Shelf Rename & Genre Crates (Create, Move, Bulk Move, Filter, Delete)
// ============================================================================
test("Tab and views use My Shelf; users can create/delete crates and move albums between crates", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });

  // Verify renamed to My Shelf
  assert.equal(evalInApp(`I18N.en.tabCrate`), "Records");
  assert.equal(evalInApp(`I18N.en.myCrate`), "Records");
  assert.ok(INDEX_HTML.includes('>Shelf</span>'), "Bottom tab bar displays Shelf (Phase 2 3-surface nav)");

  // Starter genre crates exist (Bebop, Funk Jazz, Ska, etc.)
  const starterNames = Array.from(evalInApp(`state.crates.map(c => c.name)`));
  assert.ok(starterNames.includes("Bebop"), "Starter crates must include Bebop");
  assert.ok(starterNames.includes("Funk Jazz"), "Starter crates must include Funk Jazz");
  assert.ok(starterNames.includes("Ska"), "Starter crates must include Ska");

  // Add 2 classic albums to My Shelf
  evalInApp(`addSampleClassicsToCrate(["kind-of-blue", "a-love-supreme"])`);
  assert.equal(evalInApp(`state.crateIds.length`), 2);

  // Create a custom crate
  const created = evalInApp(`createUserCrate("Dub Reggae")`);
  assert.equal(created.name, "Dub Reggae");
  assert.ok(Array.from(evalInApp(`state.crates.map(c => c.name)`)).includes("Dub Reggae"));

  // Move Kind of Blue into Bebop, then move it to Funk Jazz
  evalInApp(`moveAlbumToCrate("kind-of-blue", "bebop")`);
  assert.equal(evalInApp(`getAlbumCrateId("kind-of-blue")`), "bebop");

  evalInApp(`moveAlbumToCrate("kind-of-blue", "funkjazz")`);
  assert.equal(evalInApp(`getAlbumCrateId("kind-of-blue")`), "funkjazz");

  // Filter My Shelf by Funk Jazz -> shows only Kind of Blue
  const funkHtml = evalInApp(`state.activeCrateFilter = "funkjazz"; renderCrateView();`);
  assert.ok(funkHtml.includes("Kind of Blue"), "Funk Jazz crate filter must include Kind of Blue");
  assert.ok(!funkHtml.includes("A Love Supreme"), "Funk Jazz crate filter must exclude uncrated A Love Supreme");

  // Bulk move both albums into the newly created Dub Reggae crate
  const movedCount = evalInApp(`bulkMoveAlbumsToCrate(["kind-of-blue", "a-love-supreme"], "${created.id}")`);
  assert.equal(movedCount, 2);
  assert.equal(evalInApp(`getAlbumCrateId("kind-of-blue")`), created.id);
  assert.equal(evalInApp(`getAlbumCrateId("a-love-supreme")`), created.id);

  // Select and delete the Dub Reggae crate -> albums stay safely on My Shelf as Uncrated
  evalInApp(`state.activeCrateFilter = "${created.id}"`);
  const deleted = evalInApp(`deleteUserCrate("${created.id}")`);
  assert.equal(deleted, true);
  assert.equal(evalInApp(`state.crateIds.length`), 2, "Deleting a crate must keep records on My Shelf");
  assert.equal(evalInApp(`getAlbumCrateId("kind-of-blue")`), "", "Deleted crate records become uncrated");
  assert.equal(evalInApp(`state.activeCrateFilter`), "all", "Deleting active crate resets filter to All");
});

// ============================================================================
// 10. Internal 1–5 Black Vinyl Record Ratings (Local + User Persistence, Zero Discogs Writes)
// ============================================================================
test("Albums support private 1-5 black vinyl record ratings persisted per user without writing to Discogs", () => {
  const { evalInApp, recordedRequests } = createClientHarness({ seedTestFixtures: true });

  evalInApp(`addSampleClassicsToCrate(["kind-of-blue", "a-love-supreme"])`);
  assert.equal(evalInApp(`getAlbumRating("kind-of-blue")`), 0, "Unrated album starts at 0");

  // Rate Kind of Blue 4/5 black vinyl points
  const rated = evalInApp(`setAlbumRating("kind-of-blue", 4)`);
  assert.equal(rated, 4);
  assert.equal(evalInApp(`getAlbumRating("kind-of-blue")`), 4);

  // Story view keeps #story-user-rating clean (Share/Transfer only; interactive rating moved to Share modal)
  const storyHtml = evalInApp(`state.selectedAlbumId = "kind-of-blue"; renderStoryView();`);
  assert.ok(storyHtml.includes('id="story-action-pills"'), "Story view must render #story-action-pills block");
  assert.equal((storyHtml.match(/vinyl-point-filled/g) || []).length, 0, "Story view must not render inline interactive vinyl rating icons");

  // Share Album modal renders interactive 4 filled / 1 empty black vinyl SVGs
  const shareHtml = evalInApp(`state.shareModal = { albumId: "kind-of-blue", url: "https://example.com/share", note: "" }; renderShareAlbumModalHtml();`);
  assert.ok(shareHtml.includes('id="share-modal-rating"'), "Share modal must render #share-modal-rating block");
  assert.ok(shareHtml.includes("4/5"), "Share modal must display 4/5 rating");
  assert.equal((shareHtml.match(/vinyl-point-filled/g) || []).length, 4, "Share modal must render 4 filled black vinyl icons");
  assert.equal((shareHtml.match(/vinyl-point-empty/g) || []).length, 1, "Share modal must render 1 unfilled black vinyl icon");
  assert.ok(shareHtml.includes('data-rate-album="kind-of-blue"'), "Share modal must include interactive vinyl rating buttons");
  assert.ok(shareHtml.includes('data-rate-value="5"'), "Share modal must offer 1-5 vinyl points");

  // My Shelf displays quiet rating label without inline interactive rating buttons
  const shelfHtml = evalInApp(`state.activeCrateFilter = "all"; renderCrateView();`);
  assert.ok(!shelfHtml.includes('data-rate-album="kind-of-blue"'), "My Shelf cards must not clutter cards with interactive rating buttons");
  assert.ok(shelfHtml.includes("4/5"), "My Shelf card must display quiet 4/5 score when rated");

  // Persists across local shelf save/reload for the current user
  evalInApp(`saveLocalShelfFor("local"); state.albumRatings = {}; loadLocalShelfFor("local");`);
  assert.equal(evalInApp(`getAlbumRating("kind-of-blue")`), 4, "Rating must survive local shelf reload");

  // Clicking the same rating again clears it to 0
  const cleared = evalInApp(`setAlbumRating("kind-of-blue", 4)`);
  assert.equal(cleared, 0);
  assert.equal(evalInApp(`getAlbumRating("kind-of-blue")`), 0);

  // Zero Discogs API writes occurred
  assert.equal(
    recordedRequests.filter(r => String(r.url).includes("discogs")).length,
    0,
    "Personal vinyl ratings must stay internal and never write to Discogs"
  );
});

// ============================================================================
// 11. Clickable Commit SHA-1 Link & Clean Scan Header (No "Point at a Vinyl")
// ============================================================================
test("Scan header omits Point at a Vinyl caption and SHA-1 renders as a clickable GitHub commit link when repo URL is present", async () => {
  const { evalInApp } = createClientHarness();
  const initialScanHtml = evalInApp(`renderScanView()`);
  assert.ok(!initialScanHtml.includes("Point at a Vinyl"), "Scan header must not render Point at a Vinyl caption");
  assert.ok(initialScanHtml.includes(">Lookup</h1>"), "Scan header must render clean Lookup heading");
  assert.ok(!initialScanHtml.includes('id="copy-build-sha-btn"'), "SHA-1 copy button must be moved out of Scan view into Settings -> About");
  const initialSettingsHtml = evalInApp(`renderSettingsView()`);
  assert.ok(initialSettingsHtml.includes('id="copy-build-sha-btn"'), "Settings -> About must include clickable Copy SHA-1 button");

  const { stampBuildSha } = await import(path.join(ROOT, "scripts/stamp-build-sha.mjs"));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "endgroove-sha-link-"));
  const tmpHtml = path.join(tmpDir, "index.html");
  fs.copyFileSync(path.join(ROOT, "index.html"), tmpHtml);

  const origCommitRef = process.env.COMMIT_REF;
  const origRepoUrl = process.env.REPOSITORY_URL;
  const mockSha = "1234567890abcdef1234567890abcdef12345678";
  process.env.COMMIT_REF = mockSha;
  process.env.REPOSITORY_URL = "git@github.com:octocat/endgroove.git";
  try {
    const res = stampBuildSha(tmpHtml);
    assert.equal(res.sha, mockSha);
    assert.equal(res.commitUrl, `https://github.com/octocat/endgroove/commit/${mockSha}`);

    const stampedHtml = fs.readFileSync(tmpHtml, "utf8");
    const { evalInApp: evalStamped } = createClientHarness({ htmlSource: stampedHtml });
    const linkedSettingsHtml = evalStamped(`renderSettingsView()`);
    assert.ok(
      linkedSettingsHtml.includes(`id="build-commit-link" href="https://github.com/octocat/endgroove/commit/${mockSha}"`),
      "Stamped SHA-1 in Settings -> About must render as a clickable anchor to the GitHub commit"
    );
    assert.ok(
      linkedSettingsHtml.includes('target="_blank"'),
      "Clickable SHA-1 commit link must open in a new tab"
    );
  } finally {
    if (origCommitRef === undefined) delete process.env.COMMIT_REF;
    else process.env.COMMIT_REF = origCommitRef;
    if (origRepoUrl === undefined) delete process.env.REPOSITORY_URL;
    else process.env.REPOSITORY_URL = origRepoUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 12. 4-Option Scan Mode Bar (Cover Art | Label & Deadwax | Barcode | Search) & Barcode Lookup
// ============================================================================
test("Scan tab has 4 modes (Cover Art, Label & Deadwax, Barcode, Search) with working Discogs barcode lookup", async () => {
  const { evalInApp } = createClientHarness();
  const coverHtml = evalInApp(`state.scanMode = "cover"; renderScanView();`);

  // Standalone top-right Search button removed
  assert.ok(!coverHtml.includes('id="toggle-manual-lookup-btn"'), "Standalone header Search button must be removed");

  // Compact utility bar (Search, Upload, Tips) + thumb-level primary Camera | Listen toggle
  const iTopSearch = coverHtml.indexOf('data-scan-mode="search"');
  const iTopLib = coverHtml.indexOf('id="photo-library-btn"');
  const iThumbCam = coverHtml.indexOf('data-thumb-scan-mode="cover"');
  const iThumbListen = coverHtml.indexOf('data-thumb-scan-mode="sound"');
  assert.ok(coverHtml.includes('id="scan-utility-bar"') && iTopSearch > 0 && iTopLib > iTopSearch &&
    coverHtml.includes('id="scan-thumb-mode-toggle"') && iThumbCam > 0 && iThumbListen > iThumbCam,
    "Scan view must render compact utility bar (Search, Upload) and thumb-level Camera | Listen toggle");

  // Viewfinder sub-modes: Cover Art, Label & Deadwax, Barcode in exact order
  const subStart = coverHtml.indexOf('id="vf-scan-submodes"');
  const subHtml = coverHtml.slice(subStart);
  const iCover = subHtml.indexOf('data-scan-mode="cover"');
  const iPressing = subHtml.indexOf('data-scan-mode="pressing"');
  const iBarcode = subHtml.indexOf('data-scan-mode="barcode"');
  assert.ok(subStart > 0 && iCover > 0 && iPressing > iCover && iBarcode > iPressing,
    "Viewfinder sub-modes must render Cover Art, Label & Deadwax, Barcode in exact order");

  // Barcode mode renders barcode reticle, UPC/EAN input, and camera shutter
  const barcodeHtml = evalInApp(`state.scanMode = "barcode"; renderScanView();`);
  assert.ok(barcodeHtml.includes('id="barcode-reticle"'), "Barcode mode must render barcode reticle");
  assert.ok(!barcodeHtml.includes('id="barcode-lookup-form"'), "UPC/EAN lookup form moved from Barcode camera mode to Search tab");
  assert.ok(!barcodeHtml.includes('id="shutter-btn"'), "Barcode mode must not render removed shutter button");

  // Search mode renders rich multi-field search dialog with ZERO camera controls
  const searchHtml = evalInApp(`state.scanMode = "search"; renderScanView();`);
  assert.ok(searchHtml.includes('id="scan-search-panel"'), "Search mode must render rich search dialog");
  assert.ok(searchHtml.includes('id="manual-lookup-form"'), "Search mode must include search form");
  assert.ok(searchHtml.includes('id="barcode-lookup-form"'), "Search mode must include UPC/EAN barcode lookup form");
  assert.ok(searchHtml.includes('id="search-artist-input"'), "Search dialog must include Artist field");
  assert.ok(searchHtml.includes('id="search-genre-input"'), "Search dialog must include Genre/Style field");
  assert.ok(searchHtml.includes('id="search-year-input"'), "Search dialog must include Year field");
  assert.ok(searchHtml.includes('id="search-label-input"'), "Search dialog must include Label field");
  assert.ok(searchHtml.includes('id="search-country-input"'), "Search dialog must include Country field");
  assert.ok(searchHtml.includes('data-quick-genre="Jazz"'), "Search dialog must include quick genre chips");
  assert.ok(!searchHtml.includes('id="shutter-btn"'), "Search mode must hide camera shutter");
  assert.ok(!searchHtml.includes('id="vf-scan-submodes"'), "Search mode must hide viewfinder submodes");
  assert.ok(!searchHtml.includes('scan-empty-vf'), "Search mode must hide camera viewfinder");

  // Verify Netlify discogs.mjs handles barcode search via ?barcode= parameter (mocked fetch, zero real calls)
  const { default: discogsHandler } = await import(path.join(ROOT, "netlify/functions/discogs.mjs"));
  const origFetch = globalThis.fetch;
  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    fetchedUrls.push(String(url));
    return new Response(JSON.stringify({
      results: [{
        id: 5551234,
        master_id: 5460,
        title: "Miles Davis - Kind Of Blue",
        year: 2010,
        label: ["Columbia"],
        catno: "88697680571",
        format: ["Vinyl", "LP", "Reissue"],
        genre: ["Jazz"],
        cover_image: "https://example.com/kob.jpg"
      }]
    }), { status: 200 });
  };
  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "search", query: "886976805715", barcode: "886976805715" })
    });
    const res = await discogsHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.results.length, 1);
    assert.equal(data.results[0].releaseId, "5551234");
    assert.ok(
      fetchedUrls.some(u => u.includes("api.discogs.com/database/search") && u.includes("barcode=886976805715")),
      "discogs.mjs must query Discogs database/search with barcode= parameter"
    );

    // Also verify structured rich search (artist + genre + year + label + country without main query)
    const richReq = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "search", artist: "Miles Davis", genre: "Jazz", year: "1959", label: "Columbia", country: "US" })
    });
    const richRes = await discogsHandler(richReq);
    assert.equal(richRes.status, 200);
    const richUrl = fetchedUrls[fetchedUrls.length - 1];
    assert.ok(richUrl.includes("artist=Miles+Davis") || richUrl.includes("artist=Miles%20Davis"), "Rich search must pass artist param");
    assert.ok(richUrl.includes("genre=Jazz"), "Rich search must pass genre param");
    assert.ok(richUrl.includes("year=1959"), "Rich search must pass year param");
    assert.ok(richUrl.includes("label=Columbia"), "Rich search must pass label param");
    assert.ok(richUrl.includes("country=US"), "Rich search must pass country param");
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// 13. Identified Album Card at Bottom of First Screen (Name, ID, Cover Art -> Story Tab)
// ============================================================================
test("Identified album renders clickable cover art, name, and ID at bottom of Scan screen and opens Story tab", () => {
  const { evalInApp } = createClientHarness();

  const emptyScan = evalInApp(`renderScanView()`);
  assert.ok(!emptyScan.includes('id="identified-album-card"'), "Identified card must stay hidden before an album is identified");

  evalInApp(`
    ALBUMS["discogs-998877"] = {
      id: "discogs-998877",
      discogsReleaseId: "998877",
      title: "Moanin'",
      artist: "Art Blakey & The Jazz Messengers",
      year: "1958",
      cover: "https://example.com/moanin.jpg",
      label: "Blue Note",
      catalogNo: "BLP 4003",
      genre: "Hard Bop",
      story: ["Recorded October 30, 1958 at Van Gelder Studio."],
      tracks: [{ side: "A1", title: "Moanin'", length: "9:35" }],
      personnel: [],
      sessionFacts: [],
      bestPressings: [],
      similarAlbums: [],
      ratings: { historic: { score: 9.7, note: "Landmark" }, audiophile: { score: 9.4, note: "RVG mono" } },
      pressing: { editionName: "Original", runoutSample: "BN-LP-4003-A", hallmarks: ["Deep groove"] }
    };
    state.lastIdentifiedAlbumId = "discogs-998877";
    state.selectedAlbumId = "discogs-998877";
    state.activeTab = "scan";
  `);

  const scanHtml = evalInApp(`renderScanView()`);
  assert.ok(scanHtml.includes('id="identified-album-card"'), "Bottom of first screen must render #identified-album-card");
  assert.ok(scanHtml.includes('data-open-identified-story="discogs-998877"'), "Entire card must be clickable with album ID");
  assert.ok(scanHtml.includes("Moanin'"), "Identified card must display album title");
  assert.ok(scanHtml.includes("#998877 · discogs-998877"), "Identified card must display album ID");
  assert.ok(scanHtml.includes("https://example.com/moanin.jpg"), "Identified card must display album cover art");

  evalInApp(`openAlbumStory("discogs-998877")`);
  assert.equal(evalInApp(`state.activeTab`), "story");
  assert.equal(evalInApp(`state.selectedAlbumId`), "discogs-998877");
});

// ============================================================================
// 14. Settings Public Profile Toggle, Shareable Link & Persistence
// ============================================================================
test("Settings allows users to toggle Public Profile on/off, persists state, and exposes shareable profile URL", () => {
  const { evalInApp } = createClientHarness();

  // Default is private
  assert.equal(evalInApp(`state.profilePublic`), false, "Profiles must default to private");
  const privateSettings = evalInApp(`renderSettingsView()`);
  assert.ok(privateSettings.includes('id="toggle-profile-public-btn"'), "Settings must render Public Profile switch");
  assert.ok(privateSettings.includes('aria-checked="false"'), "Public Profile switch starts off");
  assert.ok(!privateSettings.includes('id="copy-public-profile-btn"'), "Shareable URL stays hidden while private");

  // Sign in with a username and make profile public
  evalInApp(`state.username = "vinyl_fan"; setProfilePublic(true);`);
  assert.equal(evalInApp(`state.profilePublic`), true);
  const publicSettings = evalInApp(`renderSettingsView()`);
  assert.ok(publicSettings.includes('aria-checked="true"'), "Public Profile switch reflects public state");
  assert.ok(publicSettings.includes("?profile=vinyl_fan"), "Public settings must show shareable ?profile= URL");
  assert.ok(publicSettings.includes('id="copy-public-profile-btn"'), "Public settings must include Copy button");

  // Persists across local shelf save/reload
  evalInApp(`saveLocalShelfFor("vinyl_fan"); state.profilePublic = false; loadLocalShelfFor("vinyl_fan");`);
  assert.equal(evalInApp(`state.profilePublic`), true, "Public profile preference must persist across reloads");

  // Can switch back to private cleanly
  evalInApp(`setProfilePublic(false);`);
  assert.equal(evalInApp(`state.profilePublic`), false);
});

// ============================================================================
// 15. Social Network Tab: Find Collectors, Follow, View Public Shelves & Share Albums
// ============================================================================
test("Social tab lets users find collectors, follow/view public shelves, and share albums without writing to Discogs", async () => {
  const { evalInApp, recordedRequests } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    state.publicDirectoryUsers = [
      { username: "real_maya", nickname: "Maya Lin", bio: "Jazz collector", profilePublic: true, crateNames: ["Bebop", "Jazz"], recordCount: 2, albumIds: ["kind-of-blue", "a-love-supreme"], albumRatings: { "kind-of-blue": 5, "a-love-supreme": 5 } },
      { username: "real_leo", nickname: "Leo Vance", bio: "Soul collector", profilePublic: true, crateNames: ["Soul", "Rock"], recordCount: 1, albumIds: ["whats-going-on"], albumRatings: { "whats-going-on": 5 } }
    ];
  `);

  // Bottom navigation includes Social tab
  assert.ok(INDEX_HTML.includes('data-tab="activity"'), "Bottom tab bar includes Activity surface (Social moved under Shelf switcher)");
  assert.equal(evalInApp(`I18N.en.tabSocial`), "Community");
  assert.ok(INDEX_HTML.includes('>Activity</span>'), "Bottom tab bar labels Activity tab (Phase 2 3-surface nav)");

  // Add a classic album & rate it 5/5 so we can share it
  evalInApp(`addSampleClassicsToCrate(["kind-of-blue"]); setAlbumRating("kind-of-blue", 5); state.username = "jazz_fan";`);

  // Share Kind of Blue to Social feed with a note
  const post = await evalInApp(`shareAlbumToSocial("kind-of-blue", "Original mono pressing sounds incredible!")`);
  assert.equal(post.title, "Kind of Blue");
  assert.equal(post.rating, 5);
  assert.equal(post.username, "jazz_fan");

  const feedHtml = evalInApp(`state.activeTab = "social"; state.socialSection = "feed"; renderSocialView();`);
  assert.ok(feedHtml.includes(">Community</h1>"), "Community header must read Community");
  assert.ok(feedHtml.includes("Feed ("), "Network must include Feed tab");
  assert.ok(feedHtml.includes("Collectors ("), "Network must include Collectors tab");
  assert.ok(!feedHtml.includes('id="social-share-composer"'), "Network must not render Share composer");
  assert.ok(!feedHtml.includes('id="social-share-form"'), "Network must not render Share form");
  assert.ok(feedHtml.includes("Original mono pressing sounds incredible!"), "Shared album note must appear in Social feed");
  assert.ok(feedHtml.includes("@jazz_fan"), "Shared post must show sharing user's handle");
  assert.ok(feedHtml.includes("5/5"), "Shared post must display attached 1-5 black vinyl rating");

  // Switch to Find Collectors, search by genre ("bebop") & follow @real_maya
  const peopleHtml = evalInApp(`state.socialSection = "people"; state.socialSearchQuery = "bebop"; renderSocialView();`);
  assert.ok(peopleHtml.includes("@real_maya"), "Collector search for bebop must match @real_maya");
  assert.ok(!peopleHtml.includes("@real_leo"), "Collector search for bebop must filter out non-matching collectors");

  const followed = evalInApp(`toggleFollowUser("real_maya")`);
  assert.equal(followed, true);
  assert.ok(Array.from(evalInApp(`state.following`)).includes("real_maya"), "Follow state must be tracked");

  // Open @real_maya's public shelf and verify records appear
  await evalInApp(`state.socialSearchQuery = ""; openPublicUserProfile("real_maya")`);
  const drawerHtml = evalInApp(`renderSocialView()`);
  assert.ok(drawerHtml.includes('id="public-profile-drawer"'), "Viewing a public collector must open public shelf drawer");
  assert.ok(drawerHtml.includes("A Love Supreme"), "Public collector shelf must list their albums");

  // Zero Discogs writes occurred
  assert.equal(
    recordedRequests.filter(r => String(r.url).includes("discogs")).length,
    0,
    "Social features must never write to Discogs"
  );
});

// ============================================================================
// 16. Label & Deadwax Viewfinder Uses Circular Reticle (No Yellow Corner Marks)
// ============================================================================
test("Label & Deadwax viewfinder removes yellow corner brackets and displays circular reticle", () => {
  const { evalInApp } = createClientHarness();

  const coverHtml = evalInApp(`state.scanMode = "cover"; renderScanView();`);
  assert.ok(coverHtml.includes('id="vf-corner-brackets"'), "Cover Art mode keeps corner brackets");
  assert.ok(!coverHtml.includes('id="pressing-circle-reticle"'), "Cover Art mode does not show circular pressing reticle");

  assert.ok(coverHtml.includes('id="cover-vf-guide"'), "Cover Art viewfinder renders minimalist LP jacket guide");
  assert.ok(!coverHtml.includes('alt="Endgroove scanner ready"'), "Viewfinder must not display the generic Endgroove app icon");

  const pressingHtml = evalInApp(`state.scanMode = "pressing"; renderScanView();`);
  assert.ok(!pressingHtml.includes('id="vf-corner-brackets"'), "Label & Deadwax mode must remove yellow corner brackets");
  assert.ok(!pressingHtml.includes('alt="Endgroove scanner ready"'), "Pressing viewfinder must not show app icon");
  assert.ok(pressingHtml.includes('id="pressing-circle-reticle"'), "Label & Deadwax mode must render circular reticle");
  assert.ok(pressingHtml.includes('rounded-full border-2 border-amber-400'), "Pressing reticle must be circular");

  const barcodeHtml = evalInApp(`state.scanMode = "barcode"; renderScanView();`);
  assert.ok(!barcodeHtml.includes('id="vf-corner-brackets"'), "Barcode viewfinder uses clean horizontal barcode box without redundant corner brackets");
  assert.ok(!barcodeHtml.includes('alt="Endgroove scanner ready"'), "Barcode viewfinder must not show app icon");
  assert.ok(barcodeHtml.includes('id="barcode-reticle"'), "Barcode viewfinder renders UPC/EAN barcode target");
});
// ============================================================================
// 17. Search Fields Autocomplete (Local + Shelf + Live Discogs Suggest Proxy)
// ============================================================================
test("Search fields support autocomplete across all 6 inputs and discogs.mjs suggest action", async () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });

  // Add a curated classic so shelf-first suggestions also appear
  evalInApp(`addSampleClassicsToCrate(["kind-of-blue"])`);

  const searchHtml = evalInApp(`state.scanMode = "search"; renderScanView();`);
  for (const field of ["query", "artist", "year", "genre", "label", "country"]) {
    assert.ok(
      searchHtml.includes(`id="ac-dropdown-${field}"`),
      `Search field '${field}' must have autocomplete dropdown wiring`
    );
  }

  // Verify local autocomplete suggestions across all 6 fields
  const qSug = evalInApp(`getLocalAutocompleteSuggestions("query", "Kind")`);
  assert.ok(qSug.some(s => /Kind of Blue/i.test(s.value)), "Query autocomplete should suggest Kind of Blue");

  const aSug = evalInApp(`getLocalAutocompleteSuggestions("artist", "Miles")`);
  assert.ok(aSug.some(s => /Miles Davis/i.test(s.value)), "Artist autocomplete should suggest Miles Davis");

  const ySug = evalInApp(`getLocalAutocompleteSuggestions("year", "195")`);
  assert.ok(ySug.some(s => s.value === "1959"), "Year autocomplete should suggest 1959");

  const gSug = evalInApp(`getLocalAutocompleteSuggestions("genre", "Jazz")`);
  assert.ok(gSug.some(s => /Jazz/i.test(s.value)), "Genre autocomplete should suggest Jazz styles");

  const lSug = evalInApp(`getLocalAutocompleteSuggestions("label", "Blue")`);
  assert.ok(lSug.some(s => /Blue Note/i.test(s.value)), "Label autocomplete should suggest Blue Note");

  const cSug = evalInApp(`getLocalAutocompleteSuggestions("country", "Jap")`);
  assert.ok(cSug.some(s => /Japan/i.test(s.value)), "Country autocomplete should suggest Japan");

  // Verify discogs.mjs action: "suggest" cleans numeric suffixes and deduplicates (mocked fetch)
  const { default: discogsHandler } = await import("../netlify/functions/discogs.mjs");
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes("api.discogs.com/database/search"), "Suggest should query Discogs database search");
      return new Response(JSON.stringify({
        results: [
          { title: "Miles Davis (2)", type: "artist" },
          { title: "Miles Davis", type: "artist" },
          { title: "Miles Davis Quintet", type: "artist" }
        ]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "suggest", field: "artist", query: "Miles" })
    });
    const res = await discogsHandler(req);
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.ok, true);
    assert.ok(data.suggestions.some(s => s.value === "Miles Davis"), "Should strip Discogs (2) suffix");
    assert.equal(
      data.suggestions.filter(s => s.value === "Miles Davis").length,
      1,
      "Should deduplicate cleaned artist names"
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// 18. SHA-1 Commit Link Sends User Back to GitHub Repo Commit
// ============================================================================
test("SHA-1 link resolves GitHub repo across CI/package.json/Settings and links directly to commit", async () => {
  const { stampBuildSha, normalizeRepoUrl } = await import("../scripts/stamp-build-sha.mjs");

  assert.equal(normalizeRepoUrl("acme/endgroove"), "https://github.com/acme/endgroove");
  assert.equal(normalizeRepoUrl("git@github.com:acme/endgroove.git"), "https://github.com/acme/endgroove");
  assert.equal(
    normalizeRepoUrl("https://token:secret@github.com/acme/endgroove.git"),
    "https://github.com/acme/endgroove",
    "Must strip embedded credentials from repo URL"
  );

  // Test stamping via REPOSITORY_URL
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "endgroove-repo-sha-"));
  try {
    const tmpHtml = path.join(tmpDir, "index.html");
    fs.copyFileSync(path.join(ROOT, "index.html"), tmpHtml);
    const fakeSha = "1234567890abcdef1234567890abcdef12345678";
    const prevRef = process.env.COMMIT_REF;
    const prevRepo = process.env.REPOSITORY_URL;
    let res;
    try {
      process.env.COMMIT_REF = fakeSha;
      process.env.REPOSITORY_URL = "https://github.com/vinylclub/endgroove.git";
      res = stampBuildSha(tmpHtml);
    } finally {
      if (prevRef === undefined) delete process.env.COMMIT_REF; else process.env.COMMIT_REF = prevRef;
      if (prevRepo === undefined) delete process.env.REPOSITORY_URL; else process.env.REPOSITORY_URL = prevRepo;
    }
    assert.equal(res.sha, fakeSha);
    assert.equal(res.commitUrl, `https://github.com/vinylclub/endgroove/commit/${fakeSha}`);
    const stamped = fs.readFileSync(tmpHtml, "utf8");
    assert.ok(stamped.includes(`const BUILD_REPO_URL = "https://github.com/vinylclub/endgroove";`));

    // Also verify Settings client override setGithubRepoUrl("owner/repo") makes SHA-1 link open that exact commit
    const { evalInApp } = createClientHarness({ htmlSource: stamped });
    evalInApp(`setGithubRepoUrl("lena-vinyl/endgroove-app")`);
    const settingsHtml = evalInApp(`renderSettingsView()`);
    assert.ok(
      settingsHtml.includes(`href="https://github.com/lena-vinyl/endgroove-app/commit/${fakeSha}"`),
      "SHA-1 link in Settings -> About must link directly to the configured GitHub repository commit"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 19. Real Auth (Apple, Google, Facebook, Email/Password) — No Arbitrary Username
// ============================================================================
test("Authentication supports Apple, Google, Facebook, and Email/Password and removes arbitrary username login", async () => {
  // Verify arbitrary username login UI and function are completely removed
  assert.ok(!INDEX_HTML.includes('id="username-form"'), "Arbitrary #username-form must be removed");
  assert.ok(!INDEX_HTML.includes('id="username-input"'), "Arbitrary #username-input must be removed");
  assert.ok(!INDEX_HTML.includes("function connectUsername("), "Arbitrary connectUsername() must be removed");

  const { evalInApp } = createClientHarness();
  const modalHtml = evalInApp(`state.showAuthModal = true; renderAuthModalHtml();`);
  assert.ok(modalHtml.includes("Continue with Apple"), "Auth modal must offer Apple login");
  assert.ok(modalHtml.includes("Continue with Google"), "Auth modal must offer Google login");
  assert.ok(modalHtml.includes("Continue with Facebook"), "Auth modal must offer Facebook login");
  assert.ok(modalHtml.includes('id="auth-email-input"'), "Auth modal must offer Email input");
  assert.ok(modalHtml.includes('id="auth-password-input"'), "Auth modal must offer Password input");

  // Exercise real auth.mjs backend with an in-memory Blobs store (zero network/external calls)
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const mem = new Map();
  const fakeStore = {
    async get(key) { return mem.has(key) ? JSON.parse(JSON.stringify(mem.get(key))) : null; },
    async setJSON(key, val) { mem.set(key, JSON.parse(JSON.stringify(val))); }
  };

  // 1. Signup with email + password + nickname
  const signupRes = await handleAuthRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "signup", email: "lena@example.com", password: "vinyl-password-123", nickname: "SpinDoctor" })
    }),
    { store: fakeStore }
  );
  assert.equal(signupRes.status, 201);
  const signupData = await signupRes.json();
  assert.equal(signupData.ok, true);
  assert.ok(signupData.token, "Signup must issue a signed session token");
  assert.equal(signupData.user.nickname, "SpinDoctor");
  assert.equal(signupData.user.provider, "email");

  // 2. Duplicate email signup rejected
  const dupRes = await handleAuthRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "signup", email: "lena@example.com", password: "another-password" })
    }),
    { store: fakeStore }
  );
  assert.equal(dupRes.status, 409, "Duplicate email signup must return 409");

  // 3. Wrong password rejected
  const badPwRes = await handleAuthRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "login", email: "lena@example.com", password: "wrong-password" })
    }),
    { store: fakeStore }
  );
  assert.equal(badPwRes.status, 401, "Wrong password must return 401");

  // 4. Correct login succeeds
  const loginRes = await handleAuthRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "login", email: "lena@example.com", password: "vinyl-password-123" })
    }),
    { store: fakeStore }
  );
  assert.equal(loginRes.status, 200);
  const loginData = await loginRes.json();
  assert.equal(loginData.ok, true);

  // 5. Update nickname & avatar via updateProfile
  const avatarData = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'></svg>";
  const updRes = await handleAuthRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${loginData.token}` },
      body: JSON.stringify({ action: "updateProfile", nickname: "CrateQueen", avatarUrl: avatarData })
    }),
    { store: fakeStore }
  );
  assert.equal(updRes.status, 200);
  const updData = await updRes.json();
  assert.equal(updData.user.nickname, "CrateQueen");
  assert.equal(updData.user.avatarUrl, avatarData);

  // 6. Verify OAuth start generates proper authorize URLs when env vars are set
  const prevGoogleId = process.env.GOOGLE_CLIENT_ID;
  const prevGoogleSec = process.env.GOOGLE_CLIENT_SECRET;
  try {
    process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";
    const startRes = await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=start&provider=google"),
      { store: fakeStore }
    );
    assert.equal(startRes.status, 302);
    const loc = startRes.headers.get("Location") || "";
    assert.ok(loc.startsWith("https://accounts.google.com/o/oauth2/v2/auth"), "Google OAuth start must redirect to Google");
  } finally {
    if (prevGoogleId === undefined) delete process.env.GOOGLE_CLIENT_ID; else process.env.GOOGLE_CLIENT_ID = prevGoogleId;
    if (prevGoogleSec === undefined) delete process.env.GOOGLE_CLIENT_SECRET; else process.env.GOOGLE_CLIENT_SECRET = prevGoogleSec;
  }
});

// ============================================================================
// 20. Nickname & Avatar Reflected Across Shelf, Settings, Public Profile & Social
// ============================================================================
test("Nickname and avatar persist across shelf.mjs, social.mjs, and client views", async () => {
  const { handleShelfRequest } = await import("../netlify/functions/shelf.mjs");
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");

  const shelfMem = new Map();
  const feedMem = new Map();
  const makeStore = (m) => ({
    async get(k) { return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null; },
    async setJSON(k, v) { m.set(k, JSON.parse(JSON.stringify(v))); }
  });
  const shelfStore = makeStore(shelfMem);
  const feedStore = makeStore(feedMem);

  const avatar = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'><circle r='10'/></svg>";

  // Save public shelf with custom nickname & avatar
  const postShelf = await handleShelfRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=wax_lover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nickname: "Groove Captain",
        avatarUrl: avatar,
        profilePublic: true,
        crateIds: ["kind-of-blue"]
      })
    }),
    { store: shelfStore }
  );
  assert.equal(postShelf.status, 200);

  // Public directory returns nickname & avatarUrl
  const dirRes = await handleSocialRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/social?action=directory&q=captain"),
    { shelfStore, feedStore }
  );
  const dirData = await dirRes.json();
  assert.equal(dirData.users.length, 1);
  assert.equal(dirData.users[0].nickname, "Groove Captain");
  assert.equal(dirData.users[0].avatarUrl, avatar);

  // Social share preserves nickname & avatarUrl
  const shareRes = await handleSocialRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "share",
        username: "wax_lover",
        nickname: "Groove Captain",
        avatarUrl: avatar,
        album: { id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis" },
        rating: 5,
        note: "Mint 6-eye mono!"
      })
    }),
    { shelfStore, feedStore }
  );
  const shareData = await shareRes.json();
  assert.equal(shareData.post.nickname, "Groove Captain");
  assert.equal(shareData.post.avatarUrl, avatar);

  // Client renders nickname & avatar on Shelf and Settings
  const { evalInApp } = createClientHarness();
  evalInApp(`
    state.authUser = { id: "u1", username: "wax_lover", nickname: "Groove Captain", avatarUrl: ${JSON.stringify(avatar)}, provider: "email", email: "wax@example.com" };
    state.username = "wax_lover";
  `);
  const shelfHtml = evalInApp(`renderCrateView()`);
  assert.ok(!shelfHtml.includes("Cloud Shelf Profile"), "Shelf should not render user account card");
  const settingsHtml = evalInApp(`renderSettingsView()`);
  assert.ok(settingsHtml.includes("Groove Captain"), "Settings should display user nickname");
  assert.ok(settingsHtml.includes('id="settings-edit-profile-btn"'), "Settings should allow editing nickname and avatar");
});

// ============================================================================
// 21. Settings: Accounts Grouping, Discogs Key Guide, & Send Feedback Dialog
// ============================================================================
test("Settings groups user accounts, shows Discogs key guide, and opens Send Feedback dialog for bugs & suggestions", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`setGithubRepoUrl("lena-vinyl/endgroove")`);
  evalInApp(`state.discogsToken = "SECRET_TOKEN_SHOULD_NEVER_LEAK"`);

  const settingsHtml = evalInApp(`renderSettingsView()`);
  // Accounts grouping
  const acctStart = settingsHtml.indexOf('id="settings-accounts-section"');
  const appStart = settingsHtml.indexOf('id="settings-app-section"');
  assert.ok(acctStart !== -1 && appStart !== -1 && acctStart < appStart, "Accounts section must appear before App & Support section");

  const accountsBlock = settingsHtml.slice(acctStart, appStart);
  assert.ok(accountsBlock.includes('id="settings-profile-card"'), "Endgroove Account must be under Accounts");
  assert.ok(accountsBlock.includes('id="settings-discogs-card"'), "Discogs Account must be under Accounts");
  assert.ok(accountsBlock.includes('id="settings-streaming-card"'), "Default Streaming App must be under Accounts");

  // Discogs Personal Access Token + how-to guide directly visible
  assert.ok(accountsBlock.includes('id="settings-discogs-token-input"'), "Discogs key input must be visible in Settings");
  assert.ok(accountsBlock.includes('id="discogs-key-guide"'), "Discogs key guide must explain how to obtain a token");
  assert.ok(accountsBlock.includes("https://www.discogs.com/settings/developers"), "Guide must link to Discogs Developers settings");

  // Send Feedback card in App & Support (replaces inline Report a Bug card)
  const appBlock = settingsHtml.slice(appStart);
  assert.ok(appBlock.includes('id="settings-send-feedback-card"'), "App & Support must show Send Feedback card");
  assert.ok(appBlock.includes('id="open-feedback-dialog-btn"'), "Send Feedback card must expose dialog launcher button");
  assert.ok(!appBlock.includes('id="settings-report-bug-card"'), "Inline Report a Bug card should be moved into Send Feedback dialog");

  // Open Send Feedback dialog in Bug mode
  const bugModalHtml = evalInApp(`state.showFeedbackModal = true; state.feedbackType = "bug"; state.feedbackIncludeDiagnostics = true; renderFeedbackModalHtml();`);
  assert.ok(bugModalHtml.includes('id="feedback-modal"'), "Send Feedback dialog must render when opened");
  assert.ok(bugModalHtml.includes('data-feedback-type="bug"'), "Dialog must include Report a Bug option");
  assert.ok(bugModalHtml.includes('data-feedback-type="suggestion"'), "Dialog must include Suggestion option");
  assert.ok(bugModalHtml.includes("labels=bug"), "Bug mode GitHub Issue URL must apply bug label");

  const bugMd = evalInApp(`buildFeedbackMarkdown("bug", "Barcode scan freeze", "Frozen on iOS 18", true)`);
  assert.ok(bugMd.includes("[Bug] Barcode scan freeze"));
  assert.ok(bugMd.includes("Commit SHA-1:"), "Bug diagnostics must include Commit SHA-1");
  assert.ok(!bugMd.includes("SECRET_TOKEN_SHOULD_NEVER_LEAK"), "Diagnostics must NEVER include user tokens");

  // Switch Send Feedback dialog to Suggestion mode
  const sugModalHtml = evalInApp(`state.feedbackType = "suggestion"; state.feedbackIncludeDiagnostics = false; renderFeedbackModalHtml();`);
  assert.ok(sugModalHtml.includes("Suggestion Title"), "Suggestion mode should update summary label");
  assert.ok(sugModalHtml.includes("Tell us your idea"), "Suggestion mode should update details prompt");
  assert.ok(sugModalHtml.includes("labels=enhancement"), "Suggestion mode GitHub Issue URL must apply enhancement label");

  const sugUrl = evalInApp(`buildFeedbackGithubUrl("suggestion", "Wantlist sync", "Sync Discogs wantlist too", false)`);
  assert.ok(sugUrl.startsWith("https://github.com/lena-vinyl/endgroove/issues/new?"), "Suggestion GitHub URL must target repo issues");
  assert.ok(sugUrl.includes("labels=enhancement"));
});

// ============================================================================
// 22. Album Latest Vinyl Prices (Discogs, eBay, Amazon, Major Vinyl Retailers)
// ============================================================================
test("Album Story displays Latest Vinyl Prices card and prices.mjs fetches live Discogs/retailer data (mocked)", async () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`addSampleClassicsToCrate(["kind-of-blue"]); state.selectedAlbumId = "kind-of-blue"; state.activeTab = "story"; state.storySection = "pressing";`);

  const storyHtml = evalInApp(`renderStoryView()`);
  assert.ok(storyHtml.includes('id="album-latest-prices-card"'), "Album view must render Latest Vinyl Prices card");
  assert.ok(storyHtml.includes("Discogs Offerings"), "Prices card must include Discogs Offerings");
  assert.ok(storyHtml.includes("eBay Vinyl"), "Prices card must include eBay Vinyl");
  assert.ok(storyHtml.includes("Amazon Vinyl"), "Prices card must include Amazon Vinyl");
  assert.ok(storyHtml.includes("Available Online Now"), "Prices card must include Available Online Now section");
  assert.ok(storyHtml.includes("open-retailers-settings-btn"), "Prices card must link to Edit stores in Settings");

  // Verify prices.mjs returns live Discogs Marketplace stats + Turntable Lab JSON with mocked fetch
  const { default: pricesHandler } = await import("../netlify/functions/prices.mjs");
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("api.discogs.com/marketplace/stats/249504")) {
        assert.equal(opts.headers?.Authorization, "Discogs token=USER_DISCOGS_KEY", "Must pass user's own Discogs key");
        return new Response(JSON.stringify({
          lowest_price: { value: 29.99, currency: "USD" },
          num_for_sale: 412,
          blocked_from_sale: false
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("turntablelab.com/search/suggest.json")) {
        return new Response(JSON.stringify({
          resources: {
            results: {
              products: [
                {
                  title: "Miles Davis: Kind Of Blue (180g) Vinyl LP",
                  price: "32.95",
                  available: true,
                  url: "/products/miles-davis-kind-of-blue-lp"
                }
              ]
            }
          }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    };

    const req = new Request("https://endgroove.netlify.app/.netlify/functions/prices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        artist: "Miles Davis",
        title: "Kind of Blue",
        releaseId: "249504",
        token: "USER_DISCOGS_KEY"
      })
    });
    const res = await pricesHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.discogs.lowestPrice, "$29.99");
    assert.equal(data.discogs.numForSale, 412);
    assert.ok(data.ebay.url.includes("ebay.com"));
    assert.ok(data.ebay.soldUrl.includes("LH_Sold=1"));
    assert.ok(data.amazon.url.includes("amazon.com"));
    const ttl = data.retailers.find(r => r.id === "turntablelab");
    assert.equal(ttl.price, "$32.95");
    assert.equal(ttl.inStock, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});
// ============================================================================
// 23. All 4 Viewfinder Modes Render Mode-Specific Guides Without App Icon
// ============================================================================
test("All 4 scan modes render distinct mode-specific UI with zero generic app icon in viewfinder", () => {
  const { evalInApp } = createClientHarness();

  const coverHtml = evalInApp(`state.scanMode = "cover"; renderScanView();`);
  assert.ok(coverHtml.includes('id="cover-vf-guide"'));
  assert.ok(coverHtml.includes("Tap viewfinder to start camera"));
  assert.ok(!coverHtml.includes('id="pressing-circle-reticle"'));
  assert.ok(!coverHtml.includes('id="barcode-reticle"'));
  assert.ok(!coverHtml.includes('alt="Endgroove scanner ready"'));

  const pressingHtml = evalInApp(`state.scanMode = "pressing"; renderScanView();`);
  assert.ok(pressingHtml.includes('id="pressing-circle-reticle"'));
  assert.ok(!pressingHtml.includes('id="vf-corner-brackets"'));
  assert.ok(!pressingHtml.includes('id="cover-vf-guide"'));
  assert.ok(!pressingHtml.includes('alt="Endgroove scanner ready"'));

  const barcodeHtml = evalInApp(`state.scanMode = "barcode"; renderScanView();`);
  assert.ok(barcodeHtml.includes('id="barcode-reticle"'));
  assert.ok(!barcodeHtml.includes('id="vf-corner-brackets"'));
  assert.ok(!barcodeHtml.includes('id="cover-vf-guide"'));
  assert.ok(!barcodeHtml.includes('alt="Endgroove scanner ready"'));

  const searchHtml = evalInApp(`state.scanMode = "search"; renderScanView();`);
  assert.ok(searchHtml.includes('id="manual-lookup-input"'), "Search mode must show Album/Keyword input");
  assert.ok(searchHtml.includes('id="search-artist-input"'), "Search mode must show Artist input");
  assert.ok(searchHtml.includes('id="search-year-input"'), "Search mode must show Year input");
  assert.ok(searchHtml.includes('id="search-genre-input"'), "Search mode must show Genre input");
  assert.ok(searchHtml.includes('id="search-label-input"'), "Search mode must show Label input");
  assert.ok(searchHtml.includes('id="search-country-input"'), "Search mode must show Country input");
  assert.ok(!searchHtml.includes('id="cover-vf-guide"'), "Search mode hides camera viewfinder guide");
  assert.ok(!searchHtml.includes('id="shutter-btn"'), "Search mode hides camera shutter button");
});

// ============================================================================
// 24. Search Autocomplete Selection, Merging, Deduplication & Discogs Edge Cases
// ============================================================================
test("Search autocomplete applies selections across all 6 fields, merges/dedupes cleanly, and handles Discogs suggest edge cases", async () => {
  const { evalInApp } = createClientHarness();

  // Applying autocomplete selections updates every corresponding state field
  evalInApp(`
    applyAutocompleteSelection("query", "A Love Supreme");
    applyAutocompleteSelection("artist", "John Coltrane");
    applyAutocompleteSelection("year", "1965");
    applyAutocompleteSelection("genre", "Spiritual Jazz");
    applyAutocompleteSelection("label", "Impulse!");
    applyAutocompleteSelection("country", "US");
  `);
  assert.equal(evalInApp(`state.manualLookupQuery`), "A Love Supreme");
  assert.equal(evalInApp(`state.searchArtist`), "John Coltrane");
  assert.equal(evalInApp(`state.searchYear`), "1965");
  assert.equal(evalInApp(`state.searchGenre`), "Spiritual Jazz");
  assert.equal(evalInApp(`state.searchLabel`), "Impulse!");
  assert.equal(evalInApp(`state.searchCountry`), "US");

  // mergeAutocompleteLists preserves local priority, deduplicates case-insensitively, and caps at 6 items
  const merged = evalInApp(`mergeAutocompleteLists(
    [{ value: "Blue Note", source: "Shelf" }, { value: "Columbia", source: "Catalog" }],
    [{ value: "blue note", source: "Discogs" }, { value: "Prestige", source: "Discogs" }, { value: "Verve", source: "Discogs" }, { value: "Impulse!", source: "Discogs" }, { value: "Riverside", source: "Discogs" }, { value: "Atlantic", source: "Discogs" }]
  )`);
  assert.equal(merged.length, 6, "Merged autocomplete list should cap at 6 options");
  assert.equal(merged[0].value, "Blue Note");
  assert.equal(merged[0].source, "Shelf", "Local/Shelf suggestion should take priority over duplicate remote item");
  assert.equal(merged.filter(x => x.value.toLowerCase() === "blue note").length, 1);

  // Verify discogs.mjs suggest for query (vinyl release), label, short query, and error fallback
  const { default: discogsHandler } = await import("../netlify/functions/discogs.mjs");
  const origFetch = globalThis.fetch;
  try {
    // 1. Short query (<2 chars) skips upstream fetch and returns empty array
    let fetchCalled = false;
    globalThis.fetch = async () => { fetchCalled = true; return new Response("{}"); };
    const shortRes = await discogsHandler(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "suggest", field: "query", query: "a" })
    }));
    const shortData = await shortRes.json();
    assert.equal(fetchCalled, false, "Queries shorter than 2 chars must not call Discogs");
    assert.deepEqual(shortData.suggestions, []);

    // 2. Label suggest strips Discogs numeric disambiguation suffixes
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes("type=label"));
      return new Response(JSON.stringify({
        results: [
          { title: "Blue Note (3)", type: "label" },
          { title: "Blue Note Records", type: "label" }
        ]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const labelRes = await discogsHandler(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "suggest", field: "label", query: "Blue Note" })
    }));
    const labelData = await labelRes.json();
    assert.ok(labelData.suggestions.some(s => s.value === "Blue Note"));

    // 3. Query suggest requests vinyl releases and degrades gracefully on Discogs 429 rate-limit
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes("format=vinyl"));
      return new Response(JSON.stringify({ message: "Rate limit exceeded" }), { status: 429 });
    };
    const errRes = await discogsHandler(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "suggest", field: "query", query: "Rumours" })
    }));
    assert.equal(errRes.status, 200);
    const errData = await errRes.json();
    assert.equal(errData.ok, true);
    assert.deepEqual(errData.suggestions, []);
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// 25. GitHub Repo Resolution Edge Cases & URL Safety
// ============================================================================
test("GitHub commit URL resolver supports GitHub Actions, ENDGROOVE_GITHUB_REPO, package.json, and rejects unsafe URLs", async () => {
  const { stampBuildSha, normalizeRepoUrl } = await import("../scripts/stamp-build-sha.mjs");
  const { evalInApp } = createClientHarness();

  // Client-side normalizeGithubRepoUrl accepts valid formats and rejects unsafe schemes
  assert.equal(evalInApp(`normalizeGithubRepoUrl("github:octocat/endgroove.git")`), "https://github.com/octocat/endgroove");
  assert.equal(evalInApp(`normalizeGithubRepoUrl("git@github.com:octocat/endgroove.git")`), "https://github.com/octocat/endgroove");
  assert.equal(evalInApp(`normalizeGithubRepoUrl("octocat/endgroove")`), "https://github.com/octocat/endgroove");
  assert.equal(evalInApp(`normalizeGithubRepoUrl("javascript:alert(1)")`), "", "Must reject javascript: URLs");
  assert.equal(evalInApp(`normalizeGithubRepoUrl("ftp://github.com/octocat/endgroove")`), "", "Must reject non-HTTP(S) URLs");

  // Server-side normalizeRepoUrl handles github: shorthand
  assert.equal(normalizeRepoUrl("github:vinyl-team/endgroove"), "https://github.com/vinyl-team/endgroove");

  // stampBuildSha resolves GITHUB_REPOSITORY when REPOSITORY_URL is absent
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "endgroove-gh-actions-"));
  try {
    const tmpHtml = path.join(tmpDir, "index.html");
    fs.copyFileSync(path.join(ROOT, "index.html"), tmpHtml);
    const fakeSha = "abcdef1234567890abcdef1234567890abcdef12";

    const savedEnv = {
      COMMIT_REF: process.env.COMMIT_REF,
      GITHUB_SHA: process.env.GITHUB_SHA,
      REPOSITORY_URL: process.env.REPOSITORY_URL,
      GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
      ENDGROOVE_GITHUB_REPO: process.env.ENDGROOVE_GITHUB_REPO
    };
    try {
      delete process.env.COMMIT_REF;
      delete process.env.REPOSITORY_URL;
      delete process.env.ENDGROOVE_GITHUB_REPO;
      process.env.GITHUB_SHA = fakeSha;
      process.env.GITHUB_REPOSITORY = "crate-collective/endgroove";

      const out = stampBuildSha(tmpHtml);
      assert.equal(out.sha, fakeSha);
      assert.equal(out.commitUrl, `https://github.com/crate-collective/endgroove/commit/${fakeSha}`);
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 26. Auth Backend: Validation, Session Verification, Apple & Facebook OAuth, Providers
// ============================================================================
test("auth.mjs validates inputs, verifies Bearer tokens, exposes provider status, and builds Apple & Facebook OAuth flows", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const mem = new Map();
  const fakeStore = {
    async get(k) { return mem.has(k) ? JSON.parse(JSON.stringify(mem.get(k))) : null; },
    async setJSON(k, v) { mem.set(k, JSON.parse(JSON.stringify(v))); }
  };

  // 1. Invalid email & short password rejected with 400
  const badEmailRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "not-an-email", password: "long-enough-password" })
  }), { store: fakeStore });
  assert.equal(badEmailRes.status, 400);

  const shortPwRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "valid@example.com", password: "123" })
  }), { store: fakeStore });
  assert.equal(shortPwRes.status, 400);

  // 2. action: "me" rejects missing or tampered Bearer token with 401
  const noTokRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "me" })
  }), { store: fakeStore });
  assert.equal(noTokRes.status, 401);

  const badTokRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer fake.tampered" },
    body: JSON.stringify({ action: "me" })
  }), { store: fakeStore });
  assert.equal(badTokRes.status, 401);

  // 3. Valid signup -> action: "me" succeeds
  const up = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "dj@example.com", password: "secret-vinyl-password", nickname: "DJ Wax" })
  }), { store: fakeStore });
  const upData = await up.json();
  const meRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${upData.token}` },
    body: JSON.stringify({ action: "me" })
  }), { store: fakeStore });
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.user.email, "dj@example.com");
  assert.equal(meData.user.nickname, "DJ Wax");

  // 4. Unconfigured Apple OAuth returns structured 400/501 with requiredEnv guidance; configured Apple & Facebook return 302 authorize URLs
  const envKeys = ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY", "FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"];
  const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
  try {
    for (const k of envKeys) delete process.env[k];

    const provOff = await (await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=providers"),
      { store: fakeStore }
    )).json();
    assert.equal(provOff.providers.email, true);
    assert.equal(provOff.providers.apple, false);
    assert.equal(provOff.providers.facebook, false);

    const appleUnconf = await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=start&provider=apple"),
      { store: fakeStore }
    );
    assert.ok(appleUnconf.status >= 400);
    const appleUnconfBody = await appleUnconf.json();
    assert.ok(Array.isArray(appleUnconfBody.requiredEnv) && appleUnconfBody.requiredEnv.includes("APPLE_CLIENT_ID"));

    // Now configure Apple & Facebook env vars and test OAuth start redirects
    process.env.APPLE_CLIENT_ID = "com.endgroove.web";
    process.env.APPLE_TEAM_ID = "TEAM123456";
    process.env.APPLE_KEY_ID = "KEY1234567";
    process.env.APPLE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----";
    process.env.FACEBOOK_APP_ID = "fb-app-123";
    process.env.FACEBOOK_APP_SECRET = "fb-secret-456";

    const provOn = await (await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=providers"),
      { store: fakeStore }
    )).json();
    assert.equal(provOn.providers.apple, true);
    assert.equal(provOn.providers.facebook, true);

    const appleStart = await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=start&provider=apple"),
      { store: fakeStore }
    );
    assert.equal(appleStart.status, 302);
    const appleLoc = appleStart.headers.get("Location") || "";
    assert.ok(appleLoc.startsWith("https://appleid.apple.com/auth/authorize"));
    assert.ok(appleLoc.includes("response_mode=form_post"));

    const fbStart = await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=start&provider=facebook"),
      { store: fakeStore }
    );
    assert.equal(fbStart.status, 302);
    const fbLoc = fbStart.headers.get("Location") || "";
    assert.ok(fbLoc.startsWith("https://www.facebook.com/"));
    assert.ok(fbLoc.includes("client_id=fb-app-123"));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

// ============================================================================
// 27. Client Auth Flows: Offline Email Signup/Login, OAuth Hash Callback & Sign-Out
// ============================================================================
test("Client supports offline preview email auth, OAuth #auth callback parsing, and clean sign-out", async () => {
  // Use file: protocol so client exercises local preview auth fallback cleanly
  const { evalInApp } = createClientHarness({ protocol: "file:", hostname: "" });

  // 1. Short password rejected client-side
  const shortRes = await evalInApp(`submitEmailAuth({ mode: "signup", email: "collector@example.com", password: "short", nickname: "Spinny" })`);
  assert.equal(shortRes.ok, false);

  // 2. Valid local email signup signs user in with custom nickname
  const okRes = await evalInApp(`submitEmailAuth({ mode: "signup", email: "collector@example.com", password: "vinyl-pass-2026", nickname: "Spinny" })`);
  assert.equal(okRes.ok, true);
  assert.equal(evalInApp(`state.authUser.nickname`), "Spinny");
  assert.equal(evalInApp(`state.authUser.email`), "collector@example.com");

  // 3. Sign out clears session completely
  evalInApp(`signOutUser()`);
  assert.equal(evalInApp(`state.authUser`), null);
  assert.equal(evalInApp(`state.username`), "");

  // 4. Wrong password on sign-in is rejected; right password signs back in
  const badLogin = await evalInApp(`submitEmailAuth({ mode: "login", email: "collector@example.com", password: "wrong-password" })`);
  assert.equal(badLogin.ok, false);
  const goodLogin = await evalInApp(`submitEmailAuth({ mode: "login", email: "collector@example.com", password: "vinyl-pass-2026" })`);
  assert.equal(goodLogin.ok, true);
  assert.equal(evalInApp(`state.authUser.nickname`), "Spinny");

  // 5. OAuth #auth=<base64url> callback signs in Apple/Google/Facebook user cleanly
  evalInApp(`signOutUser()`);
  const oauthPayload = {
    user: { id: "apple_123", provider: "apple", email: "applefan@icloud.com", nickname: "AppleDigger", avatarUrl: "" },
    token: "signed.apple.token"
  };
  const b64url = Buffer.from(JSON.stringify(oauthPayload), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  evalInApp(`window.location.hash = "#auth=${b64url}"; handleAuthOAuthHash();`);
  assert.equal(evalInApp(`state.authUser.provider`), "apple");
  assert.equal(evalInApp(`state.authUser.nickname`), "AppleDigger");
  assert.equal(evalInApp(`state.authToken`), "signed.apple.token");
});

// ============================================================================
// 28. Profile Editor: Nickname Sanitization, Preset Vinyl Avatars & Avatar URL Safety
// ============================================================================
test("Profile editor lets signed-in users update nickname & avatar and blocks unsafe avatar URLs", async () => {
  const { evalInApp } = createClientHarness({ protocol: "file:", hostname: "" });
  await evalInApp(`submitEmailAuth({ mode: "signup", email: "crate@example.com", password: "vinyl-pass-2026", nickname: "OldName" })`);

  // Open profile editor in Settings and confirm preset avatars + nickname input render
  const editorHtml = evalInApp(`state.editingProfile = true; renderSettingsView();`);
  assert.ok(editorHtml.includes('id="profile-edit-form"'), "Profile editor form must render when editing");
  assert.ok(editorHtml.includes('id="profile-nickname-input"'), "Nickname input must render");
  assert.ok(editorHtml.includes("profile-preset-avatar-btn") || editorHtml.includes("data-preset-avatar"), "Preset vinyl avatar selector must render");

  // Update nickname and avatar
  const safeSvg = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'><circle r='10'/></svg>";
  const updated = await evalInApp(`updateUserProfile({ nickname: "  Wax Wizard  ", avatarUrl: ${JSON.stringify(safeSvg)} })`);
  assert.equal(updated, true);
  assert.equal(evalInApp(`state.authUser.nickname`), "Wax Wizard");
  assert.equal(evalInApp(`state.authUser.avatarUrl`), safeSvg);

  // Safe image renders <img>; unsafe javascript: avatar URL falls back to safe initial badge
  const imgTag = evalInApp(`renderUserAvatarHtml(${JSON.stringify(safeSvg)}, "Wax Wizard")`);
  assert.ok(imgTag.includes("<img "), "Safe data:image avatar must render an <img> tag");

  const unsafeTag = evalInApp(`renderUserAvatarHtml("javascript:alert(1)", "Wax Wizard")`);
  assert.ok(!unsafeTag.includes("javascript:"), "Unsafe avatar URL must be stripped");
  assert.ok(!unsafeTag.includes("<img "), "Unsafe avatar URL must fall back to initial badge");
  assert.ok(unsafeTag.includes(">W<"), "Fallback avatar badge should show first initial");
});

// ============================================================================
// 29. Discogs User Personal Access Token Toggle, Payload Forwarding & Disconnect
// ============================================================================
test("Discogs Personal Access Token supports show/hide toggle, forwards user key to API calls, and clears on disconnect", () => {
  const { evalInApp } = createClientHarness();

  // Default hidden password field
  const hiddenHtml = evalInApp(`state.showDiscogsKeyValue = false; renderSettingsView();`);
  assert.ok(hiddenHtml.includes('id="settings-discogs-token-input"'));
  assert.ok(hiddenHtml.includes('type="password"'), "Discogs key input should mask token by default");

  // Toggled visible text field
  const shownHtml = evalInApp(`state.showDiscogsKeyValue = true; renderSettingsView();`);
  assert.ok(shownHtml.includes('id="settings-discogs-token-input" type="text"') || shownHtml.includes('type="text"'), "Show toggle must reveal Discogs key");

  // Saving user's own Discogs token puts it into getDiscogsAuthPayload()
  evalInApp(`state.discogsToken = "MY_PERSONAL_DISCOGS_TOKEN_999"; state.discogsUsername = "my_discogs_acct";`);
  const payload = evalInApp(`getDiscogsAuthPayload()`);
  assert.equal(payload.token, "MY_PERSONAL_DISCOGS_TOKEN_999");

  // 4-step guide clearly instructs how to obtain personal token
  assert.ok(hiddenHtml.includes("https://www.discogs.com/settings/developers"));
  assert.ok(hiddenHtml.includes("Generate new token"));

  // Disconnecting clears user token & username
  evalInApp(`disconnectDiscogs()`);
  assert.equal(evalInApp(`state.discogsToken`), "");
  assert.equal(evalInApp(`state.discogsUsername`), "");
});

// ============================================================================
// 30. Send Feedback Dialog Edge Cases (No Secret Leaks, No Double Prefix, Optional Diagnostics)
// ============================================================================
test("Send Feedback dialog omits diagnostics when unchecked, prevents double prefixes, handles missing repo, and never leaks secrets", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    state.discogsToken = "SECRET_DISCOGS_PAT_XYZ";
    state.discogsOAuthSecret = "SECRET_OAUTH_XYZ";
    state.authToken = "SECRET_SESSION_TOKEN_XYZ";
  `);

  // Diagnostics unchecked -> no Diagnostics section in markdown
  const noDiagMd = evalInApp(`buildFeedbackMarkdown("suggestion", "Add cassette mode", "Would love tape support", false)`);
  assert.ok(noDiagMd.includes("### [Suggestion] Add cassette mode"));
  assert.ok(!noDiagMd.includes("Diagnostics"), "Diagnostics section must be omitted when unchecked");

  // Diagnostics checked -> includes SHA-1, never leaks any secret token
  const withDiagMd = evalInApp(`buildFeedbackMarkdown("bug", "Crash on rotate", "Steps here", true)`);
  assert.ok(withDiagMd.includes("Commit SHA-1:"));
  assert.ok(!withDiagMd.includes("SECRET_DISCOGS_PAT_XYZ"), "Must never leak Discogs token");
  assert.ok(!withDiagMd.includes("SECRET_OAUTH_XYZ"), "Must never leak Discogs OAuth secret");
  assert.ok(!withDiagMd.includes("SECRET_SESSION_TOKEN_XYZ"), "Must never leak auth session token");

  // Prevent doubled [Bug] or [Suggestion] prefixes in GitHub issue URL
  evalInApp(`setGithubRepoUrl("lena/endgroove")`);
  const dedupBugUrl = evalInApp(`buildFeedbackGithubUrl("bug", "[Bug] Already prefixed", "Details", true)`);
  assert.ok(!dedupBugUrl.includes("%5BBug%5D+%5BBug%5D"), "Must not double [Bug] prefix");
  const dedupSugUrl = evalInApp(`buildFeedbackGithubUrl("suggestion", "[Suggestion] Already prefixed", "Details", false)`);
  assert.ok(!dedupSugUrl.includes("%5BSuggestion%5D+%5BSuggestion%5D"), "Must not double [Suggestion] prefix");

  // Accessible modal attributes + both quick-launch buttons in Settings
  const settingsHtml = evalInApp(`renderSettingsView()`);
  assert.ok(settingsHtml.includes('id="open-feedback-bug-btn"'));
  assert.ok(settingsHtml.includes('id="open-feedback-suggestion-btn"'));

  const modalHtml = evalInApp(`state.showFeedbackModal = true; renderFeedbackModalHtml();`);
  assert.ok(modalHtml.includes('role="dialog"'));
  assert.ok(modalHtml.includes('aria-modal="true"'));
  assert.ok(modalHtml.includes('id="close-feedback-modal-btn"'));
  assert.ok(modalHtml.includes('id="feedback-include-diag-toggle"'));
});

// ============================================================================
// 31. Album Latest Prices: Live eBay API, Discogs Search Fallback, Resilience & Client Cache
// ============================================================================
test("prices.mjs supports live eBay Browse API, Discogs search fallback, graceful error resilience, and client live rendering", async () => {
  const { default: pricesHandler } = await import("../netlify/functions/prices.mjs");
  const origFetch = globalThis.fetch;
  const prevEbayId = process.env.EBAY_CLIENT_ID;
  const prevEbaySec = process.env.EBAY_CLIENT_SECRET;

  try {
    // 1. Live eBay Browse API + Discogs fallback search (when releaseId is omitted)
    process.env.EBAY_CLIENT_ID = "ebay-test-id";
    process.env.EBAY_CLIENT_SECRET = "ebay-test-secret";

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("api.discogs.com/database/search")) {
        return new Response(JSON.stringify({
          results: [{ id: 888777, title: "Fleetwood Mac - Rumours" }]
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("api.discogs.com/marketplace/stats/888777")) {
        return new Response(JSON.stringify({
          lowest_price: { value: 24.5, currency: "USD" },
          num_for_sale: 95
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("api.ebay.com/identity/v1/oauth2/token")) {
        return new Response(JSON.stringify({ access_token: "ebay-live-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.includes("api.ebay.com/buy/browse/v1/item_summary/search")) {
        assert.equal(opts.headers?.Authorization, "Bearer ebay-live-token");
        return new Response(JSON.stringify({
          total: 42,
          itemSummaries: [
            { price: { value: "27.99", currency: "USD" }, itemWebUrl: "https://www.ebay.com/itm/123456789" }
          ]
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("turntablelab.com/search/suggest.json")) {
        return new Response(JSON.stringify({ resources: { results: { products: [] } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response("{}", { status: 404 });
    };

    const res1 = await pricesHandler(new Request("https://endgroove.netlify.app/.netlify/functions/prices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist: "Fleetwood Mac", title: "Rumours" })
    }));
    assert.equal(res1.status, 200);
    const data1 = await res1.json();
    assert.equal(data1.discogs.lowestPrice, "$24.50", "Discogs search fallback should resolve release and lowest price");
    assert.equal(data1.discogs.numForSale, 95);
    assert.equal(data1.ebay.live, true);
    assert.equal(data1.ebay.lowestPrice, "$27.99");
    assert.equal(data1.ebay.listingCount, 42);
    assert.equal(data1.ebay.url, "https://www.ebay.com/itm/123456789");

    // 2. Upstream outage resilience: returns 200 with clean search links and never fabricates numeric prices
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    globalThis.fetch = async () => new Response("Service Unavailable", { status: 503 });

    const res2 = await pricesHandler(new Request("https://endgroove.netlify.app/.netlify/functions/prices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist: "Pink Floyd", title: "The Dark Side of the Moon", releaseId: "12345" })
    }));
    assert.equal(res2.status, 200);
    const data2 = await res2.json();
    assert.equal(data2.ok, true);
    assert.equal(data2.discogs.lowestPrice, "", "Must not fabricate Discogs price when upstream fails");
    assert.equal(data2.ebay.lowestPrice, "", "Must not fabricate eBay price when unconfigured");
    assert.equal(data2.retailers.length, 5, "Must always include all 5 major vinyl retailers");
    for (const r of data2.retailers) {
      assert.ok(r.url && r.url.startsWith("https://"), `Retailer ${r.name} must have a valid HTTPS URL`);
    }

    // 3. Client loadAlbumPrices() fetches live payload, caches it, and renders live prices on Album Story view
    let priceCalls = 0;
    const { evalInApp } = createClientHarness({ seedTestFixtures: true, 
      fetchHandler: async (url) => {
        if (String(url).includes("/.netlify/functions/prices")) {
          priceCalls++;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              checkedAt: Date.now(),
              discogs: { name: "Discogs Marketplace", live: true, lowestPrice: "$31.00", numForSale: 210, statusText: "210 copies for sale", url: "https://www.discogs.com/sell/release/249504" },
              ebay: { name: "eBay Vinyl", live: true, lowestPrice: "$28.50", listingCount: 19, url: "https://www.ebay.com/itm/999", soldUrl: "https://www.ebay.com/sch/176985/i.html?LH_Sold=1" },
              amazon: { name: "Amazon Vinyl", live: false, lowestPrice: "", url: "https://www.amazon.com/s?k=Miles+Davis+Kind+of+Blue+vinyl" },
              retailers: [
                { id: "turntablelab", name: "Turntable Lab", live: true, price: "$33.95", inStock: true, statusText: "$33.95 · In stock", url: "https://www.turntablelab.com/products/kob" },
                { id: "roughtrade", name: "Rough Trade", live: false, price: "", url: "https://www.roughtrade.com/en-us/search?q=Kind+of+Blue" }
              ]
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });

    evalInApp(`addSampleClassicsToCrate(["kind-of-blue"]); state.selectedAlbumId = "kind-of-blue"; state.activeTab = "story"; state.storySection = "pressing";`);
    await evalInApp(`loadAlbumPrices("kind-of-blue")`);
    assert.equal(priceCalls, 1, "First loadAlbumPrices should fetch from prices function");

    // Second call without force uses 5-minute cache
    await evalInApp(`loadAlbumPrices("kind-of-blue")`);
    assert.equal(priceCalls, 1, "Cached loadAlbumPrices must not re-fetch within TTL");

    // Force refresh re-fetches
    await evalInApp(`loadAlbumPrices("kind-of-blue", { force: true })`);
    assert.equal(priceCalls, 2, "Force refresh must re-fetch live prices");

    const storyHtml = evalInApp(`renderStoryView()`);
    assert.ok(storyHtml.includes("$31.00"), "Album prices card must render live Discogs lowest price");
    assert.ok(storyHtml.includes("210"), "Album prices card must render Discogs copies for sale count");
    assert.ok(storyHtml.includes("$28.50"), "Album prices card must render live eBay price");
    assert.ok(storyHtml.includes("$33.95"), "Album prices card must render live Turntable Lab price");
  } finally {
    globalThis.fetch = origFetch;
    if (prevEbayId === undefined) delete process.env.EBAY_CLIENT_ID; else process.env.EBAY_CLIENT_ID = prevEbayId;
    if (prevEbaySec === undefined) delete process.env.EBAY_CLIENT_SECRET; else process.env.EBAY_CLIENT_SECRET = prevEbaySec;
  }
});
// ============================================================================
// 32. Non-Prod Branch Deploys & Deploy Previews Isolate Netlify Blobs from Prod
// ============================================================================
test("resolveBlobStoreName preserves production store names and isolates branch deploys and deploy previews", async () => {
  const { resolveBlobStoreName } = await import("../netlify/functions/lib/blob-store.mjs");

  // Production URLs (default Netlify site & custom domain) keep exact original store names
  assert.equal(
    resolveBlobStoreName("endgroove-users", { reqUrl: "https://endgroove.netlify.app/.netlify/functions/auth", env: {} }),
    "endgroove-users"
  );
  assert.equal(
    resolveBlobStoreName("endgroove-shelves", { reqUrl: "https://endgroove.app/.netlify/functions/shelf", env: { CONTEXT: "production", BRANCH: "main" } }),
    "endgroove-shelves"
  );

  // Branch deploy detected from live Netlify subdomain (works even if CONTEXT/BRANCH env vars are absent at runtime)
  assert.equal(
    resolveBlobStoreName("endgroove-users", { reqUrl: "https://dev--endgroove.netlify.app/.netlify/functions/auth", env: {} }),
    "endgroove-users--branch-dev"
  );
  assert.equal(
    resolveBlobStoreName("endgroove-shelves", { reqUrl: "https://staging-v2--endgroove.netlify.app/.netlify/functions/shelf", env: {} }),
    "endgroove-shelves--branch-staging-v2"
  );

  // PR Deploy Preview detected from live Netlify subdomain
  assert.equal(
    resolveBlobStoreName("endgroove-social-feed", { reqUrl: "https://deploy-preview-42--endgroove.netlify.app/.netlify/functions/social", env: {} }),
    "endgroove-social-feed--pr-42"
  );

  // Fallback to Netlify CONTEXT / BRANCH / REVIEW_ID env vars when custom branch domain is used
  assert.equal(
    resolveBlobStoreName("endgroove-users", { reqUrl: "https://staging.endgroove.app/.netlify/functions/auth", env: { CONTEXT: "branch-deploy", BRANCH: "feature/vinyl-prices" } }),
    "endgroove-users--branch-feature-vinyl-prices"
  );
  assert.equal(
    resolveBlobStoreName("endgroove-users", { reqUrl: "https://preview.endgroove.app/.netlify/functions/auth", env: { CONTEXT: "deploy-preview", REVIEW_ID: "19" } }),
    "endgroove-users--pr-19"
  );

  // Optional explicit override via ENDGROOVE_BLOB_NAMESPACE
  assert.equal(
    resolveBlobStoreName("endgroove-shelves", { reqUrl: "https://endgroove.netlify.app/.netlify/functions/shelf", env: { ENDGROOVE_BLOB_NAMESPACE: "qa-sandbox" } }),
    "endgroove-shelves--qa-sandbox"
  );
});

test("Branch deploy writes across auth.mjs, shelf.mjs, and social.mjs never touch production Blob stores", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const { handleShelfRequest } = await import("../netlify/functions/shelf.mjs");
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");

  const storesByName = new Map();
  const storeFactory = (name) => {
    if (!storesByName.has(name)) {
      const m = new Map();
      storesByName.set(name, {
        _map: m,
        async get(k) { return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null; },
        async setJSON(k, v) { m.set(k, JSON.parse(JSON.stringify(v))); }
      });
    }
    return storesByName.get(name);
  };

  // Seed production user + shelf + social post
  await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "prod@example.com", password: "prod-password-123", nickname: "ProdUser" })
  }), { storeFactory });

  await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=lena", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname: "Prod Lena", profilePublic: true, crateIds: ["kind-of-blue"] })
  }), { storeFactory });

  await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "share", username: "lena", nickname: "Prod Lena", album: { id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis" }, note: "Prod note" })
  }), { storeFactory });

  // Now perform destructive/conflicting writes from a non-prod branch deploy (dev--endgroove.netlify.app)
  await handleAuthRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "prod@example.com", password: "dev-password-999", nickname: "DevUser" })
  }), { storeFactory });

  await handleShelfRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/shelf?user=lena", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname: "Dev Lena", profilePublic: true, crateIds: [] })
  }), { storeFactory });

  await handleSocialRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "share", username: "lena", nickname: "Dev Lena", album: { id: "rumours", title: "Rumours", artist: "Fleetwood Mac" }, note: "Dev test post" })
  }), { storeFactory });

  // Verify separate branch-scoped stores were created
  assert.ok(storesByName.has("endgroove-users"), "Prod users store should exist");
  assert.ok(storesByName.has("endgroove-users--branch-dev"), "Dev branch users store should be isolated");
  assert.ok(storesByName.has("endgroove-shelves--branch-dev"), "Dev branch shelves store should be isolated");
  assert.ok(storesByName.has("endgroove-social-feed--branch-dev"), "Dev branch social feed store should be isolated");

  // Verify production shelf and feed are completely untouched!
  const prodShelfRes = await handleShelfRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=lena"),
    { storeFactory }
  );
  const prodShelf = await prodShelfRes.json();
  assert.equal(prodShelf.nickname, "Prod Lena");
  assert.deepEqual(prodShelf.crateIds, ["kind-of-blue"], "Dev branch empty shelf must NOT overwrite prod shelf");

  const prodFeedRes = await handleSocialRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/social?action=feed"),
    { storeFactory }
  );
  const prodFeed = await prodFeedRes.json();
  assert.equal(prodFeed.posts.length, 1);
  assert.equal(prodFeed.posts[0].note, "Prod note", "Dev social post must NOT leak into prod feed");

  // Verify dev branch reads its own isolated shelf and feed
  const devFeedRes = await handleSocialRequest(
    new Request("https://dev--endgroove.netlify.app/.netlify/functions/social?action=feed"),
    { storeFactory }
  );
  const devFeed = await devFeedRes.json();
  assert.equal(devFeed.posts.length, 1);
  assert.equal(devFeed.posts[0].note, "Dev test post");
});
// ============================================================================
// 33. Netlify Identity: Auto-Detection, Native Google OAuth, Signup & Invite-Only
// ============================================================================
test("auth.mjs integrates with Netlify Identity for provider discovery, native Google OAuth, and email signup flows", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const { clearIdentitySettingsCache } = await import("../netlify/functions/lib/netlify-identity.mjs");
  clearIdentitySettingsCache();

  const origin = "https://endgroove-id.netlify.app";
  const prevGid = process.env.GOOGLE_CLIENT_ID;
  const prevGsec = process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;

  try {
    let mockSettings = { autoconfirm: false, disable_signup: false, external: { email: true, google: true } };
    const mockFetch = async (url, opts = {}) => {
      const u = String(url);
      if (u === `${origin}/.netlify/identity/settings`) {
        return new Response(JSON.stringify(mockSettings), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u === `${origin}/.netlify/identity/signup`) {
        const body = JSON.parse(opts.body);
        assert.equal(body.data.nickname, "VinylKate");
        assert.equal(body.data.full_name, "VinylKate");
        return new Response(JSON.stringify({
          id: "nid-user-1",
          email: body.email,
          confirmed_at: mockSettings.autoconfirm ? new Date().toISOString() : null,
          app_metadata: { provider: "email", roles: ["collector"] },
          user_metadata: body.data
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u === `${origin}/.netlify/identity/token`) {
        return new Response(JSON.stringify({
          access_token: "nid-jwt-abc",
          refresh_token: "nid-ref-xyz",
          expires_in: 3600
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u === `${origin}/.netlify/identity/user`) {
        return new Response(JSON.stringify({
          id: "nid-user-1",
          email: "kate@example.com",
          confirmed_at: new Date().toISOString(),
          app_metadata: { provider: "email", roles: ["collector"] },
          user_metadata: { full_name: "VinylKate", nickname: "VinylKate", handle: "vinylkate", avatar_url: "" }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    };

    // 1. GET ?action=providers detects Netlify Identity + native Google external provider
    const provRes = await handleAuthRequest(
      new Request(`${origin}/.netlify/functions/auth?action=providers`),
      { fetchImpl: mockFetch }
    );
    const provData = await provRes.json();
    assert.equal(provData.identity.enabled, true);
    assert.equal(provData.identity.google, true);
    assert.equal(provData.providers.google, true);

    // 2. Google OAuth start redirects to Netlify Identity's native Google authorize endpoint
    const gStart = await handleAuthRequest(
      new Request(`${origin}/.netlify/functions/auth?action=start&provider=google`),
      { fetchImpl: mockFetch }
    );
    assert.equal(gStart.status, 302);
    assert.equal(gStart.headers.get("Location"), `${origin}/.netlify/identity/authorize?provider=google`);

    // 3. Signup with confirmation required returns confirmationRequired: true
    const confirmSignup = await handleAuthRequest(
      new Request(`${origin}/.netlify/functions/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "signup", email: "kate@example.com", password: "vinyl-password-123", nickname: "VinylKate" })
      }),
      { fetchImpl: mockFetch }
    );
    assert.equal(confirmSignup.status, 201);
    const csData = await confirmSignup.json();
    assert.equal(csData.confirmationRequired, true);
    assert.equal(csData.managedBy, "netlify-identity");

    // 4. Signup with autoconfirm immediately logs in via /token and returns JWT + roles
    clearIdentitySettingsCache();
    mockSettings = { autoconfirm: true, disable_signup: false, external: { email: true, google: true } };
    const autoSignup = await handleAuthRequest(
      new Request(`${origin}/.netlify/functions/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "signup", email: "kate@example.com", password: "vinyl-password-123", nickname: "VinylKate" })
      }),
      { fetchImpl: mockFetch }
    );
    assert.equal(autoSignup.status, 201);
    const asData = await autoSignup.json();
    assert.equal(asData.token, "nid-jwt-abc");
    assert.equal(asData.refreshToken, "nid-ref-xyz");
    assert.equal(asData.user.managedBy, "netlify-identity");
    assert.deepEqual(asData.user.roles, ["collector"]);

    // 5. Invite-only mode (disable_signup: true) rejects open signup with 403
    clearIdentitySettingsCache();
    mockSettings = { autoconfirm: false, disable_signup: true, external: { email: true } };
    const inviteOnlyRes = await handleAuthRequest(
      new Request(`${origin}/.netlify/functions/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "signup", email: "stranger@example.com", password: "vinyl-password-123" })
      }),
      { fetchImpl: mockFetch }
    );
    assert.equal(inviteOnlyRes.status, 403);
  } finally {
    clearIdentitySettingsCache();
    if (prevGid !== undefined) process.env.GOOGLE_CLIENT_ID = prevGid;
    if (prevGsec !== undefined) process.env.GOOGLE_CLIENT_SECRET = prevGsec;
  }
});

// ============================================================================
// 34. Netlify Identity: JWT Refresh, Metadata Profile Sync, Recovery & Verify
// ============================================================================
test("auth.mjs supports Netlify Identity JWT verification/refresh, user_metadata updates, password recovery, and token verify", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const origin = "https://endgroove-id2.netlify.app";
  const identitySettings = { enabled: true, autoconfirm: true, disableSignup: false, external: { email: true, google: true } };

  let storedMeta = { full_name: "Old Nick", nickname: "Old Nick", handle: "oldnick", avatar_url: "" };
  let logoutCalled = false;
  let recoverEmail = "";

  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    const authHdr = (opts.headers && (opts.headers.Authorization || opts.headers.authorization)) || "";

    if (u === `${origin}/.netlify/identity/user` && (!opts.method || opts.method === "GET")) {
      if (authHdr === "Bearer expired-jwt") {
        return new Response(JSON.stringify({ msg: "Token expired" }), { status: 401 });
      }
      if (authHdr === "Bearer fresh-jwt" || authHdr === "Bearer verified-jwt") {
        return new Response(JSON.stringify({
          id: "nid-42",
          email: "lena@example.com",
          confirmed_at: "2026-12-01T00:00:00Z",
          app_metadata: { provider: "email", roles: ["admin"] },
          user_metadata: storedMeta
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 401 });
    }

    if (u === `${origin}/.netlify/identity/user` && opts.method === "PUT") {
      assert.equal(authHdr, "Bearer fresh-jwt");
      const body = JSON.parse(opts.body);
      if (body.data) storedMeta = { ...storedMeta, ...body.data };
      return new Response(JSON.stringify({
        id: "nid-42",
        email: "lena@example.com",
        confirmed_at: "2026-12-01T00:00:00Z",
        app_metadata: { provider: "email", roles: ["admin"] },
        user_metadata: storedMeta
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (u === `${origin}/.netlify/identity/token`) {
      assert.ok(String(opts.body).includes("grant_type=refresh_token"));
      return new Response(JSON.stringify({
        access_token: "fresh-jwt",
        refresh_token: "fresh-refresh"
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (u === `${origin}/.netlify/identity/recover`) {
      recoverEmail = JSON.parse(opts.body).email;
      return new Response("{}", { status: 200 });
    }

    if (u === `${origin}/.netlify/identity/verify`) {
      const body = JSON.parse(opts.body);
      assert.equal(body.token, "tok-invite-777");
      return new Response(JSON.stringify({
        access_token: "fresh-jwt",
        refresh_token: "fresh-refresh"
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (u === `${origin}/.netlify/identity/logout`) {
      logoutCalled = true;
      return new Response(null, { status: 204 });
    }

    return new Response("{}", { status: 404 });
  };

  // 1. Expired JWT auto-refreshes via refreshToken on action: "me"
  const meRes = await handleAuthRequest(
    new Request(`${origin}/.netlify/functions/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer expired-jwt" },
      body: JSON.stringify({ action: "me", refreshToken: "old-refresh" })
    }),
    { fetchImpl: mockFetch, identitySettings }
  );
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.token, "fresh-jwt");
  assert.equal(meData.user.managedBy, "netlify-identity");
  assert.deepEqual(meData.user.roles, ["admin"]);

  // 2. updateProfile writes nickname & avatar_url into Netlify Identity user_metadata
  const updRes = await handleAuthRequest(
    new Request(`${origin}/.netlify/functions/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer fresh-jwt" },
      body: JSON.stringify({ action: "updateProfile", nickname: "Spin Master", avatarUrl: "https://example.com/avatar.png" })
    }),
    { fetchImpl: mockFetch, identitySettings }
  );
  assert.equal(updRes.status, 200);
  const updData = await updRes.json();
  assert.equal(updData.user.nickname, "Spin Master");
  assert.equal(updData.user.avatarUrl, "https://example.com/avatar.png");
  assert.equal(storedMeta.full_name, "Spin Master");

  // 3. Password recovery triggers Netlify Identity /recover
  const recRes = await handleAuthRequest(
    new Request(`${origin}/.netlify/functions/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "recover", email: "lena@example.com" })
    }),
    { fetchImpl: mockFetch, identitySettings }
  );
  assert.equal(recRes.status, 200);
  assert.equal(recoverEmail, "lena@example.com");

  // 4. Invite / recovery verify sets new password & nickname and signs user in
  const verRes = await handleAuthRequest(
    new Request(`${origin}/.netlify/functions/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "verify", type: "invite", token: "tok-invite-777", password: "new-password-123", nickname: "Invited Collector" })
    }),
    { fetchImpl: mockFetch, identitySettings }
  );
  assert.equal(verRes.status, 200);
  const verData = await verRes.json();
  assert.equal(verData.user.nickname, "Invited Collector");
  assert.equal(verData.token, "fresh-jwt");

  // 5. Logout revokes Netlify Identity JWT
  const outRes = await handleAuthRequest(
    new Request(`${origin}/.netlify/functions/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer fresh-jwt" },
      body: JSON.stringify({ action: "logout" })
    }),
    { fetchImpl: mockFetch, identitySettings }
  );
  assert.equal(outRes.status, 200);
  assert.equal(logoutCalled, true);
});

// ============================================================================
// 35. Apple & Facebook OAuth Mirroring into Netlify Identity Admin Users
// ============================================================================
test("syncOAuthUserToNetlifyIdentity mirrors Apple & Facebook OAuth users into Netlify Identity dashboard", async () => {
  const { syncOAuthUserToNetlifyIdentity } = await import("../netlify/functions/lib/netlify-identity.mjs");

  const identityUsers = [];
  const fakeAdmin = {
    async listUsers() { return identityUsers; },
    async createUser({ email, password, data }) {
      assert.ok(password && password.length >= 16, "Generated internal password must be high-entropy");
      const created = {
        id: `nid_${identityUsers.length + 1}`,
        email,
        user_metadata: data.user_metadata,
        app_metadata: data.app_metadata
      };
      identityUsers.push(created);
      return created;
    },
    async updateUser(id, updates) {
      const target = identityUsers.find(u => u.id === id);
      Object.assign(target, {
        user_metadata: updates.user_metadata || target.user_metadata,
        app_metadata: updates.app_metadata || target.app_metadata
      });
      return target;
    }
  };

  // First sign-in with Apple creates user in Netlify Identity
  const first = await syncOAuthUserToNetlifyIdentity(
    { email: "applefan@icloud.com", nickname: "AppleDigger", handle: "appledigger", provider: "apple", avatarUrl: "" },
    { adminClient: fakeAdmin }
  );
  assert.equal(first.synced, true);
  assert.equal(first.action, "created");
  assert.equal(identityUsers.length, 1);
  assert.equal(identityUsers[0].user_metadata.nickname, "AppleDigger");
  assert.deepEqual(identityUsers[0].app_metadata.external_providers, ["apple"]);

  // Subsequent sign-in or profile edit updates existing Netlify Identity user without duplicating
  const second = await syncOAuthUserToNetlifyIdentity(
    { email: "applefan@icloud.com", nickname: "VinylBoss", handle: "appledigger", provider: "facebook", avatarUrl: "https://example.com/pic.jpg" },
    { adminClient: fakeAdmin }
  );
  assert.equal(second.synced, true);
  assert.equal(second.action, "updated");
  assert.equal(identityUsers.length, 1, "Must update existing Netlify Identity user by email");
  assert.equal(identityUsers[0].user_metadata.nickname, "VinylBoss");
  assert.equal(identityUsers[0].user_metadata.avatar_url, "https://example.com/pic.jpg");
  assert.deepEqual(identityUsers[0].app_metadata.external_providers, ["apple", "facebook"]);
});

// ============================================================================
// 36. Client Netlify Identity Callbacks, Forgot Password, Invite & Settings Badges
// ============================================================================
test("Client handles Netlify Identity #recovery_token, #invite_token, #access_token, Forgot Password, and Settings Identity badges", async () => {
  const { evalInApp } = createClientHarness({
    fetchHandler: async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : {};
      if (String(url).includes("/.netlify/functions/auth")) {
        if (body.action === "recover") {
          return { ok: true, status: 200, json: async () => ({ ok: true, message: "Reset link sent!" }) };
        }
        if (body.action === "me") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              token: body.token,
              refreshToken: body.refreshToken,
              user: {
                id: "nid-99",
                email: "google@example.com",
                nickname: "Google Digger",
                handle: "googledigger",
                provider: "google",
                roles: ["admin"],
                managedBy: "netlify-identity"
              }
            })
          };
        }
        if (body.action === "verify") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              token: "verified-jwt",
              refreshToken: "verified-ref",
              user: {
                id: "nid-100",
                email: "invited@example.com",
                nickname: body.nickname || "New Member",
                handle: "newmember",
                provider: "email",
                roles: ["collector"],
                managedBy: "netlify-identity"
              }
            })
          };
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  // 1. Forgot Password mode renders reset email form and calls action: "recover"
  const signinHtml = evalInApp(`state.showAuthModal = true; state.authPanelMode = "signin"; renderAuthModalHtml();`);
  assert.ok(signinHtml.includes('id="auth-forgot-password-btn"'), "Sign-in form must include Forgot password? button");

  const recHtml = evalInApp(`state.authPanelMode = "recover"; renderAuthModalHtml();`);
  assert.ok(recHtml.includes("Send Password Reset Email"), "Recover mode must render reset email CTA");

  const recRes = await evalInApp(`requestPasswordRecovery("lena@example.com")`);
  assert.equal(recRes.ok, true);
  assert.equal(evalInApp(`state.authInfoNotice`), "Reset link sent!");

  // 2. #invite_token hash opens Accept Invite modal with nickname & password inputs
  evalInApp(`window.location.hash = "#invite_token=inv-abc-123"; handleAuthOAuthHash();`);
  assert.equal(evalInApp(`state.authActionType`), "invite");
  assert.equal(evalInApp(`state.authActionToken`), "inv-abc-123");
  const inviteHtml = evalInApp(`renderAuthModalHtml()`);
  assert.ok(inviteHtml.includes('id="identity-token-form"'));
  assert.ok(inviteHtml.includes("Accept Invite & Sign In"));

  const compRes = await evalInApp(`completeIdentityTokenAuth({ type: "invite", token: "inv-abc-123", password: "secure-password-1", nickname: "Crate Pal" })`);
  assert.equal(compRes.ok, true);
  assert.equal(evalInApp(`state.authUser.nickname`), "Crate Pal");
  assert.equal(evalInApp(`state.authUser.managedBy`), "netlify-identity");

  // 3. Settings -> Accounts displays Netlify Identity badge + user role pill
  const settingsHtml = evalInApp(`renderSettingsView()`);
  assert.ok(settingsHtml.includes('id="settings-identity-badges"'), "Settings must display Netlify Identity management badge");
  assert.ok(settingsHtml.includes("Netlify Identity"));
  assert.ok(settingsHtml.includes("collector"), "Settings must display assigned Netlify Identity role badge");

  // 4. #recovery_token hash opens Set New Password modal
  evalInApp(`signOutUser(); window.location.hash = "#recovery_token=rec-xyz-999"; handleAuthOAuthHash();`);
  assert.equal(evalInApp(`state.authActionType`), "recovery");
  const recoveryHtml = evalInApp(`renderAuthModalHtml()`);
  assert.ok(recoveryHtml.includes("Save New Password"));
});
// ============================================================================
// 19. Load Full Story Resilience (Active Gemini Models, Thought Filtering, Wikipedia Fallback & Visible Notices)
// ============================================================================
test("Load Full Story: identify.mjs uses active Gemini 3.5 Flash-Lite, skips thought parts, and falls back on 404", async () => {
  const { default: identifyHandler } = await import(path.join(ROOT, "netlify/functions/identify.mjs"));
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "mock-gemini-key";

  const calledModels = [];
  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes("generativelanguage.googleapis.com")) {
      const m = urlStr.match(/\/models\/([^:]+):generateContent/);
      if (m) calledModels.push(m[1]);
      // Simulate first model returning 404 (deprecated/unavailable) -> must auto-fallback to next model
      if (m && m[1] === "gemini-3.5-flash-lite") {
        return new Response(JSON.stringify({ error: { message: "Model temporarily unavailable" } }), { status: 404 });
      }
      // Return a thought:true part BEFORE the actual JSON text part (common on Gemini thinking models)
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: "Let me plan the JSON fields carefully..." },
              {
                text: "```json\n" + JSON.stringify({
                  artist: "Talk Talk",
                  title: "Spirit of Eden",
                  year: "1988",
                  label: "Parlophone",
                  catalogNo: "PCSD 105",
                  genre: "Post-Rock",
                  tagline: "Recorded in near-total darkness at Wessex Sound Studios.",
                  story: ["Mark Hollis and Tim Friese-Greene improvised for months in a darkened London studio."],
                  sessionFacts: [{ label: "Studio", value: "Wessex Sound Studios, London" }],
                  historicalImportance: "Widely cited as a foundational milestone of post-rock.",
                  titleOrigin: "Evokes spiritual stillness and organic improvisation.",
                  genreInfluence: "Inspired Radiohead, Bark Psychosis, and Sigur Ros.",
                  recordingNotes: "Engineered by Phill Brown with vintage tube microphones.",
                  personnel: [{ name: "Mark Hollis", role: "Vocals", note: "Composer & lyricist" }],
                  tracks: [{ side: "A1", title: "The Rainbow", length: "9:05" }],
                  bestPressings: [{ name: "1988 UK Parlophone PCSD 105", note: "Original UK analog lacquer." }],
                  ratings: { historic: { score: 9.8, note: "Landmark album." }, audiophile: { score: 9.6, note: "Extraordinary dynamic range." } },
                  pressing: { editionName: "1988 UK Original LP", runoutSample: "PCSD 105 A-1", plants: "EMI Hayes", country: "UK", hallmarks: ["Textured sleeve"], marketRange: "$55-$140", versionsCount: "60+ versions" },
                  similarAlbums: [{ artist: "Talk Talk", title: "Laughing Stock", year: "1991", reason: "Direct sonic successor." }]
                }) + "\n```"
              }
            ]
          }
        }]
      }), { status: 200 });
    }
    if (urlStr.includes("itunes.apple.com")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "story", artist: "Talk Talk", title: "Spirit of Eden", year: "1988", releaseId: "554433", language: "en" })
    });
    const res = await identifyHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.deepEqual(calledModels, ["gemini-3.5-flash-lite", "gemini-3.8-flash"], "Must try gemini-3.5-flash-lite first and auto-fallback to gemini-3.8-flash");
    assert.equal(data.model, "gemini-3.8-flash");
    assert.ok(!calledModels.includes("gemini-2.5-flash"), "Must not call deprecated gemini-2.5-flash");
    assert.ok(data.album.story[0].includes("Mark Hollis"), "Must skip thought:true part and parse fenced JSON cleanly");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  }
});

test("Load Full Story: identify.mjs story mode falls back cleanly to Wikipedia + Discogs when GEMINI_API_KEY is unset", async () => {
  const { default: identifyHandler } = await import(path.join(ROOT, "netlify/functions/identify.mjs"));
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes("wikipedia.org/w/api.php") && urlStr.includes("list=search")) {
      return new Response(JSON.stringify({
        query: { search: [{ title: "Loveless (album)", snippet: "Loveless is the second studio album by My Bloody Valentine." }] }
      }), { status: 200 });
    }
    if (urlStr.includes("wikipedia.org/w/api.php") && urlStr.includes("prop=extracts")) {
      return new Response(JSON.stringify({
        query: {
          pages: {
            "12345": {
              title: "Loveless (album)",
              fullurl: "https://en.wikipedia.org/wiki/Loveless_(album)",
              extract: "Loveless is the second studio album by the Irish-English rock band My Bloody Valentine, released on 4 November 1991 by Creation Records.\n\nThe album was recorded between February 1989 and September 1991 across nineteen studios with frontman Kevin Shields leading exhaustive analog guitar experiments."
            }
          }
        }
      }), { status: 200 });
    }
    if (urlStr.includes("api.discogs.com/releases/778899")) {
      return new Response(JSON.stringify({
        year: 1991,
        country: "UK",
        labels: [{ name: "Creation Records", catno: "CRELP 060" }],
        genres: ["Rock"],
        styles: ["Shoegaze"],
        notes: "Cut at The Townhouse by Kevin Metcalfe.",
        tracklist: [{ position: "A1", title: "Only Shallow", duration: "4:17" }],
        extraartists: [{ name: "Kevin Shields", role: "Producer" }],
        identifiers: [{ type: "Matrix / Runout", value: "CRELP 060 A1 MPO" }],
        lowest_price: 95.0,
        num_for_sale: 18,
        community: { rating: { average: 4.78 } }
      }), { status: 200 });
    }
    if (urlStr.includes("itunes.apple.com")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  try {
    // 1. Story mode succeeds via Wikipedia + Discogs fallback without GEMINI_API_KEY
    const storyReq = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "story", artist: "My Bloody Valentine", title: "Loveless", year: "1991", releaseId: "778899", language: "en" })
    });
    const storyRes = await identifyHandler(storyReq);
    assert.equal(storyRes.status, 200);
    const storyData = await storyRes.json();
    assert.equal(storyData.ok, true);
    assert.equal(storyData.storySource, "wikipedia+discogs");
    assert.ok(storyData.notice.includes("Wikipedia & Discogs"), "Must return a clear fallback notice");
    assert.ok(storyData.album.story[0].includes("Creation Records"), "Story must include Wikipedia album history");
    assert.equal(storyData.album.tracks[0].title, "Only Shallow");

    // 2. Photo identify mode still requires GEMINI_API_KEY (501)
    const scanReq = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "identify", imageBase64: "AAAA" })
    });
    const scanRes = await identifyHandler(scanReq);
    assert.equal(scanRes.status, 501);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  }
});

test("Load Full Story: client handles cloud errors gracefully with browser Wikipedia fallback and visible status notice", async () => {
  const { evalInApp } = createClientHarness({
    fetchHandler: async (url) => {
      const urlStr = String(url);
      if (urlStr === "/.netlify/functions/discogs") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            release: {
              tracks: [{ side: "A1", title: "Teardrop", length: "5:29" }],
              personnel: [{ name: "Elizabeth Fraser", role: "Vocals", note: "Lead vocal on Teardrop" }],
              country: "UK",
              released: "1998",
              notes: "Recorded at Massive Attack & Christchurch Studios, Bristol.",
              identifiers: ["Matrix / Runout: WBR LP 4 A-1"],
              lowestPrice: "$34.00",
              numForSale: 27,
              communityRating: 4.65
            }
          })
        };
      }
      if (urlStr === "/.netlify/functions/identify") {
        return {
          ok: false,
          status: 502,
          json: async () => ({ ok: false, error: "Gemini quota exceeded" })
        };
      }
      if (urlStr.includes("wikipedia.org/w/api.php") && urlStr.includes("list=search")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            query: { search: [{ title: "Mezzanine (album)", snippet: "Mezzanine is the third studio album by Massive Attack." }] }
          })
        };
      }
      if (urlStr.includes("wikipedia.org/w/api.php") && urlStr.includes("prop=extracts")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            query: {
              pages: {
                "99": {
                  title: "Mezzanine (album)",
                  extract: "Mezzanine is the third studio album by English electronic music group Massive Attack, released on 20 April 1998 by Circa and Virgin Records."
                }
              }
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  // Seed an imported album
  evalInApp(`
    ALBUMS["discogs-5050"] = normalizeAlbum({
      id: "discogs-5050",
      title: "Mezzanine",
      artist: "Massive Attack",
      year: "1998",
      label: "Virgin",
      catalogNo: "WBR LP 4",
      discogs: { releaseId: "5050" },
      isDiscogsImport: true,
      storyLoaded: false
    });
    state.selectedAlbumId = "discogs-5050";
    state.activeTab = "story";
    state.storySection = "story";
  `);

  await evalInApp(`loadFullStoryForAlbum("discogs-5050", true)`);

  const alb = evalInApp(`ALBUMS["discogs-5050"]`);
  assert.equal(alb.storyLoaded, true, "Album must be marked storyLoaded=true after Wikipedia+Discogs fallback");
  assert.ok(alb.story[0].includes("Massive Attack"), "Wikipedia extract must populate story text");
  assert.equal(alb.tracks[0].title, "Teardrop", "Discogs release tracklist must still merge cleanly");

  const storyHtml = evalInApp(`renderStoryView()`);
  assert.ok(storyHtml.includes("Refresh Story"), "Button should transition from Load Full Story to Refresh Story");
  assert.ok(storyHtml.includes('id="story-status-notice"'), "Visible status notice must explain the fallback");
  assert.ok(storyHtml.includes("Gemini quota exceeded"), "Notice must surface the underlying cloud error rather than failing silently");
});
// ============================================================================
// 20. Live Camera-in-Viewfinder (getUserMedia, Mode Guides & Hints, Cleanup & Fallback)
// ============================================================================
test("Live Camera Viewfinder: streams rear camera video into viewfinder with mode-specific guides, live hints, and torch/flip controls", async () => {
  const { evalInApp, ctx } = createClientHarness();
  evalInApp(`state.activeTab = "scan";`);

  let requestedConstraints = null;
  let trackStopped = false;
  let torchApplied = null;
  const mockTrack = {
    stop() { trackStopped = true; },
    getCapabilities() { return { torch: true }; },
    async applyConstraints(c) { torchApplied = c; }
  };
  const mockStream = {
    getTracks() { return [mockTrack]; },
    getVideoTracks() { return [mockTrack]; }
  };

  ctx.navigator.mediaDevices = {
    async getUserMedia(constraints) {
      requestedConstraints = constraints;
      return mockStream;
    }
  };

  // Start live camera
  const started = await evalInApp(`startLiveCamera()`);
  assert.equal(started, true, "startLiveCamera() must succeed when getUserMedia resolves");
  assert.equal(requestedConstraints.video.facingMode.ideal, "environment", "Must default to rear iPhone camera (environment)");
  assert.equal(requestedConstraints.audio, false, "Must not request microphone audio");
  assert.equal(evalInApp(`state.cameraLive`), true);
  assert.equal(evalInApp(`state.cameraTorchSupported`), true);

  // Cover mode live viewfinder HTML
  const coverLiveHtml = evalInApp(`state.scanMode = "cover"; renderScanView();`);
  assert.ok(coverLiveHtml.includes('<video id="live-camera-video" autoplay playsinline muted'), "Live video element must include autoplay playsinline muted for iOS Safari");
  assert.ok(coverLiveHtml.includes('id="vf-corner-brackets"'), "Cover Art mode must keep corner brackets over live video");
  assert.ok(coverLiveHtml.includes('id="live-camera-hint-pill"'), "Live camera view must render framing hint pill");
  assert.ok(coverLiveHtml.includes("Fill the frame with the square album cover"), "Cover Art live hint must appear over live video");
  assert.ok(coverLiveHtml.includes('id="camera-torch-btn"'), "Torch button must render when supported");
  assert.ok(coverLiveHtml.includes('id="camera-flip-btn"'), "Camera flip button must render");
  assert.ok(coverLiveHtml.includes('id="stop-live-camera-btn"'), "Stop live camera button must render");

  // Switching to Label & Deadwax keeps live camera running, swaps reticle (no yellow corners!) and hint
  const pressingLiveHtml = evalInApp(`state.scanMode = "pressing"; renderScanView();`);
  assert.equal(evalInApp(`state.cameraLive`), true, "Switching to Label & Deadwax must keep live stream active");
  assert.ok(pressingLiveHtml.includes('<video id="live-camera-video"'), "Live video must remain in Label & Deadwax mode");
  assert.ok(pressingLiveHtml.includes('id="pressing-circle-reticle"'), "Circular label reticle must float over live video");
  assert.ok(!pressingLiveHtml.includes('id="vf-corner-brackets"'), "Label & Deadwax live view must NOT show yellow corner brackets");
  assert.ok(pressingLiveHtml.includes("Center the round record label in the ring"), "Label & Deadwax live hint must appear");

  // Switching to Barcode keeps live camera running and displays barcode reticle & hint
  const barcodeLiveHtml = evalInApp(`state.scanMode = "barcode"; renderScanView();`);
  assert.ok(barcodeLiveHtml.includes('id="barcode-reticle"'), "Barcode laser target must float over live video");
  assert.ok(barcodeLiveHtml.includes("Hold UPC / EAN barcode flat"), "Barcode live hint must appear");

  // Torch toggle works cleanly
  await evalInApp(`toggleCameraTorch()`);
  assert.equal(evalInApp(`state.cameraTorchOn`), true);
  assert.equal(torchApplied.advanced[0].torch, true);

  // Stop live camera releases tracks cleanly
  evalInApp(`stopLiveCamera()`);
  assert.equal(trackStopped, true, "stopLiveCamera() must stop active MediaStream tracks");
  assert.equal(evalInApp(`state.cameraLive`), false);
});

test("Live Camera Viewfinder: shutter frame capture extracts JPEG, stops tracks, and triggers scan", async () => {
  const { evalInApp, ctx } = createClientHarness();
  evalInApp(`state.activeTab = "scan";`);

  let trackStopped = false;
  let drawImageCalled = false;
  const mockTrack = { stop() { trackStopped = true; }, getCapabilities() { return {}; } };
  const mockStream = { getTracks() { return [mockTrack]; }, getVideoTracks() { return [mockTrack]; } };
  ctx.navigator.mediaDevices = { async getUserMedia() { return mockStream; } };

  // Mock live video element + offscreen canvas for frame capture
  const origGetEl = ctx.document.getElementById;
  ctx.document.getElementById = (id) => {
    if (id === "live-camera-video") {
      return { videoWidth: 1600, videoHeight: 1200, srcObject: mockStream, play() { return Promise.resolve(); } };
    }
    return origGetEl(id);
  };
  const origCreateEl = ctx.document.createElement;
  ctx.document.createElement = (tag) => {
    if (tag === "canvas") {
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            drawImage() { drawImageCalled = true; }
          };
        },
        toDataURL() { return "data:image/jpeg;base64,MOCKCAPTUREDLPFRAME=="; }
      };
    }
    return origCreateEl(tag);
  };

  await evalInApp(`startLiveCamera()`);
  const captured = await evalInApp(`captureLiveCameraFrame()`);
  assert.equal(captured, true, "captureLiveCameraFrame() must return true on valid video frame");
  assert.equal(drawImageCalled, true, "Frame capture must draw <video> onto offscreen canvas");
  assert.equal(trackStopped, true, "Capturing a frame must stop the live camera tracks");
  assert.equal(evalInApp(`state.cameraLive`), false);
  assert.equal(evalInApp(`state.customPhotoBase64`), "MOCKCAPTUREDLPFRAME==");
  assert.ok(evalInApp(`state.customPhotoUrl`).startsWith("data:image/jpeg;base64,"));
});

test("Live Camera Viewfinder: handles denied camera permission gracefully and stops camera when switching to Search or other tabs", async () => {
  const { evalInApp, ctx } = createClientHarness();
  evalInApp(`state.activeTab = "scan";`);

  // 1. Permission denied sets visible cameraError banner while keeping native capture="environment" fallback
  ctx.navigator.mediaDevices = {
    async getUserMedia() {
      const err = new Error("Permission denied");
      err.name = "NotAllowedError";
      throw err;
    }
  };
  const okDenied = await evalInApp(`startLiveCamera()`);
  assert.equal(okDenied, false);
  assert.equal(evalInApp(`state.cameraLive`), false);
  const deniedHtml = evalInApp(`renderScanView()`);
  assert.ok(deniedHtml.includes('id="camera-error-banner"'), "Denied camera access must display helpful banner");
  assert.ok(deniedHtml.includes("Camera access denied"), "Banner must explain permission issue");
  assert.ok(deniedHtml.includes('<input id="photo-upload-input" type="file" accept="image/*" capture="environment"'), "Native camera input fallback must remain intact");
  assert.ok(deniedHtml.includes('id="photo-library-input"'), "Photo library picker must remain available");

  // 2. Switching to Search mode or another tab stops active live stream automatically
  let stoppedCount = 0;
  ctx.navigator.mediaDevices = {
    async getUserMedia() {
      const tr = { stop() { stoppedCount++; }, getCapabilities() { return {}; } };
      return { getTracks() { return [tr]; }, getVideoTracks() { return [tr]; } };
    }
  };
  await evalInApp(`startLiveCamera()`);
  assert.equal(evalInApp(`state.cameraLive`), true);
  evalInApp(`state.scanMode = "search"; render();`);
  assert.equal(evalInApp(`state.cameraLive`), false, "Switching to Search mode must turn off live camera");
  assert.ok(stoppedCount >= 1, "Tracks must be stopped when entering Search mode");
});
// ============================================================================
// 21. Scan Failure Handling (Never Fall Back to Demo Albums; Clear Album Not Found + Retry)
// ============================================================================
test("Scan Failure: identify.mjs rejects unrecognized photos with HTTP 422 notFound instead of guessing a classic album", async () => {
  const { default: identifyHandler } = await import(path.join(ROOT, "netlify/functions/identify.mjs"));
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "mock-gemini-key";

  let sentPrompt = "";
  globalThis.fetch = async (url, opts) => {
    const urlStr = String(url);
    if (urlStr.includes("generativelanguage.googleapis.com")) {
      const body = JSON.parse(opts.body);
      sentPrompt = body.contents?.[0]?.parts?.[0]?.text || "";
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({ notFound: true, reason: "Image is too blurry to identify the vinyl cover." })
            }]
          }
        }]
      }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "identify", imageBase64: "BLURRYDATA==", scanMode: "cover", language: "en" })
    });
    const res = await identifyHandler(req);
    assert.equal(res.status, 422, "Unrecognized vinyl photo must return HTTP 422");
    const data = await res.json();
    assert.equal(data.ok, false);
    assert.equal(data.notFound, true);
    assert.ok(data.error.includes("too blurry"), "Must surface the clear recognition failure reason");
    assert.ok(sentPrompt.includes("DO NOT substitute a famous classic album"), "Vision prompt must explicitly forbid guessing classic demo albums");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  }
});

test("Scan Failure: client never falls back to demo albums, shows Album Not Found card, and supports Retry Scan", async () => {
  const { evalInApp, ctx } = createClientHarness({
    fetchHandler: async (url) => {
      if (String(url) === "/.netlify/functions/identify") {
        return {
          ok: false,
          status: 422,
          json: async () => ({
            ok: false,
            notFound: true,
            error: "Album not found — could not recognize a vinyl record in this photo."
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  // 1. Even if a curated demo album was previously selected, failed photo scan MUST NOT open or show it
  evalInApp(`
    state.selectedAlbumId = "kind-of-blue";
    state.lastIdentifiedAlbumId = "kind-of-blue";
    state.customPhotoUrl = "data:image/jpeg;base64,FAKEPHOTO==";
    state.customPhotoBase64 = "FAKEPHOTO==";
  `);

  await evalInApp(`triggerScan("cover")`);

  assert.equal(evalInApp(`state.activeTab`), "scan", "Failed scan must stay on Scan tab (never jump to demo Story)");
  assert.equal(evalInApp(`state.isScanning`), false);
  const scanErr = evalInApp(`state.scanError`);
  assert.ok(scanErr && scanErr.title === "Album Not Found", "state.scanError must record Album Not Found");

  const failedHtml = evalInApp(`renderScanView()`);
  assert.ok(failedHtml.includes('id="scan-failed-card"'), "Must render visible #scan-failed-card alert");
  assert.ok(failedHtml.includes("Album Not Found"), "Must clearly tell the user the album was not found");
  assert.ok(failedHtml.includes('id="retry-scan-btn"'), "Must provide Retry Scan button");
  assert.ok(failedHtml.includes('id="retry-same-photo-btn"'), "Must provide Try Photo Again button when photo is loaded");
  assert.ok(failedHtml.includes('id="scan-failed-search-btn"'), "Must provide Search Manually button");
  assert.ok(!failedHtml.includes('id="identified-album-card"'), "Must hide stale/demo identified album card while scan error is active");

  // 2. Calling triggerScan() with no photo MUST NOT run a fake demo scan either
  evalInApp(`
    state.scanError = null;
    state.customPhotoUrl = null;
    state.customPhotoBase64 = null;
    state.selectedAlbumId = "rumours";
  `);
  await evalInApp(`triggerScan("cover")`);
  assert.equal(evalInApp(`state.activeTab`), "scan", "triggerScan with no photo must NOT fall back to demo album Story");
  assert.equal(evalInApp(`state.scanError.title`), "Album Not Found");

  // 3. Retry Scan clears error & failed photo and restarts live camera cleanly
  let cameraStarted = false;
  ctx.navigator.mediaDevices = {
    async getUserMedia() {
      cameraStarted = true;
      const tr = { stop() {}, getCapabilities() { return {}; } };
      return { getTracks() { return [tr]; }, getVideoTracks() { return [tr]; } };
    }
  };
  await evalInApp(`retryScanCapture()`);
  assert.equal(evalInApp(`state.scanError`), null, "Retry Scan must clear scanError");
  assert.equal(evalInApp(`state.customPhotoBase64`), null, "Retry Scan must clear failed photo");
  assert.equal(cameraStarted, true, "Retry Scan must relaunch live viewfinder when available");
});

// ============================================================================
// 51. Google Login Fix: Proxy HTTPS Origin, Non-Gated JWT Verification & Branch returnOrigin
// ============================================================================
test("Google Login Fix: auth.mjs enforces HTTPS proxy origin, verifies Identity JWTs even if settings probe fails, and supports branch returnOrigin", async () => {
  const { handleAuthRequest, getRequestOrigin } = await import("../netlify/functions/auth.mjs");
  const { clearIdentitySettingsCache, fetchIdentitySettings, normalizeIdentityUser } = await import("../netlify/functions/lib/netlify-identity.mjs");
  clearIdentitySettingsCache();

  // 1. Reverse-proxy HTTP request upgrades to HTTPS for Netlify hosts
  const proxiedReq = new Request("http://internal-lambda/.netlify/functions/auth?action=start&provider=google", {
    headers: { "x-forwarded-proto": "http", "x-forwarded-host": "dev--endgroove.netlify.app" }
  });
  assert.equal(getRequestOrigin(proxiedReq), "https://dev--endgroove.netlify.app");

  // 2. normalizeIdentityUser detects Google in app_metadata.providers array and user_metadata.picture
  const norm = normalizeIdentityUser({
    id: "nid-google-7",
    email: "lena@gmail.com",
    app_metadata: { providers: ["google"], roles: ["collector"] },
    user_metadata: { full_name: "Lena Vinyl", picture: "https://lh3.googleusercontent.com/a/photo" }
  });
  assert.equal(norm.provider, "google");
  assert.equal(norm.avatarUrl, "https://lh3.googleusercontent.com/a/photo");

  // 3. fetchIdentitySettings does NOT negatively cache transient errors
  let settingsAttempt = 0;
  const flakySettingsFetch = async (url) => {
    settingsAttempt += 1;
    if (settingsAttempt === 1) return new Response("Service Unavailable", { status: 503 });
    return new Response(JSON.stringify({ autoconfirm: true, disable_signup: false, external: { email: true, google: true } }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };
  const firstProbe = await fetchIdentitySettings("https://flaky-site.netlify.app", { fetchImpl: flakySettingsFetch });
  assert.equal(firstProbe.enabled, false);
  const secondProbe = await fetchIdentitySettings("https://flaky-site.netlify.app", { fetchImpl: flakySettingsFetch });
  assert.equal(secondProbe.enabled, true, "Transient failure must not be negatively cached");
  assert.equal(secondProbe.external.google, true);

  // 4. action="me" with a Netlify Identity JWT succeeds even when /.netlify/identity/settings returns 500
  const fakeJwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJuaWQtZ29vZ2xlLTciLCJlbWFpbCI6ImxlbmFAZ21haWwuY29tIn0.sig";
  const meRes = await handleAuthRequest(
    new Request("https://endgroove-broken-settings.netlify.app/.netlify/functions/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${fakeJwt}` },
      body: JSON.stringify({ action: "me", token: fakeJwt })
    }),
    {
      fetchImpl: async (url) => {
        if (String(url).endsWith("/.netlify/identity/settings")) {
          return new Response("Internal error", { status: 500 });
        }
        if (String(url).endsWith("/.netlify/identity/user")) {
          return new Response(JSON.stringify({
            id: "nid-google-7",
            email: "lena@gmail.com",
            app_metadata: { provider: "google", roles: ["collector"] },
            user_metadata: { full_name: "Lena Vinyl", avatar_url: "https://lh3.googleusercontent.com/a/photo" }
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response("{}", { status: 404 });
      }
    }
  );
  assert.equal(meRes.status, 200, "action=me must verify valid Identity JWT without requiring settings probe");
  const meData = await meRes.json();
  assert.equal(meData.ok, true);
  assert.equal(meData.user.provider, "google");
  assert.equal(meData.user.email, "lena@gmail.com");

  // 5. Custom Google OAuth honors GOOGLE_REDIRECT_URI and safe same-site branch returnOrigin (rejecting external origins)
  const prevGid = process.env.GOOGLE_CLIENT_ID;
  const prevGsec = process.env.GOOGLE_CLIENT_SECRET;
  const prevGred = process.env.GOOGLE_REDIRECT_URI;
  try {
    process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";
    process.env.GOOGLE_REDIRECT_URI = "https://endgroove.netlify.app/.netlify/functions/auth?provider=google&action=callback";

    const branchStart = await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=start&provider=google&returnOrigin=https%3A%2F%2Fdev--endgroove.netlify.app"),
      { identitySettings: { enabled: false, external: {} } }
    );
    assert.equal(branchStart.status, 302);
    const authUrl = new URL(branchStart.headers.get("Location"));
    assert.equal(authUrl.searchParams.get("redirect_uri"), "https://endgroove.netlify.app/.netlify/functions/auth?provider=google&action=callback");
    const stateParam = authUrl.searchParams.get("state");

    // Complete callback and verify redirect goes back to the branch deploy origin
    const memStore = new Map();
    const store = {
      async get(k) { return memStore.has(k) ? memStore.get(k) : null; },
      async setJSON(k, v) { memStore.set(k, v); }
    };
    const cbRes = await handleAuthRequest(
      new Request(`https://endgroove.netlify.app/.netlify/functions/auth?provider=google&action=callback&code=abc123&state=${encodeURIComponent(stateParam)}`),
      {
        store,
        identitySettings: { enabled: false, external: {} },
        fetchImpl: async (url) => {
          if (String(url).includes("oauth2.googleapis.com/token")) {
            return new Response(JSON.stringify({ access_token: "g-access-tok" }), { status: 200 });
          }
          if (String(url).includes("googleapis.com/oauth2/v3/userinfo")) {
            return new Response(JSON.stringify({ sub: "gsub-42", email: "branch@gmail.com", name: "Branch Digger", picture: "https://lh3.googleusercontent.com/pic" }), { status: 200 });
          }
          return new Response("{}", { status: 404 });
        }
      }
    );
    assert.equal(cbRes.status, 302);
    assert.ok(cbRes.headers.get("Location").startsWith("https://dev--endgroove.netlify.app/#auth="), "Must redirect back to safe branch deploy origin");

    // Reject untrusted evil returnOrigin
    const evilStart = await handleAuthRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/auth?action=start&provider=google&returnOrigin=https%3A%2F%2Fevil.example.com"),
      { identitySettings: { enabled: false, external: {} } }
    );
    const evilState = new URL(evilStart.headers.get("Location")).searchParams.get("state");
    const evilCb = await handleAuthRequest(
      new Request(`https://endgroove.netlify.app/.netlify/functions/auth?provider=google&action=callback&code=abc123&state=${encodeURIComponent(evilState)}`),
      {
        store,
        identitySettings: { enabled: false, external: {} },
        fetchImpl: async (url) => {
          if (String(url).includes("oauth2.googleapis.com/token")) {
            return new Response(JSON.stringify({ access_token: "g-access-tok" }), { status: 200 });
          }
          return new Response(JSON.stringify({ sub: "gsub-42", email: "branch@gmail.com", name: "Branch Digger" }), { status: 200 });
        }
      }
    );
    assert.ok(evilCb.headers.get("Location").startsWith("https://endgroove.netlify.app/#auth="), "Must never redirect to untrusted external origin");
  } finally {
    if (prevGid !== undefined) process.env.GOOGLE_CLIENT_ID = prevGid; else delete process.env.GOOGLE_CLIENT_ID;
    if (prevGsec !== undefined) process.env.GOOGLE_CLIENT_SECRET = prevGsec; else delete process.env.GOOGLE_CLIENT_SECRET;
    if (prevGred !== undefined) process.env.GOOGLE_REDIRECT_URI = prevGred; else delete process.env.GOOGLE_REDIRECT_URI;
    clearIdentitySettingsCache();
  }
});

// ============================================================================
// 52. Google Login Fix: Client Direct Identity Detection, #access_token & UTF-8 #auth
// ============================================================================
test("Google Login Fix: client detects Identity Google directly from browser, completes #access_token directly or via JWT fallback, and decodes UTF-8 Google names", async () => {
  // 1. Even if /.netlify/functions/auth?action=providers returns 500, browser probes /.netlify/identity/settings directly and redirects to Google!
  const { evalInApp, ctx } = createClientHarness({
    fetchHandler: async (url) => {
      const u = String(url);
      if (u.includes("/.netlify/functions/auth?action=providers")) {
        return { ok: false, status: 500, json: async () => ({ error: "server hiccup" }) };
      }
      if (u.includes("/.netlify/identity/settings")) {
        return { ok: true, status: 200, json: async () => ({ autoconfirm: true, external: { email: true, google: true } }) };
      }
      if (u.includes("/.netlify/identity/user")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "nid-google-direct",
            email: "vinyl.lena@gmail.com",
            app_metadata: { provider: "google", roles: ["collector"] },
            user_metadata: { full_name: "Елена Винил", avatar_url: "https://lh3.googleusercontent.com/a/lena" }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  await evalInApp(`startSocialLogin("google")`);
  assert.equal(ctx.window.location.href, "/.netlify/identity/authorize?provider=google", "Should redirect directly to Netlify Identity Google authorize");

  // 2. Completing #access_token calls /.netlify/identity/user directly and signs in with provider="google"
  const directRes = await evalInApp(`completeNetlifyIdentityAccessToken("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJuaWQtZ29vZ2xlLWRpcmVjdCIsImVtYWlsIjoidmlueWwubGVuYUBnbWFpbC5jb20ifQ.sig", "ref-123")`);
  assert.equal(directRes.ok, true);
  assert.equal(directRes.source, "identity-direct");
  assert.equal(evalInApp(`state.authUser.provider`), "google");
  assert.equal(evalInApp(`state.authUser.nickname`), "Елена Винил");
  assert.equal(evalInApp(`state.authUser.email`), "vinyl.lena@gmail.com");

  // 3. Even if BOTH /.netlify/identity/user and /.netlify/functions/auth fail transiently, unexpired JWT payload fallback still signs user in
  const expFuture = Math.floor(Date.now() / 1000) + 3600;
  const jwtPayload = Buffer.from(JSON.stringify({
    sub: "nid-jwt-only",
    email: "fallback@gmail.com",
    exp: expFuture,
    app_metadata: { provider: "google" },
    user_metadata: { full_name: "Fallback Collector" }
  }), "utf8").toString("base64url");
  const validJwt = `eyJhbGciOiJIUzI1NiJ9.${jwtPayload}.sig`;

  const h2 = createClientHarness({
    fetchHandler: async () => ({ ok: false, status: 502, json: async () => ({ error: "bad gateway" }) })
  });
  const fbRes = await h2.evalInApp(`completeNetlifyIdentityAccessToken(${JSON.stringify(validJwt)}, "ref-fb")`);
  assert.equal(fbRes.ok, true);
  assert.equal(fbRes.source, "jwt-fallback");
  assert.equal(h2.evalInApp(`state.authUser.email`), "fallback@gmail.com");
  assert.equal(h2.evalInApp(`state.authUser.provider`), "google");

  // 4. UTF-8 non-ASCII Google display name decodes cleanly from #auth=<base64url>
  const utf8Payload = Buffer.from(JSON.stringify({
    ok: true,
    token: "eg-sess-tok",
    user: { id: "oauth_1", provider: "google", email: "lena@gmail.com", name: "Елена Расамат", nickname: "Елена Расамат", handle: "elena" }
  }), "utf8").toString("base64url");
  h2.evalInApp(`signOutUser(); window.location.hash = "#auth=${utf8Payload}"; handleAuthOAuthHash();`);
  assert.equal(h2.evalInApp(`state.authUser.nickname`), "Елена Расамат");
  assert.equal(h2.evalInApp(`state.authUser.provider`), "google");
});

// ============================================================================
// 53. Discogs Full Multi-Page Import (>300 Records, 429 Retry & Order)
// ============================================================================
test("Discogs Full Import: imports all 435 records across 5 pages (past old 300 cap), retries HTTP 429, and preserves order", async () => {
  const totalRecords = 435;
  const pageRequests = [];
  let page3Attempt = 0;

  const { evalInApp } = createClientHarness({
    fetchHandler: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("/.netlify/functions/discogs")) {
        const body = JSON.parse(opts.body || "{}");
        if (body.action === "import") {
          const p = Number(body.page || 1);
          const pp = Number(body.perPage || 100);
          pageRequests.push(p);
          if (p === 3 && page3Attempt === 0) {
            page3Attempt += 1;
            return {
              ok: false,
              status: 429,
              headers: { get: () => "1" },
              json: async () => ({ error: "Discogs rate limit reached", retryAfter: 1 })
            };
          }
          const startIdx = (p - 1) * pp;
          const endIdx = Math.min(totalRecords, startIdx + pp);
          const releases = [];
          for (let i = startIdx; i < endIdx; i++) {
            const relId = 10001 + i;
            releases.push({
              id: relId,
              instance_id: 900001 + i,
              basic_information: {
                id: relId,
                master_id: 50001 + i,
                title: `Vinyl Record #${i + 1}`,
                year: 1960 + (i % 65),
                artists: [{ name: `Artist ${(i % 40) + 1}` }],
                labels: [{ name: "Blue Note", catno: `BN-${relId}` }],
                genres: ["Jazz"],
                styles: ["Hard Bop"],
                formats: [{ name: "Vinyl", descriptions: ["LP", "Album"] }],
                thumb: `https://img.discogs.com/${relId}.jpg`,
                cover_image: `https://img.discogs.com/${relId}.jpg`
              }
            });
          }
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({
              ok: true,
              pagination: { page: p, pages: 5, per_page: pp, items: totalRecords },
              releases,
              rateLimit: { limit: 60, remaining: p === 4 ? 5 : 48, used: 12 }
            })
          };
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  evalInApp(`window.__ENDGROOVE_TEST_FAST_TIMERS__ = true;`);
  await evalInApp(`importDiscogsCollection("big_collector")`);

  const crateIds = evalInApp(`state.crateIds`);
  assert.equal(crateIds.length, 435, "Must import all 435 records across all 5 pages (not stop at ~290/300)");
  assert.equal(crateIds[0], "discogs-10001", "Newest Discogs record (page 1 item 1) must stay at top of My Shelf");
  assert.equal(crateIds[434], "discogs-10435", "Oldest Discogs record (page 5 last item) must be at bottom");
  assert.deepEqual(pageRequests, [1, 2, 3, 3, 4, 5], "Must retry page 3 on 429 and continue through page 5");
});

// ============================================================================
// 54. Discogs Backend Import: Rate-Limit Headers, Consumer Key Fallback & 429 Retry
// ============================================================================
test("discogs.mjs import uses app consumer-key fallback, retries short 429s inline, and returns rateLimit metadata", async () => {
  const { default: discogsHandler } = await import("../netlify/functions/discogs.mjs");
  const origFetch = globalThis.fetch;
  const origCk = process.env.DISCOGS_CONSUMER_KEY;
  const origCs = process.env.DISCOGS_CONSUMER_SECRET;
  try {
    process.env.DISCOGS_CONSUMER_KEY = "ck_test";
    process.env.DISCOGS_CONSUMER_SECRET = "cs_test";

    let attempts = 0;
    globalThis.fetch = async (url, opts = {}) => {
      attempts += 1;
      assert.equal(opts.headers?.Authorization, "Discogs key=ck_test, secret=cs_test", "Public import should fall back to app consumer key/secret for 60 req/min rate limit");
      if (attempts === 1) {
        return new Response(JSON.stringify({ message: "You are making requests too quickly." }), {
          status: 429,
          headers: { "Retry-After": "0.01", "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({
        pagination: { page: 4, pages: 8, per_page: 100, items: 760 },
        releases: [{ id: 888, basic_information: { id: 888, title: "Page 4 LP" } }]
      }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-Discogs-Ratelimit": "60",
          "X-Discogs-Ratelimit-Remaining": "41",
          "X-Discogs-Ratelimit-Used": "19"
        }
      });
    };

    const res = await discogsHandler(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "import", username: "big_collector", page: 4, perPage: 100 })
    }));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(attempts, 2, "Should automatically retry short 429 inline");
    assert.equal(data.releases.length, 1);
    assert.deepEqual(data.rateLimit, { limit: 60, remaining: 41, used: 19 });
  } finally {
    globalThis.fetch = origFetch;
    if (origCk !== undefined) process.env.DISCOGS_CONSUMER_KEY = origCk; else delete process.env.DISCOGS_CONSUMER_KEY;
    if (origCs !== undefined) process.env.DISCOGS_CONSUMER_SECRET = origCs; else delete process.env.DISCOGS_CONSUMER_SECRET;
  }
});

// ============================================================================
// 55. Large Collection Compact Persistence & Full Hydration Across Reloads
// ============================================================================
test("Large Discogs libraries persist compactly without localStorage duplication and hydrate completely on reload", () => {
  const { evalInApp, storage } = createClientHarness();

  // Build 500 imported Discogs albums and save locally
  const stats = evalInApp(`
    (() => {
      let fullSize = 0;
      for (let i = 1; i <= 500; i++) {
        const built = buildAlbumFromDiscogsItem({
          id: 20000 + i,
          instance_id: 50000 + i,
          basic_information: {
            id: 20000 + i,
            master_id: 70000 + i,
            title: "Pressing #" + i,
            year: 1975,
            artists: [{ name: "Jazz Collective" }],
            labels: [{ name: "Impulse!", catno: "AS-" + i }],
            genres: ["Jazz"],
            styles: ["Modal"],
            formats: [{ name: "Vinyl", descriptions: ["LP"] }],
            cover_image: "https://img.discogs.com/" + i + ".jpg"
          }
        });
        fullSize += JSON.stringify(built).length;
        state.importedAlbums[built.id] = built;
        ALBUMS[built.id] = built;
        state.crateIds.push(built.id);
        state.discogsCollectionIds.push(built.id);
      }
      saveLocalShelfFor("biguser");
      return { fullSize };
    })()
  `);

  const savedRaw = storage.get("endgroove_user_biguser") || "";
  assert.ok(savedRaw.length > 0, "Shelf must be persisted in localStorage");
  assert.equal(storage.has("endgroove_imported_albums_v1"), false, "Must NOT duplicate importedAlbums in a second localStorage key");
  assert.ok(savedRaw.length < stats.fullSize * 0.45, `Compact storage (${savedRaw.length} chars) must be <45% of uncompacted size (${stats.fullSize} chars)`);

  // Reload into a fresh state and confirm full hydration of all 500 albums & Discogs links
  const reloaded = evalInApp(`
    (() => {
      state.crateIds = [];
      state.discogsCollectionIds = [];
      state.importedAlbums = {};
      delete ALBUMS["discogs-20500"];
      const ok = loadLocalShelfFor("biguser");
      const a = ALBUMS["discogs-20500"];
      state.selectedAlbumId = "discogs-20500";
      const storyHtml = renderStoryView();
      return {
        ok,
        count: state.crateIds.length,
        title: a && a.title,
        releaseUrl: a && a.discogs && a.discogs.releaseUrl,
        masterUrl: a && a.discogs && a.discogs.masterUrl,
        storyLen: a && Array.isArray(a.story) ? a.story.length : 0,
        storyHasTitle: storyHtml.includes("Pressing #500")
      };
    })()
  `);
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.count, 500, "All 500 imported records must reload cleanly");
  assert.equal(reloaded.title, "Pressing #500");
  assert.equal(reloaded.releaseUrl, "https://www.discogs.com/release/20500");
  assert.equal(reloaded.masterUrl, "https://www.discogs.com/master/70500");
  assert.ok(reloaded.storyLen >= 1, "Hydrated album must reconstruct default story text");
  assert.equal(reloaded.storyHasTitle, true, "Story view must render reloaded compact album cleanly");
});


// ============================================================================
// 56. All Other Account Logins Backend Hardening (Apple, Facebook, Discogs OAuth)
// ============================================================================
test("Apple, Facebook, and Discogs OAuth backends enforce HTTPS proxy origin, safe branch returnOrigin, overrides, and ID validation", async () => {
  const { handleAuthRequest, isAllowedReturnOrigin } = await import(path.join(ROOT, "netlify/functions/auth.mjs"));
  const { handleDiscogsOAuthRequest } = await import(path.join(ROOT, "netlify/functions/discogs-oauth.mjs"));

  // Safe returnOrigin rules: same site or matching Netlify branch deploy allowed; arbitrary host blocked
  assert.equal(isAllowedReturnOrigin("https://dev--endgroove.netlify.app", "https://endgroove.netlify.app"), true);
  assert.equal(isAllowedReturnOrigin("https://evil.example.com", "https://endgroove.netlify.app"), false);

  const mem = new Map();
  const mockStore = {
    async get(k, opts) {
      const v = mem.get(k);
      if (v === undefined) return null;
      return opts && opts.type === "json" ? JSON.parse(v) : v;
    },
    async set(k, v) { mem.set(k, String(v)); },
    async setJSON(k, obj) { mem.set(k, JSON.stringify(obj)); },
    async delete(k) { mem.delete(k); }
  };

  const savedEnv = {
    FACEBOOK_APP_ID: process.env.FACEBOOK_APP_ID,
    FACEBOOK_APP_SECRET: process.env.FACEBOOK_APP_SECRET,
    FACEBOOK_REDIRECT_URI: process.env.FACEBOOK_REDIRECT_URI,
    APPLE_CLIENT_ID: process.env.APPLE_CLIENT_ID,
    APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
    APPLE_KEY_ID: process.env.APPLE_KEY_ID,
    APPLE_PRIVATE_KEY: process.env.APPLE_PRIVATE_KEY,
    APPLE_REDIRECT_URI: process.env.APPLE_REDIRECT_URI,
    DISCOGS_CONSUMER_KEY: process.env.DISCOGS_CONSUMER_KEY,
    DISCOGS_CONSUMER_SECRET: process.env.DISCOGS_CONSUMER_SECRET,
    DISCOGS_CALLBACK_URL: process.env.DISCOGS_CALLBACK_URL
  };
  const origFetch = globalThis.fetch;

  try {
    // 1. Facebook start honors proxy HTTPS + FACEBOOK_REDIRECT_URI + branch returnOrigin
    process.env.FACEBOOK_APP_ID = "fb-app-123";
    process.env.FACEBOOK_APP_SECRET = "fb-sec-456";
    process.env.FACEBOOK_REDIRECT_URI = "https://endgroove.netlify.app/.netlify/functions/auth?provider=facebook&action=callback";

    const fbStartReq = new Request(
      "http://endgroove.netlify.app/.netlify/functions/auth?provider=facebook&action=start&returnOrigin=https://feat--endgroove.netlify.app",
      { headers: { "x-forwarded-proto": "https", "x-forwarded-host": "endgroove.netlify.app" } }
    );
    const fbStartRes = await handleAuthRequest(fbStartReq, { store: mockStore });
    assert.equal(fbStartRes.status, 302);
    const fbLoc = new URL(fbStartRes.headers.get("location"));
    assert.equal(fbLoc.hostname, "www.facebook.com");
    assert.equal(fbLoc.searchParams.get("redirect_uri"), process.env.FACEBOOK_REDIRECT_URI);
    const fbState = fbLoc.searchParams.get("state");
    assert.ok(fbState);

    // 2. Facebook callback rejects response missing uData.id (prevents facebook:undefined collision) and returns to validated branch origin
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes("oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "fb-access-tok" }), { status: 200 });
      }
      if (s.includes("graph.facebook.com/") && s.includes("/me")) {
        return new Response(JSON.stringify({ name: "No ID Profile" }), { status: 200 });
      }
      throw new Error(`Unexpected fetch in Facebook test: ${s}`);
    };
    const fbCbReq = new Request(
      `https://endgroove.netlify.app/.netlify/functions/auth?provider=facebook&action=callback&code=abc&state=${encodeURIComponent(fbState)}`
    );
    const fbCbRes = await handleAuthRequest(fbCbReq, { store: mockStore });
    assert.equal(fbCbRes.status, 302);
    const fbCbLoc = fbCbRes.headers.get("location");
    assert.ok(fbCbLoc.startsWith("https://feat--endgroove.netlify.app/#auth="), `Expected branch redirect, got ${fbCbLoc}`);
    const fbDecoded = JSON.parse(Buffer.from(fbCbLoc.split("#auth=")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    assert.ok(fbDecoded.error && fbDecoded.error.toLowerCase().includes("facebook account profile"), `Expected Facebook profile rejection error, got ${JSON.stringify(fbDecoded)}`);

    // 3. Apple start honors APPLE_REDIRECT_URI override & ignores untrusted returnOrigin
    process.env.APPLE_CLIENT_ID = "com.endgroove.web";
    process.env.APPLE_TEAM_ID = "TEAM123456";
    process.env.APPLE_KEY_ID = "KEY1234567";
    process.env.APPLE_PRIVATE_KEY = '"-----BEGIN PRIVATE KEY-----\\nINVALID\\n-----END PRIVATE KEY-----"';
    process.env.APPLE_REDIRECT_URI = "https://endgroove.netlify.app/.netlify/functions/auth?provider=apple&action=callback";

    const appleStartReq = new Request(
      "https://endgroove.netlify.app/.netlify/functions/auth?provider=apple&action=start&returnOrigin=https://evil.example.com"
    );
    const appleStartRes = await handleAuthRequest(appleStartReq, { store: mockStore });
    assert.equal(appleStartRes.status, 302);
    const appleLoc = new URL(appleStartRes.headers.get("location"));
    assert.equal(appleLoc.hostname, "appleid.apple.com");
    assert.equal(appleLoc.searchParams.get("redirect_uri"), process.env.APPLE_REDIRECT_URI);

    // 4. Discogs OAuth start -> callback -> UTF-8 safe hash redirect on branch origin
    process.env.DISCOGS_CONSUMER_KEY = "dc-key";
    process.env.DISCOGS_CONSUMER_SECRET = "dc-secret";
    process.env.DISCOGS_CALLBACK_URL = "https://endgroove.netlify.app/.netlify/functions/discogs-oauth?action=callback";

    const discogsFetch = async (url, init = {}) => {
      const s = String(url);
      if (s.includes("oauth/request_token")) {
        assert.ok(String(init.headers.Authorization || "").includes(process.env.DISCOGS_CALLBACK_URL));
        return new Response("oauth_token=reqTok1&oauth_token_secret=reqSec1&oauth_callback_confirmed=true", { status: 200 });
      }
      if (s.includes("oauth/access_token")) {
        return new Response("oauth_token=accTok9&oauth_token_secret=accSec9", { status: 200 });
      }
      if (s.includes("oauth/identity")) {
        return new Response(JSON.stringify({ username: "vinyl_lena" }), { status: 200 });
      }
      throw new Error(`Unexpected Discogs OAuth fetch: ${s}`);
    };

    const dcStartReq = new Request(
      "http://endgroove.netlify.app/.netlify/functions/discogs-oauth?action=start&returnTo=https://dev--endgroove.netlify.app/",
      { headers: { "x-forwarded-proto": "https", "x-forwarded-host": "endgroove.netlify.app" } }
    );
    const dcStartRes = await handleDiscogsOAuthRequest(dcStartReq, { store: mockStore, fetchImpl: discogsFetch });
    assert.equal(dcStartRes.status, 302);
    assert.equal(dcStartRes.headers.get("location"), "https://www.discogs.com/oauth/authorize?oauth_token=reqTok1");

    const dcCbReq = new Request(
      "https://endgroove.netlify.app/.netlify/functions/discogs-oauth?action=callback&oauth_token=reqTok1&oauth_verifier=ver777"
    );
    const dcCbRes = await handleDiscogsOAuthRequest(dcCbReq, { store: mockStore, fetchImpl: discogsFetch });
    assert.equal(dcCbRes.status, 302);
    const dcLoc = dcCbRes.headers.get("location");
    assert.ok(dcLoc.startsWith("https://dev--endgroove.netlify.app/#discogs_oauth="), `Expected branch returnTo, got ${dcLoc}`);
    const dcPayload = JSON.parse(Buffer.from(dcLoc.split("#discogs_oauth=")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    assert.equal(dcPayload.username, "vinyl_lena");
    assert.equal(dcPayload.accessToken, "accTok9");
    assert.equal(dcPayload.accessSecret, "accSec9");
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// ============================================================================
// 57. Client Email/Password, Recovery, Verify, Profile Direct Identity Fallback + Discogs Hash
// ============================================================================
test("Email login, recovery, verification, and profile updates fall back directly to /.netlify/identity/* when auth function returns 502", async () => {
  const fetchCalls = [];
  const sampleJwtPayload = Buffer.from(JSON.stringify({
    sub: "nid-u-88",
    email: "crate@example.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
    user_metadata: { nickname: "CrateDigger", handle: "cratedigger" }
  })).toString("base64url");
  const sampleJwt = `hdr.${sampleJwtPayload}.sig`;

  const mockFetch = async (url, init = {}) => {
    const s = String(url);
    fetchCalls.push({ url: s, method: (init.method || "GET").toUpperCase() });
    if (s.startsWith("/.netlify/functions/auth")) {
      return { ok: false, status: 502, json: async () => ({ error: "Bad Gateway" }) };
    }
    if (s === "/.netlify/identity/settings") {
      return { ok: true, status: 200, json: async () => ({ autoconfirm: true, external: { email: true, google: true } }) };
    }
    if (s === "/.netlify/identity/token") {
      return { ok: true, status: 200, json: async () => ({ access_token: sampleJwt, refresh_token: "ref-88" }) };
    }
    if (s === "/.netlify/identity/user" && (init.method || "GET").toUpperCase() === "GET") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "nid-u-88",
          email: "crate@example.com",
          user_metadata: { nickname: "CrateDigger", handle: "cratedigger" },
          app_metadata: { provider: "email" }
        })
      };
    }
    if (s === "/.netlify/identity/user" && (init.method || "GET").toUpperCase() === "PUT") {
      return { ok: true, status: 200, json: async () => ({ id: "nid-u-88" }) };
    }
    if (s === "/.netlify/identity/recover") {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (s === "/.netlify/identity/verify") {
      return { ok: true, status: 200, json: async () => ({ access_token: sampleJwt, refresh_token: "ref-99" }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const { evalInApp, ctx } = createClientHarness({
    fetchHandler: mockFetch
  });

  // 1. Email login recovers via direct /.netlify/identity/token + /user
  const loginRes = await evalInApp(`submitEmailAuth({ mode: "signin", email: "crate@example.com", password: "Password123!" })`);
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.source, "identity-direct");
  assert.equal(evalInApp(`state.authUser && state.authUser.nickname`), "CrateDigger");

  // 2. Profile update falls back to PUT /.netlify/identity/user
  const profOk = await evalInApp(`updateUserProfile({ nickname: "WaxWizard" })`);
  assert.equal(profOk, true);
  assert.ok(fetchCalls.some(c => c.url === "/.netlify/identity/user" && c.method === "PUT"), "Must call PUT /.netlify/identity/user fallback");

  // 3. Password recovery falls back to POST /.netlify/identity/recover
  const recRes = await evalInApp(`requestPasswordRecovery("crate@example.com")`);
  assert.equal(recRes.ok, true);
  assert.equal(recRes.source, "identity-direct");

  // 4. Token verification falls back to POST /.netlify/identity/verify
  const verRes = await evalInApp(`completeIdentityTokenAuth({ type: "recovery", token: "tok123", password: "NewPassword123!" })`);
  assert.equal(verRes.ok, true);
  assert.equal(verRes.source, "identity-direct");

  // 5. UTF-8 Discogs OAuth hash parses cleanly via handleDiscogsOAuthHash()
  const utf8Payload = Buffer.from(JSON.stringify({
    accessToken: "at-1",
    accessSecret: "as-1",
    username: "dj_münchen"
  }), "utf8").toString("base64url");
  ctx.window.location.hash = `#discogs_oauth=${utf8Payload}`;
  const handled = evalInApp(`handleDiscogsOAuthHash()`);
  assert.equal(handled, true);
  assert.equal(evalInApp(`state.discogsUsername`), "dj_münchen");
});

// ============================================================================
// 58. Discogs Duplicate Write Prevention (Server + Client Single & Bulk Sync)
// ============================================================================
test("Discogs sync prevents sending duplicates back to Discogs on both server and client", async () => {
  // Part A: Server-side guard in netlify/functions/discogs.mjs
  const { default: discogsHandler } = await import(path.join(ROOT, "netlify/functions/discogs.mjs"));
  const origFetch = globalThis.fetch;
  const serverCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    const method = (init.method || "GET").toUpperCase();
    serverCalls.push({ url: s, method });
    if (s === "https://api.discogs.com/users/lena/collection/releases/2252871" && method === "GET") {
      return new Response(JSON.stringify({
        releases: [{ id: 2252871, instance_id: 99123, resource_url: "https://api.discogs.com/users/lena/collection/folders/1/releases/2252871/instances/99123" }]
      }), { status: 200 });
    }
    throw new Error(`Server must NOT call ${method} ${s} when release is already in collection`);
  };
  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add", token: "fake-pat", username: "lena", releaseId: "2252871", folderId: 1 })
    });
    const res = await discogsHandler(req);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.alreadyInCollection, true);
    assert.equal(json.instanceId, 99123);
    assert.equal(json.existingCount, 1);
    assert.equal(serverCalls.length, 1);
    assert.equal(serverCalls[0].method, "GET");
  } finally {
    globalThis.fetch = origFetch;
  }

  // Part B: Client-side guard (local releaseId match + bulk batch dedupe + server alreadyInCollection)
  const apiAddReleaseIds = [];
  const clientFetch = async (url, init = {}) => {
    if (String(url).includes("/.netlify/functions/discogs")) {
      const body = JSON.parse(init.body || "{}");
      if (body.action === "add") {
        apiAddReleaseIds.push(String(body.releaseId));
        if (String(body.releaseId) === "90001") {
          return { ok: true, status: 200, json: async () => ({ ok: true, alreadyInCollection: true, instanceId: 77001, existingCount: 1 }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, alreadyInCollection: false, instanceId: 77002 }) };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const { evalInApp, ctx } = createClientHarness({ seedTestFixtures: true, 
    fetchHandler: clientFetch
  });
  ctx.window.__ENDGROOVE_TEST_FAST_TIMERS__ = true;

  const bulkResult = await evalInApp(`
    (async () => {
      state.discogsToken = "fake-pat";
      state.discogsUsername = "lena";
      // Already synced classic: kind-of-blue (releaseId 2252871)
      state.discogsCollectionIds = ["kind-of-blue"];
      // Create a duplicate alias album sharing kind-of-blue's releaseId 2252871
      ALBUMS["dup-kob"] = normalizeAlbum({ ...ALBUMS["kind-of-blue"], id: "dup-kob" });
      // Create two unsynced entries sharing releaseId 90001 (which server reports alreadyInCollection) and one brand-new 90002
      ALBUMS["new-a1"] = normalizeAlbum({ id: "new-a1", title: "Already Remote", artist: "Artist A", discogs: { releaseId: "90001" } });
      ALBUMS["new-a2"] = normalizeAlbum({ id: "new-a2", title: "Already Remote Copy", artist: "Artist A", discogs: { releaseId: "90001" } });
      ALBUMS["new-b1"] = normalizeAlbum({ id: "new-b1", title: "Brand New LP", artist: "Artist B", discogs: { releaseId: "90002" } });

      // Single toggle on dup-kob should skip API entirely because releaseId 2252871 is already synced locally
      await toggleDiscogsCollection("dup-kob");

      // Bulk add on [dup-kob, new-a1, new-a2, new-b1]: only 90001 (once) and 90002 (once) should hit API
      const res = await bulkAddShelfToDiscogs(["dup-kob", "new-a1", "new-a2", "new-b1"]);
      return {
        res,
        synced: state.discogsCollectionIds.slice(),
        toastText: document.getElementById("toast-text")?.textContent || document.getElementById("toast")?.textContent || ""
      };
    })()
  `);

  assert.deepEqual(apiAddReleaseIds, ["90001", "90002"], "Client must skip local releaseId duplicates and dedupe batch releaseIds");
  assert.equal(bulkResult.res.addedCount, 1, "Only genuinely new record 90002 counts as newly added");
  assert.equal(bulkResult.res.skippedDuplicates, 3, "Local synced + batch dup + server alreadyInCollection must count as 3 skipped duplicates");
  assert.ok(Array.from(bulkResult.synced).includes("dup-kob"));
  assert.ok(Array.from(bulkResult.synced).includes("new-a1"));
  assert.ok(Array.from(bulkResult.synced).includes("new-b1"));
  assert.ok(bulkResult.toastText.includes("skipped duplicates"), `Toast should mention skipped duplicates, got: ${bulkResult.toastText}`);
});

// ============================================================================
// 59. Export Shelf to CSV & Round-Trip Import CSV with Deduplication
// ============================================================================
test("Export Shelf to CSV produces UTF-8 BOM RFC-4180 CSV with Crates/Ratings and round-trip imports without duplicates", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });

  const exported = evalInApp(`
    (() => {
      // Add a curated classic + a custom album with commas & quotes in title/artist
      ALBUMS["csv-special"] = normalizeAlbum({
        id: "csv-special",
        title: 'Live at "The Plugged Nickel", Vol. 1',
        artist: "Davis, Miles",
        label: "Columbia / Legacy",
        catalogNo: "CXK-66955",
        year: "1995",
        genre: "Hard Bop, Live Jazz",
        cover: "https://img.example.com/nickel.jpg",
        discogs: {
          releaseId: "334455",
          masterId: "889900",
          releaseUrl: "https://www.discogs.com/release/334455",
          masterUrl: "https://www.discogs.com/master/889900"
        }
      });
      state.importedAlbums["csv-special"] = ALBUMS["csv-special"];
      state.crateIds = ["kind-of-blue", "csv-special"];
      state.discogsCollectionIds = ["kind-of-blue"];
      const crate = createUserCrate("Late Night Jazz");
      state.albumCrateMap["kind-of-blue"] = crate.id;
      state.albumCrateMap["csv-special"] = crate.id;
      state.albumRatings["kind-of-blue"] = 5;
      state.albumRatings["csv-special"] = 4;
      return buildShelfCsv(state.crateIds);
    })()
  `);

  assert.equal(exported.count, 2);
  assert.equal(exported.csv.charCodeAt(0), 0xFEFF, "Exported CSV must start with UTF-8 BOM");
  assert.ok(exported.csv.includes("Artist,Title,Label,Catalog#,Year,Genre,Format,Crate,Rating,Release_id,Master_id,On_Discogs,Discogs_URL,Cover_URL"));
  assert.ok(exported.csv.includes('"Live at ""The Plugged Nickel"", Vol. 1"'), "RFC-4180 must double-escape quotes");
  assert.ok(exported.csv.includes('"Davis, Miles"'), "RFC-4180 must quote commas");
  assert.ok(exported.csv.includes('"Late Night Jazz"'));

  // Import into a brand-new empty shelf harness
  const { evalInApp: evalFresh } = createClientHarness({ seedTestFixtures: true });
  const reimported = evalFresh(`
    (() => {
      state.crateIds = [];
      state.discogsCollectionIds = [];
      state.crates = [];
      state.albumCrateMap = {};
      state.albumRatings = {};
      const first = importShelfFromCsvText(${JSON.stringify(exported.csv)});
      // Re-importing the exact same CSV must skip both duplicates
      const second = importShelfFromCsvText(${JSON.stringify(exported.csv)});
      const specialId = state.crateIds.find(id => id !== "kind-of-blue");
      return {
        first,
        second,
        crateIds: state.crateIds.slice(),
        crates: state.crates.map(c => c.name),
        kobRating: state.albumRatings["kind-of-blue"],
        specialRating: state.albumRatings[specialId],
        specialTitle: ALBUMS[specialId] && ALBUMS[specialId].title,
        specialArtist: ALBUMS[specialId] && ALBUMS[specialId].artist,
        specialMasterId: ALBUMS[specialId] && ALBUMS[specialId].discogs && ALBUMS[specialId].discogs.masterId,
        kobSynced: state.discogsCollectionIds.includes("kind-of-blue"),
        specialSynced: state.discogsCollectionIds.includes(specialId)
      };
    })()
  `);

  assert.equal(reimported.first.ok, true);
  assert.equal(reimported.first.addedCount, 2);
  assert.equal(reimported.first.cratesCreated, 1);
  assert.equal(reimported.second.addedCount, 0, "Second import must not add duplicate records");
  assert.equal(reimported.second.skippedCount, 2, "Second import must skip both duplicates");
  assert.equal(reimported.crateIds.length, 2);
  assert.deepEqual(Array.from(reimported.crates), ["Late Night Jazz"]);
  assert.equal(reimported.kobRating, 5);
  assert.equal(reimported.specialRating, 4);
  assert.equal(reimported.specialTitle, 'Live at "The Plugged Nickel", Vol. 1');
  assert.equal(reimported.specialArtist, "Davis, Miles");
  assert.equal(reimported.specialMasterId, "889900");
  assert.equal(reimported.kobSynced, true);
  assert.equal(reimported.specialSynced, false);
});

// ============================================================================
// 60. Import Official Discogs Collection CSV + My Shelf & Settings CSV UI Controls
// ============================================================================
test("Import official Discogs Collection CSV matches classics, creates crates, restores ratings, and exposes CSV UI controls", () => {
  const { evalInApp, elements } = createClientHarness({ seedTestFixtures: true });

  const discogsCsv = [
    "Catalog#,Artist,Title,Label,Format,Rating,Released,release_id,CollectionFolder,Date Added,Collection Media Condition,Collection Sleeve Condition,Collection Notes",
    'CL 1355,"Miles Davis (2)",Kind of Blue,Columbia,"LP, Album, Mono",5,1959,2252871,Jazz Classics,2024-01-10 12:00:00,VG+,VG+,Original 6-eye',
    'BLP 4003,"Art Blakey & The Jazz Messengers",Moanin\',Blue Note,"LP, Album",4,1959,554433,Uncategorized,2024-02-12 09:30:00,NM,VG+,RVG stamp',
    'A-77,"John Coltrane",A Love Supreme,Impulse!,"LP, Gatefold",5,1965,887766,Spiritual Jazz,2024-03-01 18:00:00,VG+,VG+,'
  ].join("\n");

  const result = evalInApp(`
    (() => {
      state.crateIds = [];
      state.discogsCollectionIds = [];
      state.crates = [];
      state.albumCrateMap = {};
      state.albumRatings = {};

      // Check empty shelf UI renders Import Shelf from CSV button
      state.activeTab = "crate";
      render();
      const emptyHtml = document.getElementById("app-viewport").innerHTML;

      // Run Discogs CSV import
      const imp = importShelfFromCsvText(${JSON.stringify(discogsCsv)});

      // Check populated shelf UI renders Export CSV + Import CSV buttons
      state.activeTab = "crate";
      render();
      const popHtml = document.getElementById("app-viewport").innerHTML;

      // Check Settings UI renders Shelf CSV Backup card with Export + Import buttons
      state.activeTab = "settings";
      render();
      const settingsHtml = document.getElementById("app-viewport").innerHTML;

      return {
        imp,
        crateIds: state.crateIds.slice(),
        crateNames: state.crates.map(c => c.name),
        kobRating: state.albumRatings["kind-of-blue"],
        blakeyArtist: ALBUMS["discogs-554433"] && ALBUMS["discogs-554433"].artist,
        blakeyCrate: state.albumCrateMap["discogs-554433"] || "",
        coltraneCrateId: state.albumCrateMap["a-love-supreme"] || "",
        coltraneSynced: state.discogsCollectionIds.includes("a-love-supreme"),
        hasEmptyCsvBtn: emptyHtml.includes('id="empty-import-csv-btn"'),
        hasPopExportBtn: popHtml.includes('id="export-discogs-csv-btn"'),
        hasPopImportBtn: popHtml.includes('id="import-shelf-csv-btn"'),
        hasSettingsCard: settingsHtml.includes('id="settings-csv-card"'),
        hasSettingsExportBtn: settingsHtml.includes('id="settings-export-csv-btn"'),
        hasSettingsImportBtn: settingsHtml.includes('id="settings-import-csv-btn"')
      };
    })()
  `);

  assert.equal(result.imp.ok, true);
  assert.equal(result.imp.addedCount, 3);
  assert.equal(result.imp.cratesCreated, 2, "Should create Jazz Classics and Spiritual Jazz while skipping Uncategorized");
  assert.ok(Array.from(result.crateIds).includes("kind-of-blue"), "Should match curated classic Kind of Blue via release_id 2252871");
  assert.ok(Array.from(result.crateIds).includes("discogs-554433"));
  assert.ok(Array.from(result.crateIds).includes("a-love-supreme"), "Should match curated classic A Love Supreme via artist+title");
  assert.deepEqual(Array.from(result.crateNames), ["Jazz Classics", "Spiritual Jazz"]);
  assert.equal(result.kobRating, 5);
  assert.equal(result.blakeyArtist, "Art Blakey & The Jazz Messengers");
  assert.equal(result.blakeyCrate, "", "Uncategorized folder must remain uncrated");
  assert.ok(result.coltraneCrateId, "Coltrane should be filed into Spiritual Jazz crate");
  assert.equal(result.coltraneSynced, true, "Discogs CSV rows with release_id should be marked synced on Discogs");
  assert.equal(result.hasEmptyCsvBtn, true);
  assert.equal(result.hasPopExportBtn, false);
  assert.equal(result.hasPopImportBtn, false);
  assert.equal(result.hasSettingsCard, true);
  assert.equal(result.hasSettingsExportBtn, true);
  assert.equal(result.hasSettingsImportBtn, true);
  assert.ok(INDEX_HTML.includes('id="shelf-csv-file-input"'), "Static HTML shell must include hidden shelf CSV file input");
});


// ============================================================================
// 61. Netlify Identity Invite-Only Google OAuth Error Visibility & Deferred Boot Token Handling
// ============================================================================
test("Google OAuth surfaces Invite-only (disable_signup) errors prominently at top of auth modal and safely defers boot access_token completion", async () => {
  const { evalInApp, ctx } = createClientHarness({
    fetchHandler: async (url) => {
      if (url === "/.netlify/functions/auth?action=providers") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            identity: { enabled: true, autoconfirm: false, disableSignup: true, google: true },
            providers: { apple: false, google: true, facebook: false, email: true }
          })
        };
      }
      if (url === "/.netlify/identity/settings") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            external: { google: true, email: true },
            disable_signup: true,
            autoconfirm: false
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });

  // 1. Clicking Continue with Google in Create Account mode while Netlify Identity is Invite-only shows clear explanation instead of bouncing silently
  await evalInApp(`
    (async () => {
      state.authPanelMode = "signup";
      await startSocialLogin("google");
    })()
  `);
  const signupErr = evalInApp(`state.authError`);
  assert.ok(signupErr.includes("Invite only"), `Expected Invite only guidance, got: ${signupErr}`);
  const modalHtml = evalInApp(`renderAuthModalHtml()`);
  const errPos = modalHtml.indexOf('id="auth-error-msg"');
  const googleBtnPos = modalHtml.indexOf('data-auth-provider="google"');
  assert.ok(errPos > -1 && googleBtnPos > -1 && errPos < googleBtnPos, "Auth error banner must appear ABOVE the Google button so mobile users see it immediately");

  // 2. Returning from Netlify Identity with #error=access_denied&error_description=Signups+not+allowed+for+this+instance translates error clearly
  evalInApp(`state.authError = ""; state.showAuthModal = false;`);
  ctx.window.location.hash = "#error=access_denied&error_description=Signups+not+allowed+for+this+instance";
  const handled = evalInApp(`handleAuthOAuthHash()`);
  assert.equal(handled, true);
  assert.equal(evalInApp(`state.showAuthModal`), true);
  const translated = evalInApp(`state.authError`);
  assert.ok(translated.includes("Invite only") && translated.includes("Registration"), `Expected translated Invite-only error, got: ${translated}`);
});


// ============================================================================
// 62. Direct Album Share Cloud API (social.mjs) & Discogs Release Artwork/Metadata Enrichment
// ============================================================================
test("social.mjs createAlbumShare/getAlbumShare stores & returns full album snapshot with branch isolation, and discogs.mjs release returns cover + metadata", async () => {
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");
  const { default: discogsHandler } = await import("../netlify/functions/discogs.mjs");

  const storesByName = new Map();
  const getScopedStore = (name) => {
    if (!storesByName.has(name)) {
      const m = new Map();
      storesByName.set(name, {
        async get(k) { return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null; },
        async setJSON(k, v) { m.set(k, JSON.parse(JSON.stringify(v))); }
      });
    }
    return storesByName.get(name);
  };

  const fullAlbum = {
    id: "discogs-884422",
    title: "In a Silent Way",
    artist: "Miles Davis",
    year: "1969",
    label: "Columbia",
    catalogNo: "CS 9875",
    genre: "Jazz · Fusion",
    cover: "https://i.discogs.com/silent-way-cover.jpg",
    tagline: "Electric jazz-fusion milestone sculpted by Teo Macero.",
    story: ["Recorded in a single February 1969 session at CBS 30th Street Studio."],
    sessionFacts: [{ label: "Recorded", value: "February 18, 1969" }],
    historicalImportance: "Heralded the birth of jazz fusion.",
    titleOrigin: "Named after Joe Zawinul's ethereal ballad.",
    genreInfluence: "Bridged modal jazz, ambient minimalism, and electric rock.",
    recordingNotes: "Teo Macero looped tape edits to create hypnotic side-long suites.",
    personnel: [{ name: "Miles Davis", role: "Trumpet", note: "Leader" }, { name: "Wayne Shorter", role: "Soprano Saxophone", note: "" }],
    tracks: [
      { side: "A", title: "Shhh / Peaceful", length: "18:16" },
      { side: "B", title: "In a Silent Way / It's About That Time", length: "19:52" }
    ],
    bestPressings: [{ name: "1969 2-Eye Pitman Press", note: "Warm analog staging", discogsUrl: "https://www.discogs.com/release/884422" }],
    discogs: {
      releaseId: "884422",
      masterId: "65609",
      releaseUrl: "https://www.discogs.com/release/884422",
      masterUrl: "https://www.discogs.com/master/65609"
    },
    isDiscogsImport: true,
    storyLoaded: true,
    storyLang: "en"
  };

  // 1. Create album share on dev branch
  const createRes = await handleSocialRequest(
    new Request("https://dev--endgroove.netlify.app/.netlify/functions/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "createAlbumShare",
        album: fullAlbum,
        sharedBy: "Lena",
        sharedHandle: "lena_vinyl",
        note: "Essential late-night spin!",
        rating: 5,
        crateName: "Electric Jazz"
      })
    }),
    { storeFactory: getScopedStore }
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.ok(created.shareId && created.shareId.length >= 4);
  assert.equal(created.share.album.title, "In a Silent Way");
  assert.equal(created.share.album.cover, "https://i.discogs.com/silent-way-cover.jpg");
  assert.equal(created.share.album.storyLoaded, true);
  assert.equal(created.share.album.tracks.length, 2);
  assert.equal(created.share.album.personnel.length, 2);
  assert.equal(created.share.sharedBy, "Lena");
  assert.equal(created.share.rating, 5);
  assert.equal(created.share.crateName, "Electric Jazz");

  // 2. Fetch album share back on dev branch
  const getRes = await handleSocialRequest(
    new Request(`https://dev--endgroove.netlify.app/.netlify/functions/social?action=getAlbumShare&id=${encodeURIComponent(created.shareId)}`),
    { storeFactory: getScopedStore }
  );
  assert.equal(getRes.status, 200);
  const fetched = await getRes.json();
  assert.equal(fetched.ok, true);
  assert.equal(fetched.share.album.id, "discogs-884422");
  assert.equal(fetched.share.album.story[0], fullAlbum.story[0]);
  assert.equal(fetched.share.album.historicalImportance, fullAlbum.historicalImportance);
  assert.equal(fetched.share.note, "Essential late-night spin!");

  // 3. Branch isolation: prod store must NOT see dev share, and unknown ID returns 404
  const prodGetRes = await handleSocialRequest(
    new Request(`https://endgroove.netlify.app/.netlify/functions/social?action=getAlbumShare&id=${encodeURIComponent(created.shareId)}`),
    { storeFactory: getScopedStore }
  );
  assert.equal(prodGetRes.status, 404);

  const badIdRes = await handleSocialRequest(
    new Request("https://dev--endgroove.netlify.app/.netlify/functions/social?action=getAlbumShare&id=ab"),
    { storeFactory: getScopedStore }
  );
  assert.equal(badIdRes.status, 400);

  // 4. Verify discogs.mjs action: "release" enriches cover + title/artist/year/label/catalogNo/genre/masterId
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes("/releases/884422"));
      return new Response(JSON.stringify({
        id: 884422,
        master_id: 65609,
        title: "In a Silent Way",
        artists: [{ name: "Miles Davis (2)" }],
        year: 1969,
        labels: [{ name: "Columbia", catno: "CS 9875" }],
        genres: ["Jazz"],
        styles: ["Fusion", "Modal"],
        images: [{ uri: "https://i.discogs.com/silent-way-hi.jpg" }],
        tracklist: [{ position: "A", title: "Shhh / Peaceful", duration: "18:16" }],
        extraartists: [{ name: "Teo Macero", role: "Producer" }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const relRes = await discogsHandler(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release", releaseId: "884422" })
    }));
    assert.equal(relRes.status, 200);
    const relData = await relRes.json();
    assert.equal(relData.ok, true);
    assert.equal(relData.release.title, "In a Silent Way");
    assert.equal(relData.release.artist, "Miles Davis");
    assert.equal(relData.release.year, "1969");
    assert.equal(relData.release.label, "Columbia");
    assert.equal(relData.release.catalogNo, "CS 9875");
    assert.equal(relData.release.genre, "Jazz · Fusion");
    assert.equal(relData.release.cover, "https://i.discogs.com/silent-way-hi.jpg");
    assert.equal(relData.release.masterId, "65609");
    assert.equal(relData.release.tracks.length, 1);
    assert.equal(relData.release.personnel.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});


// ============================================================================
// 63. Client Direct Album Share Links (?share=, ?album=, #album= UTF-8) End-to-End
// ============================================================================
test("Client generates direct album share links from My Shelf & Story and recipients open them straight into Story view with full features without losing their shelf", async () => {
  const sharedSnapshot = {
    id: "discogs-773311",
    title: "Black Focus",
    artist: "Yussef Kamaal",
    year: "2016",
    label: "Brownswood Recordings",
    catalogNo: "BWOOD0155LP",
    genre: "Jazz · Broken Beat",
    cover: "https://i.discogs.com/black-focus.jpg",
    tagline: "South London jazz-funk fire.",
    story: ["Yussef Dayes and Kamaal Williams sparked a London jazz renaissance."],
    sessionFacts: [{ label: "Label", value: "Brownswood Recordings" }],
    historicalImportance: "Defined the new UK jazz wave.",
    personnel: [{ name: "Yussef Dayes", role: "Drums", note: "" }, { name: "Kamaal Williams", role: "Keyboards", note: "" }],
    tracks: [{ side: "A1", title: "Black Focus", length: "5:02" }, { side: "A2", title: "Strings of Light", length: "8:30" }],
    discogs: {
      releaseId: "773311",
      masterId: "1086200",
      releaseUrl: "https://www.discogs.com/release/773311",
      masterUrl: "https://www.discogs.com/master/1086200"
    },
    isDiscogsImport: true,
    storyLoaded: true,
    storyLang: "en"
  };

  // --- Part A: Sender creates links (curated classic -> ?album=, cloud album -> ?share=, offline -> #album=) ---
  let postedShareBody = null;
  const sender = createClientHarness({ seedTestFixtures: true, 
    fetchHandler: async (url, opts) => {
      if (url === "/.netlify/functions/social" && (opts.method || "").toUpperCase() === "POST") {
        postedShareBody = JSON.parse(opts.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, shareId: "ShrAbc1234", share: { shareId: "ShrAbc1234", album: postedShareBody.album } })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });

  const senderOut = await sender.evalInApp(`
    (async () => {
      ALBUMS["discogs-773311"] = normalizeAlbum(${JSON.stringify(sharedSnapshot)});
      state.importedAlbums["discogs-773311"] = ALBUMS["discogs-773311"];
      state.crateIds = ["kind-of-blue", "discogs-773311"];
      state.albumRatings["discogs-773311"] = 5;
      state.username = "lena";

      // Verify My Shelf card has 1-tap Share button and Story has Link button
      state.activeTab = "crate";
      render();
      const crateHtml = document.getElementById("app-viewport").innerHTML;

      state.selectedAlbumId = "discogs-773311";
      state.activeTab = "story";
      render();
      const storyHtml = document.getElementById("app-viewport").innerHTML;

      const classicOfflineUrl = buildAlbumShareUrl("kind-of-blue", { note: "Desert island record" });
      const cloudUrl = await createDirectAlbumShareUrl("discogs-773311", { note: "Incredible drums" });
      const fallbackHashUrl = buildAlbumShareUrl("discogs-773311", { note: "Винил мечты!" });

      return {
        hasCrateShareBtn: crateHtml.includes('data-share-crate-album="discogs-773311"') && crateHtml.includes("share-crate-btn"),
        hasStoryShareBtn: storyHtml.includes('id="story-share-social-btn"') && !storyHtml.includes('id="story-copy-link-btn"'),
        classicOfflineUrl,
        cloudUrl,
        fallbackHashUrl
      };
    })()
  `);

  assert.equal(senderOut.hasCrateShareBtn, true, "My Shelf album card must render 1-tap Share link button");
  assert.equal(senderOut.hasStoryShareBtn, true, "Story view must render Share button without redundant Link button");
  assert.ok(senderOut.classicOfflineUrl.includes("?album=kind-of-blue"), `Expected curated ?album= link, got ${senderOut.classicOfflineUrl}`);
  assert.equal(senderOut.cloudUrl, "https://endgroove.netlify.app/s/ShrAbc1234");
  assert.equal(postedShareBody.action, "createAlbumShare");
  assert.equal(postedShareBody.album.cover, "https://i.discogs.com/black-focus.jpg");
  assert.equal(postedShareBody.album.storyLoaded, true);
  assert.ok(senderOut.fallbackHashUrl.startsWith("https://endgroove.netlify.app/#album="));

  // --- Part B: Recipient opens ?share=ShrAbc1234 while already having their own shelf ---
  const recipientShelfKey = "endgroove_guest_v1";
  const recipientInitialShelf = JSON.stringify({
    crateIds: ["a-love-supreme"],
    discogsCollectionIds: [],
    streamingService: "apple",
    importedAlbums: {},
    crates: [],
    albumCrateMap: {},
    albumRatings: { "a-love-supreme": 5 }
  });

  let priceFetchCalled = false;
  const recipientCloud = createClientHarness({ seedTestFixtures: true, 
    search: "?share=ShrAbc1234",
    initialStorage: { [recipientShelfKey]: recipientInitialShelf },
    fetchHandler: async (url) => {
      if (url === "/.netlify/functions/social?action=getAlbumShare&id=ShrAbc1234") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            share: {
              shareId: "ShrAbc1234",
              album: sharedSnapshot,
              sharedBy: "Lena <script>x</script>",
              note: "Incredible drums & bass!",
              rating: 5,
              crateName: "UK Jazz"
            }
          })
        };
      }
      if (url.startsWith("/.netlify/functions/prices")) {
        priceFetchCalled = true;
        return { ok: true, status: 200, json: async () => ({ ok: true, prices: { lowestPrice: "$32.00", numForSale: 14 } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });

  // Wait for queued microtask + async cloud fetch to resolve
  await new Promise((r) => setTimeout(r, 25));

  const recCloudState = recipientCloud.evalInApp(`({
    activeTab: state.activeTab,
    selectedAlbumId: state.selectedAlbumId,
    crateIds: state.crateIds.slice(),
    albumTitle: ALBUMS[state.selectedAlbumId] && ALBUMS[state.selectedAlbumId].title,
    albumCover: ALBUMS[state.selectedAlbumId] && ALBUMS[state.selectedAlbumId].cover,
    storyLoaded: ALBUMS[state.selectedAlbumId] && ALBUMS[state.selectedAlbumId].storyLoaded,
    tracksCount: ALBUMS[state.selectedAlbumId] ? ALBUMS[state.selectedAlbumId].tracks.length : 0,
    personnelCount: ALBUMS[state.selectedAlbumId] ? ALBUMS[state.selectedAlbumId].personnel.length : 0,
    viewportHtml: document.getElementById("app-viewport").innerHTML
  })`);

  assert.equal(recCloudState.activeTab, "story", "Opening ?share= must land straight on Story view");
  assert.equal(recCloudState.selectedAlbumId, "discogs-773311");
  assert.equal(recCloudState.albumTitle, "Black Focus");
  assert.equal(recCloudState.albumCover, "https://i.discogs.com/black-focus.jpg");
  assert.equal(recCloudState.storyLoaded, true);
  assert.equal(recCloudState.tracksCount, 2);
  assert.equal(recCloudState.personnelCount, 2);
  assert.deepEqual(Array.from(recCloudState.crateIds), ["a-love-supreme"], "Opening a shared album must NOT overwrite the recipient's existing shelf");
  assert.ok(recCloudState.viewportHtml.includes('id="shared-album-banner"'), "Story view must show Shared-by banner");
  assert.ok(recCloudState.viewportHtml.includes('id="shared-banner-add-shelf-btn"'), "Banner must include 1-tap Add to My Shelf button");
  assert.ok(recCloudState.viewportHtml.includes("Lena &lt;script&gt;x&lt;/script&gt;"), "Shared banner must HTML-escape untrusted sender metadata");
  assert.ok(!recCloudState.viewportHtml.includes("<script>x</script>"), "Raw script tags must never be injected into banner HTML");
  assert.ok(recCloudState.viewportHtml.includes("https://i.discogs.com/black-focus.jpg"), "Artwork must render in Story view");
  const recStoryHtml = recipientCloud.evalInApp(`state.storySection = "story"; renderStoryView();`);
  assert.ok(recStoryHtml.includes("Yussef Dayes and Kamaal Williams"), "Full story must render immediately");
  const recPressingHtml = recipientCloud.evalInApp(`state.storySection = "pressing"; renderStoryView();`);
  assert.ok(recPressingHtml.includes("https://www.discogs.com/release/773311"), "Discogs release link must be enabled in Pressing tab");
  assert.equal(priceFetchCalled, true, "Opening shared album must trigger marketplace price lookup");

  // --- Part C: Recipient opens self-contained UTF-8 #album=<base64url> fallback (no cloud story preloaded) ---
  const hashPart = senderOut.fallbackHashUrl.slice(senderOut.fallbackHashUrl.indexOf("#album="));
  let storyEnrichCalled = false;
  let releaseEnrichCalled = false;
  const recipientHash = createClientHarness({ seedTestFixtures: true, 
    hash: hashPart,
    initialStorage: { [recipientShelfKey]: recipientInitialShelf },
    fetchHandler: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : {};
      if (url === "/.netlify/functions/discogs" && body.action === "release") {
        releaseEnrichCalled = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            release: {
              title: "Black Focus",
              artist: "Yussef Kamaal",
              year: "2016",
              label: "Brownswood Recordings",
              catalogNo: "BWOOD0155LP",
              genre: "Jazz · Broken Beat",
              cover: "https://i.discogs.com/black-focus.jpg",
              masterId: "1086200",
              tracks: [{ side: "A1", title: "Black Focus", length: "5:02" }],
              personnel: [{ name: "Yussef Dayes", role: "Drums", note: "" }]
            }
          })
        };
      }
      if (url === "/.netlify/functions/identify" && body.action === "story") {
        storyEnrichCalled = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            storySource: "gemini",
            album: {
              story: ["Auto-loaded full liner notes for the shared #album link."],
              historicalImportance: "Landmark UK jazz release."
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  await new Promise((r) => setTimeout(r, 35));

  const recHashState = recipientHash.evalInApp(`({
    activeTab: state.activeTab,
    selectedAlbumId: state.selectedAlbumId,
    crateIds: state.crateIds.slice(),
    bannerNote: state.sharedAlbumBanner && state.sharedAlbumBanner.note,
    storyLoaded: ALBUMS[state.selectedAlbumId] && ALBUMS[state.selectedAlbumId].storyLoaded,
    firstStoryPara: ALBUMS[state.selectedAlbumId] && ALBUMS[state.selectedAlbumId].story[0],
    cover: ALBUMS[state.selectedAlbumId] && ALBUMS[state.selectedAlbumId].cover
  })`);

  assert.equal(recHashState.activeTab, "story");
  assert.equal(recHashState.selectedAlbumId, "discogs-773311");
  assert.equal(recHashState.bannerNote, "Винил мечты!", "UTF-8 note must survive base64url round-trip intact");
  assert.deepEqual(Array.from(recHashState.crateIds), ["a-love-supreme"], "Hash link must preserve recipient shelf");
  assert.equal(releaseEnrichCalled, true, "Opening #album= without story must auto-fetch Discogs release tracks/credits/artwork");
  assert.equal(storyEnrichCalled, true, "Opening #album= without story must auto-load full story");
  assert.equal(recHashState.storyLoaded, true);
  assert.equal(recHashState.firstStoryPara, "Auto-loaded full liner notes for the shared #album link.");
  assert.equal(recHashState.cover, "https://i.discogs.com/black-focus.jpg");

  // --- Part D: Recipient opens curated classic ?album=kind-of-blue&by=Lena&r=5 ---
  const recipientClassic = createClientHarness({ seedTestFixtures: true, 
    search: "?album=kind-of-blue&by=Lena&r=5&n=Desert+island+record",
    initialStorage: { [recipientShelfKey]: recipientInitialShelf },
    fetchHandler: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
  });
  await new Promise((r) => setTimeout(r, 20));
  const recClassicState = recipientClassic.evalInApp(`({
    activeTab: state.activeTab,
    selectedAlbumId: state.selectedAlbumId,
    crateIds: state.crateIds.slice(),
    sharedBy: state.sharedAlbumBanner && state.sharedAlbumBanner.sharedBy,
    rating: state.sharedAlbumBanner && state.sharedAlbumBanner.rating,
    note: state.sharedAlbumBanner && state.sharedAlbumBanner.note,
    storyLen: ALBUMS["kind-of-blue"].story.length
  })`);
  assert.equal(recClassicState.activeTab, "story");
  assert.equal(recClassicState.selectedAlbumId, "kind-of-blue");
  assert.equal(recClassicState.sharedBy, "Lena");
  assert.equal(recClassicState.rating, 5);
  assert.equal(recClassicState.note, "Desert island record");
  assert.ok(recClassicState.storyLen >= 1);
  assert.deepEqual(Array.from(recClassicState.crateIds), ["a-love-supreme"]);
});


// ============================================================================
// 64. Social Preview Landing Page (share-page.mjs) for Facebook & X Open Graph + netlify.toml /s/* Route
// ============================================================================
test("share-page.mjs serves escaped Open Graph & Twitter Card tags, embedded cover image mode, branch isolation, and redirects to /?share=<id>", async () => {
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");
  const { handleSharePageRequest } = await import("../netlify/functions/share-page.mjs");

  const netlifyToml = fs.readFileSync(path.join(ROOT, "netlify.toml"), "utf8");
  assert.ok(netlifyToml.includes('from = "/s/*"') && netlifyToml.includes('to = "/.netlify/functions/share-page?id=:splat"'), "netlify.toml must rewrite /s/* to share-page function");

  const storesByName = new Map();
  const storeFactory = (name) => {
    if (!storesByName.has(name)) {
      const m = new Map();
      storesByName.set(name, {
        async get(k) { return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null; },
        async setJSON(k, v) { m.set(k, JSON.parse(JSON.stringify(v))); }
      });
    }
    return storesByName.get(name);
  };

  // 1. Create a shared album with HTTPS cover on dev branch
  const tinyPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const createHttps = await handleSocialRequest(
    new Request("https://dev--endgroove.netlify.app/.netlify/functions/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "createAlbumShare",
        album: {
          id: "discogs-9090",
          title: "Bitches Brew",
          artist: "Miles Davis",
          year: "1970",
          cover: "https://i.discogs.com/bitches-brew.jpg",
          tagline: "Double-LP electric jazz volcano."
        },
        sharedBy: 'Emil "Vinyl" <script>',
        note: "Must hear on headphones",
        rating: 5
      })
    }),
    { storeFactory }
  );
  const { shareId: idHttps } = await createHttps.json();

  const ogRes = await handleSharePageRequest(
    new Request(`https://dev--endgroove.netlify.app/s/${idHttps}`),
    { storeFactory }
  );
  assert.equal(ogRes.status, 200);
  const ogHtml = await ogRes.text();
  assert.ok(ogHtml.includes('property="og:type" content="music.album"'));
  assert.ok(ogHtml.includes('property="og:title" content="Bitches Brew — Miles Davis (1970)"'));
  assert.ok(ogHtml.includes('property="og:image" content="https://i.discogs.com/bitches-brew.jpg"'));
  assert.ok(ogHtml.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(ogHtml.includes(`/?share=${idHttps}`), "Share page must redirect browser straight to /?share=<id>");
  assert.ok(!ogHtml.includes('Emil "Vinyl" <script>'), "Untrusted sender name must be HTML-escaped");
  assert.ok(ogHtml.includes("Emil &quot;Vinyl&quot; &lt;script&gt;"));

  // 2. Create a shared album with embedded data:image/png cover and verify ?format=image serves binary PNG for og:image
  const createData = await handleSocialRequest(
    new Request("https://dev--endgroove.netlify.app/.netlify/functions/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "createAlbumShare",
        album: {
          id: "kind-of-blue",
          title: "Kind of Blue",
          artist: "Miles Davis",
          year: "1959",
          cover: `data:image/png;base64,${tinyPngB64}`
        }
      })
    }),
    { storeFactory }
  );
  const { shareId: idData } = await createData.json();

  const dataPageRes = await handleSharePageRequest(
    new Request(`https://dev--endgroove.netlify.app/s/${idData}`),
    { storeFactory }
  );
  const dataPageHtml = await dataPageRes.text();
  assert.ok(dataPageHtml.includes(`https://dev--endgroove.netlify.app/s/${idData}?format=image`), "Data-URI cover must expose /s/<id>?format=image as og:image");

  const imgRes = await handleSharePageRequest(
    new Request(`https://dev--endgroove.netlify.app/s/${idData}?format=image`),
    { storeFactory }
  );
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get("content-type"), "image/png");
  const imgBuf = Buffer.from(await imgRes.arrayBuffer());
  assert.ok(imgBuf.length > 20, "Image endpoint must return decoded PNG bytes");
});


// ============================================================================
// 65. Share to Facebook, X, Instagram & iPhone Share Link Regression (Never ?profile=)
// ============================================================================
test("Share Album Modal renders X, Facebook, Instagram Story, Copy Link & iPhone native share and never generates ?profile= links even when page opened with ?profile=", async () => {
  const { evalInApp, ctx } = createClientHarness({
    hostname: "dev--endgroove.netlify.app",
    search: "?profile=emilrasamat",
    fetchHandler: async (url, opts) => {
      if (url === "/.netlify/functions/social" && (opts.method || "").toUpperCase() === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, shareId: "DevShare99" })
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });

  // Track synchronous navigator.share invocation (critical for iOS Safari user gesture)
  const shareCalls = [];
  ctx.navigator.share = async (payload) => { shareCalls.push(payload); };
  ctx.navigator.clipboard = { writeText: async () => {} };

  const out = await evalInApp(`
    (async () => {
      state.username = "emilrasamat";
      ALBUMS["discogs-5050"] = normalizeAlbum({
        id: "discogs-5050",
        title: "Head Hunters",
        artist: "Herbie Hancock",
        year: "1973",
        label: "Columbia",
        catalogNo: "KC 32731",
        cover: "https://i.discogs.com/head-hunters.jpg",
        discogs: { releaseId: "5050" },
        isDiscogsImport: true
      });
      state.crateIds = ["discogs-5050"];
      state.albumRatings["discogs-5050"] = 5;

      // Open Share Modal immediately (mimics tapping Share on My Shelf or Story)
      const instantUrl = openShareAlbumModal("discogs-5050", { note: "Funky basslines!" });
      const immediateModalHtml = renderShareAlbumModalHtml();
      return { baseUrl: getAppShareBaseUrl(), instantUrl, immediateModalHtml };
    })()
  `);

  // Wait using Node's real timer for cloud /s/DevShare99 resolution
  await new Promise(r => setTimeout(r, 25));

  const out2 = await evalInApp(`
    (async () => {
      const resolvedUrl = state.shareModal.url;
      const resolvedModalHtml = renderShareAlbumModalHtml();
      triggerNativeShareSync("discogs-5050", resolvedUrl, state.shareModal.note);
      const xUrl = buildXShareUrl("discogs-5050", resolvedUrl, "Funky basslines!");
      const fbUrl = buildFacebookShareUrl("discogs-5050", resolvedUrl, "Funky basslines!");
      const igRes = await shareAlbumToInstagram("discogs-5050", { note: "Funky basslines!", shareUrl: resolvedUrl });
      return { resolvedUrl, resolvedModalHtml, xUrl, fbUrl, igRes };
    })()
  `);
  Object.assign(out, out2);

  assert.equal(out.baseUrl, "https://dev--endgroove.netlify.app/", "Base share URL must strip ?profile=emilrasamat");
  assert.ok(!out.instantUrl.includes("?profile="), `Instant share URL must NEVER contain ?profile=, got: ${out.instantUrl}`);
  assert.ok(out.instantUrl.startsWith("https://dev--endgroove.netlify.app/#album="), `Instant Discogs fallback must be #album=, got: ${out.instantUrl}`);
  assert.equal(out.resolvedUrl, "https://dev--endgroove.netlify.app/s/DevShare99", "Cloud share URL must resolve to /s/<shareId>");
  assert.ok(!out.resolvedUrl.includes("?profile="), "Resolved share URL must NEVER contain ?profile=");

  // Verify Facebook, Instagram, Telegram & Generic Share icon row + Copy & Feed buttons exist in Share Album Modal
  assert.ok(out.resolvedModalHtml.includes('id="share-album-modal"'));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-url-input"') && out.resolvedModalHtml.includes("https://dev--endgroove.netlify.app/s/DevShare99"));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-copy-btn"'));
  assert.ok(out.resolvedModalHtml.includes('grid grid-cols-4 gap-2'));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-fb-btn"'));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-ig-btn"'));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-tg-btn"'));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-ig-download-btn"'));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-native-btn"'));
  assert.ok(out.resolvedModalHtml.includes('id="share-modal-feed-btn"'));

  // Verify X & Facebook share URLs carry the direct album link (and never ?profile=)
  assert.ok(out.xUrl.startsWith("https://x.com/intent/tweet?"));
  assert.ok(out.xUrl.includes(encodeURIComponent("https://dev--endgroove.netlify.app/s/DevShare99")));
  assert.ok(out.xUrl.includes("Head+Hunters"));
  assert.ok(out.fbUrl.startsWith("https://www.facebook.com/sharer/sharer.php?"));
  assert.ok(out.fbUrl.includes(encodeURIComponent("https://dev--endgroove.netlify.app/s/DevShare99")));
  assert.ok(!out.fbUrl.includes("profile%3D"));

  // Verify synchronous iOS navigator.share payload
  assert.equal(shareCalls.length, 1);
  assert.equal(shareCalls[0].url, "https://dev--endgroove.netlify.app/s/DevShare99");
  assert.ok(shareCalls[0].title.includes("Head Hunters"));

  // Verify Instagram share result
  assert.equal(out.igRes.ok, true);
  assert.equal(out.igRes.url, "https://dev--endgroove.netlify.app/s/DevShare99");
});

// ============================================================================
// 66. feedback.mjs: In-App Suggestions -> Email to emil.rasamat@gmail.com (Resend, SendGrid, Webhook, Blobs & mailto Fallback)
// ============================================================================
test("feedback.mjs turns user suggestions into emails addressed to emil.rasamat@gmail.com with validation, Resend/SendGrid/Webhook support, branch-scoped Blobs archival, and mailto fallback", async () => {
  const { createFeedbackHandler, DEFAULT_FEEDBACK_EMAIL, buildFeedbackEmailPayload } = await import("../netlify/functions/feedback.mjs");
  assert.equal(DEFAULT_FEEDBACK_EMAIL, "emil.rasamat@gmail.com");

  // Validation checks
  const basicHandler = createFeedbackHandler({ env: {} });
  const badMethodRes = await basicHandler(new Request("https://dev--endgroove.netlify.app/.netlify/functions/feedback", { method: "GET" }));
  assert.equal(badMethodRes.status, 405);

  const emptyRes = await basicHandler(new Request("https://dev--endgroove.netlify.app/.netlify/functions/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "suggestion", title: "Short", details: "hi" })
  }));
  assert.equal(emptyRes.status, 400);

  const badEmailRes = await basicHandler(new Request("https://dev--endgroove.netlify.app/.netlify/functions/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "suggestion", title: "Idea", details: "Add turntable RPM strobe tool", senderEmail: "not-an-email" })
  }));
  assert.equal(badEmailRes.status, 400);

  // Header injection + secret stripping + HTML escaping check
  const payload = buildFeedbackEmailPayload({
    type: "suggestion",
    title: "[Suggestion] Add RPM strobe\r\nBcc: evil@attacker.com",
    details: "Would love a 33/45 RPM strobe <script>alert(1)</script>",
    senderName: "Lena\r\nCC: bad@x.com",
    senderEmail: "lena@example.com",
    includeDiagnostics: true,
    diagnostics: {
      commitSha: "abc1234",
      theme: "night",
      language: "en",
      discogsToken: "SECRET_SHOULD_BE_DROPPED",
      authToken: "SECRET_JWT_DROPPED"
    }
  });
  assert.equal(payload.to, "emil.rasamat@gmail.com");
  assert.ok(payload.subject.startsWith("[Endgroove Suggestion] Add RPM strobe"));
  assert.ok(!payload.subject.includes("\r") && !payload.subject.includes("\n"), "Subject must never contain CRLF");
  assert.ok(!payload.text.includes("SECRET_SHOULD_BE_DROPPED"), "Diagnostics whitelist must strip tokens");
  assert.ok(!payload.text.includes("SECRET_JWT_DROPPED"), "Diagnostics whitelist must strip auth tokens");
  assert.ok(!payload.html.includes("<script>"), "HTML email body must escape script tags");
  assert.ok(payload.mailtoUrl.startsWith("mailto:emil.rasamat%40gmail.com?subject="));

  // Resend API delivery + branch-scoped Blobs isolation
  const blobWrites = new Map();
  let openedStoreName = "";
  const mockStoreFactory = (name) => {
    openedStoreName = name;
    return {
      async setJSON(key, val) { blobWrites.set(key, val); },
      async get(key) { return blobWrites.get(key) || null; }
    };
  };
  let resendCall = null;
  const resendHandler = createFeedbackHandler({
    env: { RESEND_API_KEY: "re_test_key_123" },
    storeFactory: mockStoreFactory,
    fetchImpl: async (url, opts) => {
      resendCall = { url, opts, body: JSON.parse(opts.body) };
      return new Response(JSON.stringify({ id: "email_123" }), { status: 200 });
    }
  });

  const resendRes = await resendHandler(new Request("https://dev--endgroove.netlify.app/.netlify/functions/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "suggestion",
      title: "Wantlist price alerts",
      details: "Notify me when a 1st press drops under $50 on Discogs",
      senderName: "Alex",
      senderEmail: "alex@vinyl.io",
      includeDiagnostics: false
    })
  }));
  const resendData = await resendRes.json();
  assert.equal(resendRes.status, 200);
  assert.equal(resendData.ok, true);
  assert.equal(resendData.delivered, true);
  assert.equal(resendData.deliveryMethod, "resend");
  assert.equal(resendData.to, "emil.rasamat@gmail.com");
  assert.equal(resendData.stored, true);
  assert.equal(openedStoreName, "endgroove-feedback--branch-dev", "Branch deploy feedback must isolate Blobs store");
  assert.equal(blobWrites.size, 1);
  assert.equal(resendCall.url, "https://api.resend.com/emails");
  assert.deepEqual(resendCall.body.to, ["emil.rasamat@gmail.com"]);
  assert.equal(resendCall.body.reply_to, "alex@vinyl.io");
  assert.equal(resendCall.body.subject, "[Endgroove Suggestion] Wantlist price alerts");

  // SendGrid API delivery path
  let sgCall = null;
  const sgHandler = createFeedbackHandler({
    env: { SENDGRID_API_KEY: "SG.test_key" },
    storeFactory: mockStoreFactory,
    fetchImpl: async (url, opts) => {
      sgCall = { url, body: JSON.parse(opts.body) };
      return new Response(null, { status: 202 });
    }
  });
  const sgRes = await sgHandler(new Request("https://endgroove.netlify.app/.netlify/functions/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "suggestion", title: "Darker amber theme", details: "Add an OLED true-black listening room mode" })
  }));
  const sgData = await sgRes.json();
  assert.equal(sgData.delivered, true);
  assert.equal(sgData.deliveryMethod, "sendgrid");
  assert.equal(sgCall.body.personalizations[0].to[0].email, "emil.rasamat@gmail.com");

  // Fallback path when no server email key is set -> archives in Blobs & returns ready mailto URL
  const fallbackHandler = createFeedbackHandler({ env: {}, storeFactory: mockStoreFactory });
  const fbRes = await fallbackHandler(new Request("https://endgroove.netlify.app/.netlify/functions/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "suggestion", title: "Offline crate notes", details: "Let me jot listening notes offline" })
  }));
  const fbData = await fbRes.json();
  assert.equal(fbData.ok, true);
  assert.equal(fbData.delivered, false);
  assert.equal(fbData.deliveryMethod, "mailto_fallback");
  assert.equal(fbData.stored, true);
  assert.equal(fbData.to, "emil.rasamat@gmail.com");
  assert.ok(fbData.mailtoUrl.startsWith("mailto:emil.rasamat%40gmail.com?subject="));
});

// ============================================================================
// 67. Client In-App Suggestions UI: Header Quick Button, Email Composer to emil.rasamat@gmail.com & Async Submission States
// ============================================================================
test("Client exposes 1-tap Suggest button on Scan header, composes emails to emil.rasamat@gmail.com, and handles both direct delivery and mailto fallback", async () => {
  const { evalInApp, ctx } = createClientHarness();
  evalInApp(`
    state.discogsToken = "TOP_SECRET_PAT";
    state.authToken = "TOP_SECRET_AUTH";
    state.authUser = { id: "u1", name: "Kenji", nickname: "Kenji", email: "kenji@tokyo.jp" };
  `);

  // Scan screen exposes quick Suggest launcher
  const scanHtml = evalInApp(`renderScanView()`);
  assert.ok(!scanHtml.includes('id="header-suggest-btn"'), "Scan header must not render Suggest button");

  // Settings card mentions emil.rasamat@gmail.com
  const settingsHtml = evalInApp(`renderSettingsView()`);
  assert.ok(settingsHtml.includes("emil.rasamat@gmail.com"), "Settings feedback card must show destination email");

  // Modal renders email form addressed to emil.rasamat@gmail.com
  const modalHtml = evalInApp(`
    state.showFeedbackModal = true;
    state.feedbackType = "suggestion";
    state.feedbackTitleDraft = "Add cartridge alignment guide";
    state.feedbackDetailsDraft = "Printable protractor or camera alignment check would be awesome.";
    state.feedbackSenderNameDraft = "Kenji";
    state.feedbackSenderEmailDraft = "kenji@tokyo.jp";
    renderFeedbackModalHtml();
  `);
  assert.ok(modalHtml.includes("emil.rasamat@gmail.com"), "Modal must display emil.rasamat@gmail.com");
  assert.ok(modalHtml.includes('id="feedback-send-email-btn"'), "Modal must include primary Send Suggestion submit button");
  assert.ok(modalHtml.includes('id="feedback-mailto-btn"'), "Modal must include direct Mail App link");
  assert.ok(modalHtml.includes("mailto:emil.rasamat%40gmail.com?subject="), "Mail App link must target emil.rasamat@gmail.com");

  // Email body helper never leaks tokens
  const emailBody = evalInApp(`buildFeedbackEmailBody("suggestion", "Add cartridge alignment guide", "Details here", true, "Kenji", "kenji@tokyo.jp")`);
  assert.ok(emailBody.includes("From: Kenji"));
  assert.ok(emailBody.includes("Reply-To: kenji@tokyo.jp"));
  assert.ok(!emailBody.includes("TOP_SECRET_PAT"), "Email body must never leak Discogs token");
  assert.ok(!emailBody.includes("TOP_SECRET_AUTH"), "Email body must never leak auth token");

  // Validation error on empty details
  const emptySubmit = await evalInApp(`(async () => { state.feedbackDetailsDraft = " "; return await submitFeedbackInApp(); })()`);
  assert.equal(emptySubmit.ok, false);
  const errModal = evalInApp(`renderFeedbackModalHtml()`);
  assert.ok(errModal.includes('id="feedback-error-banner"'), "Empty submission must show inline error banner");

  // Direct delivery path (server returns delivered: true)
  let postedBody = null;
  ctx.fetch = async (url, opts) => {
    if (String(url).includes("/.netlify/functions/feedback")) {
      postedBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            delivered: true,
            deliveryMethod: "resend",
            to: "emil.rasamat@gmail.com",
            subject: "[Endgroove Suggestion] Add cartridge alignment guide",
            message: "Sent by email to emil.rasamat@gmail.com."
          };
        }
      };
    }
    return { ok: false, status: 404, async json() { return {}; } };
  };

  const deliveredRes = await evalInApp(`(async () => {
    state.feedbackDetailsDraft = "Printable protractor or camera alignment check would be awesome.";
    return await submitFeedbackInApp();
  })()`);
  assert.equal(deliveredRes.delivered, true);
  assert.equal(deliveredRes.to, "emil.rasamat@gmail.com");
  assert.equal(postedBody.senderEmail, "kenji@tokyo.jp");
  const sentHtml = evalInApp(`renderFeedbackModalHtml()`);
  assert.ok(sentHtml.includes("Suggestion Sent!"), "Delivered state must show Sent confirmation");
  assert.ok(sentHtml.includes("emil.rasamat@gmail.com"));
  assert.equal(evalInApp(`state.feedbackDetailsDraft`), "", "Delivered state should clear suggestion draft");

  // Fallback path (delivered: false -> shows 1-tap Open Email App button addressed to emil.rasamat@gmail.com)
  ctx.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        ok: true,
        delivered: false,
        deliveryMethod: "mailto_fallback",
        stored: true,
        to: "emil.rasamat@gmail.com",
        subject: "[Endgroove Suggestion] Vinyl cleaning log",
        mailtoUrl: "mailto:emil.rasamat%40gmail.com?subject=Test&body=Hello",
        message: "Saved and ready to email emil.rasamat@gmail.com."
      };
    }
  });
  const fallbackRes = await evalInApp(`(async () => {
    state.feedbackSubmitResult = null;
    state.feedbackTitleDraft = "Vinyl cleaning log";
    state.feedbackDetailsDraft = "Track ultrasonic cleaning dates per LP";
    return await submitFeedbackInApp();
  })()`);
  assert.equal(fallbackRes.delivered, false);
  const fallbackHtml = evalInApp(`renderFeedbackModalHtml()`);
  assert.ok(fallbackHtml.includes('id="feedback-launch-mailto-btn"'), "Fallback confirmation must expose 1-tap Open Email App link");
  assert.ok(fallbackHtml.includes("mailto:emil.rasamat%40gmail.com?subject="));
});

test("68. Native Android app project, adaptive icons, PWA service worker, CI, and EndgrooveAndroid JS bridge", async () => {
  const mustExist = [
    "android/settings.gradle",
    "android/build.gradle",
    "android/gradle.properties",
    "android/app/build.gradle",
    "android/build-apk.sh",
    "android/app/src/main/AndroidManifest.xml",
    "android/app/src/main/java/app/endgroove/MainActivity.java",
    "android/app/src/main/java/app/endgroove/EndgrooveFileProvider.java",
    "android/app/src/main/res/values/strings.xml",
    "android/app/src/dev/res/values/strings.xml",
    "android/app/src/main/res/values/colors.xml",
    "android/app/src/main/res/values/styles.xml",
    "android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml",
    "android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml",
    "icon-192.png",
    "sw.js",
    ".github/workflows/android-apk.yml"
  ];
  for (const rel of mustExist) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing Android/PWA file: ${rel}`);
  }
  for (const dpi of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
    for (const name of ["ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"]) {
      const iconPath = path.join(ROOT, "android/app/src/main/res", `mipmap-${dpi}`, name);
      assert.ok(fs.existsSync(iconPath), `Missing adaptive icon: mipmap-${dpi}/${name}`);
    }
  }

  const manifestXml = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.ok(manifestXml.includes("android.permission.CAMERA"));
  assert.ok(manifestXml.includes("android.permission.INTERNET"));
  assert.ok(manifestXml.includes("endgroove.netlify.app"));
  assert.ok(manifestXml.includes("dev--endgroove.netlify.app"));
  assert.ok(manifestXml.includes('android:authorities="${applicationId}.fileprovider"'));
  assert.ok(!manifestXml.includes('package="'), "AGP 8+ manifest should omit hardcoded package attribute");

  const mainJava = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/app/endgroove/MainActivity.java"), "utf8");
  assert.ok(mainJava.includes("onPermissionRequest"));
  assert.ok(mainJava.includes("onShowFileChooser"));
  assert.ok(mainJava.includes("openChromeCustomTab"));
  assert.ok(mainJava.includes("accounts.google.com"));
  assert.ok(mainJava.includes("file:///android_asset/www/index.html"));
  assert.ok(mainJava.includes('"EndgrooveAndroid"'));
  assert.ok(mainJava.includes('"mailto".equals(scheme)'));

  const webManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.ok(webManifest.icons.some((i) => i.src === "/icon-192.png" && i.sizes === "192x192"));
  assert.ok(webManifest.icons.some((i) => i.src === "/icon-512.png" && i.sizes === "512x512"));

  // Verify web-side EndgrooveAndroid bridge integration for CSV export & native share
  const { ctx, evalInApp } = createClientHarness({ seedTestFixtures: true });
  const bridgeCalls = [];
  ctx.window.EndgrooveAndroid = {
    getVersion: () => "1.0.0",
    share: (title, text, url) => bridgeCalls.push({ fn: "share", title, text, url }),
    saveAndShareFile: (filename, mimeType, b64) => bridgeCalls.push({ fn: "saveAndShareFile", filename, mimeType, b64 })
  };

  const shareOk = evalInApp(`(() => {
    const id = Object.keys(ALBUMS)[0];
    if (!state.crateIds.includes(id)) state.crateIds.push(id);
    return triggerNativeShareSync(id, "https://endgroove.netlify.app/?album=test", "Spinning tonight!");
  })()`);
  assert.equal(shareOk, true);
  assert.equal(bridgeCalls.filter((c) => c.fn === "share").length, 1);
  assert.ok(bridgeCalls[0].url.includes("https://endgroove.netlify.app"));

  const csvRes = evalInApp(`exportShelfToCsv(state.crateIds.slice(0, 2))`);
  assert.ok(csvRes && csvRes.count >= 1);
  const fileCall = bridgeCalls.find((c) => c.fn === "saveAndShareFile");
  assert.ok(fileCall, "CSV export should invoke EndgrooveAndroid.saveAndShareFile when running inside APK");
  assert.equal(fileCall.mimeType, "text/csv");
  assert.ok(Buffer.from(fileCall.b64, "base64").toString("utf8").includes("Artist"));
});

test("69. Google Play Store release signing config, ProGuard rules, AAB workflow, Privacy Policy, and Play graphics", async () => {
  const requiredFiles = [
    "android/app/proguard-rules.pro",
    "android/keystore.properties.example",
    "android/generate-upload-keystore.sh",
    "android/build-aab.sh",
    ".github/workflows/android-play-release.yml",
    "privacy.html",
    "android/play-store/PLAY_STORE_GUIDE.md",
    "android/play-store/play-icon-512x512.png",
    "android/play-store/feature-graphic-1024x500.png"
  ];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing Play Store release file: ${rel}`);
  }

  const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  for (const pat of ["android/keystore.properties", "*.jks", "*.keystore", "*.aab", "play-service-account*.json"]) {
    assert.ok(gitignore.includes(pat), `.gitignore must exclude ${pat}`);
  }

  const appGradle = fs.readFileSync(path.join(ROOT, "android/app/build.gradle"), "utf8");
  assert.ok(appGradle.includes("signingConfigs"), "Gradle must configure release signingConfigs");
  assert.ok(appGradle.includes("ENDGROOVE_KEYSTORE_PATH"));
  assert.ok(appGradle.includes("keystore.properties"));
  assert.ok(appGradle.includes("proguard-rules.pro"));
  assert.ok(appGradle.includes("enableSplit = false"), "Bundle must keep all 8 in-app languages bundled");

  const proguard = fs.readFileSync(path.join(ROOT, "android/app/proguard-rules.pro"), "utf8");
  assert.ok(proguard.includes("JavascriptInterface"));
  assert.ok(proguard.includes("EndgrooveFileProvider"));

  const playWorkflow = fs.readFileSync(path.join(ROOT, ".github/workflows/android-play-release.yml"), "utf8");
  assert.ok(playWorkflow.includes("ANDROID_UPLOAD_KEYSTORE_BASE64"));
  assert.ok(playWorkflow.includes("bundleProdRelease"));
  assert.ok(playWorkflow.includes("jarsigner -verify"));
  assert.ok(playWorkflow.includes("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"));
  assert.ok(!/^\s*if\s*:.*secrets\./m.test(playWorkflow), "GitHub Actions step if: must not reference secrets directly");

  const privacyHtml = fs.readFileSync(path.join(ROOT, "privacy.html"), "utf8");
  assert.ok(privacyHtml.includes("Endgroove Privacy Policy"));
  assert.ok(privacyHtml.includes("emil.rasamat@gmail.com"));
  assert.ok(privacyHtml.includes("Account &amp; Data Deletion"));

  // Verify exact PNG IHDR dimensions for Google Play Store icon (512x512) and feature graphic (1024x500)
  function readPngDims(rel) {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${rel} must be a valid PNG`);
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  assert.deepEqual(readPngDims("android/play-store/play-icon-512x512.png"), { w: 512, h: 512 });
  assert.deepEqual(readPngDims("android/play-store/feature-graphic-1024x500.png"), { w: 1024, h: 500 });
});

// ============================================================================
// 70. Settings Font Size Choice (Small / Medium / Large / XL) & Persistence
// ============================================================================
test("70. Settings offers Small/Medium/Large/XL font size choices that update root scale and persist", () => {
  const { evalInApp, storage } = createClientHarness();

  const settingsHtml = evalInApp(`(() => {
    state.activeTab = "settings";
    return renderSettingsView();
  })()`);
  assert.ok(settingsHtml.includes('id="settings-font-size-card"'), "Settings renders Font Size card");
  assert.ok(settingsHtml.includes('data-font-size="small"'), "Settings has Small option");
  assert.ok(settingsHtml.includes('data-font-size="medium"'), "Settings has Medium option");
  assert.ok(settingsHtml.includes('data-font-size="large"'), "Settings has Large option");
  assert.ok(settingsHtml.includes('data-font-size="xlarge"'), "Settings has XL option");

  const afterLarge = evalInApp(`(() => {
    setFontSize("large");
    return {
      fontSize: state.fontSize,
      rootPx: document.documentElement.style.fontSize,
      hasBodyClass: true,
      stored: localStorage.getItem("endgroove_font_size_v1")
    };
  })()`);
  assert.equal(afterLarge.fontSize, "large");
  assert.equal(afterLarge.rootPx, "18px");
  assert.equal(afterLarge.hasBodyClass, true);
  assert.equal(afterLarge.stored, "large");

  // Reloading app restores persisted fontSize
  const { evalInApp: evalReloaded } = createClientHarness({ initialStorage: { endgroove_font_size_v1: "xlarge" } });
  const restored = evalReloaded(`({ fontSize: state.fontSize, rootPx: document.documentElement.style.fontSize })`);
  assert.equal(restored.fontSize, "xlarge");
  assert.equal(restored.rootPx, "20px");
});

// ============================================================================
// 71. My Shelf Search, Sort (All Fields), Filters, and Group By Browse
// ============================================================================
test("71. My Shelf supports full-field search, sorting by every metadata attribute, filters, and group-by browse", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });

  const result = JSON.parse(JSON.stringify(evalInApp(`(() => {
    // Add 3 curated classics with varied artist, title, genre, label, year, rating, country, catalogNo, crate, discogs
    toggleCrate("kind-of-blue");   // Miles Davis, Jazz, Columbia, 1959
    toggleCrate("abbey-road");     // The Beatles, Rock, Apple Records, 1969
    toggleCrate("rumours");        // Fleetwood Mac, Rock, Warner Bros., 1977
    const crateJazz = createUserCrate("Jazz Vault");
    const crateRock = createUserCrate("Rock Gems");
    moveAlbumToCrate("kind-of-blue", crateJazz.id);
    moveAlbumToCrate("abbey-road", crateRock.id);
    state.activeCrateFilter = "all";
    setAlbumRating("kind-of-blue", 5);
    setAlbumRating("abbey-road", 3);
    setAlbumRating("rumours", 4);
    state.discogsCollectionIds = ["kind-of-blue"];

    const sortCheck = (field, dir = "asc") => {
      state.crateSortBy = field;
      state.crateSortDir = dir;
      return getFilteredAndSortedShelfAlbums().map(a => a.id);
    };

    const byArtistAsc = sortCheck("artist", "asc");
    const byArtistDesc = sortCheck("artist", "desc");
    const byTitleAsc = sortCheck("title", "asc");
    const byYearAsc = sortCheck("year", "asc");
    const byRatingDesc = sortCheck("rating", "desc");
    const byLabelAsc = sortCheck("label", "asc");
    const byGenreAsc = sortCheck("genre", "asc");
    const byCrateAsc = sortCheck("crate", "asc");
    const byCatalogAsc = sortCheck("catalog", "asc");
    const byCountryAsc = sortCheck("country", "asc");
    const byDiscogsDesc = sortCheck("discogs", "desc");

    // Search by crate name ("Rock Gems")
    state.crateSortBy = "added";
    state.crateSortDir = "asc";
    state.crateQuery = "Rock Gems";
    const byCrateSearch = getFilteredAndSortedShelfAlbums().map(a => a.id);

    // Search by year ("1977")
    state.crateQuery = "1977";
    const byYearSearch = getFilteredAndSortedShelfAlbums().map(a => a.id);

    // Filter by Discogs status (unsynced)
    state.crateQuery = "";
    state.crateDiscogsFilter = "unsynced";
    const unsyncedOnly = getFilteredAndSortedShelfAlbums().map(a => a.id);

    // Render grouped by label
    state.crateDiscogsFilter = "all";
    state.crateGroupBy = "label";
    state.showShelfFilters = true;
    state.showShelfSort = true;
    const html = renderCrateView();

    return {
      byArtistAsc, byArtistDesc, byTitleAsc, byYearAsc, byRatingDesc,
      byLabelAsc, byGenreAsc, byCrateAsc, byCatalogAsc, byCountryAsc, byDiscogsDesc,
      byCrateSearch, byYearSearch, unsyncedOnly, html
    };
  })()`)));

  assert.deepEqual(result.byArtistAsc, ["rumours", "kind-of-blue", "abbey-road"], "Sort by artist ascending (Fleetwood Mac, Miles Davis, The Beatles)");
  assert.deepEqual(result.byArtistDesc, ["abbey-road", "kind-of-blue", "rumours"], "Sort by artist descending");
  assert.deepEqual(result.byTitleAsc, ["abbey-road", "kind-of-blue", "rumours"], "Sort by album title ascending");
  assert.deepEqual(result.byYearAsc, ["kind-of-blue", "abbey-road", "rumours"], "Sort by year ascending (1959, 1969, 1977)");
  assert.deepEqual(result.byRatingDesc, ["kind-of-blue", "rumours", "abbey-road"], "Sort by rating descending (5, 4, 3)");
  assert.equal(result.byLabelAsc[0], "abbey-road", "Sort by recording company (Apple Records first)");
  assert.equal(result.byCrateAsc[0], "kind-of-blue", "Sort by crate (Jazz Vault before Rock Gems before Uncrated)");
  assert.equal(result.byDiscogsDesc[0], "kind-of-blue", "Sort by Discogs status puts synced first");
  assert.deepEqual(result.byCrateSearch, ["abbey-road"], "Search matches crate name");
  assert.deepEqual(result.byYearSearch, ["rumours"], "Search matches release year");
  assert.equal(result.unsyncedOnly.length, 2, "Discogs unsynced filter returns only unsynced items");
  assert.ok(result.html.includes('id="shelf-browse-controls"'), "Shelf browse controls rendered");
  assert.ok(result.html.includes('id="shelf-sort-select"'), "Shelf sort selector rendered");
  assert.ok(result.html.includes('id="shelf-genre-filter"'), "Shelf genre filter rendered");
  assert.ok(result.html.includes('id="shelf-label-filter"'), "Shelf recording company filter rendered");
  assert.ok(result.html.includes('id="shelf-groupby-select"'), "Shelf group-by selector rendered");
});

// ============================================================================
// 72. Multi-Store Live Price Retrieval Across All 8 Online Stores
// ============================================================================
test("72. prices.mjs actively retrieves live prices across all 8 online stores and client renders them", async () => {
  const { handlePricesRequest } = await import("../netlify/functions/prices.mjs");
  const origFetch = globalThis.fetch;
  const origEbayId = process.env.EBAY_CLIENT_ID;
  const origEbaySecret = process.env.EBAY_CLIENT_SECRET;
  delete process.env.EBAY_CLIENT_ID;
  delete process.env.EBAY_CLIENT_SECRET;

  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    fetchedUrls.push(u);
    if (u.includes("api.discogs.com/marketplace/stats/")) {
      return new Response(JSON.stringify({ lowest_price: { value: 27.5, currency: "USD" }, num_for_sale: 48 }), { status: 200 });
    }
    if (u.includes("ebay.com/sch/")) {
      return new Response('<div class="s-item__price">$29.99</div><a href="https://www.ebay.com/itm/123456">Kind of Blue LP</a>', { status: 200 });
    }
    if (u.includes("amazon.com/s")) {
      return new Response('<span class="a-offscreen">$24.98</span><a href="/Miles-Davis-Kind-Blue/dp/B0041TM5OU">Vinyl</a>', { status: 200 });
    }
    if (u.includes("turntablelab.com/search/suggest.json")) {
      return new Response(JSON.stringify({ resources: { results: { products: [{ title: "Miles Davis Kind of Blue LP", price: "26.95", available: true, url: "/products/kind-of-blue" }] } } }), { status: 200 });
    }
    if (u.includes("roughtrade.com/search/suggest.json")) {
      return new Response(JSON.stringify({ resources: { results: { products: [{ title: "Kind of Blue Vinyl", price: "28.99", available: true, url: "/en-us/product/kind-of-blue" }] } } }), { status: 200 });
    }
    if (u.includes("store.acousticsounds.com")) {
      return new Response('<div>Miles Davis Kind of Blue 180g LP <span>$34.99</span></div>', { status: 200 });
    }
    if (u.includes("amoeba.com/search")) {
      return new Response('<script type="application/ld+json">{"price":"25.98"}</script>', { status: 200 });
    }
    if (u.includes("bandcamp.com/search")) {
      return new Response('<div class="result-info">Miles Davis Kind of Blue $22.00 USD</div>', { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/prices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist: "Miles Davis", title: "Kind of Blue", releaseId: "375240" })
    });
    const res = await handlePricesRequest(req);
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.ok, true);
    assert.equal(data.totalStoresCount, 8);
    assert.equal(data.pricedStoresCount, 8, "All 8 online stores should have live prices");
    assert.equal(data.discogs.lowestPrice, "$27.50");
    assert.equal(data.ebay.live, true);
    assert.equal(data.ebay.lowestPrice, "$29.99");
    assert.equal(data.amazon.live, true);
    assert.equal(data.amazon.lowestPrice, "$24.98");
    const byId = Object.fromEntries(data.retailers.map(r => [r.id, r]));
    assert.equal(byId.turntablelab.price, "$26.95");
    assert.equal(byId.roughtrade.price, "$28.99");
    assert.equal(byId.acousticsounds.price, "$34.99");
    assert.equal(byId.amoeba.price, "$25.98");
    assert.equal(byId.bandcamp.price, "$22.00");

    // Verify client card renders live prices across all stores
    const { evalInApp } = createClientHarness({ seedTestFixtures: true });
    const cardHtml = evalInApp(`(() => {
      state.albumPricesCache["kind-of-blue"] = ${JSON.stringify(data)};
      return renderAlbumLatestPricesCard(ALBUMS["kind-of-blue"]);
    })()`);
    assert.ok(cardHtml.includes("$24.98"), "Amazon live price rendered");
    assert.ok(cardHtml.includes("$29.99"), "eBay live price rendered");
    assert.ok(cardHtml.includes("$28.99"), "Rough Trade live price rendered");
    assert.ok(cardHtml.includes("$34.99"), "Acoustic Sounds live price rendered");
    assert.ok(cardHtml.includes("$25.98"), "Amoeba live price rendered");
    assert.ok(cardHtml.includes("$22.00"), "Bandcamp live price rendered");
    assert.ok(cardHtml.includes("5 active"), "Summary shows all 5 active retailers");
  } finally {
    globalThis.fetch = origFetch;
    if (origEbayId !== undefined) process.env.EBAY_CLIENT_ID = origEbayId;
    if (origEbaySecret !== undefined) process.env.EBAY_CLIENT_SECRET = origEbaySecret;
  }
});

// ============================================================================
// 73. Shelf Discogs Status, 1-Tap Sync Back, & Zero-Duplicate Reload from Discogs
// ============================================================================
test("73. Shelf shows In Discogs vs Not in Discogs, allows 1-tap sync back, and Reload from Discogs never creates duplicates", async () => {
  const apiCalls = [];
  const mkJsonRes = (obj) => ({
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    text: async () => JSON.stringify(obj),
    json: async () => obj
  });
  const { evalInApp } = createClientHarness({
    fetchHandler: async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : {};
      apiCalls.push(body);
      if (body.action === "search") {
        return mkJsonRes({ results: [{ id: 888999, master_id: 555666, title: "Herbie Hancock - Head Hunters" }] });
      }
      if (body.action === "add") {
        return mkJsonRes({ instanceId: "424242", instance_id: 424242, alreadyInCollection: false });
      }
      if (body.action === "import") {
        return mkJsonRes({
            pagination: { page: 1, pages: 1, items: 3 },
            releases: [
              // Matches existing scanned album by releaseId (different local ID)
              {
                id: 888999,
                instance_id: 424242,
                basic_information: {
                  id: 888999,
                  master_id: 555666,
                  title: "Head Hunters",
                  artists: [{ name: "Herbie Hancock" }],
                  labels: [{ name: "Columbia", catno: "KC 32731" }],
                  year: 1973,
                  genres: ["Jazz"]
                }
              },
              // Matches existing CSV album by Artist + Title (no releaseId on local album!)
              {
                id: 777111,
                instance_id: 919191,
                basic_information: {
                  id: 777111,
                  master_id: 333222,
                  title: "Time Out",
                  artists: [{ name: "Dave Brubeck Quartet" }],
                  labels: [{ name: "Columbia", catno: "CS 8192" }],
                  year: 1959,
                  genres: ["Jazz"]
                }
              },
              // Brand-new Discogs record not yet on shelf
              {
                id: 666555,
                instance_id: 515151,
                basic_information: {
                  id: 666555,
                  title: "A Love Supreme",
                  artists: [{ name: "John Coltrane" }],
                  labels: [{ name: "Impulse!", catno: "A-77" }],
                  year: 1965,
                  genres: ["Jazz"]
                }
              }
            ]
          });
      }
      return mkJsonRes({});
    }
  });

  // Seed 2 local unsynced shelf records without Discogs IDs
  const initialHtml = evalInApp(`(() => {
    state.discogsUsername = "lena_vinyl";
    state.discogsToken = "tok_test_123";
    const scanned = normalizeAlbum({
      id: "scan-hh-1",
      title: "Head Hunters",
      artist: "Herbie Hancock",
      label: "Columbia",
      year: 1973,
      genre: "Jazz",
      discogs: { releaseId: "" }
    });
    const csvRec = normalizeAlbum({
      id: "csv-timeout-1",
      title: "Time Out",
      artist: "Dave Brubeck Quartet",
      label: "Columbia",
      year: 1959,
      genre: "Jazz",
      discogs: { releaseId: "" }
    });
    ALBUMS[scanned.id] = scanned;
    ALBUMS[csvRec.id] = csvRec;
    state.importedAlbums[scanned.id] = scanned;
    state.importedAlbums[csvRec.id] = csvRec;
    state.crateIds = [scanned.id, csvRec.id];
    state.discogsCollectionIds = [];
    return renderCrateView();
  })()`);

  assert.ok(initialHtml.includes("Not in Discogs"), "Unsynced items show Not in Discogs badge");
  assert.ok(initialHtml.includes('data-sync-discogs-album="scan-hh-1"'), "Unsynced item exposes 1-tap Sync to Discogs button");
  assert.ok(initialHtml.includes("shelf-sync-discogs-btn") && initialHtml.includes("Sync Discogs"), "Connected shelf shows unified Sync Discogs button");

  // 1-tap Sync to Discogs on scanned item (resolves releaseId via search, then adds)
  await evalInApp(`syncSingleShelfItemToDiscogs("scan-hh-1")`);
  const afterSync = evalInApp(`({
    inDiscogs: isAlbumInDiscogs("scan-hh-1"),
    releaseId: ALBUMS["scan-hh-1"].discogs.releaseId,
    html: renderCrateView()
  })`);
  assert.equal(afterSync.inDiscogs, true, "1-tap sync marks item In Discogs");
  assert.equal(afterSync.releaseId, "888999", "Missing releaseId resolved automatically");
  assert.ok(afterSync.html.includes("In Discogs ✓"), "Synced card renders In Discogs ✓ badge");
  assert.ok(!afterSync.html.includes('data-sync-discogs-album="scan-hh-1"'), "Synced card hides Sync to Discogs button");

  // Reload from Discogs TWICE — must NEVER create duplicates for scan-hh-1 or csv-timeout-1!
  await evalInApp(`importDiscogsCollection("lena_vinyl")`);
  await evalInApp(`importDiscogsCollection("lena_vinyl")`);

  const afterReload = evalInApp(`({
    crateIds: state.crateIds,
    discogsIds: state.discogsCollectionIds,
    csvReleaseId: ALBUMS["csv-timeout-1"].discogs.releaseId,
    csvInDiscogs: isAlbumInDiscogs("csv-timeout-1")
  })`);

  assert.equal(afterReload.crateIds.length, 3, "Shelf must have exactly 3 unique records (zero duplicates across 2 reloads)");
  assert.ok(afterReload.crateIds.includes("scan-hh-1"), "Preserved original scanned album ID");
  assert.ok(afterReload.crateIds.includes("csv-timeout-1"), "Preserved original CSV album ID");
  assert.ok(!afterReload.crateIds.includes("discogs-888999"), "Did NOT create duplicate discogs-888999");
  assert.ok(!afterReload.crateIds.includes("discogs-777111"), "Did NOT create duplicate discogs-777111");
  assert.ok(afterReload.crateIds.includes("discogs-666555"), "Added genuinely new Discogs record");
  assert.equal(afterReload.csvReleaseId, "777111", "Enriched existing CSV record with Discogs releaseId");
  assert.equal(afterReload.csvInDiscogs, true, "Existing CSV record now marked In Discogs");
});

// ============================================================================
// 74. Photo Preview Removes Background Graphics & Dark Overlay Scrims
// ============================================================================
test("74. Photo preview has no decorative background SVGs or dark scrim/reticle overlays", () => {
  const { evalInApp } = createClientHarness();

  // Empty viewfinder in cover & barcode modes should NOT contain decorative background <svg>
  const emptyCoverHtml = evalInApp(`(() => {
    state.activeTab = "scan";
    state.scanMode = "cover";
    state.customPhotoUrl = null;
    state.lastScanAlbumId = null;
    return renderScanView();
  })()`);
  const vfStageMatch = emptyCoverHtml.match(/id="live-vf-stage"[\s\S]*?<!-- Top Vision Status Pill/);
  assert.ok(vfStageMatch, "Found live-vf-stage markup");
  assert.ok(!vfStageMatch[0].includes("<svg"), "Empty cover viewfinder has no decorative background <svg>");

  const emptyBarcodeHtml = evalInApp(`(() => {
    state.scanMode = "barcode";
    return renderScanView();
  })()`);
  const barcodeStageMatch = emptyBarcodeHtml.match(/id="live-vf-stage"[\s\S]*?<!-- Top Vision Status Pill/);
  assert.ok(barcodeStageMatch && !barcodeStageMatch[0].includes("<svg"), "Empty barcode viewfinder has no decorative barcode <svg>");

  // Photo preview active: clean photo with zero gradient scrim, zero brightness-75, zero corner brackets/reticles
  const previewHtml = evalInApp(`(() => {
    state.scanMode = "pressing";
    state.customPhotoUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    return renderScanView();
  })()`);
  const previewStageMatch = previewHtml.match(/id="live-vf-stage"[\s\S]*?<!-- Top Vision Status Pill/);
  assert.ok(previewStageMatch, "Found preview live-vf-stage markup");
  assert.ok(previewStageMatch[0].includes('id="scan-photo-preview-img"'), "Renders clean photo preview img");
  assert.ok(!previewStageMatch[0].includes("brightness-75"), "Photo preview has no brightness-75 darkening");
  assert.ok(!previewStageMatch[0].includes("bg-gradient-to-t"), "Photo preview has no dark gradient overlay");
  assert.ok(!previewStageMatch[0].includes('id="pressing-circle-reticle"'), "Photo preview has no reticle overlay");
  assert.ok(!previewStageMatch[0].includes('id="vf-corner-brackets"'), "Photo preview has no corner brackets overlay");
});

// ============================================================================
// 75. Image Recognition Uses Latest Google Gemini Vision AI (Gemini Helium -> Gemini 4 Neon)
// ============================================================================
test("75. identify.mjs photo scan uses latest Google Gemini Helium vision AI with Gemini 4 Neon fallback", async () => {
  const { default: identifyHandler } = await import(path.join(ROOT, "netlify/functions/identify.mjs"));
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origVisionModel = process.env.GEMINI_VISION_MODEL;
  process.env.GEMINI_API_KEY = "mock-gemini-key";
  delete process.env.GEMINI_VISION_MODEL;

  const calledModels = [];
  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes("generativelanguage.googleapis.com")) {
      const m = urlStr.match(/\/models\/([^:]+):generateContent/);
      if (m) calledModels.push(m[1]);
      if (m && m[1] === "gemini-3.5-flash-lite") {
        // Simulate transient rate limit on first vision model to verify Gemini 4 Neon fallback
        return new Response(JSON.stringify({ error: { message: "Rate limited" } }), { status: 429 });
      }
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: "Inspecting vinyl sleeve typography and catalog number..." },
              {
                text: JSON.stringify({
                  artist: "Bill Evans Trio",
                  title: "Sunday at the Village Vanguard",
                  year: "1961",
                  label: "Riverside Records",
                  catalogNo: "RLP 376",
                  genre: "Jazz",
                  tagline: "Captured live at New York's Village Vanguard in June 1961.",
                  story: ["Recorded live on June 25, 1961 with Scott LaFaro and Paul Motian."],
                  sessionFacts: [{ label: "Venue", value: "Village Vanguard, NYC" }],
                  personnel: [{ name: "Bill Evans", role: "Piano", note: "Leader" }],
                  tracks: [{ side: "A1", title: "Gloria's Step", length: "6:09" }]
                })
              }
            ]
          }
        }]
      }), { status: 200 });
    }
    if (urlStr.includes("api.discogs.com") || urlStr.includes("itunes.apple.com")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "scan",
        scanMode: "cover",
        imageBase64: "/9j/4AAQSkZJRgABAQAAAQABAAD/",
        mimeType: "image/jpeg",
        language: "en"
      })
    });
    const res = await identifyHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.deepEqual(calledModels, ["gemini-3.5-flash-lite", "gemini-3.8-flash"], "Photo scan must try gemini-3.5-flash-lite first and auto-fallback to gemini-3.8-flash");
    assert.equal(data.model, "gemini-3.8-flash");
    assert.equal(data.album.artist, "Bill Evans Trio");
    assert.equal(data.album.title, "Sunday at the Village Vanguard");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
    if (origVisionModel === undefined) delete process.env.GEMINI_VISION_MODEL;
    else process.env.GEMINI_VISION_MODEL = origVisionModel;
  }
});

// ============================================================================
// 76. Large & XL Font Sizes Do Not Truncate Titles
// ============================================================================
test("76. Large and XL font sizes disable title truncation across Shelf, Friend's Shelf, Social, and Story views", () => {
  const htmlSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(htmlSrc.includes("body.font-size-large .eg-title"), "CSS includes Large font no-truncate rule for .eg-title");
  assert.ok(htmlSrc.includes("body.font-size-xlarge .eg-title"), "CSS includes XL font no-truncate rule for .eg-title");
  assert.ok(htmlSrc.includes("body.font-size-large [data-shelf-album-card] .truncate"), "CSS un-truncates Shelf card titles in Large font");
  assert.ok(htmlSrc.includes("body.font-size-xlarge #public-profile-drawer .truncate"), "CSS un-truncates Friend's Shelf titles in XL font");
  assert.ok(htmlSrc.includes("white-space: normal !important;"), "Large/XL rule wraps text onto multiple lines");
  assert.ok(htmlSrc.includes("overflow: visible !important;"), "Large/XL rule prevents clipped overflow");
  assert.ok(htmlSrc.includes("text-overflow: clip !important;"), "Large/XL rule disables ellipsis truncation");

  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    applyFontSize("xlarge");
    state.activeTab = "crate";
    state.crateIds = ["kind-of-blue"];
    render();
  `);
  const shelfHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(shelfHtml.includes("eg-title"), "Shelf card titles carry eg-title class for Large/XL wrapping");
});

// ============================================================================
// 77. Friend's Shelf View Supports Full Search, Sort, Filter & Group By Controls
// ============================================================================
test("77. Friend's Shelf drawer supports search, sort by all metadata fields, Asc/Desc, crate/genre/label filters, and Group By", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    state.activeTab = "social";
    state.viewingPublicProfile = {
      username: "cratefriend",
      displayName: "@cratefriend",
      bio: "Jazz & Classic Rock collector",
      crateNames: ["Late Night Jazz", "Classic Rock"],
      crates: [
        { id: "fc-jazz", name: "Late Night Jazz" },
        { id: "fc-rock", name: "Classic Rock" }
      ],
      albumIds: ["rumours", "kind-of-blue", "dark-side"],
      albumRatings: { "rumours": 4, "kind-of-blue": 5, "dark-side": 3 },
      albumCrateMap: { "kind-of-blue": "fc-jazz", "rumours": "fc-rock" }
    };
    resetFriendShelfFilters();
    render();
  `);

  const drawerHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(drawerHtml.includes('id="friend-shelf-controls"'), "Renders friend shelf controls container");
  assert.ok(drawerHtml.includes('id="friend-shelf-search-input"'), "Renders friend shelf search input");
  assert.ok(drawerHtml.includes('id="friend-shelf-sort-select"'), "Renders friend shelf sort dropdown");
  assert.ok(drawerHtml.includes('id="friend-shelf-sort-dir-btn"'), "Renders friend shelf Asc/Desc toggle");
  assert.ok(drawerHtml.includes('id="friend-shelf-genre-select"'), "Renders friend shelf genre filter");
  assert.ok(drawerHtml.includes('id="friend-shelf-label-select"'), "Renders friend shelf recording company filter");
  assert.ok(drawerHtml.includes('id="friend-shelf-groupby-select"'), "Renders friend shelf Group By selector");

  // Sort by Artist (Asc)
  const byArtist = JSON.parse(evalInApp(`
    state.friendShelfSortBy = "artist";
    state.friendShelfSortDir = "asc";
    JSON.stringify(getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile).map(a => a.id));
  `));
  assert.deepEqual(byArtist, ["rumours", "kind-of-blue", "dark-side"], "Sorts friend's shelf by Artist ascending (Fleetwood Mac -> Miles Davis -> Pink Floyd)");

  // Sort by Friend's Rating (Desc)
  const byRatingDesc = JSON.parse(evalInApp(`
    state.friendShelfSortBy = "rating";
    state.friendShelfSortDir = "desc";
    JSON.stringify(getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile).map(a => a.id));
  `));
  assert.deepEqual(byRatingDesc, ["kind-of-blue", "rumours", "dark-side"], "Sorts friend's shelf by Rating descending (5 -> 4 -> 3)");

  // Sort by Release Year (Asc)
  const byYearAsc = JSON.parse(evalInApp(`
    state.friendShelfSortBy = "year";
    state.friendShelfSortDir = "asc";
    JSON.stringify(getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile).map(a => a.id));
  `));
  assert.deepEqual(byYearAsc, ["kind-of-blue", "dark-side", "rumours"], "Sorts friend's shelf by Year ascending (1959 -> 1973 -> 1977)");

  // Filter by Friend Crate
  const jazzCrateOnly = JSON.parse(evalInApp(`
    state.friendShelfCrateFilter = "Late Night Jazz";
    JSON.stringify(getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile).map(a => a.id));
  `));
  assert.deepEqual(jazzCrateOnly, ["kind-of-blue"], "Filters friend's shelf by friend's crate");

  // Search by Recording Company / Label
  const columbiaSearch = JSON.parse(evalInApp(`
    resetFriendShelfFilters();
    state.friendShelfQuery = "columbia";
    JSON.stringify(getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile).map(a => a.id));
  `));
  assert.deepEqual(columbiaSearch, ["kind-of-blue"], "Searches friend's shelf by recording company/label");

  // Group By Genre renders group headers
  const groupedHtml = evalInApp(`
    resetFriendShelfFilters();
    state.friendShelfGroupBy = "genre";
    render();
    document.getElementById("app-viewport").innerHTML;
  `);
  assert.ok(groupedHtml.includes("1 record") || groupedHtml.includes("records"), "Group By renders grouped counts in friend's shelf");
});

// ============================================================================
// 78. Pressing Tab Displays Issue Value, Latest Vinyl Prices & Best Pressings to Hunt
// ============================================================================
test("78. Record Pressing tab displays Issue Value, Latest Vinyl Prices, and Best Pressings to Hunt", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    state.activeTab = "story";
    state.selectedAlbumId = "kind-of-blue";
    state.storySection = "pressing";
    render();
  `);

  const pressingHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(pressingHtml.includes('id="story-issue-value-section"'), "Pressing tab renders #story-issue-value-section");
  assert.ok(pressingHtml.includes('id="album-latest-prices-card"'), "Pressing tab renders #album-latest-prices-card");
  assert.ok(pressingHtml.includes('id="pressing-issues-to-hunt"'), "Pressing tab renders Best Pressings to Hunt");
  assert.ok(pressingHtml.includes("Issue Value &amp; Pressing"), "Displays Issue Value & Pressing heading");
  assert.ok(pressingHtml.includes("Catalog #"), "Displays pressing Catalog # in value overview");
  assert.ok(pressingHtml.includes("Matrix / Runout"), "Displays pressing Matrix / Runout in value overview");
});

// ============================================================================
// 79. Sort by Audiophile Value & Historic Value (My Shelf & Friend's Shelf)
// ============================================================================
test("79. My Shelf and Friend's Shelf support sorting by Audiophile Value and Historic Value", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    state.activeTab = "crate";
    state.crateIds = ["rumours", "kind-of-blue", "dark-side"];
    ALBUMS["rumours"].ratings = { audiophile: { score: 8.6, note: "" }, historic: { score: 9.2, note: "" } };
    ALBUMS["kind-of-blue"].ratings = { audiophile: { score: 9.4, note: "" }, historic: { score: 9.9, note: "" } };
    ALBUMS["dark-side"].ratings = { audiophile: { score: 9.8, note: "" }, historic: { score: 9.5, note: "" } };
    state.showShelfFilters = true;
    state.showShelfSort = true;
    state.crateSortBy = "audiophile";
    state.crateSortDir = "desc";
    render();
  `);

  const byAudiophileDesc = JSON.parse(evalInApp(`JSON.stringify(getFilteredAndSortedShelfAlbums().map(a => a.id))`));
  assert.deepEqual(byAudiophileDesc, ["dark-side", "kind-of-blue", "rumours"], "Sorts My Shelf by Audiophile Value descending");

  const shelfHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(shelfHtml.includes('value="audiophile"'), "My Shelf sort dropdown includes Audiophile Value");
  assert.ok(shelfHtml.includes('value="historic"'), "My Shelf sort dropdown includes Historic Value");
  assert.ok(shelfHtml.includes("Audiophile 9.8"), "My Shelf displays Audiophile score pill when sorting by Audiophile Value");

  const byHistoricDesc = JSON.parse(evalInApp(`
    state.crateSortBy = "historic";
    state.crateSortDir = "desc";
    JSON.stringify(getFilteredAndSortedShelfAlbums().map(a => a.id));
  `));
  assert.deepEqual(byHistoricDesc, ["kind-of-blue", "dark-side", "rumours"], "Sorts My Shelf by Historic Value descending");

  // Friend's Shelf parity
  const friendByAudiophile = JSON.parse(evalInApp(`
    state.activeTab = "social";
    state.viewingPublicProfile = { username: "audiophilepal", albumIds: ["rumours", "kind-of-blue", "dark-side"], albumRatings: {} };
    resetFriendShelfFilters();
    state.friendShelfSortBy = "audiophile";
    state.friendShelfSortDir = "desc";
    render();
    JSON.stringify(getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile).map(a => a.id));
  `));
  assert.deepEqual(friendByAudiophile, ["dark-side", "kind-of-blue", "rumours"], "Sorts Friend's Shelf by Audiophile Value descending");

  const friendByHistoric = JSON.parse(evalInApp(`
    state.friendShelfSortBy = "historic";
    state.friendShelfSortDir = "desc";
    JSON.stringify(getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile).map(a => a.id));
  `));
  assert.deepEqual(friendByHistoric, ["kind-of-blue", "dark-side", "rumours"], "Sorts Friend's Shelf by Historic Value descending");
});

// ============================================================================
// 80. Recognition by Sound (Shazam-Style UI + identify.mjs Audio Recognition)
// ============================================================================
test("80. Scan tab exposes Sound recognition mode and identify.mjs recognizes audio via Gemini Audio / AudD", async () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    state.activeTab = "scan";
    state.scanMode = "sound";
    render();
  `);
  const scanHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(scanHtml.includes('data-thumb-scan-mode="sound"') && scanHtml.includes('<span>Listen</span>') && !scanHtml.includes('<span>Sound</span>'), "Thumb-level Scan toggle includes Listen mode button");
  assert.ok(scanHtml.includes('id="scan-sound-panel"'), "Renders Shazam-style sound recognition panel");
  assert.ok(scanHtml.includes('id="sound-listen-btn"'), "Renders microphone Listen button");
  assert.ok(!scanHtml.includes('id="sound-file-input"'), "Sound panel must not render a separate upload option");
  assert.ok(scanHtml.includes('id="photo-library-input"') && scanHtml.includes('.mp3,.m4a,.wav'), "Top Upload input accepts audio files");

  const { default: identifyHandler } = await import(path.join(ROOT, "netlify/functions/identify.mjs"));
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origAudd = process.env.AUDD_API_TOKEN;
  process.env.GEMINI_API_KEY = "mock-gemini-key";
  delete process.env.AUDD_API_TOKEN;

  let sawAudioInlineData = false;
  globalThis.fetch = async (url, opts) => {
    const urlStr = String(url);
    if (urlStr.includes("generativelanguage.googleapis.com")) {
      const payload = JSON.parse(opts.body);
      const parts = payload.contents[0].parts;
      if (parts.some(p => p.inline_data && p.inline_data.mime_type === "audio/webm")) {
        sawAudioInlineData = true;
      }
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                artist: "Miles Davis",
                title: "Kind of Blue",
                trackTitle: "So What",
                year: "1959",
                label: "Columbia",
                catalogNo: "CS 8163",
                genre: "Jazz",
                tagline: "Modal jazz landmark recorded in 1959.",
                story: ["Recorded at Columbia 30th Street Studio."]
              })
            }]
          }
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "sound",
        audioBase64: "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwH/////////",
        mimeType: "audio/webm;codecs=opus",
        language: "en"
      })
    });
    const res = await identifyHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(sawAudioInlineData, true, "identify.mjs sends cleaned audio/webm inline_data to Gemini");
    assert.equal(data.recognizedTrack, "So What");
    assert.equal(data.album.artist, "Miles Davis");
    assert.equal(data.album.title, "Kind of Blue");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
    if (origAudd === undefined) delete process.env.AUDD_API_TOKEN;
    else process.env.AUDD_API_TOKEN = origAudd;
  }
});

// ============================================================================
// 81. Add to Discogs ONLY Works With Items That Are NOT on Discogs
// ============================================================================
test("81. Add to Discogs button disables when all items are synced and strictly skips already-synced items", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    state.activeTab = "crate";
    state.showBulkEditPanel = true;
    state.crateIds = ["kind-of-blue", "rumours"];
    state.selectedCrateIds = ["kind-of-blue", "rumours"];
    state.discogsCollectionIds = ["kind-of-blue", "rumours"];
    render();
  `);
  const allSyncedHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(allSyncedHtml.includes("All Already in Discogs"), "Shows All Already in Discogs when zero unsynced items remain");
  assert.ok(/id="bulk-add-discogs-btn"\s+disabled/.test(allSyncedHtml), "Disables #bulk-add-discogs-btn when all visible items are already in Discogs");

  // Mixed: 1 synced, 1 unsynced -> button shows ONLY unsynced count (1)
  evalInApp(`
    state.discogsCollectionIds = ["kind-of-blue"];
    render();
  `);
  const mixedHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(mixedHtml.includes("Add 1 Unsynced to Discogs"), "Counts only unsynced items on #bulk-add-discogs-btn");
  assert.ok(!/id="bulk-add-discogs-btn"\s+disabled/.test(mixedHtml), "Enables #bulk-add-discogs-btn when unsynced items exist");
});

// ============================================================================
// 82. Auto-Assign Albums to Crates (1-Tap Button + Settings Toggle)
// ============================================================================
test("82. Auto-Assign Crates creates/matches genre crates and Settings toggle auto-assigns new albums", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    state.activeTab = "crate";
    state.showShelfFilters = true;
    state.crates = [];
    state.albumCrateMap = {};
    state.crateIds = ["kind-of-blue", "rumours"];
    render();
  `);
  const crateHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(crateHtml.includes('id="auto-assign-crates-btn"'), "My Shelf Crates bar renders Auto-Assign button");

  const res = JSON.parse(evalInApp(`JSON.stringify(autoAssignAlbumsToCrates(state.crateIds))`));
  assert.equal(res.assignedCount, 2, "Auto-assigns both uncrated albums");
  assert.ok(res.createdCrates.includes("Jazz"), "Creates Jazz crate for Kind of Blue");
  assert.ok(res.createdCrates.includes("Rock"), "Creates Rock crate for Rumours");

  // Enable Settings auto-assign and add dark-side via toggleCrate
  evalInApp(`
    setAutoAssignCrates(true);
    toggleCrate("dark-side");
  `);
  const darkSideCrate = evalInApp(`getShelfAlbumCrateName("dark-side")`);
  assert.equal(darkSideCrate, "Rock", "Newly added album automatically lands in matching Rock crate when auto-assign is enabled");
});

// ============================================================================
// 83. Bulk Edit of Shelf (Crate, Rating, Genre, Label, Year, Country & Remove)
// ============================================================================
test("83. My Shelf Bulk Edit updates crate, rating, and metadata across selected albums and supports bulk remove", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    state.activeTab = "crate";
    state.crateIds = ["kind-of-blue", "rumours", "dark-side"];
    state.selectedCrateIds = ["rumours", "dark-side"];
    state.showBulkEditPanel = true;
    render();
  `);
  const panelHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(panelHtml.includes('id="shelf-bulk-edit-panel"'), "Renders #shelf-bulk-edit-panel");
  assert.ok(panelHtml.includes('id="apply-bulk-edit-btn"'), "Renders Apply Bulk Edit button");
  assert.ok(panelHtml.includes('id="bulk-remove-shelf-btn"'), "Renders Bulk Remove button");

  const editRes = JSON.parse(evalInApp(`
    JSON.stringify(bulkEditShelfAlbums(["rumours", "dark-side"], {
      rating: "5",
      country: "UK",
      label: "Collector Reissue"
    }));
  `));
  assert.equal(editRes.updatedCount, 2, "Updates both selected records");
  assert.equal(evalInApp(`getAlbumRating("rumours")`), 5, "Sets rating on rumours");
  assert.equal(evalInApp(`getAlbumRating("dark-side")`), 5, "Sets rating on dark-side");
  assert.equal(evalInApp(`ALBUMS["rumours"].label`), "Collector Reissue", "Updates label on rumours");
  assert.equal(evalInApp(`ALBUMS["dark-side"].country`), "UK", "Updates country on dark-side");

  const removed = evalInApp(`bulkRemoveShelfAlbums(["rumours"])`);
  assert.equal(removed, 1, "Bulk removes 1 selected record");
  assert.equal(evalInApp(`state.crateIds.includes("rumours")`), false, "Removed album is no longer on shelf");
});

// ============================================================================
// 84. Faster Album Recognition Config & Day-Theme Fix for Share-to-Feed Edit Box
// ============================================================================
test("84. identify.mjs uses fast low-latency thinkingBudget:0 config for scans and Share-to-Feed input is fixed in Day mode", async () => {
  const htmlSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(htmlSrc.includes("body.theme-day .bg-black\\/50"), "Day theme overrides bg-black/50");
  assert.ok(htmlSrc.includes("body.theme-day #social-share-note-input"), "Day theme explicitly styles #social-share-note-input");
  assert.ok(!htmlSrc.includes('id="social-share-note-input" type="text" maxlength="240" value="${(state.shareNoteDraft || \'\').replace(/"/g, \'&quot;\')}" placeholder="Add a pressing note or why you\'re spinning it..." class="w-full px-3 py-2 rounded-xl bg-black/50'), "Share-to-feed input no longer uses dark gray bg-black/50");

  const { default: identifyHandler } = await import(path.join(ROOT, "netlify/functions/identify.mjs"));
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "mock-gemini-key";

  let sentGenConfig = null;
  globalThis.fetch = async (url, opts) => {
    const urlStr = String(url);
    if (urlStr.includes("generativelanguage.googleapis.com")) {
      sentGenConfig = JSON.parse(opts.body).generationConfig;
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{ text: JSON.stringify({ artist: "Miles Davis", title: "Kind of Blue", year: "1959", label: "Columbia" }) }]
          }
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "scan",
        scanMode: "cover",
        imageBase64: "/9j/4AAQSkZJRgABAQAAAQABAAD/",
        mimeType: "image/jpeg"
      })
    });
    const res = await identifyHandler(req);
    assert.equal(res.status, 200);
    assert.equal(sentGenConfig.thinkingConfig.thinkingBudget, 0, "Fast scan disables slow thinking budget");
    assert.equal(sentGenConfig.maxOutputTokens, 1200, "Fast scan caps output tokens for low latency");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  }
});

// ============================================================================
// 85. Square Viewfinder, Record Main Tab, Tracks Sub-Tab, and Assigned vs Candidate Crates
// ============================================================================
test("85. Viewfinder is square, main tab is Record with Tracks next to Who Plays, and Crates hides empty candidates until +New Crate", () => {
  const htmlSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(htmlSrc.includes('data-tab="crate"') && htmlSrc.includes('>Shelf</span>'), "Main shelf bottom nav tab is labeled Shelf");

  const { evalInApp } = createClientHarness({ seedTestFixtures: true });

  // 1. Square viewfinder both idle and live
  evalInApp(`state.activeTab = "scan"; state.scanMode = "cover"; state.cameraLive = false; render();`);
  const vfIdle = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(/id="live-vf-stage"[^>]*aspect-square/.test(vfIdle), "Viewfinder window uses aspect-square when idle");
  evalInApp(`state.cameraLive = true; render();`);
  const vfLive = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(/id="live-vf-stage"[^>]*aspect-square/.test(vfLive), "Viewfinder window stays aspect-square when camera is live");
  evalInApp(`state.cameraLive = false;`);

  // 2. Record section tab order: Story | Who Plays | Tracks | Pressing | Discogs
  evalInApp(`
    state.activeTab = "story";
    state.selectedAlbumId = "kind-of-blue";
    state.storySection = "story";
    render();
  `);
  const storyViewHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  const idxPressing = storyViewHtml.indexOf('data-story-section="pressing"');
  const idxStory = storyViewHtml.indexOf('data-story-section="story"');
  const idxPersonnel = storyViewHtml.indexOf('data-story-section="personnel"');
  const idxTracks = storyViewHtml.indexOf('data-story-section="tracks"');
  assert.ok(idxPressing > -1 && idxStory > -1 && idxPersonnel > -1 && idxTracks > -1, "Record section renders Pressing, Story, Who Plays, and Tracks tabs");
  assert.ok(idxPressing < idxStory && idxStory < idxPersonnel && idxPersonnel < idxTracks, "Pressing is first before Story, and Tracks is directly next to Who Plays");
  assert.ok(!storyViewHtml.includes('id="album-latest-prices-card"'), "Latest prices moved out of Story tab");
  assert.ok(!storyViewHtml.includes('id="record-tracklist-section"'), "Tracklist moved out of Story tab");

  // Tracks tab renders LP Tracklist
  evalInApp(`state.storySection = "tracks"; render();`);
  const tracksViewHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(tracksViewHtml.includes('id="record-tracklist-section"'), "Tracks tab renders LP Tracklist");
  assert.ok(tracksViewHtml.includes("So What"), "Tracks tab lists album tracks");

  // 3. Crates: show only assigned crates by default; show empty candidate crates ONLY when +New Crate is pressed
  evalInApp(`
    state.activeTab = "crate";
    state.crates = [
      { id: "c-jazz", name: "Jazz" },
      { id: "c-empty-soul", name: "Soul Candidate" }
    ];
    state.crateIds = ["kind-of-blue"];
    state.albumCrateMap = { "kind-of-blue": "c-jazz" };
    state.showShelfFilters = true;
    state.activeCrateFilter = "all";
    state.showNewCrateForm = false;
    render();
  `);
  const cratesClosedHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  const assignedBarMatch = cratesClosedHtml.match(/id="assigned-crates-bar"[\s\S]*?<\/div>/);
  assert.ok(assignedBarMatch, "Renders #assigned-crates-bar");
  assert.ok(assignedBarMatch[0].includes("Jazz"), "Assigned crate appears in Crates bar");
  assert.ok(!assignedBarMatch[0].includes("Soul Candidate"), "Empty candidate crate is hidden when +New Crate is not pressed");
  assert.ok(!cratesClosedHtml.includes('id="empty-candidate-crates"'), "Empty candidate crates section hidden when +New Crate is closed");

  // Press +New Crate -> empty candidate crates appear
  evalInApp(`state.showNewCrateForm = true; render();`);
  const cratesOpenHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(cratesOpenHtml.includes('id="empty-candidate-crates"'), "Pressing +New Crate reveals #empty-candidate-crates");
  assert.ok(cratesOpenHtml.includes("Soul Candidate"), "Empty candidate crate appears once +New Crate is pressed");
});

test("86. Lookup and Scan icons are swapped, Network has Invite button, and Feed supports editing and deleting own posts (client & social.mjs)", async () => {
  // 1. Lookup tab uses scan-search icon and top Scan button uses scan ([-]) icon
  assert.ok(
    INDEX_HTML.includes('data-tab="scan"') &&
    /data-tab="scan"[^>]*>[\s\S]*?data-lucide="scan-search"/.test(INDEX_HTML),
    "Lookup bottom nav tab must use scan-search icon"
  );
  assert.ok(
    /id="scan-thumb-mode-toggle"[\s\S]*?data-lucide="camera"[\s\S]*?<span>Camera<\/span>[\s\S]*?data-lucide="audio-lines"[\s\S]*?<span>Listen<\/span>/.test(INDEX_HTML),
    "Thumb-level primary mode toggle must use camera and audio-lines icons for Camera | Listen"
  );

  // 2. Network header includes Invite button and owned posts expose Edit/Delete controls
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  evalInApp(`
    addSampleClassicsToCrate(["kind-of-blue"]);
    state.username = "owner_user";
    state.sharedFeed = [
      { id: "p-own", username: "owner_user", nickname: "Owner", albumId: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", note: "Original note", createdAt: Date.now() - 1000 },
      { id: "p-other", username: "other_user", nickname: "Other", albumId: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", note: "Other note", createdAt: Date.now() - 2000 }
    ];
    state.activeTab = "social";
    state.socialSection = "feed";
  `);
  const feedHtml = evalInApp(`renderSocialView()`);
  assert.ok(feedHtml.includes('id="network-invite-btn"'), "Network header must include Invite button");
  assert.ok(feedHtml.includes('data-edit-post="p-own"'), "Own post must show Edit button");
  assert.ok(feedHtml.includes('data-delete-post="p-own"'), "Own post must show Delete button");
  assert.ok(!feedHtml.includes('data-edit-post="p-other"'), "Other user's post must not show Edit button");
  assert.ok(!feedHtml.includes('data-delete-post="p-other"'), "Other user's post must not show Delete button");

  // Inline edit renders textarea and Save/Cancel
  const editHtml = evalInApp(`state.editingPostId = "p-own"; state.editingPostNote = "Original note"; renderSocialView();`);
  assert.ok(editHtml.includes('edit-post-note-input'), "Editing a post must render inline note editor");

  // Local update & delete mutate feed cleanly
  await evalInApp(`updateSocialPost("p-own", "Updated pressing note")`);
  assert.equal(evalInApp(`state.sharedFeed.find(p => p.id === "p-own").note`), "Updated pressing note");
  assert.equal(evalInApp(`state.editingPostId`), null);

  await evalInApp(`deleteSocialPost("p-own")`);
  assert.equal(evalInApp(`state.sharedFeed.some(p => p.id === "p-own")`), false);

  // 3. Backend social.mjs supports edit & delete with ownership enforcement
  const { handleSocialRequest } = await import(path.join(ROOT, "netlify/functions/social.mjs"));
  const mkStore = () => {
    const map = new Map();
    return {
      async get(k, opts) { const v = map.get(k); if (v === undefined) return null; return opts?.type === "json" ? JSON.parse(JSON.stringify(v)) : v; },
      async setJSON(k, v) { map.set(k, JSON.parse(JSON.stringify(v))); }
    };
  };
  const shelfStore = mkStore();
  const feedStore = mkStore();

  const shareRes = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "share", username: "lena", album: { id: "a1", title: "Blue Train", artist: "John Coltrane" }, note: "First note" })
  }), { shelfStore, feedStore });
  const shareJson = await shareRes.json();
  assert.equal(shareRes.status, 200);
  const pid = shareJson.post.id;

  // Wrong user blocked from edit/delete
  const badEdit = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "edit", postId: pid, username: "intruder", note: "Hacked" })
  }), { shelfStore, feedStore });
  assert.equal(badEdit.status, 403);

  const badDel = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "delete", postId: pid, username: "intruder" })
  }), { shelfStore, feedStore });
  assert.equal(badDel.status, 403);

  // Owner can edit & delete
  const goodEdit = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "edit", postId: pid, username: "lena", note: "Edited note" })
  }), { shelfStore, feedStore });
  const goodEditJson = await goodEdit.json();
  assert.equal(goodEdit.status, 200);
  assert.equal(goodEditJson.post.note, "Edited note");

  const goodDel = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "delete", postId: pid, username: "lena" })
  }), { shelfStore, feedStore });
  const goodDelJson = await goodDel.json();
  assert.equal(goodDel.status, 200);
  assert.equal(goodDelJson.posts.length, 0);
});

test("87. Usage tips live under compact Tip button on Lookup screen with mode switcher and rotation (not in Settings)", () => {
  const { evalInApp } = createClientHarness();

  // Collapsed by default on Lookup tab, with small Tip button visible
  evalInApp(`
    state.activeTab = "scan";
    state.scanMode = "cover";
    state.showLookupTips = false;
    state.lastIdentifiedAlbumId = null;
    state.scanError = null;
    render();
  `);
  const scanCollapsedHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(scanCollapsedHtml.includes('id="lookup-tips-btn"'), "Lookup screen must show compact Tip button");
  assert.ok(!scanCollapsedHtml.includes('id="lookup-tips-card"'), "Tips card must stay collapsed until Tip button is tapped");
  assert.ok(!scanCollapsedHtml.includes('id="lookup-chat-card"'), "Record Chat card must not clutter Scan mode");

  // Open tips panel on Lookup screen and test all 6 active lookup modes + placement under lookup window
  for (const mode of ["cover", "pressing", "barcode", "sound", "search", "upload"]) {
    evalInApp(`
      state.activeTab = "scan";
      state.scanMode = "${mode}";
      state.showLookupTips = true;
      state.lookupTipIndex = 0;
      render();
    `);
    const html = evalInApp(`document.getElementById("app-viewport").innerHTML`);
    assert.ok(html.includes('id="lookup-tips-panel"'), `Lookup tips panel must render in ${mode} mode`);
    assert.ok(html.includes(`data-tip-mode="${mode}"`), `Lookup tips panel must track active scanMode ${mode}`);
    const modeBarIdx = html.indexOf('id="scan-mode-bar"');
    const tipsIdx = html.indexOf('id="lookup-tips-panel"');
    assert.ok(tipsIdx > modeBarIdx, "Tips panel must appear below the lookup window");
    assert.ok(html.includes('id="lookup-tips-card"'), `Tips card must render inside Lookup tips panel in ${mode} mode`);
    assert.ok(html.includes('id="lookup-tip-next-btn"'), `Next tip button must render in Lookup tips panel`);
    const beforeTitle = evalInApp(`document.getElementById("lookup-tip-title").textContent`);
    evalInApp(`rotateLookupTip(1);`);
    const afterTitle = evalInApp(`document.getElementById("lookup-tip-title").textContent`);
    assert.notEqual(afterTitle, beforeTitle, `Rotating tips must advance text in ${mode} mode`);
  }

  // Settings must no longer contain Lookup Tips or pseudo-rubric <h2> headers
  evalInApp(`state.activeTab = "settings"; render();`);
  const settingsHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(!settingsHtml.includes('id="settings-tips-card"'), "Lookup tips must be removed from Settings");
  assert.ok(!/<h2[^>]*>Accounts<\/h2>/.test(settingsHtml), "Accounts pseudo-rubric header must be removed from Settings");
  assert.ok(!/<h2[^>]*>App &amp; Support<\/h2>/.test(settingsHtml), "App & Support pseudo-rubric header must be removed from Settings");
  assert.ok(!/<h2[^>]*>About<\/h2>/.test(settingsHtml), "About pseudo-rubric header must be removed from Settings");

  // Search mode still shows Record Chat card
  evalInApp(`state.activeTab = "scan"; state.scanMode = "search"; state.showLookupTips = false; render();`);
  const searchHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(searchHtml.includes('id="lookup-chat-card"'), "Record Chat card must render inside Search tab");
});

test("88. Community rename, Feed Clear & Jump to Latest controls, and ownership-safe social.mjs clear action", async () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    state.activeTab = "social";
    state.socialSection = "feed";
    state.username = "lena";
    state.sharedFeed = [
      { id: "p1", username: "lena", title: "LP 1", artist: "Artist 1", createdAt: Date.now() },
      { id: "p2", username: "maya", title: "LP 2", artist: "Artist 2", createdAt: Date.now() - 1000 },
      { id: "p3", username: "lena", title: "LP 3", artist: "Artist 3", createdAt: Date.now() - 2000 }
    ];
    render();
  `);
  const html = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(html.includes(">Community</h1>"), "Header must be renamed to Community");
  assert.ok(html.includes('id="social-jump-latest-btn"'), "Feed must include Latest button at top");
  assert.ok(html.includes('id="social-clear-feed-btn"'), "Feed must include Clear feed button");
  assert.ok(html.includes('id="social-scroll-top-btn"'), "Long feed must include Jump to latest button at bottom");

  const { handleSocialRequest } = await import(path.join(ROOT, "netlify/functions/social.mjs"));
  const mkStore = () => {
    const map = new Map();
    return {
      async get(k) { return map.has(k) ? map.get(k) : null; },
      async setJSON(k, v) { map.set(k, v); }
    };
  };
  const shelfStore = mkStore();
  const feedStore = mkStore();
  await feedStore.setJSON("recent_posts", [
    { id: "p1", username: "lena", title: "LP 1" },
    { id: "p2", username: "maya", title: "LP 2" },
    { id: "p3", username: "lena", title: "LP 3" }
  ]);
  const res = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "clear", username: "lena" })
  }), { shelfStore, feedStore });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.removedCount, 2, "Clear must remove only the requesting user's posts");
  assert.equal(json.posts.length, 1, "Other collectors' posts must remain intact");
  assert.equal(json.posts[0].username, "maya");
});

test("89. My Shelf supports iTunes-style Crate view with swipable 3D record sleeves, scrubber, and Open Record", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    ALBUMS["cv1"] = { id: "cv1", title: "Kind of Blue", artist: "Miles Davis", year: 1959, label: "Columbia", cover: "" };
    ALBUMS["cv2"] = { id: "cv2", title: "Blue Train", artist: "John Coltrane", year: 1957, label: "Blue Note", cover: "" };
    ALBUMS["cv3"] = { id: "cv3", title: "Time Out", artist: "Dave Brubeck", year: 1959, label: "Columbia", cover: "" };
    state.crateIds = ["cv1", "cv2", "cv3"];
    state.activeTab = "crate";
    state.crateViewMode = "list";
    render();
  `);
  const listHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(listHtml.includes('id="shelf-view-mode-toggle"'), "Shelf must include List | Crate view toggle");
  assert.ok(!listHtml.includes('id="shelf-crate-flow"'), "Crate flow should not render while in List mode");

  evalInApp(`
    state.crateViewMode = "crate";
    state.crateCoverIndex = 0;
    render();
  `);
  const crateHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(crateHtml.includes('id="shelf-crate-flow"'), "Crate flow stage must render in Crate mode");
  assert.ok(!crateHtml.includes('id="shelf-crate-scrubber"'), "Crate flow must omit bottom scrubber slider");
  assert.ok(crateHtml.includes('id="shelf-crate-prev-btn"') && crateHtml.includes('id="shelf-crate-next-btn"'), "Crate flow must include left/right side arrow buttons");
  assert.ok(crateHtml.includes('class="crate-sleeve is-center"'), "First sleeve must be centered");
  assert.ok(crateHtml.includes("Kind of Blue"), "Caption must display centered album title");

  evalInApp(`applyCrateFlowIndex(2, getFilteredAndSortedShelfAlbums());`);
  assert.equal(evalInApp(`state.crateCoverIndex`), 2);
  assert.equal(evalInApp(`document.getElementById("shelf-crate-title").textContent`), "Time Out");
  assert.equal(evalInApp(`document.getElementById("shelf-crate-counter").textContent`), "3 / 3");
  assert.equal(evalInApp(`document.getElementById("shelf-crate-caption").dataset.openRecord`), "cv3");

  // Large collection virtualization: must cap DOM sleeves to <= 9 (center +- 4) to prevent iOS Safari GPU OOM crashes
  evalInApp(`
    state.crateIds = [];
    for (let i = 0; i < 400; i++) {
      const id = "big_" + i;
      ALBUMS[id] = { id, title: "LP " + i, artist: "Artist " + i, year: 1970, label: "Label", cover: "" };
      state.crateIds.push(id);
    }
    state.crateCoverIndex = 120;
    render();
  `);
  const sleeveCount = evalInApp(`document.querySelectorAll("#shelf-crate-stage .crate-sleeve").length`);
  assert.ok(sleeveCount <= 9, "Virtualized Crate view must render at most 9 sleeves in DOM, got " + sleeveCount);
});

test("90. On-device BarcodeDetector runs before server AI in barcode mode and avoids Gemini call when decoded", async () => {
  const { evalInApp } = createClientHarness();
  const res = await evalInApp(`
    (async () => {
      let calledIdentify = false;
      let calledSearch = "";
      window.fetch = async (url) => {
        if (String(url).includes("/.netlify/functions/identify")) {
          calledIdentify = true;
        }
        if (String(url).includes("/.netlify/functions/discogs")) {
          calledSearch = String(url);
          return new Response(JSON.stringify({ ok: true, results: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };
      window.BarcodeDetector = class MockBarcodeDetector {
        static async getSupportedFormats() { return ["ean_13", "upc_a"]; }
        constructor() {}
        async detect() { return [{ rawValue: "074640816322" }]; }
      };
      globalThis.BarcodeDetector = window.BarcodeDetector;
      globalThis.Image = class MockImage {
        set src(v) { if (this.onload) this.onload(); }
      };
      state.activeTab = "scan";
      state.scanMode = "barcode";
      state.customPhotoUrl = "data:image/jpeg;base64,abc";
      state.customPhotoBase64 = "abc";
      await triggerScan("barcode");
      return { calledIdentify, calledSearch, barcodeQuery: state.barcodeQuery, scanMode: state.scanMode, localTest: await detectBarcodeOnDevice("data:image/jpeg;base64,abc") };
    })()
  `);
  assert.equal(res.calledIdentify, false, "Must not call server Gemini identify when on-device barcode succeeds");
  assert.equal(res.barcodeQuery, "074640816322", "Must save decoded barcode");
  assert.equal(res.scanMode, "search", "Must show Discogs barcode results in Search");
});

test("91. YouTube streaming option supports single track and full album URLs across Record and Settings", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`
    (() => {
      const album = { id: "yt1", title: "Kind of Blue", artist: "Miles Davis", year: 1959, label: "Columbia", tracks: [{ title: "So What" }] };
      ALBUMS["yt1"] = album;
      state.crateIds = ["yt1"];
      state.selectedAlbumId = "yt1";
      state.streamingService = "youtube";
      state.activeTab = "story";
      state.storySection = "tracks";
      render();
      const recordHtml = document.getElementById("app-viewport").innerHTML;
      state.activeTab = "settings";
      render();
      const settingsHtml = document.getElementById("app-viewport").innerHTML;
      return {
        hasService: Boolean(STREAMING_SERVICES.youtube),
        order: SERVICE_ORDER.slice(),
        albumUrl: streamingAlbumUrl(album),
        trackUrl: streamingTrackUrl(album, "So What"),
        recordHasBtn: recordHtml.includes('data-stream-service="youtube"'),
        settingsHasBtn: settingsHtml.includes('data-stream-service="youtube"')
      };
    })()
  `);
  assert.equal(res.hasService, true);
  assert.ok(res.order.includes("youtube"));
  assert.equal(res.albumUrl, "https://www.youtube.com/results?search_query=Miles%20Davis%20Kind%20of%20Blue%20full%20album");
  assert.equal(res.trackUrl, "https://www.youtube.com/results?search_query=Miles%20Davis%20So%20What");
  assert.equal(res.recordHasBtn, true);
  assert.equal(res.settingsHasBtn, true);
});

test("92. App version 0.0.1 is tracked in package.json, stamped into index.html, and displayed in Settings", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`
    (() => {
      state.activeTab = "settings";
      render();
      const settingsHtml = document.getElementById("app-viewport").innerHTML;
      return {
        version: APP_VERSION,
        hasBadge: settingsHtml.includes('id="app-version-badge"'),
        hasVersionCard: settingsHtml.includes('id="settings-version-card"'),
        hasVersionValue: settingsHtml.includes('id="settings-version-value"') && settingsHtml.includes(">" + formatVersionDisplay() + "<"),
        hasChangelog: settingsHtml.includes('id="settings-changelog-details"') && settingsHtml.includes("Release Notes"),
        changelogHasYt: settingsHtml.includes("YouTube as a streaming option")
      };
    })()
  `);
  assert.equal(res.version, pkg.version);
  assert.equal(res.hasBadge, true);
  assert.equal(res.hasVersionCard, true);
  assert.equal(res.hasVersionValue, true);
  assert.equal(res.hasChangelog, true);
  assert.equal(res.changelogHasYt, true);
});

test("93. Friend's Shelf matches main Shelf browsing features including virtualized 3D Crate view, Share button, and score badges", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`
    (() => {
      ALBUMS["fr1"] = { id: "fr1", title: "Blue Train", artist: "John Coltrane", year: 1957, label: "Blue Note", genre: "Jazz", ratings: { audiophile: { score: 9.4 }, historic: { score: 9.1 } } };
      ALBUMS["fr2"] = { id: "fr2", title: "Somethin' Else", artist: "Cannonball Adderley", year: 1958, label: "Blue Note", genre: "Jazz", ratings: { audiophile: { score: 9.2 }, historic: { score: 8.9 } } };
      state.activeTab = "social";
      state.socialSection = "people";
      state.viewingPublicProfile = {
        username: "vinylpal",
        bio: "Jazz collector",
        albumIds: ["fr1", "fr2"],
        crateNames: ["Blue Note"],
        albumCrates: { fr1: "Blue Note", fr2: "Blue Note" },
        albumRatings: { fr1: 5, fr2: 4 }
      };
      state.friendShelfSortBy = "audiophile";
      state.friendShelfViewMode = "list";
      render();
      const listHtml = document.getElementById("app-viewport").innerHTML;

      state.friendShelfViewMode = "crate";
      state.friendShelfCoverIndex = 0;
      render();
      const crateHtml = document.getElementById("app-viewport").innerHTML;

      applyFriendCrateFlowIndex(1, state.viewingPublicProfile, getFilteredAndSortedFriendShelfAlbums(state.viewingPublicProfile));
      return {
        listHasSwitcher: listHtml.includes('id="friend-shelf-view-crate-btn"'),
        listHasShare: listHtml.includes('data-share-crate-album="fr1"'),
        listHasAudiophile: listHtml.includes("Audiophile 9.4"),
        crateHasStage: crateHtml.includes('id="friend-shelf-crate-stage"'),
        crateHasSideArrows: crateHtml.includes('id="friend-shelf-crate-prev-btn"') && crateHtml.includes('id="friend-shelf-crate-next-btn"') && !crateHtml.includes('id="friend-shelf-crate-scrubber"'),
        crateHasSaveBtn: crateHtml.includes('id="friend-shelf-crate-save-btn"'),
        afterIdx: state.friendShelfCoverIndex,
        afterTitle: document.getElementById("friend-shelf-crate-title").textContent,
        afterCounter: document.getElementById("friend-shelf-crate-counter").textContent
      };
    })()
  `);
  assert.equal(res.listHasSwitcher, true);
  assert.equal(res.listHasShare, true);
  assert.equal(res.listHasAudiophile, true);
  assert.equal(res.crateHasStage, true);
  assert.equal(res.crateHasSideArrows, true);
  assert.equal(res.crateHasSaveBtn, true);
  assert.equal(res.afterIdx, 1);
  assert.equal(res.afterTitle, "Blue Train");
  assert.equal(res.afterCounter, "2 / 2");
});

test("94. Record Chat supports scrolling, voice controls, user AI credentials in Settings, direct OpenAI/Gemini dispatch, and netlify/functions/chat.mjs", async () => {
  const { evalInApp } = createClientHarness();
  const uiRes = evalInApp(`
    (() => {
      state.activeTab = "scan";
      state.chatMessages = [
        { role: "user", text: "Recommend a modal jazz LP" },
        { role: "assistant", text: "Try 'Miles Davis - Kind of Blue' for classic modal jazz." }
      ];
      state.scanMode = "search";
      state.chatExpanded = false;
      render();
      const scanHtml = document.getElementById("app-viewport").innerHTML;

      state.activeTab = "settings";
      state.chatProvider = "openai";
      render();
      const settingsHtml = document.getElementById("app-viewport").innerHTML;
      return {
        hasChatCard: scanHtml.includes('id="lookup-chat-card"'),
        hasScrollBox: scanHtml.includes('id="lookup-chat-messages"') && scanHtml.includes("overflow-y-auto"),
        hasMic: scanHtml.includes('id="lookup-chat-mic-btn"'),
        hasTts: scanHtml.includes('id="lookup-chat-tts-btn"'),
        hasExpand: scanHtml.includes('id="lookup-chat-expand-btn"'),
        hasClear: scanHtml.includes('id="lookup-chat-clear-btn"'),
        hasSearchChip: scanHtml.includes('data-chat-search-query="Miles Davis - Kind of Blue"'),
        settingsHasAiCard: settingsHtml.includes('id="settings-ai-chat-card"'),
        settingsHasKeyInput: settingsHtml.includes('id="settings-chat-api-key"'),
        settingsHasVoiceToggle: settingsHtml.includes('id="settings-chat-voice-toggle"')
      };
    })()
  `);
  assert.equal(uiRes.hasChatCard, true);
  assert.equal(uiRes.hasScrollBox, true);
  assert.equal(uiRes.hasMic, true);
  assert.equal(uiRes.hasTts, true);
  assert.equal(uiRes.hasExpand, true);
  assert.equal(uiRes.hasClear, true);
  assert.equal(uiRes.hasSearchChip, true);
  assert.equal(uiRes.settingsHasAiCard, true);
  assert.equal(uiRes.settingsHasKeyInput, true);
  assert.equal(uiRes.settingsHasVoiceToggle, true);

  // Test chat.mjs serverless handler (mocked fetch)
  const chatMod = await import("../netlify/functions/chat.mjs");
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(String(url).includes("api.anthropic.com/v1/messages"));
    assert.equal(init.headers["x-api-key"], "sk-ant-test");
    assert.equal(body.messages[0].content, "Find me a blue cover jazz record");
    return new Response(JSON.stringify({ content: [{ type: "text", text: "Check out 'John Coltrane - Blue Train'." }] }), { status: 200 });
  };
  try {
    const req = new Request("https://endgroove.test/.netlify/functions/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "anthropic",
        apiKey: "sk-ant-test",
        messages: [{ role: "user", text: "Find me a blue cover jazz record" }]
      })
    });
    const res = await chatMod.default(req);
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.ok, true);
    assert.ok(data.reply.includes("Blue Train"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("95. Lookup context Clear button resets photo/errors/search/chat and all 8 languages translate updated buttons", async () => {
  const { evalInApp } = createClientHarness();

  // Populate lookup context across photo, errors, search, identified album, and chat
  evalInApp(`
    state.activeTab = "scan";
    state.customPhotoUrl = "data:image/png;base64,iVBORw0KGgo=";
    state.customPhotoBase64 = "iVBORw0KGgo=";
    state.lastIdentifiedAlbumId = "kind-of-blue";
    state.scanError = { title: "Err", message: "Msg" };
    state.soundError = "No match";
    state.manualLookupQuery = "Blue Note";
    state.searchArtist = "Miles Davis";
    state.barcodeQuery = "074640816314";
    state.manualLookupResults = [{ id: "1", title: "Kind of Blue", artist: "Miles Davis" }];
    state.chatMessages = [{ role: "user", text: "jazz lp" }];
    render();
  `);
  const htmlWithCtx = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(htmlWithCtx.includes('id="clear-lookup-context-btn"'), "Clear lookup context button should appear when context exists");

  evalInApp(`clearLookupContext();`);
  const cleared = evalInApp(`({
    photo: state.customPhotoUrl,
    id: state.lastIdentifiedAlbumId,
    scanErr: state.scanError,
    soundErr: state.soundError,
    query: state.manualLookupQuery,
    artist: state.searchArtist,
    barcode: state.barcodeQuery,
    results: state.manualLookupResults.length,
    chat: state.chatMessages.length
  })`);
  assert.deepEqual(JSON.parse(JSON.stringify(cleared)), {
    photo: null,
    id: null,
    scanErr: null,
    soundErr: null,
    query: "",
    artist: "",
    barcode: "",
    results: 0,
    chat: 0
  });
  const htmlCleared = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(htmlCleared.includes('id="clear-lookup-context-btn" disabled'), "Clear button stays visible and disabled once context is empty");

  // Verify translations across all 8 languages for key buttons
  for (const lang of ["en", "ru", "es", "fr", "de", "it", "pt", "ja"]) {
    const sample = evalInApp(`(function(){ state.language = "${lang}"; return [t("scanMode"), t("uploadMode"), t("listenMode"), t("clearContext"), t("listView"), t("crateView"), t("shareBtn"), t("cancel"), t("save"), t("versionTitle"), t("releaseNotes")]; })()`);
    assert.ok(sample.every(s => typeof s === "string" && s.length > 0), "Missing translations for " + lang);
    if (lang !== "en") {
      assert.notEqual(sample[3], "Clear", "clearContext should be translated for " + lang);
    }
  }
});

test("96. Upload uses extension-only accept filter and live scan capture triggers camera shutter sound", () => {
  assert.ok(
    INDEX_HTML.includes('id="photo-library-input" type="file" accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.gif,.mp3,.m4a,.wav,.ogg,.flac,.aac,.webm"'),
    "Upload input should use explicit extensions without image/* MIME types"
  );
  assert.ok(
    INDEX_HTML.includes("function playCameraShutterSound()") &&
    /async function captureLiveCameraFrame\(\)[\s\S]{0,260}playCameraShutterSound\(\)/.test(INDEX_HTML),
    "captureLiveCameraFrame should invoke playCameraShutterSound()"
  );
});

test("97. Listen mode records for 12 seconds to improve melody recognition", () => {
  assert.ok(INDEX_HTML.includes("soundSecondsLeft: 12"), "Default soundSecondsLeft should be 12");
  assert.ok(INDEX_HTML.includes("Tap microphone to listen for 12 seconds"), "Listen hint should reflect 12 seconds");
  assert.ok(INDEX_HTML.includes("}, 12000);"), "soundStopTimer should record for 12000ms");
});

test("98. Listen mode shows live audio waveform canvas while listening", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    state.activeTab = "scan";
    state.scanMode = "sound";
    state.soundListening = false;
    state.soundAnalyzing = false;
    render();
  `);
  const idleHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(!idleHtml.includes('id="sound-waveform-canvas"'), "Waveform canvas should be hidden when not listening");

  evalInApp(`
    state.soundListening = true;
    state.soundSecondsLeft = 10;
    render();
  `);
  const liveHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(liveHtml.includes('id="sound-waveform-wrap"'), "Waveform container should appear while listening");
  assert.ok(liveHtml.includes('id="sound-waveform-canvas"'), "Waveform canvas should render while listening");

  assert.ok(INDEX_HTML.includes("function startSoundWaveform(stream)"), "startSoundWaveform helper should exist");
  assert.ok(INDEX_HTML.includes("function stopSoundWaveform()"), "stopSoundWaveform helper should exist");
  assert.ok(/rec\.start\(\);\s*render\(\);\s*startSoundWaveform\(stream\);/.test(INDEX_HTML), "startSoundRecognition should start the waveform after rendering");
});

test("99. Stream via switcher and Open Full Album button are placed under LP Tracklist in Tracks tab", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    const album = { id: "sv99", title: "Blue Train", artist: "John Coltrane", year: 1957, label: "Blue Note", tracks: [{ side: "A1", title: "Blue Train", length: "10:43" }] };
    ALBUMS["sv99"] = album;
    state.crateIds = ["sv99"];
    state.selectedAlbumId = "sv99";
    state.streamingService = "spotify";
    state.activeTab = "story";
    state.storySection = "pressing";
    render();
  `);
  const pressingHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(!pressingHtml.includes("data-stream-service="), "Stream via switcher should not be in Record header/Pressing tab");

  evalInApp(`
    state.storySection = "tracks";
    render();
  `);
  const tracksHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  const tlIdx = tracksHtml.indexOf('id="record-tracklist-section"');
  const fullAlbumIdx = tracksHtml.indexOf('id="open-full-album-stream-btn"');
  const svIdx = tracksHtml.indexOf('data-stream-service=');
  assert.ok(tlIdx !== -1 && fullAlbumIdx > tlIdx, "Open Full Album button should render inside #record-tracklist-section");
  assert.ok(svIdx > fullAlbumIdx, "Stream via switcher should render below the tracklist and Open Full Album button");
  assert.ok(tracksHtml.includes("Open Full Album on Spotify"), "Button should display active streaming service name");
});

test("100. Shelf view settings (sort, direction, filters, groupBy, viewMode) persist per user", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    state.currentUser = "alice";
    state.activeCrateFilter = "crate_jazz";
    state.crateSortBy = "year";
    state.crateSortDir = "desc";
    state.crateGenreFilter = "Jazz";
    state.crateLabelFilter = "Blue Note";
    state.crateDiscogsFilter = "synced";
    state.crateGroupBy = "label";
    state.crateViewMode = "crate";
    saveShelfViewPrefsFor("alice");

    state.currentUser = "bob";
    state.activeCrateFilter = "all";
    state.crateSortBy = "artist";
    state.crateSortDir = "asc";
    state.crateGenreFilter = "Rock";
    state.crateLabelFilter = "all";
    state.crateDiscogsFilter = "unsynced";
    state.crateGroupBy = "none";
    state.crateViewMode = "list";
    saveShelfViewPrefsFor("bob");
  `);

  evalInApp(`loadShelfViewPrefsFor("alice");`);
  const alice = evalInApp(`getShelfViewPrefs()`);
  assert.deepEqual(JSON.parse(JSON.stringify(alice)), {
    activeCrateFilter: "crate_jazz",
    crateSortBy: "year",
    crateSortDir: "desc",
    crateGenreFilter: "Jazz",
    crateLabelFilter: "Blue Note",
    crateDiscogsFilter: "synced",
    crateGroupBy: "label",
    crateViewMode: "crate"
  });

  evalInApp(`loadShelfViewPrefsFor("bob");`);
  const bob = evalInApp(`getShelfViewPrefs()`);
  assert.deepEqual(JSON.parse(JSON.stringify(bob)), {
    activeCrateFilter: "all",
    crateSortBy: "artist",
    crateSortDir: "asc",
    crateGenreFilter: "Rock",
    crateLabelFilter: "all",
    crateDiscogsFilter: "unsynced",
    crateGroupBy: "none",
    crateViewMode: "list"
  });

  evalInApp(`loadShelfViewPrefsFor("charlie");`);
  const charlie = evalInApp(`getShelfViewPrefs()`);
  assert.deepEqual(JSON.parse(JSON.stringify(charlie)), {
    activeCrateFilter: "all",
    crateSortBy: "added",
    crateSortDir: "asc",
    crateGenreFilter: "all",
    crateLabelFilter: "all",
    crateDiscogsFilter: "all",
    crateGroupBy: "none",
    crateViewMode: "list"
  });
});

test("101. Pressing is the default tab in the Record section", () => {
  const { evalInApp } = createClientHarness();
  const initialSection = evalInApp(`state.storySection`);
  assert.equal(initialSection, "pressing", "Initial storySection should be pressing");
  assert.equal(
    INDEX_HTML.includes('state.storySection = "story";'),
    false,
    "No record-open flow should reset storySection back to story"
  );
});

test("102. Bottom navigation bar merges Record and My Shelf into Records before Lookup", () => {
  const navStart = INDEX_HTML.indexOf('<nav id="bottom-nav"');
  const navEnd = INDEX_HTML.indexOf("</nav>", navStart);
  const navHtml = INDEX_HTML.slice(navStart, navEnd);
  assert.ok(!navHtml.includes('data-tab="story"'), "Standalone Record tab stays merged");
  const scanTabIdx = navHtml.indexOf('data-tab="scan"');
  const actTabIdx = navHtml.indexOf('data-tab="activity"');
  const crateTabIdx = navHtml.indexOf('data-tab="crate"');
  assert.ok(scanTabIdx > 0 && actTabIdx > 0 && crateTabIdx > 0, "Scan, Activity, and Shelf tabs should exist");
  assert.ok(scanTabIdx < actTabIdx && actTabIdx < crateTabIdx, "Order should be Scan -> Activity -> Shelf");
});

test("103. Cleared Community feed stays empty across reloads and cloud syncs", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    state.currentUser = "alice";
    state.feedClearedAt = 5000;
    saveFeedClearedAtFor("alice", 5000);
    state.sharedFeed = [
      { id: "old1", username: "bob", createdAt: 4000, albumTitle: "Old Post" },
      { id: "old2", username: "alice", createdAt: 5000, albumTitle: "At Cutoff" },
      { id: "new1", username: "bob", createdAt: 6000, albumTitle: "New Post" }
    ];
    saveLocalShelfFor("alice");
    state.sharedFeed = [];
    loadLocalShelfFor("alice");
  `);
  const afterReload = evalInApp(`state.sharedFeed.map(p => p.id)`);
  assert.deepEqual(Array.from(afterReload), ["new1"], "Posts created at or before feedClearedAt must not reappear on reload");

  const filtered = evalInApp(`filterFeedForUser([
    { id: "old1", createdAt: 1000 },
    { id: "old2", createdAt: 4999 },
    { id: "new2", createdAt: 7000 }
  ]).map(p => p.id)`);
  assert.deepEqual(Array.from(filtered), ["new2"], "Cloud sync filter should only allow posts created after feedClearedAt");

  // Verify signed-in user using state.username (real app field, without state.currentUser) persists Clear Feed across reload
  evalInApp(`
    delete state.currentUser;
    state.username = "rasamats";
    state.feedClearedAt = 9000;
    saveFeedClearedAtFor();
    state.sharedFeed = [
      { id: "stale1", username: "other", createdAt: 8000, albumTitle: "Stale Post" },
      { id: "fresh1", username: "other", createdAt: 10000, albumTitle: "Fresh Post" }
    ];
    saveLocalShelfFor("rasamats");
    state.feedClearedAt = 0;
    state.sharedFeed = [];
    loadLocalShelfFor("rasamats");
  `);
  assert.equal(evalInApp(`state.feedClearedAt`), 9000, "feedClearedAt must reload using state.username key");
  assert.deepEqual(Array.from(evalInApp(`getAllSocialPosts().map(p => p.id)`)), ["fresh1"], "getAllSocialPosts must filter out posts at or before feedClearedAt");

  // Switching to another user resets to their own watermark
  evalInApp(`loadFeedClearedAtFor("charlie", 0);`);
  assert.equal(evalInApp(`state.feedClearedAt`), 0, "Different user should have independent feedClearedAt");
});

test("104. Hot & Spinning shows records listened to right now or recently by followed users (client & social.mjs)", async () => {
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");
  const mem = new Map();
  const fakeStore = {
    async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, JSON.stringify(v)); }
  };

  // POST a spin to social.mjs
  const postRes = await handleSocialRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "spin",
        username: "milesfan",
        nickname: "Miles Fan",
        albumId: "hot-1",
        albumTitle: "In a Silent Way",
        albumArtist: "Miles Davis",
        albumYear: "1969",
        source: "listen"
      })
    }),
    { shelfStore: fakeStore, feedStore: fakeStore }
  );
  assert.equal(postRes.status, 200);
  const postData = await postRes.json();
  assert.equal(postData.ok, true);
  assert.equal(postData.spins.length, 1);

  // GET ?action=spins returns the spin
  const getRes = await handleSocialRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/social?action=spins"),
    { shelfStore: fakeStore, feedStore: fakeStore }
  );
  const getData = await getRes.json();
  assert.equal(getData.ok, true);
  assert.equal(getData.spins[0].albumTitle, "In a Silent Way");

  // Client filters strictly to followed users and marks <30m spins as Live
  const { evalInApp } = createClientHarness();
  evalInApp(`
    const now = Date.now();
    state.activeTab = "social";
    state.socialSection = "feed";
    state.following = ["milesfan", "jazzcat"];
    state.recentSpins = [
      { id: "s1", username: "milesfan", albumId: "hot-1", albumTitle: "In a Silent Way", albumArtist: "Miles Davis", spunAt: now - 5 * 60 * 1000, source: "listen" },
      { id: "s2", username: "jazzcat", albumId: "hot-2", albumTitle: "Head Hunters", albumArtist: "Herbie Hancock", spunAt: now - 2 * 60 * 60 * 1000, source: "record" },
      { id: "s3", username: "stranger", albumId: "hot-3", albumTitle: "Hidden LP", albumArtist: "Nobody", spunAt: now - 1 * 60 * 1000, source: "listen" }
    ];
    render();
  `);
  const hot = evalInApp(`getHotFollowedRecords()`);
  assert.equal(hot.length, 2, "Only followed users spins should appear");
  assert.equal(hot[0].albumTitle, "In a Silent Way");
  assert.equal(hot[0].isLive, true, "Spin from 5m ago should be marked Live");
  assert.equal(hot[1].albumTitle, "Head Hunters");
  assert.equal(hot[1].isLive, false, "Spin from 2h ago should not be marked Live");

  const html = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(html.includes('id="social-hot-spins-section"'), "Hot & Spinning section should render in Community Feed");
  assert.ok(html.includes("In a Silent Way") && html.includes("Head Hunters"), "Followed spins should render in strip");
  assert.ok(!html.includes("Hidden LP"), "Unfollowed users spins must not render in strip");
});

test("105. prices.mjs returns Discogs condition-graded sell prices, records daily price history, and renders sparkline + deep links", async () => {
  const { handlePricesRequest } = await import("../netlify/functions/prices.mjs");
  const mem = new Map();
  const fakeHistoryStore = {
    async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, JSON.stringify(v)); }
  };
  // Seed yesterday's snapshot so we get a 2-day trend
  mem.set("rel_249504", JSON.stringify([
    { date: "2026-12-19", discogsLow: 28, vgPlus: 40, nm: 65, ebay: 32, amazon: 35 }
  ]));

  const origFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/marketplace/stats/249504")) {
      return new Response(JSON.stringify({ lowest_price: { value: 30, currency: "USD" }, num_for_sale: 14 }), { status: 200 });
    }
    if (u.includes("/marketplace/price_suggestions/249504")) {
      return new Response(JSON.stringify({
        "Near Mint (NM or M-)": { value: 72, currency: "USD" },
        "Very Good Plus (VG+)": { value: 45, currency: "USD" },
        "Very Good (VG)": { value: 26, currency: "USD" }
      }), { status: 200 });
    }
    return new Response("", { status: 404 });
  };
  try {
    const res = await handlePricesRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          artist: "Miles Davis",
          title: "Kind of Blue",
          releaseId: "249504",
          token: "test-token"
        })
      }),
      { historyStore: fakeHistoryStore }
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.discogs.conditionPrices.nearMint.formatted, "$72.00");
    assert.equal(data.discogs.conditionPrices.vgPlus.formatted, "$45.00");
    assert.equal(data.discogs.conditionPrices.vg.formatted, "$26.00");
    assert.ok(data.priceHistory.length >= 2, "Price history should include prior day + today");
    assert.ok(data.historyLinks.discogsSalesHistory.includes("/sell/history/249504"));
    assert.ok(data.historyLinks.camelCamelCamel.includes("camelcamelcamel.com/search?sq="));

    const { evalInApp } = createClientHarness();
    const html = evalInApp(`(() => {
      const alb = { id: "ph1", title: "Kind of Blue", artist: "Miles Davis", discogs: { releaseId: "249504" } };
      ALBUMS["ph1"] = alb;
      state.albumPricesCache["ph1"] = ${JSON.stringify(data)};
      return renderAlbumLatestPricesCard(alb);
    })()`);
    assert.ok(html.includes('id="discogs-condition-prices"'), "Condition-graded sell values should render");
    assert.ok(html.includes("$72.00") && html.includes("$45.00") && html.includes("$26.00"));
    assert.ok(html.includes('id="price-history-sparkline"'), "Price trend sparkline should render");
    assert.ok(html.includes('id="price-history-links"') && html.includes("Discogs Sales History") && html.includes("CamelCamelCamel"));
  } finally {
    global.fetch = origFetch;
  }
});

test("106. Horizontal swipe navigates between tabs in Lookup and Record", () => {
  const { evalInApp } = createClientHarness();
  const lookupSeq = evalInApp(`(() => {
    state.activeTab = "scan";
    state.scanMode = "cover";
    state.cameraError = "skip";
    handleHorizontalTabSwipe(-90, 5);
    const m1 = state.scanMode;
    handleHorizontalTabSwipe(-90, 5);
    const m2 = state.scanMode;
    handleHorizontalTabSwipe(90, 5);
    const m3 = state.scanMode;
    return [m1, m2, m3];
  })()`);
  assert.deepEqual(Array.from(lookupSeq), ["sound", "search", "sound"], "Lookup swipe should cycle Scan -> Listen -> Search -> Listen");

  const uploadReached = evalInApp(`(() => {
    state.activeTab = "scan";
    state.scanMode = "search";
    handleHorizontalTabSwipe(-90, 4);
    const mode = state.scanMode;
    const html = document.getElementById("app-viewport").innerHTML;
    return { mode, hasUploadPanel: html.includes('id="scan-upload-panel"') };
  })()`);
  assert.equal(uploadReached.mode, "upload", "Swiping left from Search should land on Upload tab");
  assert.equal(uploadReached.hasUploadPanel, true, "Upload tab should render #scan-upload-panel");
  assert.ok(INDEX_HTML.includes('id="file-audio-upload-input" type="file" accept="application/octet-stream,.mp3,.m4a,.wav,.ogg,.flac,.aac,.webm"'), "File/Audio input should avoid image types so iOS opens Files directly");
  assert.ok(INDEX_HTML.includes('id="choose-file-audio-btn"') && INDEX_HTML.includes('id="choose-photo-library-btn"'), "Upload panel should show Choose File / Audio and From Photo Library buttons");

  const communitySeq = evalInApp(`(() => {
    state.activeTab = "social";
    state.socialSection = "feed";
    handleHorizontalTabSwipe(-90, 5);
    const c1 = state.socialSection;
    handleHorizontalTabSwipe(-90, 5);
    const c2 = state.socialSection;
    handleHorizontalTabSwipe(90, 5);
    const c3 = state.socialSection;
    handleHorizontalTabSwipe(90, 5);
    const c4 = state.socialSection;
    return [c1, c2, c3, c4];
  })()`);
  assert.deepEqual(Array.from(communitySeq), ["people", "transfers", "people", "feed"], "Community swipe should cycle Feed <-> Collectors <-> Transfers");

  const recordSeq = evalInApp(`(() => {
    ALBUMS["sw1"] = { id: "sw1", title: "Time Out", artist: "Dave Brubeck", tracks: [], personnel: [], story: [], ratings: { historic: {}, audiophile: {} }, pressing: {}, discogs: {} };
    state.selectedAlbumId = "sw1";
    state.activeTab = "story";
    state.storySection = "pressing";
    handleHorizontalTabSwipe(-100, 4);
    const s1 = state.storySection;
    handleHorizontalTabSwipe(-100, 4);
    const s2 = state.storySection;
    handleHorizontalTabSwipe(100, 4);
    const s3 = state.storySection;
    // Vertical scroll gesture should NOT switch tabs
    handleHorizontalTabSwipe(-40, 120);
    const s4 = state.storySection;
    return [s1, s2, s3, s4];
  })()`);
  assert.deepEqual(Array.from(recordSeq), ["story", "personnel", "story", "story"], "Record swipe should cycle Pressing -> Story -> Who Plays -> Story and ignore vertical swipes");
});

test("107. Default landing pane starts in Settings when no account is logged in, and Lookup for established clients", () => {
  const fresh = createClientHarness();
  assert.equal(fresh.evalInApp("state.activeTab"), "settings", "Clients with no logged in accounts must start in Settings");

  const establishedEndgroove = createClientHarness({
    initialStorage: {
      endgroove_auth_session_v1: JSON.stringify({
        user: { id: "u1", handle: "vinylpro", nickname: "Vinyl Pro" },
        token: "tok_abc"
      })
    }
  });
  assert.equal(establishedEndgroove.evalInApp("state.activeTab"), "scan", "Established Endgroove clients must start in Lookup (scan)");

  const establishedDiscogs = createClientHarness({
    initialStorage: {
      endgroove_discogs_user_v1: "crate_digger",
      endgroove_discogs_token_v1: "discogs_tok_123"
    }
  });
  assert.equal(establishedDiscogs.evalInApp("state.activeTab"), "scan", "Clients with a connected Discogs account must start in Lookup (scan)");
});

test("108. Collector record transfers move records across shelves and reconcile with Discogs (including first-time Discogs removal)", async () => {
  const { handleTransfersRequest } = await import("../netlify/functions/transfers.mjs");
  const { default: handleDiscogsRequest } = await import("../netlify/functions/discogs.mjs");

  const tMem = new Map();
  const sMem = new Map();
  const makeStore = (m) => ({
    async get(k) { return m.has(k) ? JSON.parse(m.get(k)) : null; },
    async setJSON(k, v) { m.set(k, JSON.stringify(v)); }
  });
  const transferStore = makeStore(tMem);
  const shelfStore = makeStore(sMem);

  await shelfStore.setJSON("alice", {
    username: "alice",
    crateIds: ["kob-1"],
    discogsCollectionIds: ["kob-1"],
    albumCrateMap: { "kob-1": "crate_jazz" },
    importedAlbums: { "kob-1": { id: "kob-1", title: "Kind of Blue", artist: "Miles Davis", discogs: { releaseId: "249504" } } }
  });
  await shelfStore.setJSON("bob", {
    username: "bob",
    crateIds: [],
    discogsCollectionIds: [],
    albumCrateMap: {},
    importedAlbums: {}
  });

  const createRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create",
        type: "offer",
        initiator: "alice",
        counterparty: "bob",
        album: { id: "kob-1", title: "Kind of Blue", artist: "Miles Davis", year: "1959", discogs: { releaseId: "249504" } },
        note: "Passing my spare copy along!"
      })
    }),
    { transferStore, shelfStore }
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.transfer.status, "pending");
  const xferId = created.transfer.id;

  const accRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "respond", transferId: xferId, actor: "bob", decision: "accept" })
    }),
    { transferStore, shelfStore }
  );
  assert.equal(accRes.status, 200);
  const accData = await accRes.json();
  assert.equal(accData.transfer.status, "accepted");

  const aliceAfter = await shelfStore.get("alice");
  const bobAfter = await shelfStore.get("bob");
  assert.deepEqual(aliceAfter.crateIds, [], "Alice's shelf should no longer contain the transferred record");
  assert.deepEqual(bobAfter.crateIds, ["kob-1"], "Bob's shelf should now contain the transferred record");

  const origFetch = global.fetch;
  let deletedUrl = "";
  let deletedMethod = "";
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("/users/alice/collection/releases/249504")) {
      return new Response(JSON.stringify({ releases: [{ instance_id: 987654, folder_id: 2 }] }), { status: 200 });
    }
    if (opts.method === "DELETE" && u.includes("/folders/2/releases/249504/instances/987654")) {
      deletedUrl = u;
      deletedMethod = opts.method;
      return new Response(null, { status: 204 });
    }
    return new Response("", { status: 404 });
  };
  try {
    const rmRes = await handleDiscogsRequest(
      new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", username: "alice", token: "tok123", releaseId: "249504" })
      })
    );
    assert.equal(rmRes.status, 200);
    const rmData = await rmRes.json();
    assert.equal(rmData.ok, true);
    assert.equal(rmData.removedInstanceId, "987654");
    assert.equal(deletedMethod, "DELETE");
    assert.ok(deletedUrl.includes("/folders/2/releases/249504/instances/987654"));
  } finally {
    global.fetch = origFetch;
  }

  await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reconcile", transferId: xferId, actor: "alice", side: "remove", result: "done" })
    }),
    { transferStore, shelfStore }
  );
  const finalRes = await handleTransfersRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reconcile", transferId: xferId, actor: "bob", side: "add", result: "done" })
    }),
    { transferStore, shelfStore }
  );
  const finalData = await finalRes.json();
  assert.equal(finalData.transfer.status, "completed");

  const { evalInApp } = createClientHarness();
  const transfersHtml = evalInApp(`(() => {
    state.username = "alice";
    state.currentUser = "alice";
    state.activeTab = "social";
    state.socialSection = "transfers";
    state.transfers = [{
      id: "xfer_ui_1",
      type: "offer",
      initiator: "alice",
      fromUser: "alice",
      toUser: "bob",
      albumId: "kob-1",
      albumSnapshot: { id: "kob-1", title: "Kind of Blue", artist: "Miles Davis", discogs: { releaseId: "249504" } },
      releaseId: "249504",
      status: "accepted",
      discogsRemovalStatus: "pending",
      discogsAddStatus: "pending"
    }];
    render();
    return document.getElementById("app-viewport").innerHTML;
  })()`);
  assert.ok(transfersHtml.includes('id="social-transfers-panel"'), "Transfers panel should render");
  assert.ok(transfersHtml.includes("Remove from Discogs"), "Sender should see Remove from Discogs reconciliation button");

  const aboutHtml = evalInApp(`(() => { state.activeTab = "settings"; render(); return document.getElementById("app-viewport").innerHTML; })()`);
  assert.ok(aboutHtml.includes("Record Set Studio"), "About section should credit Record Set Studio");
  assert.ok(aboutHtml.includes("All rights reserved"), "About section should include copyright notice");
});

// ============================================================================
// 109. 3D Crate View: Slimmer Scrubber, Larger Covers & In-Place DOM Transitions
// ============================================================================
test("3D Crate view uses larger covers, slimmer scrubber, and reconciles sleeve DOM nodes in place for smooth transitions", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(html.includes("width: 204px;") && html.includes("height: 204px;"), "3D crate sleeves should be enlarged to 204x204px");
  assert.ok(html.includes("will-change: transform, opacity;"), "3D crate sleeves should hint GPU compositing via will-change");
  assert.ok(!html.includes('id="shelf-crate-scrubber"'), "Bottom 3D crate scrubber should be replaced by side arrows");
  assert.ok(html.includes("function reconcileCrateSleevesDom("), "reconcileCrateSleevesDom helper should exist");
  assert.ok(html.includes("function preloadCrateCoversAround("), "preloadCrateCoversAround helper should exist");

  const { evalInApp } = createClientHarness();
  const result = evalInApp(`(() => {
    const sampleAlbums = [
      { id: "c1", title: "Album One", artist: "Artist A", cover: "https://example.com/1.jpg" },
      { id: "c2", title: "Album Two", artist: "Artist B", cover: "https://example.com/2.jpg" },
      { id: "c3", title: "Album Three", artist: "Artist C", cover: "https://example.com/3.jpg" }
    ];
    sampleAlbums.forEach(a => { ALBUMS[a.id] = a; });
    state.activeTab = "crate";
    state.crateViewMode = "3d";
    state.crateCoverIndex = 0;
    state.crateIds = sampleAlbums.map(a => a.id);
    const renderedHtml = renderCrateFlowHtml(sampleAlbums);

    // Build a minimal real-DOM-compatible node tree to verify in-place reconciliation preserves DOM nodes
    const makeEl = (tag) => {
      const attrs = {};
      const cls = new Set();
      const node = {
        tagName: tag.toUpperCase(),
        style: {},
        children: [],
        innerHTML: "",
        get firstChild() { return this.children[0] || null; },
        set className(v) { cls.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
        get className() { return Array.from(cls).join(" "); },
        classList: {
          add: (c) => cls.add(c),
          remove: (c) => cls.delete(c),
          contains: (c) => cls.has(c),
          toggle: (c, force) => { if (force === undefined) { cls.has(c) ? cls.delete(c) : cls.add(c); } else if (force) { cls.add(c); } else { cls.delete(c); } }
        },
        setAttribute: (k, v) => { attrs[k] = String(v); },
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        appendChild: (child) => { child.parentNode = node; node.children.push(child); return child; },
        insertBefore: (child, ref) => { child.parentNode = node; const i = node.children.indexOf(ref); if (i >= 0) node.children.splice(i, 0, child); else node.children.unshift(child); return child; },
        remove: () => { if (node.parentNode) { const i = node.parentNode.children.indexOf(node); if (i >= 0) node.parentNode.children.splice(i, 1); } },
        querySelector: (sel) => {
          const target = sel.replace(/^\./, "");
          return node.children.find(c => c.classList.contains(target)) || null;
        }
      };
      return node;
    };
    const origCreate = document.createElement;
    document.createElement = makeEl;
    try {
      const track = makeEl("div");
      reconcileCrateSleevesDom(track, sampleAlbums, 0);
      const sleeve1Before = track.children.find(c => c.getAttribute("data-crate-sleeve-idx") === "1");
      sleeve1Before.__sentinel = "kept";
      reconcileCrateSleevesDom(track, sampleAlbums, 1);
      const sleeve1After = track.children.find(c => c.getAttribute("data-crate-sleeve-idx") === "1");
      return {
        preserved: Boolean(sleeve1After && sleeve1After.__sentinel === "kept"),
        isCenter: Boolean(sleeve1After && sleeve1After.classList.contains("is-center")),
        sideArrowsOnly: renderedHtml.includes('id="shelf-crate-prev-btn"') && renderedHtml.includes('id="shelf-crate-next-btn"') && !renderedHtml.includes('id="shelf-crate-scrubber"')
      };
    } finally {
      document.createElement = origCreate;
    }
  })()`);
  assert.equal(result.preserved, true, "Moving between 3D records must update existing sleeve DOM nodes in place instead of recreating innerHTML");
  assert.equal(result.isCenter, true, "Target sleeve should gain .is-center class in place");
  assert.equal(result.sideArrowsOnly, true, "3D view should use left/right side arrow buttons without bottom scrubber");
});

// ============================================================================
// 110. Record View: Expanded Album Art Lightbox (Swipe Front/Back, Swipe Away) & Prefetch
// ============================================================================
test("Double-tapping album art in Record view opens expanded lightbox with Front/Back swipe, swipe-away dismiss, and Discogs back-cover prefetch", async () => {
  const { default: handleDiscogsRequest } = await import("../netlify/functions/discogs.mjs");
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/releases/249504")) {
      return new Response(JSON.stringify({
        title: "Kind of Blue",
        artists: [{ name: "Miles Davis" }],
        year: 1959,
        images: [
          { type: "primary", uri: "https://img.discogs.com/front.jpg" },
          { type: "secondary", uri: "https://img.discogs.com/back.jpg" }
        ]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const res = await handleDiscogsRequest(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release", releaseId: "249504" })
    }));
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.release.cover, "https://img.discogs.com/front.jpg");
    assert.equal(data.release.backCover, "https://img.discogs.com/back.jpg");
  } finally {
    globalThis.fetch = origFetch;
  }

  const { evalInApp } = createClientHarness();
  const lbRes = await evalInApp(`(async () => {
    const id = "test-lightbox-1";
    ALBUMS[id] = {
      id,
      title: "Blue Train",
      artist: "John Coltrane",
      year: "1957",
      label: "Blue Note",
      catalogNo: "BLP 1577",
      genre: "Jazz",
      cover: "https://img.discogs.com/bt-front.jpg",
      discogs: { releaseId: "555111" },
      tagline: "Hard bop classic.",
      story: ["Recorded in 1957."],
      tracks: [],
      personnel: [],
      pressing: {}
    };
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        release: { cover: "https://img.discogs.com/bt-front.jpg", backCover: "https://img.discogs.com/bt-back.jpg" },
        images: [
          { type: "primary", uri: "https://img.discogs.com/bt-front.jpg" },
          { type: "secondary", uri: "https://img.discogs.com/bt-back.jpg" }
        ]
      })
    });
    try {
      // 1. Prefetch back covers for shelf items (as done after Discogs import)
      const prefetchedCount = await prefetchBackCoversForShelf([id], { delayMs: 0, limit: 5 });

      // 2. Render Record view: thumbnail must NOT have old flip markup
      state.activeTab = "story";
      state.selectedAlbumId = id;
      render();
      const recordHtml = document.getElementById("app-viewport").innerHTML;

      // 3. Double-tap opens expanded lightbox on Front cover
      openRecordArtLightbox(id);
      const frontHtml = document.getElementById("app-viewport").innerHTML;

      // 4. Swipe left switches to Back cover
      setRecordArtLightboxSide(1);
      const backHtml = document.getElementById("app-viewport").innerHTML;

      // 5. Swipe away closes lightbox and returns to Record view
      closeRecordArtLightbox();
      const closedHtml = document.getElementById("app-viewport").innerHTML;

      return {
        prefetchedCount,
        cachedBack: ALBUMS[id].backCover,
        noOldFlip: !recordHtml.includes("record-cover-flipper"),
        lightboxOpenedFront: frontHtml.includes('id="record-art-lightbox"') && frontHtml.includes('data-cover-side="front"'),
        lightboxSwipedBack: backHtml.includes('data-cover-side="back"') && backHtml.includes("https://img.discogs.com/bt-back.jpg"),
        lightboxClosed: !closedHtml.includes('id="record-art-lightbox"')
      };
    } finally {
      globalThis.fetch = origFetch;
    }
  })()`);
  assert.equal(lbRes.prefetchedCount, 1);
  assert.equal(lbRes.cachedBack, "https://img.discogs.com/bt-back.jpg");
  assert.equal(lbRes.noOldFlip, true, "Old in-place thumbnail flip markup should be removed");
  assert.equal(lbRes.lightboxOpenedFront, true, "Expanded album art lightbox should open on Front cover");
  assert.equal(lbRes.lightboxSwipedBack, true, "Swiping left should reveal the prefetched Back cover");
  assert.equal(lbRes.lightboxClosed, true, "Closing / swiping away should dismiss lightbox back to Record view");

  // Verify existing-client backfill queues only shelf items missing backCover & not yet checked
  const backfillRes = await evalInApp(`(async () => {
    ALBUMS["existing-missing"] = { id: "existing-missing", title: "Time Out", artist: "Dave Brubeck", cover: "https://img.discogs.com/to-f.jpg", discogs: { releaseId: "999001" } };
    ALBUMS["existing-has"] = { id: "existing-has", title: "Already Cached", artist: "Artist", cover: "https://img.discogs.com/c-f.jpg", backCover: "https://img.discogs.com/c-b.jpg" };
    state.crateIds = ["existing-has", "existing-missing"];
    const origFetch = globalThis.fetch;
    const calledUrls = [];
    globalThis.fetch = async (url, init) => {
      calledUrls.push(String(url));
      return {
        ok: true,
        json: async () => ({
          ok: true,
          release: { cover: "https://img.discogs.com/to-f.jpg", backCover: "https://img.discogs.com/to-b.jpg" },
          images: [
            { type: "primary", uri: "https://img.discogs.com/to-f.jpg" },
            { type: "secondary", uri: "https://img.discogs.com/to-b.jpg" }
          ]
        })
      };
    };
    try {
      const count = await prefetchBackCoversForShelf(state.crateIds, { delayMs: 0, limit: 10 });
      return {
        count,
        backfilledUrl: ALBUMS["existing-missing"].backCover,
        checkedFlag: ALBUMS["existing-missing"].backCoverChecked,
        fetchCalls: calledUrls.length
      };
    } finally {
      globalThis.fetch = origFetch;
    }
  })()`);
  assert.equal(backfillRes.count, 1);
  assert.equal(backfillRes.backfilledUrl, "https://img.discogs.com/to-b.jpg");
  assert.equal(backfillRes.checkedFlag, true);
  assert.equal(backfillRes.fetchCalls, 1, "Backfill should skip albums that already have backCover");
});

// ============================================================================
// 111. Feed Cleanup (incl. Hot & Spinning) & Shelf Presentation Cloud Sync Persistence
// ============================================================================
test("Feed cleanup hides Hot & Spinning spins older than feedClearedAt and Shelf presentation choices sync to cloud with timestamp resolution", async () => {
  const { evalInApp } = createClientHarness();
  const res = await evalInApp(`(async () => {
    const now = Date.now();
    state.username = "vinylfan";
    state.following = ["friend1"];
    state.recentSpins = [
      { username: "friend1", albumId: "a1", albumTitle: "Old Spin", albumArtist: "Miles", spunAt: now - 60_000 },
      { username: "friend1", albumId: "a2", albumTitle: "Fresh Spin", albumArtist: "Coltrane", spunAt: now + 60_000 }
    ];
    state.feedClearedAt = now;
    const hotAfterClear = getHotFollowedRecords(now + 65_000);

    // Verify shelfViewPrefs cloud timestamp resolution prefers newer cloud prefs over stale localStorage
    state.crateViewMode = "list";
    state.crateSortBy = "added";
    localStorage.setItem(shelfViewPrefsKey("vinylfan"), JSON.stringify({ crateViewMode: "list", crateSortBy: "added", updatedAt: now - 5000 }));
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/.netlify/functions/shelf")) {
        return {
          ok: true,
          json: async () => ({
            username: "vinylfan",
            crateIds: [],
            shelfViewPrefs: { crateViewMode: "crate", crateSortBy: "artist", crateSortDir: "desc", crateGroupBy: "genre", updatedAt: now + 5000 },
            feedClearedAt: now + 1000
          })
        };
      }
      return { ok: false, json: async () => ({}) };
    };
    try {
      // Force cloudAvailable path by simulating https host
      const origCanCall = canCallCloudApi;
      canCallCloudApi = () => true;
      try {
        await pullCloudShelf("vinylfan", true);
      } finally {
        canCallCloudApi = origCanCall;
      }
    } finally {
      globalThis.fetch = origFetch;
    }

    return {
      hotTitles: hotAfterClear.map(h => h.albumTitle),
      viewModeAfterPull: state.crateViewMode,
      sortByAfterPull: state.crateSortBy,
      groupByAfterPull: state.crateGroupBy,
      clearedAtAfterPull: state.feedClearedAt
    };
  })()`);

  assert.deepEqual(res.hotTitles, ["Fresh Spin"], "Hot & Spinning must hide spins at or before feedClearedAt");
  assert.equal(res.viewModeAfterPull, "crate", "Newer cloud shelfViewPrefs (crate view) must persist over stale localStorage");
  assert.equal(res.sortByAfterPull, "artist");
  assert.equal(res.groupByAfterPull, "genre");
  assert.ok(res.clearedAtAfterPull > 0);
});

// ============================================================================
// 112. Expanded Album Art Lightbox: Pinch-to-Zoom & Pan
// ============================================================================
test("Expanded Album Art lightbox supports pinch-to-zoom scaling (1x-4x) and displays pinch hint", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    const id = "pinch-test-1";
    ALBUMS[id] = {
      id,
      title: "Aja",
      artist: "Steely Dan",
      cover: "https://img.discogs.com/aja-f.jpg",
      backCover: "https://img.discogs.com/aja-b.jpg"
    };
    openRecordArtLightbox(id);
    const html = document.getElementById("app-viewport").innerHTML;
    return {
      zoomIn: computeLightboxPinchScale(1, 100, 220),
      clampedMax: computeLightboxPinchScale(2, 100, 350),
      clampedMin: computeLightboxPinchScale(1.5, 200, 50),
      hasHint: html.includes("Pinch to zoom")
    };
  })()`);
  assert.equal(res.zoomIn, 2.2);
  assert.equal(res.clampedMax, 4);
  assert.equal(res.clampedMin, 1);
  assert.equal(res.hasHint, true);
});

// ============================================================================
// 113. Single-Tap Lightbox, Flip Transition & Thumbnail Front/Back State Reuse
// ============================================================================
test("113. Single-tap opens lightbox, flip transitions animate between front/back, and closing lightbox reuses last side in Record thumbnail", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    const id = "thumb-sync-1";
    ALBUMS[id] = {
      id,
      title: "A Love Supreme",
      artist: "John Coltrane",
      year: "1965",
      label: "Impulse!",
      genre: "Jazz",
      cover: "https://img.discogs.com/als-front.jpg",
      backCover: "https://img.discogs.com/als-back.jpg",
      tagline: "Spiritual jazz milestone.",
      story: ["Recorded Dec 1964."],
      tracks: [],
      personnel: [],
      pressing: {}
    };
    state.activeTab = "story";
    state.selectedAlbumId = id;
    render();
    const initialHtml = document.getElementById("app-viewport").innerHTML;

    // Open lightbox and flip to Back cover
    openRecordArtLightbox(id);
    setRecordArtLightboxSide(1);
    const flippedBackHtml = document.getElementById("app-viewport").innerHTML;

    // Close lightbox -> Record thumbnail must now show back cover
    closeRecordArtLightbox();
    const afterBackCloseHtml = document.getElementById("app-viewport").innerHTML;

    // Reopen lightbox -> starts on Back cover, flip to Front, close -> Record thumbnail returns to Front
    openRecordArtLightbox(id);
    const reopenedSide = state.artLightbox.side;
    setRecordArtLightboxSide(0);
    const flippedFrontHtml = document.getElementById("app-viewport").innerHTML;
    closeRecordArtLightbox();
    const afterFrontCloseHtml = document.getElementById("app-viewport").innerHTML;

    return {
      singleTapTitle: initialHtml.includes('title="Tap to expand album art"'),
      hasFlipBackClass: flippedBackHtml.includes("is-flipping-back"),
      thumbShowsBack: afterBackCloseHtml.includes('data-cover-side="back"') && afterBackCloseHtml.includes("https://img.discogs.com/als-back.jpg"),
      reopenedOnBack: reopenedSide === 1,
      hasFlipFrontClass: flippedFrontHtml.includes("is-flipping-front"),
      thumbBackToFront: afterFrontCloseHtml.includes('data-cover-side="front"') && afterFrontCloseHtml.includes("https://img.discogs.com/als-front.jpg")
    };
  })()`);
  assert.equal(res.singleTapTitle, true, "Record cover should indicate single-tap to expand");
  assert.equal(res.hasFlipBackClass, true, "Flipping to back cover should apply flip transition class");
  assert.equal(res.thumbShowsBack, true, "Closing lightbox from Back should reuse Back cover in Record thumbnail");
  assert.equal(res.reopenedOnBack, true, "Reopening lightbox should resume on the last viewed side");
  assert.equal(res.hasFlipFrontClass, true, "Flipping to front cover should apply flip transition class");
  assert.equal(res.thumbBackToFront, true, "Closing lightbox from Front should restore Front cover in Record thumbnail");
});

// ============================================================================
// 114. Gemini Story Mode Disables Thinking Overhead to Prevent Timeouts
// ============================================================================
test("114. Gemini story generation disables thinkingBudget and caps maxOutputTokens to prevent timeouts", async () => {
  const { default: handleIdentify } = await import("../netlify/functions/identify.mjs");
  const origKey = process.env.GEMINI_API_KEY;
  const origFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = "mock-gemini-story-key";
  let capturedGenConfig = null;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("generativelanguage.googleapis.com")) {
      const body = JSON.parse(init.body);
      capturedGenConfig = body.generationConfig;
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                artist: "Miles Davis",
                title: "Kind of Blue",
                year: "1959",
                label: "Columbia",
                story: ["Paragraph 1.", "Paragraph 2."]
              })
            }]
          }
        }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const res = await handleIdentify(new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "story",
        artist: "Miles Davis",
        title: "Kind of Blue",
        year: "1959",
        label: "Columbia"
      })
    }));
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(capturedGenConfig, "Must send generationConfig to Gemini");
    assert.deepEqual(capturedGenConfig.thinkingConfig, { thinkingBudget: 0 }, "Story mode must disable thinking overhead to prevent timeouts");
    assert.equal(capturedGenConfig.maxOutputTokens, 1800, "Story mode must cap maxOutputTokens");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  }
});

// ============================================================================
// 115. Landscape 3D View Minimal Mode (Drag Down / Drag Up)
// ============================================================================
test("115. Landscape 3D view supports toggling full-screen minimal mode to hide/restore per-album info", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    ALBUMS["ls1"] = { id: "ls1", title: "Bitches Brew", artist: "Miles Davis", year: 1970, label: "Columbia", cover: "" };
    state.crateIds = ["ls1"];
    state.activeTab = "crate";
    state.crateViewMode = "crate";
    setCrateLandscapeMinimal(true);
    render();
    const minimalHtml = document.getElementById("app-viewport").innerHTML;
    setCrateLandscapeMinimal(false);
    render();
    const restoredHtml = document.getElementById("app-viewport").innerHTML;
    return {
      hasMinimalClass: minimalHtml.includes('id="shelf-crate-flow" class="space-y-3 crate-landscape-minimal"'),
      restoredNoMinimal: !restoredHtml.includes("crate-landscape-minimal")
    };
  })()`);
  assert.equal(res.hasMinimalClass, true, "Dragging down should apply crate-landscape-minimal class");
  assert.equal(res.restoredNoMinimal, true, "Dragging up should remove crate-landscape-minimal class and restore album info");
});

// ============================================================================
// 116. Record View Rating Row Prevents Label/Circle Overlap on Narrow Screens
// ============================================================================
test("116. Record view rating bar wraps cleanly and keeps Rating label non-shrinking next to vinyl circles", () => {
  const { evalInApp } = createClientHarness();
  const html = evalInApp(`(() => {
    ALBUMS["rt1"] = { id: "rt1", title: "Blue Train", artist: "John Coltrane", year: "1957", label: "Blue Note", genre: "Jazz", cover: "", tagline: "", story: [], tracks: [], personnel: [], pressing: {} };
    state.activeTab = "story";
    state.selectedAlbumId = "rt1";
    render();
    return document.getElementById("app-viewport").innerHTML;
  })()`);
  assert.ok(html.includes('id="story-action-pills" class="mt-3.5 flex flex-wrap items-center'), "Story action pills must wrap cleanly");
  assert.ok(!html.includes('id="story-copy-link-btn"'), "Redundant Link button must be removed from Record view");
  assert.ok(html.includes('id="story-share-social-btn"'), "Share button must remain in Record view");
  const shareHtml = evalInApp(`state.shareModal = { albumId: "rt1", url: "https://example.com/share", note: "" }; renderShareAlbumModalHtml();`);
  assert.ok(shareHtml.includes('id="share-modal-rating"'), "Interactive rating bar must live inside Share modal");
  assert.ok(shareHtml.includes('shrink-0 whitespace-nowrap'), "Rating label group in Share modal must not shrink or overlap rating circles");
});

// ============================================================================
// 117. Real Price History (Discogs & eBay Past Sales), eBay Active+Sold, Bandcamp & Rough Trade
// ============================================================================
test("117. prices.mjs parses Discogs Sales History, eBay active & sold listings, clean Bandcamp URLs, and Rough Trade Next.js prices", async () => {
  const {
    handlePricesRequest,
    parseDiscogsSalesHistoryHtml,
    parseEbayListingsFromHtml,
    parseEbayListingsFromRss
  } = await import("../netlify/functions/prices.mjs");

  const sh = parseDiscogsSalesHistoryHtml(`
    <div>Last Sold: Nov 18, 2026</div>
    <div>Lowest $24.50</div><div>Median $34.00</div><div>Highest $58.00</div>
    <table>
      <tr><td>2026-10-05</td><td>VG+</td><td>$31.00</td></tr>
      <tr><td>2026-11-18</td><td>NM</td><td>$37.00</td></tr>
    </table>
  `);
  assert.equal(sh.lowest, 24.5);
  assert.equal(sh.median, 34);
  assert.equal(sh.highest, 58);
  assert.equal(sh.sales.length, 2);

  const ebaySold = parseEbayListingsFromHtml(`
    <ul>
      <li class="s-card"><div class="s-card__title">Shop on eBay</div><span class="s-card__price">$20.00</span></li>
      <li class="s-card"><div class="s-card__title">From Japan With Love LP</div><a href="https://www.ebay.com/itm/111222">link</a><span class="s-card__price">$38.50</span><span>Sold Dec 10, 2026</span></li>
      <li class="s-card"><div class="s-card__title">From Japan With Love Vinyl</div><a href="https://www.ebay.com/itm/333444">link</a><span class="s-card__price">$42.50</span><span>Sold Dec 15, 2026</span></li>
    </ul>
  `, { isSold: true });
  assert.equal(ebaySold.length, 2, "Must skip Shop on eBay placeholder and parse s-card sold items");
  assert.equal(ebaySold[0].date, "2026-12-10");

  const rssItems = parseEbayListingsFromRss(`<rss><channel><item><title>From Japan With Love LP</title><link>https://www.ebay.com/itm/999</link><pubDate>Mon, 14 Dec 2026 12:00:00 GMT</pubDate><description>Price $35.00</description></item></channel></rss>`, { isSold: true });
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].price, 35);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("api.discogs.com/marketplace/stats/")) {
      return new Response(JSON.stringify({ lowest_price: { value: 33, currency: "USD" }, num_for_sale: 4 }), { status: 200 });
    }
    if (u.includes("discogs.com/sell/history/")) {
      return new Response(`<div>Last Sold: Nov 18, 2026</div><div>Lowest $24.50</div><div>Median $34.00</div><div>Highest $58.00</div><table><tr><td>2026-10-05</td><td>VG+</td><td>$31.00</td></tr><tr><td>2026-11-18</td><td>NM</td><td>$37.00</td></tr></table>`, { status: 200 });
    }
    if (u.includes("ebay.com") && u.includes("LH_Sold=1") && u.includes("_rss=1")) {
      return new Response(`<rss><channel><item><title>From Japan With Love LP</title><link>https://www.ebay.com/itm/555</link><pubDate>Thu, 10 Dec 2026 10:00:00 GMT</pubDate><description>Sold $40.00</description></item></channel></rss>`, { status: 200 });
    }
    if (u.includes("ebay.com") && u.includes("_rss=1")) {
      return new Response(`<rss><channel><item><title>From Japan With Love LP</title><link>https://www.ebay.com/itm/777</link><pubDate>Sun, 20 Dec 2026 10:00:00 GMT</pubDate><description>Active $36.00</description></item></channel></rss>`, { status: 200 });
    }
    if (u.includes("roughtrade.com/en-us/search")) {
      assert.ok(!u.includes("Various"), "Rough Trade query must strip generic Various Artists prefix");
      return new Response(`<a href="/en-us/product/from-japan-with-love">From Japan With Love</a><script>self.__next_f.push([1,"{\"formattedPrice\":\"$34.99\"}"])</script>`, { status: 200 });
    }
    if (u.includes("bandcamp.com/search")) {
      assert.ok(!u.includes("item_type=a"), "Bandcamp search URL should use clean bandcamp.com/search?q=...");
      return new Response(`<a href="https://unrelated.bandcamp.com/album/other-record">Other</a>`, { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const res = await handlePricesRequest(new Request("https://endgroove.netlify.app/.netlify/functions/prices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist: "Various Artists", title: "From Japan With Love", releaseId: "123456" })
    }));
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.discogs.salesHistory.median, 34);
    assert.equal(data.ebay.lowestPrice, "$36.00");
    assert.equal(data.ebay.soldMedian, "$40.00");
    assert.ok(data.priceHistory.length >= 3, "priceHistory must include actual dated historical sales");
    assert.ok(data.recentSales.length >= 2, "recentSales must include completed Discogs & eBay sales");
    const rt = data.retailers.find(r => r.id === "roughtrade");
    assert.equal(rt.price, "$34.99", "Rough Trade must extract Next.js/RSC price");
    assert.equal(rt.url, "https://www.roughtrade.com/en-us/product/from-japan-with-love");
    const bc = data.retailers.find(r => r.id === "bandcamp");
    assert.ok(bc.url.startsWith("https://bandcamp.com/search?q="), "Unrelated Bandcamp link must not replace clean search URL");
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// 118. Pressing Plant Link in Record / Pressing View
// ============================================================================
test("118. Pressing Plant in Record/Pressing view links to the plant website or Discogs plant profile", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    const rtiUrl = getPressingPlantUrl("Record Technology Incorporated (RTI)");
    const qrpUrl = getPressingPlantUrl("Quality Record Pressings");
    const fallbackUrl = getPressingPlantUrl("Columbia Records Pressing Plant, Pitman");
    const emptyUrl = getPressingPlantUrl("Unknown");

    ALBUMS["pp1"] = {
      id: "pp1",
      title: "Kind of Blue",
      artist: "Miles Davis",
      year: "1959",
      label: "Columbia",
      genre: "Jazz",
      cover: "",
      tagline: "",
      story: [],
      tracks: [],
      personnel: [],
      pressing: { editionName: "UHQR", plants: "Quality Record Pressings (QRP)", country: "US", runoutSample: "QRP-1" }
    };
    state.activeTab = "story";
    state.storySection = "pressing";
    state.selectedAlbumId = "pp1";
    render();
    const html = document.getElementById("app-viewport").innerHTML;
    return {
      rtiUrl,
      qrpUrl,
      fallbackUrl,
      emptyUrl,
      renderedPlantLink: html.includes('href="https://www.qualityrecordpressings.com/"') && html.includes('data-pressing-plant-link="true"')
    };
  })()`);
  assert.equal(res.rtiUrl, "https://www.recordtech.com/");
  assert.equal(res.qrpUrl, "https://www.qualityrecordpressings.com/");
  assert.ok(res.fallbackUrl.startsWith("https://www.discogs.com/search/?q="));
  assert.equal(res.emptyUrl, "");
  assert.equal(res.renderedPlantLink, true, "Pressing Plant must render as a clickable link in Record/Pressing view");
});

// ============================================================================
// 119. Automatic Fallback Enrichment When Discogs Is Missing Back Cover or Info
// ============================================================================
test("119. discogs.mjs falls back to Discogs Master, MusicBrainz + Cover Art Archive, and iTunes when Discogs release lacks back photo or metadata", async () => {
  const { default: handleDiscogsRequest } = await import("../netlify/functions/discogs.mjs");
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("api.discogs.com/releases/888999")) {
      return new Response(JSON.stringify({
        title: "From Japan With Love",
        artists: [{ name: "Various" }],
        images: [{ type: "primary", uri: "https://img.discogs.com/fjwl-front.jpg" }],
        tracklist: []
      }), { status: 200 });
    }
    if (u.includes("musicbrainz.org/ws/2/release/")) {
      return new Response(JSON.stringify({
        releases: [{
          id: "mbid-fjwl-1",
          date: "2024-05-10",
          country: "JP",
          "label-info": [{ "catalog-number": "FJWL-001", label: { name: "Tokyo Wax" } }]
        }]
      }), { status: 200 });
    }
    if (u.includes("coverartarchive.org/release/mbid-fjwl-1")) {
      return new Response(JSON.stringify({
        images: [
          { front: true, types: ["Front"], image: "https://caa.org/front.jpg" },
          { back: true, types: ["Back"], image: "https://caa.org/back.jpg", thumbnails: { "1200": "https://caa.org/back-1200.jpg" } }
        ]
      }), { status: 200 });
    }
    if (u.includes("itunes.apple.com/search")) {
      return new Response(JSON.stringify({
        results: [{ collectionId: 4242, primaryGenreName: "Jazz", releaseDate: "2024-05-10T00:00:00Z" }]
      }), { status: 200 });
    }
    if (u.includes("itunes.apple.com/lookup")) {
      return new Response(JSON.stringify({
        results: [
          { wrapperType: "collection" },
          { wrapperType: "track", trackNumber: 1, trackName: "Midnight Shinjuku", trackTimeMillis: 245000 }
        ]
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const res = await handleDiscogsRequest(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release", releaseId: "888999", artist: "Various", title: "From Japan With Love" })
    }));
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.release.backCover, "https://caa.org/back-1200.jpg", "Must find back cover from Cover Art Archive when Discogs has none");
    assert.equal(data.release.year, "2024");
    assert.equal(data.release.label, "Tokyo Wax");
    assert.equal(data.release.catalogNo, "FJWL-001");
    assert.equal(data.release.country, "JP");
    assert.equal(data.release.genre, "Jazz");
    assert.equal(data.release.tracks.length, 1);
    assert.equal(data.release.tracks[0].title, "Midnight Shinjuku");
  } finally {
    globalThis.fetch = origFetch;
  }
});

// 120. Tighter Shopify/Turntable Lab matching & Rough Trade Algolia API / direct slug fallback
test("120. prices.mjs rejects unrelated Turntable Lab matches and supports Rough Trade Algolia API & direct slug fallback", async () => {
  const { handlePricesRequest, matchesRetailerProduct } = await import("../netlify/functions/prices.mjs");

  // Strict matching must reject unrelated Japan import LP for "From Japan With Love"
  assert.equal(
    matchesRetailerProduct("Casiopea: Mint Jams (Japan Import, Colored Vinyl) Vinyl LP", { artist: "Various", title: "From Japan With Love" }),
    false,
    "Must reject unrelated LP that only shares the word Japan"
  );
  assert.equal(
    matchesRetailerProduct("Various Artists: From Japan With Love (2LP Vinyl)", { artist: "Various", title: "From Japan With Love" }),
    true,
    "Must accept matching compilation title"
  );
  assert.equal(
    matchesRetailerProduct("Kind of Blue Vinyl", { artist: "Miles Davis", title: "Kind of Blue" }),
    true,
    "Must accept exact title match"
  );

  const origFetch = globalThis.fetch;
  const origAlgId = process.env.ROUGHTRADE_ALGOLIA_APP_ID;
  const origAlgKey = process.env.ROUGHTRADE_ALGOLIA_API_KEY;
  process.env.ROUGHTRADE_ALGOLIA_APP_ID = "RTAPP";
  process.env.ROUGHTRADE_ALGOLIA_API_KEY = "RTKEY";

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("turntablelab.com/search/suggest.json")) {
      return new Response(JSON.stringify({
        resources: {
          results: {
            products: [
              { title: "Casiopea: Mint Jams (Japan Import, Colored Vinyl) Vinyl LP", price: "39.95", available: true, url: "/products/casiopea-mint-jams" }
            ]
          }
        }
      }), { status: 200 });
    }
    if (u.includes("RTAPP-dsn.algolia.net/1/indexes/products_us/query")) {
      return new Response(JSON.stringify({
        hits: [
          { artist: "Various Artists", title: "From Japan With Love", price_usd: 36.99, in_stock: true, slug: "various/from-japan-with-love" }
        ]
      }), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/prices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist: "Various", title: "From Japan With Love" })
    });
    const res = await handlePricesRequest(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    const byId = Object.fromEntries((data.retailers || []).map(r => [r.id, r]));
    assert.equal(byId.turntablelab.live, false, "Turntable Lab must not show price for unrelated LP");
    assert.equal(byId.turntablelab.price, "", "Turntable Lab price must be empty on mismatch");
    assert.equal(byId.roughtrade.live, true, "Rough Trade must resolve via Algolia API when configured");
    assert.equal(byId.roughtrade.price, "$36.99", "Rough Trade must return Algolia USD price");
    assert.equal(byId.roughtrade.url, "https://www.roughtrade.com/en-us/product/various/from-japan-with-love");
  } finally {
    globalThis.fetch = origFetch;
    if (origAlgId === undefined) delete process.env.ROUGHTRADE_ALGOLIA_APP_ID;
    else process.env.ROUGHTRADE_ALGOLIA_APP_ID = origAlgId;
    if (origAlgKey === undefined) delete process.env.ROUGHTRADE_ALGOLIA_API_KEY;
    else process.env.ROUGHTRADE_ALGOLIA_API_KEY = origAlgKey;
  }
});

// 121. Branch name in displayed version string (stamp-build-sha.mjs & Settings)
test("121. version string includes branch name via BUILD_BRANCH and stamp-build-sha.mjs", async () => {
  const { stampBuildSha } = await import("../scripts/stamp-build-sha.mjs");
  const tmpHtml = path.join(os.tmpdir(), "endgroove-branch-test-" + Date.now() + ".html");
  fs.writeFileSync(tmpHtml, 'const APP_VERSION = "1.2.3";\nconst BUILD_COMMIT_SHA = "";\nconst BUILD_COMMIT_SOURCE = "";\nconst BUILD_COMMIT_URL = "";\nconst BUILD_BRANCH = "";\n', "utf8");
  const origBranch = process.env.BRANCH;
  try {
    process.env.BRANCH = "dev";
    const res = stampBuildSha(tmpHtml);
    assert.equal(res.branch, "dev");
    const stamped = fs.readFileSync(tmpHtml, "utf8");
    assert.ok(stamped.includes('const BUILD_BRANCH = "dev";'), "Must stamp BUILD_BRANCH from env");
  } finally {
    if (origBranch === undefined) delete process.env.BRANCH;
    else process.env.BRANCH = origBranch;
    if (fs.existsSync(tmpHtml)) fs.unlinkSync(tmpHtml);
  }
  const { evalInApp } = createClientHarness();
  assert.equal(evalInApp("formatVersionDisplay()"), "v0.2.8", "Unstamped git source stays clean without hardcoded branch");
  assert.equal(evalInApp('(() => { return APP_VERSION ? `v${APP_VERSION}-osich` : ""; })()'), "v0.2.8-osich");
});

// 122. Native iOS app wrapper & CI workflow scaffold
test("122. iOS app scaffold exists with valid plist, asset manifests, and CI workflow", () => {
  const required = [
    "ios/project.yml",
    "ios/build-ios.sh",
    "ios/README.md",
    "ios/Endgroove/EndgrooveApp.swift",
    "ios/Endgroove/ContentView.swift",
    "ios/Endgroove/EndgrooveWebView.swift",
    "ios/Endgroove/Info.plist",
    "ios/Endgroove/Endgroove.entitlements",
    "ios/Endgroove/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png",
    "ios/Endgroove/Assets.xcassets/AppIcon.appiconset/Contents.json",
    "ios/Endgroove/Assets.xcassets/LaunchBackground.colorset/Contents.json",
    "ios/Endgroove/Assets.xcassets/AccentColor.colorset/Contents.json",
    "ios/Endgroove/offline/index.html",
    ".github/workflows/ios-ipa.yml",
  ];
  for (const rel of required) {
    assert.ok(fs.existsSync(rel), `Missing required iOS file: ${rel}`);
  }
  const projectYml = fs.readFileSync("ios/project.yml", "utf8");
  assert.ok(projectYml.includes("PRODUCT_BUNDLE_IDENTIFIER: app.endgroove.ios"));
  assert.ok(projectYml.includes("PRODUCT_BUNDLE_IDENTIFIER: app.endgroove.ios.dev"));
  assert.ok(projectYml.includes('MARKETING_VERSION: "0.2.8"'));
  const plist = fs.readFileSync("ios/Endgroove/Info.plist", "utf8");
  assert.ok(plist.includes("NSCameraUsageDescription"));
  assert.ok(plist.includes("NSMicrophoneUsageDescription"));
  assert.ok(plist.includes("<string>endgroove</string>"));
  const iconManifest = JSON.parse(fs.readFileSync("ios/Endgroove/Assets.xcassets/AppIcon.appiconset/Contents.json", "utf8"));
  assert.equal(iconManifest.images[0].size, "1024x1024");
  const webViewSwift = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(webViewSwift.includes("WKWebView"));
  assert.ok(webViewSwift.includes("SFSafariViewController"));
  assert.ok(webViewSwift.includes("EndgrooveiOS"));
});

// 123. App Store readiness: in-app Delete Account, Report/Block moderation, policy & opt-in Demo Lookup
test("123. auth/social support deleteAccount, reportContent, block/unblock, moderation policy, and Settings UI", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");

  const memAuth = new Map();
  const mockAuthStore = {
    async get(k) { return memAuth.has(k) ? structuredClone(memAuth.get(k)) : null; },
    async setJSON(k, v) { memAuth.set(k, structuredClone(v)); },
    async delete(k) { memAuth.delete(k); }
  };

  // Sign up a user, then delete account
  const signupReq = new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "apple-review@endgroove.test", password: "Password123!", nickname: "Reviewer" })
  });
  const signupRes = await handleAuthRequest(signupReq, { store: mockAuthStore });
  const signupData = await signupRes.json();
  assert.equal(signupRes.status, 201);
  assert.ok(signupData.token);

  const delReq = new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${signupData.token}` },
    body: JSON.stringify({ action: "deleteAccount" })
  });
  const delRes = await handleAuthRequest(delReq, { store: mockAuthStore });
  const delData = await delRes.json();
  assert.equal(delRes.status, 200);
  assert.equal(delData.deleted, true);

  // Social report & block/unblock
  const memSocial = new Map();
  const mockSocialStore = {
    async get(k) { return memSocial.has(k) ? structuredClone(memSocial.get(k)) : null; },
    async setJSON(k, v) { memSocial.set(k, structuredClone(v)); },
    async delete(k) { memSocial.delete(k); }
  };
  const repRes = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "reportContent", reporter: "alice", targetUsername: "spammer", postId: "p1", reason: "spam" })
  }), { feedStore: mockSocialStore, shelfStore: mockSocialStore });
  const repData = await repRes.json();
  assert.equal(repData.ok, true);
  assert.ok(repData.reportId);

  const blkRes = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "blockUser", username: "alice", targetUsername: "spammer" })
  }), { feedStore: mockSocialStore, shelfStore: mockSocialStore });
  const blkData = await blkRes.json();
  assert.deepEqual(blkData.blockedUsers, ["spammer"]);

  const unblkRes = await handleSocialRequest(new Request("https://endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "unblockUser", username: "alice", targetUsername: "spammer" })
  }), { feedStore: mockSocialStore, shelfStore: mockSocialStore });
  const unblkData = await unblkRes.json();
  assert.deepEqual(unblkData.blockedUsers, []);

  // Policy & UI presence
  const privacy = fs.readFileSync("privacy.html", "utf8");
  assert.ok(privacy.includes('id="moderation"'));
  assert.ok(privacy.includes("Delete Account"));
  assert.ok(INDEX_HTML.includes('id="settings-moderation-card"'));
  assert.ok(INDEX_HTML.includes('id="settings-demo-lookup-btn"'));
  assert.ok(INDEX_HTML.includes('id="settings-delete-account-btn"'));
});

// 124. Native iOS haptics & WidgetKit Home Screen widget extension
test("124. iOS app includes WidgetKit extension, App Group shared store, haptics bridge, and JS helpers", () => {
  const widgetFiles = [
    "ios/EndgrooveWidget/EndgrooveWidget.swift",
    "ios/EndgrooveWidget/SharedCrateStore.swift",
    "ios/EndgrooveWidget/Info.plist",
    "ios/EndgrooveWidget/EndgrooveWidget.entitlements",
  ];
  for (const rel of widgetFiles) {
    assert.ok(fs.existsSync(rel), `Missing iOS widget file: ${rel}`);
  }
  const projectYml = fs.readFileSync("ios/project.yml", "utf8");
  assert.ok(projectYml.includes("EndgrooveWidget:"));
  assert.ok(projectYml.includes("app.endgroove.ios.widget"));
  const wv = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(wv.includes("UIImpactFeedbackGenerator"));
  assert.ok(wv.includes("WidgetCenter.shared.reloadAllTimelines()"));
  assert.ok(wv.includes('case "haptic":'));
  assert.ok(wv.includes('case "updateWidget":'));
  assert.ok(INDEX_HTML.includes("function triggerNativeHaptic("));
  assert.ok(INDEX_HTML.includes("function syncIosWidget("));
});

// 125. Landscape mode & iPad tablet support
test("125. App supports landscape mode, iPad multitasking, and tablet left navigation rail", () => {
  const plist = fs.readFileSync("ios/Endgroove/Info.plist", "utf8");
  assert.ok(plist.includes("<key>UIRequiresFullScreen</key>\n\t<false/>"));
  assert.ok(plist.includes("<key>UISupportedInterfaceOrientations~ipad</key>"));
  assert.ok(plist.includes("UIInterfaceOrientationLandscapeLeft"));
  assert.ok(plist.includes("UIInterfaceOrientationLandscapeRight"));
  const projectYml = fs.readFileSync("ios/project.yml", "utf8");
  assert.ok(projectYml.includes('TARGETED_DEVICE_FAMILY: "1,2"'));
  assert.ok(projectYml.includes('MARKETING_VERSION: "0.2.8"'));
  assert.ok(projectYml.includes('CURRENT_PROJECT_VERSION: "8"'));
  const wv = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(wv.includes("userInterfaceIdiom == .pad"));
  assert.ok(INDEX_HTML.includes("body.is-ipad"));
  assert.ok(INDEX_HTML.includes("function detectTabletShell("));
  assert.ok(INDEX_HTML.includes("flex-direction: row-reverse !important;"));
});

// 126. Localized story language accuracy (Russian / non-English)
test("126. Story generation uses explicit language name, preserves actual Wikipedia lang, and refreshes on Settings language change", () => {
  const idSrc = fs.readFileSync("netlify/functions/identify.mjs", "utf8");
  assert.ok(idSrc.includes("function describeLanguage("));
  assert.ok(idSrc.includes('describeLanguage(language)'));
  assert.ok(idSrc.includes('storyLang: (wiki && wiki.lang) ? wiki.lang : "en"'));

  assert.ok(INDEX_HTML.includes("updated.storyLang = gen.storyLang || lang;"));
  assert.ok(INDEX_HTML.includes('updated.storyLang = (wiki && wiki.lang) ? wiki.lang : "en";'));
  assert.ok(INDEX_HTML.includes("if (curAlb && (curAlb.isDiscogsImport || (curAlb.storyLang && curAlb.storyLang !== nextLang)))"));
});

// 127. Auth-gated cloud persistence for Discogs credentials & localStorage quota fix
test("127. auth.mjs persists Discogs credentials behind Bearer auth and index.html syncs/restores them safely", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const mockStoreData = new Map();
  const mockStore = {
    async get(k) { return mockStoreData.has(k) ? structuredClone(mockStoreData.get(k)) : null; },
    async setJSON(k, v) { mockStoreData.set(k, structuredClone(v)); },
    async delete(k) { mockStoreData.delete(k); }
  };

  // Unauthenticated request rejected with 401
  const unauthRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "getdiscogscreds" })
  }), { store: mockStore });
  assert.equal(unauthRes.status, 401);

  // Sign up user
  const suRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "discogs-sync@example.com", password: "Password123!", name: "CrateDigger" })
  }), { store: mockStore });
  const suData = await suRes.json();
  assert.equal(suRes.status, 201);
  assert.ok(suData.token);

  // Save Discogs credentials
  const saveRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${suData.token}` },
    body: JSON.stringify({
      action: "savediscogscreds",
      discogsUsername: "vinylfan",
      discogsToken: "pat_secret_123"
    })
  }), { store: mockStore });
  assert.equal(saveRes.status, 200);

  // Retrieve Discogs credentials
  const getRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${suData.token}` },
    body: JSON.stringify({ action: "getdiscogscreds" })
  }), { store: mockStore });
  const getData = await getRes.json();
  assert.equal(getRes.status, 200);
  assert.equal(getData.credentials.username, "vinylfan");
  assert.equal(getData.credentials.token, "pat_secret_123");

  // Delete account also removes saved Discogs credentials
  const delRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${suData.token}` },
    body: JSON.stringify({ action: "deleteaccount" })
  }), { store: mockStore });
  assert.equal(delRes.status, 200);
  assert.equal(mockStoreData.has(`discogs:${suData.user.id}`), false);

  // Client cleanup ordering & helpers
  const saveIdx = INDEX_HTML.indexOf("function saveDiscogsAuthLocal()");
  const rmIdx = INDEX_HTML.indexOf('localStorage.removeItem("endgroove_imported_albums_v1");', saveIdx);
  const setIdx = INDEX_HTML.indexOf('localStorage.setItem("endgroove_discogs_token_v1"', saveIdx);
  assert.ok(rmIdx > saveIdx && rmIdx < setIdx, "Legacy duplicate key must be cleared before writing Discogs credentials");
  assert.ok(INDEX_HTML.includes("async function syncDiscogsCredsToCloud()"));
  assert.ok(INDEX_HTML.includes("async function restoreDiscogsCredsFromCloud()"));
  assert.ok(INDEX_HTML.includes("async function clearDiscogsCredsFromCloud()"));
});

// 128. Discogs OAuth boot order & send-to-Discogs cloud recovery
test("128. Discogs OAuth hash parses once after auth session load and send actions try cloud restore before prompting", () => {
  const loadShelfFn = INDEX_HTML.slice(
    INDEX_HTML.indexOf("function loadLocalShelfFor("),
    INDEX_HTML.indexOf("function loadLocalShelfFor(") + 450
  );
  assert.ok(!loadShelfFn.includes("handleDiscogsOAuthHash()"), "loadLocalShelfFor must not consume #discogs_oauth before auth loads");
  assert.ok(INDEX_HTML.includes("if (!state.authUser) loadAuthSessionLocal();\n      const discogsOAuthHandledOnBoot = handleDiscogsOAuthHash();"));
  assert.ok(INDEX_HTML.includes("${state.showDiscogsConnect && !isDiscogsConnected() ? `"));
  assert.ok(INDEX_HTML.includes('showToast("Connect Discogs to add directly to your collection")'));
});

// 129. Transfer Discogs remove/add passes state.discogsUsername & shelf search sits above 3D crate flow
test("129. reconcileTransferDiscogs passes state.discogsUsername and My Shelf search sits above 3D crate flow", () => {
  const recFn = INDEX_HTML.slice(
    INDEX_HTML.indexOf("async function reconcileTransferDiscogs("),
    INDEX_HTML.indexOf("function renderTransferModalHtml()")
  );
  assert.ok(!recFn.includes("!authPayload.username"), "reconcileTransferDiscogs must not check missing authPayload.username");
  assert.ok(recFn.includes('const discogsUsername = String(state.discogsUsername || "").trim();'));
  assert.ok(recFn.includes("username: discogsUsername,"));
  const searchPos = INDEX_HTML.indexOf('id="crate-search-input"');
  const flowPos = INDEX_HTML.indexOf("renderCrateFlowHtml(orderedForFlow)");
  assert.ok(searchPos > 0 && flowPos > 0 && searchPos < flowPos, "My Shelf search input must appear above 3D Crate carousel");
});

// 130. In-Discogs status consistency & removing transferred record from shelf after Discogs removal
test("130. Story/CSV use isAlbumInDiscogs and reconcileTransferDiscogs syncs instanceId and removes transferred record from shelf", () => {
  assert.ok(INDEX_HTML.includes("const albumInDiscogs = isAlbumInDiscogs(album.id);"), "Story Discogs tab must use isAlbumInDiscogs()");
  assert.ok(INDEX_HTML.includes('const onDiscogs = isAlbumInDiscogs(a.id) ? "Yes" : "No";'), "CSV export must use isAlbumInDiscogs()");
  const recFn = INDEX_HTML.slice(
    INDEX_HTML.indexOf("async function reconcileTransferDiscogs("),
    INDEX_HTML.indexOf("function renderTransferModalHtml()")
  );
  assert.ok(recFn.includes("state.discogsInstanceMap[tr.albumId] = String(dData.instanceId);"), "reconcileTransferDiscogs add must save instanceId");
  assert.ok(recFn.includes("state.crateIds = state.crateIds.filter(id => id !== tr.albumId);"), "reconcileTransferDiscogs remove must remove record from shelf");
  assert.ok(recFn.includes("delete state.discogsInstanceMap[tr.albumId];"), "reconcileTransferDiscogs remove must clear instance map entry");
});

// 131. User AI key forwarding for record lookup & story generation
test("131. User AI key forwards to identify.mjs for story, audio, and photo lookup with OpenAI/Anthropic/Gemini support", async () => {
  assert.ok(INDEX_HTML.includes("function getUserAiPayload()"));
  assert.ok(INDEX_HTML.includes('id="settings-chat-lookup-toggle"'));
  const spreads = INDEX_HTML.split("...getUserAiPayload()").length - 1;
  assert.ok(spreads >= 3, `Expected >= 3 ...getUserAiPayload() spreads in index.html, got ${spreads}`);

  const { default: identifyHandler } = await import("../netlify/functions/identify.mjs");
  const origFetch = globalThis.fetch;
  const origGem = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes("api.openai.com/v1/chat/completions")) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ artist: "Miles Davis", title: "Kind of Blue", year: "1959", story: ["Recorded in New York."] }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const req = new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "story",
        artist: "Miles Davis",
        title: "Kind of Blue",
        aiProvider: "openai",
        aiApiKey: "sk-test-user-key"
      })
    });
    const res = await identifyHandler(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(calls.some(c => c.url.includes("api.openai.com") && c.opts?.headers?.Authorization === "Bearer sk-test-user-key"));
  } finally {
    globalThis.fetch = origFetch;
    if (origGem !== undefined) process.env.GEMINI_API_KEY = origGem;
  }

  // Native Keychain / Keystore bridge checks
  const swiftSrc = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveWebView.swift"), "utf8");
  const javaSrc = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/app/endgroove/MainActivity.java"), "utf8");
  assert.ok(swiftSrc.includes('case "setSecret":') && swiftSrc.includes('case "getSecret":') && swiftSrc.includes('case "deleteSecret":'));
  assert.ok(javaSrc.includes("public void setSecret(") && javaSrc.includes("public String getSecret(") && javaSrc.includes("public void deleteSecret("));
  assert.ok(INDEX_HTML.includes("function saveSecretToNative(") && INDEX_HTML.includes("function loadSecretFromNative("));
});

// 132. APP_CHANGELOG top entry stays in sync with APP_VERSION
test("132. Settings -> About APP_CHANGELOG includes the current APP_VERSION at the top", () => {
  const verMatch = INDEX_HTML.match(/const APP_VERSION = "([^"]+)";/);
  assert.ok(verMatch, "APP_VERSION constant must exist");
  const clIdx = INDEX_HTML.indexOf("const APP_CHANGELOG = [");
  assert.ok(clIdx > 0, "APP_CHANGELOG must exist");
  const firstEntry = INDEX_HTML.slice(clIdx, clIdx + 240);
  assert.ok(
    firstEntry.includes(`version: "${verMatch[1]}"`),
    `Top APP_CHANGELOG entry must match APP_VERSION (${verMatch[1]})`
  );
});

// 133. Try Demo Lookup uses real Search state and searchCatalogManual()
test("133. startDemoLookup switches scanMode to search, sets manualLookupQuery, and calls searchCatalogManual", () => {
  const fn = INDEX_HTML.slice(
    INDEX_HTML.indexOf("async function startDemoLookup("),
    INDEX_HTML.indexOf("async function startDemoLookup(") + 600
  );
  assert.ok(fn.includes('state.scanMode = "search";'));
  assert.ok(fn.includes('state.manualLookupQuery = "Miles Davis Kind of Blue";'));
  assert.ok(fn.includes('await searchCatalogManual("Miles Davis Kind of Blue");'));
  assert.ok(!fn.includes("runTextSearch"));
  assert.ok(!fn.includes("scanSubMode"));
});

// 134. Community Followers & Following lists
test("134. shelf.mjs tracks _follow_graph, social.mjs returns followers & following via connections, and Community UI shows both", async () => {
  const { handleShelfRequest } = await import("../netlify/functions/shelf.mjs");
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");

  const mem = new Map();
  const mockStore = {
    async get(k) { return mem.has(k) ? structuredClone(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, structuredClone(v)); }
  };

  await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=alice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname: "Alice", profilePublic: true, following: ["bob"], crateIds: [] })
  }), { store: mockStore });

  await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=bob", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname: "Bob", profilePublic: true, following: [], crateIds: [] })
  }), { store: mockStore });

  const bobRes = await handleSocialRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/social?action=connections&user=bob"),
    { shelfStore: mockStore, feedStore: mockStore }
  );
  const bobData = await bobRes.json();
  assert.equal(bobData.ok, true);
  assert.equal(bobData.followerCount, 1);
  assert.equal(bobData.followers[0].username, "alice");
  assert.equal(bobData.followingCount, 0);

  const aliceRes = await handleSocialRequest(
    new Request("https://endgroove.netlify.app/.netlify/functions/social?action=connections&user=alice"),
    { shelfStore: mockStore, feedStore: mockStore }
  );
  const aliceData = await aliceRes.json();
  assert.equal(aliceData.followingCount, 1);
  assert.equal(aliceData.following[0].username, "bob");

  assert.ok(INDEX_HTML.includes('id="social-followers-filter-btn"'));
  assert.ok(INDEX_HTML.includes("async function refreshSocialConnections()"));
});

// 135. iOS TestFlight & App Store Connect release artifacts
test("135. iOS includes PrivacyInfo.xcprivacy, ExportOptions.plist, TestFlight CI workflow, and App Store checklist", () => {
  const priv = fs.readFileSync(path.join(ROOT, "ios/Endgroove/PrivacyInfo.xcprivacy"), "utf8");
  const exp = fs.readFileSync(path.join(ROOT, "ios/ExportOptions.plist"), "utf8");
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/ios-testflight.yml"), "utf8");
  const doc = fs.readFileSync(path.join(ROOT, "ios/APP_STORE_CHECKLIST.md"), "utf8");
  assert.ok(priv.includes("NSPrivacyAccessedAPICategoryUserDefaults"));
  assert.ok(exp.includes("app-store-connect"));
  assert.ok(wf.includes("xcrun altool --upload-app"));
  assert.ok(doc.includes("group.app.endgroove.ios"));
});

test("136. Free Tier grants 15 monthly AI scans on iOS & Web, blocks scan #16 with HTTP 402, and keeps BYOK & Wikipedia/Discogs free", async () => {
  const { handleIdentifyRequest, FREE_MONTHLY_AI_SCANS, resetQuotaMemoryForTests } = await import("../netlify/functions/identify.mjs");
  resetQuotaMemoryForTests();
  const origGemKey = process.env.GEMINI_API_KEY;
  const origAudd = process.env.AUDD_API_TOKEN;
  const origFetch = global.fetch;
  process.env.GEMINI_API_KEY = "SERVER_FREE_TIER_KEY";
  delete process.env.AUDD_API_TOKEN;

  const memMap = new Map();
  const mockQuotaStore = {
    async get(k) { return memMap.has(k) ? memMap.get(k) : null; },
    async setJSON(k, v) { memMap.set(k, v); }
  };

  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("generativelanguage.googleapis.com")) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ artist: "Miles Davis", title: "Kind of Blue", year: "1959" }) }] } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("itunes.apple.com") || u.includes("api.discogs.com")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 200 });
  };

  try {
    const clientQuotaId = "ios_free_tier_tester";
    // 1. iOS Free Tier scan #1 succeeds using server key and decrements remaining to 14
    const scan1 = await handleIdentifyRequest(new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 EndgrooveiOS/0.1.55" },
      body: JSON.stringify({ imageBase64: "AAAA", mimeType: "image/jpeg", clientPlatform: "ios", clientQuotaId })
    }), { quotaStore: mockQuotaStore });
    const scan1Json = await scan1.json();
    assert.equal(scan1.status, 200);
    assert.equal(scan1Json.ok, true);
    assert.equal(scan1Json.quota.tier, "free");
    assert.equal(scan1Json.quota.used, 1);
    assert.equal(scan1Json.quota.remaining, FREE_MONTHLY_AI_SCANS - 1);

    // 2. Simulate exhausted 15/15 quota -> scan #16 returns HTTP 402 quotaExceeded
    const monthKey = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;
    await mockQuotaStore.setJSON(`quota:${monthKey}:client:${clientQuotaId}`, { used: FREE_MONTHLY_AI_SCANS, updatedAt: Date.now() });

    const scan16 = await handleIdentifyRequest(new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 EndgrooveiOS/0.1.55" },
      body: JSON.stringify({ imageBase64: "AAAA", mimeType: "image/jpeg", clientPlatform: "ios", clientQuotaId })
    }), { quotaStore: mockQuotaStore });
    const scan16Json = await scan16.json();
    assert.equal(scan16.status, 402);
    assert.equal(scan16Json.quotaExceeded, true);
    assert.equal(scan16Json.quota.remaining, 0);

    // 3. Adding own API key (BYOK) bypasses quota immediately and returns unlimited tier
    const byokRes = await handleIdentifyRequest(new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 EndgrooveiOS/0.1.55" },
      body: JSON.stringify({ imageBase64: "AAAA", mimeType: "image/jpeg", clientPlatform: "ios", clientQuotaId, aiProvider: "gemini", aiApiKey: "USER_OWN_KEY" })
    }), { quotaStore: mockQuotaStore });
    const byokJson = await byokRes.json();
    assert.equal(byokRes.status, 200);
    assert.equal(byokJson.ok, true);
    assert.equal(byokJson.quota.tier, "byok");
    assert.equal(byokJson.quota.unlimited, true);

    // 4. action: "quota" reports remaining count without consuming a scan
    const qRes = await handleIdentifyRequest(new Request("https://endgroove.netlify.app/.netlify/functions/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "quota", clientQuotaId })
    }), { quotaStore: mockQuotaStore });
    const qJson = await qRes.json();
    assert.equal(qRes.status, 200);
    assert.equal(qJson.quota.used, FREE_MONTHLY_AI_SCANS);
    assert.equal(qJson.quota.remaining, 0);
  } finally {
    global.fetch = origFetch;
    if (origGemKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGemKey;
    if (origAudd === undefined) delete process.env.AUDD_API_TOKEN;
    else process.env.AUDD_API_TOKEN = origAudd;
  }
});
test("137. UX Styles are temporarily disabled in Settings Appearance and reset saved styles back to Classic", () => {
  const { evalInApp, elements, storage } = createClientHarness({
    initialStorage: { endgroove_ux_style_v1: "linn" }
  });
  const settingsHtml = elements.get("settings-content")?.innerHTML || "";
  assert.ok(!settingsHtml.includes('id="settings-ux-style-grid"'), "UX Style picker must be hidden from Settings while disabled");
  assert.equal(evalInApp("state.uxStyle"), "classic", "Saved non-classic style must reset to classic on boot");
  assert.equal(storage.get("endgroove_ux_style_v1"), undefined, "Old saved style key should be cleared");
  assert.ok(!String(evalInApp("document.body.className") || "").includes("ux-custom"));
});

test("138. Redesigned Send Feedback dialog exposes Bug/Idea/Other tabs, What's affected? select, screenshot dropzone, view details preview, and Review report step", async () => {
  const { evalInApp } = createClientHarness();
  const { buildFeedbackEmailPayload } = await import("../netlify/functions/feedback.mjs");

  evalInApp(`
    state.activeTab = "crate";
    state.uxStyle = "hifi";
    state.showFeedbackModal = true;
    state.feedbackType = "bug";
    state.feedbackAffectedArea = getDefaultFeedbackAffectedArea();
    state.feedbackIncludeDiagnostics = true;
    state.feedbackReviewStep = false;
  `);

  const modalHtml = evalInApp("renderFeedbackModalHtml()");
  assert.ok(modalHtml.includes("Send feedback"));
  assert.ok(modalHtml.includes('data-feedback-type="bug"'));
  assert.ok(modalHtml.includes('data-feedback-type="suggestion"'));
  assert.ok(modalHtml.includes('data-feedback-type="other"'));
  assert.ok(modalHtml.includes('id="feedback-affected-select"'));
  assert.ok(modalHtml.includes("My Shelf &amp; 3D Crates"));
  assert.ok(modalHtml.includes('id="feedback-screenshot-dropzone"'));
  assert.ok(modalHtml.includes("Add a screenshot or photo"));
  assert.ok(modalHtml.includes("Include this view&apos;s details"));
  assert.ok(modalHtml.includes('id="feedback-view-details-preview"'));
  assert.ok(modalHtml.includes("Review report"));
  assert.ok(modalHtml.includes('id="feedback-privacy-note"'));

  // Review step renders summary + attached screenshot + Edit & Send report buttons
  const reviewHtml = evalInApp(`
    state.feedbackType = "other";
    state.feedbackDetailsDraft = "Love the new Hi-Fi Hardware theme!";
    state.feedbackScreenshotName = "shelf.png";
    state.feedbackScreenshotDataUrl = "data:image/png;base64,iVBORw0KGgo=";
    state.feedbackReviewStep = true;
    renderFeedbackModalHtml();
  `);
  assert.ok(reviewHtml.includes('id="feedback-review-card"'));
  assert.ok(reviewHtml.includes('id="feedback-edit-draft-btn"'));
  assert.ok(reviewHtml.includes('id="feedback-confirm-send-btn"'));
  assert.ok(reviewHtml.includes("Love the new Hi-Fi Hardware theme!"));

  // Backend feedback.mjs supports type=other, affectedArea, and validated screenshotDataUrl
  const payload = buildFeedbackEmailPayload({
    type: "other",
    affectedArea: "Settings & Themes",
    details: "Love the new Hi-Fi Hardware theme!",
    screenshotName: "shelf.png",
    screenshotDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    includeDiagnostics: true,
    diagnostics: { uxStyle: "hifi", activeTab: "settings" }
  });
  assert.equal(payload.type, "other");
  assert.equal(payload.affectedArea, "Settings & Themes");
  assert.equal(payload.hasScreenshot, true);
  assert.ok(payload.subject.startsWith("[Endgroove Other]"));
  assert.ok(payload.text.includes("Affected area: Settings & Themes"));
  assert.ok(payload.html.includes("data:image/png;base64,iVBORw0KGgo="));
});

test("139. Streaming track play auto-resolves direct playable URLs across all 4 platforms and clearly flags missing tracks", async () => {
  // 1. Test stream-resolve.mjs directly for keyless Spotify/Tidal/YouTube Odesli + Apple + Not Found
  const { default: resolveHandler } = await import(path.join(ROOT, "netlify/functions/stream-resolve.mjs"));
  const origFetch = globalThis.fetch;
  const origSpId = process.env.SPOTIFY_CLIENT_ID;
  const origSpSec = process.env.SPOTIFY_CLIENT_SECRET;
  const origTdId = process.env.TIDAL_CLIENT_ID;
  const origTdSec = process.env.TIDAL_CLIENT_SECRET;
  delete process.env.SPOTIFY_CLIENT_ID;
  delete process.env.SPOTIFY_CLIENT_SECRET;
  delete process.env.TIDAL_CLIENT_ID;
  delete process.env.TIDAL_CLIENT_SECRET;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("itunes.apple.com/search")) {
      if (u.includes("Obscure%20Vinyl%20Only")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        results: [{
          trackName: "So What",
          artistName: "Miles Davis",
          collectionName: "Kind of Blue",
          trackViewUrl: "https://music.apple.com/us/album/so-what/268443092?i=268443097",
          collectionViewUrl: "https://music.apple.com/us/album/kind-of-blue/268443092"
        }]
      }), { status: 200 });
    }
    if (u.includes("api.song.link/v1-alpha.1/links")) {
      return new Response(JSON.stringify({
        linksByPlatform: {
          spotify: { url: "https://open.spotify.com/track/4vLYewWIvqHfKtJDk8c8tq" },
          tidal: { url: "https://listen.tidal.com/track/12345678" },
          youtube: { url: "https://www.youtube.com/watch?v=ylXk1LBvIqU" }
        }
      }), { status: 200 });
    }
    if (u.includes("www.youtube.com/results")) {
      return new Response("<html><body>no matching videos</body></html>", { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  };

  try {
    // Spotify keyless -> ?go=1
    const spRes = await resolveHandler(new Request("https://endgroove.netlify.app/.netlify/functions/stream-resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "spotify", artist: "Miles Davis", title: "Kind of Blue", trackTitle: "So What" })
    }));
    const spData = await spRes.json();
    assert.equal(spData.ok, true);
    assert.equal(spData.found, true);
    assert.equal(spData.trackUrl, "https://open.spotify.com/track/4vLYewWIvqHfKtJDk8c8tq?go=1");

    // Tidal keyless -> /u universal play link
    const tdRes = await resolveHandler(new Request("https://endgroove.netlify.app/.netlify/functions/stream-resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "tidal", artist: "Miles Davis", title: "Kind of Blue", trackTitle: "So What" })
    }));
    const tdData = await tdRes.json();
    assert.equal(tdData.ok, true);
    assert.equal(tdData.found, true);
    assert.equal(tdData.trackUrl, "https://tidal.com/track/12345678/u");

    // YouTube -> direct watch?v= link
    const ytRes = await resolveHandler(new Request("https://endgroove.netlify.app/.netlify/functions/stream-resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "youtube", artist: "Miles Davis", title: "Kind of Blue", trackTitle: "So What" })
    }));
    const ytData = await ytRes.json();
    assert.equal(ytData.ok, true);
    assert.equal(ytData.found, true);
    assert.equal(ytData.trackUrl, "https://www.youtube.com/watch?v=ylXk1LBvIqU");

    // Missing track -> found: false + missingTracks
    const nfRes = await resolveHandler(new Request("https://endgroove.netlify.app/.netlify/functions/stream-resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "spotify", artist: "Miles Davis", title: "Kind of Blue", trackTitle: "Obscure Vinyl Only" })
    }));
    const nfData = await nfRes.json();
    assert.equal(nfData.ok, true);
    assert.equal(nfData.found, false);
    assert.equal(nfData.trackUrl, "");
    assert.ok(nfData.missingTracks.includes("obscure vinyl only"));
  } finally {
    globalThis.fetch = origFetch;
    if (origSpId !== undefined) process.env.SPOTIFY_CLIENT_ID = origSpId;
    if (origSpSec !== undefined) process.env.SPOTIFY_CLIENT_SECRET = origSpSec;
    if (origTdId !== undefined) process.env.TIDAL_CLIENT_ID = origTdId;
    if (origTdSec !== undefined) process.env.TIDAL_CLIENT_SECRET = origTdSec;
  }

  // 2. Client playTrackOnService auto-opens resolved song AND renders clear Not Found banner when missing
  const { evalInApp } = createClientHarness({
    seedTestFixtures: true,
    fetchHandler: async (url, options) => {
      if (url === "/.netlify/functions/stream-resolve") {
        const body = JSON.parse(options.body);
        if (body.trackTitle === "So What" && body.service === "youtube") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              service: "youtube",
              found: true,
              trackUrl: "https://www.youtube.com/watch?v=ylXk1LBvIqU",
              tracks: { "so what": "https://www.youtube.com/watch?v=ylXk1LBvIqU" },
              missingTracks: []
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            service: body.service,
            found: false,
            trackUrl: "",
            tracks: {},
            missingTracks: [body.trackTitle.toLowerCase()]
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ results: [] }) };
    }
  });

  evalInApp(`
    window.__openedUrls = [];
    window.open = (u) => { window.__openedUrls.push(u); return {}; };
    state.selectedAlbumId = "kind-of-blue";
    state.activeTab = "story";
    state.storySection = "tracks";
    state.streamingService = "youtube";
  `);

  await evalInApp(`playTrackOnService("kind-of-blue", "So What")`);
  const opened = Array.from(evalInApp("window.__openedUrls"));
  assert.equal(opened[0], "https://www.youtube.com/watch?v=ylXk1LBvIqU", "YouTube track must auto-open direct watch URL");

  // Now tap a missing track on Tidal and verify clear inline notice & row badge
  evalInApp(`
    state.streamingService = "tidal";
    ALBUMS["kind-of-blue"].tracks.push({ side: "B4", title: "Vinyl Only Bonus", length: "4:12" });
  `);
  await evalInApp(`playTrackOnService("kind-of-blue", "Vinyl Only Bonus")`);
  const trackHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(trackHtml.includes('id="track-not-found-banner"'), "Missing track must display inline Not Found banner");
  assert.ok(trackHtml.includes("wasn&apos;t found on Tidal"), "Not Found banner must clearly name the chosen platform");
  assert.ok(trackHtml.includes("Not on Tidal"), "Track row must show Not on Tidal badge");
  assert.ok(trackHtml.includes('data-try-service="youtube"'), "Not Found banner must offer one-tap switch to other platforms");
});

test("140. Classic turntable & hi-fi deck themes stay inactive while UX_STYLES_ENABLED is false", () => {
  const { evalInApp } = createClientHarness();
  evalInApp('setUxStyle("linn")');
  assert.equal(evalInApp("state.uxStyle"), "classic");
  const cls = String(evalInApp("document.body.className") || "");
  assert.ok(!cls.includes("ux-linn") && !cls.includes("ux-skeuo") && !cls.includes("ux-deck"));
});

test("141. Turntable UI assets remain preserved in repo while hidden in Classic mode alongside Xcode Cloud ci_post_clone.sh", () => {
  assert.ok(fs.existsSync("deck/turntable.css"), "deck/turntable.css stays preserved for future re-enable");
  assert.ok(fs.existsSync("ios/ci_scripts/ci_post_clone.sh"), "Xcode Cloud post-clone script remains present");
  assert.ok(!INDEX_HTML.includes('<link rel="stylesheet" href="deck/turntable.css"'), "turntable.css should not load while UX Styles are disabled");
  assert.ok(INDEX_HTML.includes("const UX_STYLES_ENABLED = false;"));
  assert.ok(INDEX_HTML.includes('<header id="deck-faceplate" class="hidden"'));
});

test("142. Codemagic zero-Mac iOS TestFlight workflow (codemagic.yaml) configures M2 builds, XcodeGen, automatic signing, and TestFlight upload", () => {
  assert.ok(fs.existsSync("codemagic.yaml"), "codemagic.yaml must exist at repo root");
  const cm = fs.readFileSync("codemagic.yaml", "utf8");
  assert.ok(cm.includes("instance_type: mac_mini_m2"));
  assert.ok(cm.includes("bundle_identifier: app.endgroove.ios"));
  assert.ok(cm.includes("distribution_type: app_store"));
  assert.ok(cm.includes("xcodegen generate"));
  assert.ok(cm.includes("xcode-project use-profiles"));
  assert.ok(cm.includes("xcode-project build-ipa"));
  assert.ok(cm.includes("submit_to_testflight: true"));
});

test("143. Account API key persistence saves & restores Discogs + AI API keys behind Bearer auth and cleans up on account delete", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const mem = new Map();
  const mockStore = {
    async get(k) { return mem.has(k) ? mem.get(k) : null; },
    async setJSON(k, v) { mem.set(k, v); },
    async delete(k) { mem.delete(k); }
  };
  const makeReq = (body, headers = {}) => new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });

  // 1. Register user & get Bearer token
  const regRes = await handleAuthRequest(
    makeReq({ action: "signup", email: "vinylkeys@example.com", password: "StrongPassword123!", name: "Vinyl Keys" }),
    { store: mockStore }
  );
  assert.ok(regRes.status === 200 || regRes.status === 201, `Unexpected signup status ${regRes.status}`);
  const regData = await regRes.json();
  const token = regData.token;
  assert.ok(token);

  // 2. Unauthenticated saveapikeys is rejected
  const unauthRes = await handleAuthRequest(
    makeReq({ action: "saveapikeys", ai: { provider: "openai", apiKey: "sk-test-123" } }),
    { store: mockStore }
  );
  assert.equal(unauthRes.status, 401);

  // 3. Save both Discogs PAT (without username) and AI API key
  const saveRes = await handleAuthRequest(
    makeReq({
      action: "saveapikeys",
      discogs: { username: "", token: "discogs-pat-xyz987", oauthToken: "", oauthSecret: "" },
      ai: { provider: "anthropic", apiKey: "sk-ant-test-999", model: "claude-3-5-haiku-latest", baseUrl: "", voiceReplies: true, useForLookup: true }
    }, { Authorization: `Bearer ${token}` }),
    { store: mockStore }
  );
  assert.equal(saveRes.status, 200);

  // 4. Fetch back via getapikeys
  const getRes = await handleAuthRequest(
    makeReq({ action: "getapikeys" }, { Authorization: `Bearer ${token}` }),
    { store: mockStore }
  );
  assert.equal(getRes.status, 200);
  const getData = await getRes.json();
  assert.equal(getData.apiKeys.discogs.token, "discogs-pat-xyz987");
  assert.equal(getData.apiKeys.ai.provider, "anthropic");
  assert.equal(getData.apiKeys.ai.apiKey, "sk-ant-test-999");
  assert.equal(getData.apiKeys.ai.voiceReplies, true);

  // 5. Verify client wiring in index.html
  assert.ok(INDEX_HTML.includes("async function syncAccountApiKeysToCloud("));
  assert.ok(INDEX_HTML.includes("async function restoreAccountApiKeysFromCloud("));
  assert.ok(INDEX_HTML.includes('action: "saveapikeys"'));
  assert.ok(INDEX_HTML.includes('action: "getapikeys"'));

  // 6. Delete account wipes stored API keys & Discogs creds
  const delRes = await handleAuthRequest(
    makeReq({ action: "deleteaccount" }, { Authorization: `Bearer ${token}` }),
    { store: mockStore }
  );
  assert.equal(delRes.status, 200);
  assert.equal(mem.size, 0, "deleteaccount must wipe user, discogs, and apikeys entries");
});

test("144. Shelf persists directly with Endgroove account (Bearer account:<id>) and blocks accidental empty-shelf clobbering", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const { handleShelfRequest } = await import("../netlify/functions/shelf.mjs");

  const authMem = new Map();
  const authStore = {
    async get(k) { return authMem.has(k) ? authMem.get(k) : null; },
    async setJSON(k, v) { authMem.set(k, v); },
    async delete(k) { authMem.delete(k); }
  };
  const shelfMem = new Map();
  const shelfStore = {
    async get(k) { return shelfMem.has(k) ? shelfMem.get(k) : null; },
    async setJSON(k, v) { shelfMem.set(k, v); },
    async delete(k) { shelfMem.delete(k); }
  };

  // 1. Create Endgroove account & obtain verified Bearer token
  const suRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signup", email: "shelfowner@example.com", password: "StrongPassword123!", name: "Shelf Owner" })
  }), { store: authStore });
  assert.ok(suRes.status === 200 || suRes.status === 201);
  const { token } = await suRes.json();
  assert.ok(token);

  // 2. Save shelf under initial handle with Bearer token
  const postRes = await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=oldhandle", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      crateIds: ["kind-of-blue", "a-love-supreme"],
      crates: [{ id: "jazz", name: "Jazz" }],
      albumCrateMap: { "kind-of-blue": "jazz" },
      albumRatings: { "kind-of-blue": 5 }
    })
  }), { store: shelfStore });
  assert.equal(postRes.status, 200);

  // 3. Accidental empty POST (without allowEmptyOverwrite) must NOT wipe existing shelf
  const clobberRes = await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=oldhandle", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ crateIds: [], streamingService: "spotify" })
  }), { store: shelfStore });
  assert.equal(clobberRes.status, 200);
  const clobberData = await clobberRes.json();
  assert.deepEqual(clobberData.crateIds, ["kind-of-blue", "a-love-supreme"], "Accidental empty POST must preserve saved shelf");
  assert.equal(clobberData.streamingService, "spotify");

  // 4. Fetching with a DIFFERENT handle using the same Endgroove account Bearer token still restores the account shelf
  const getRes = await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=brandnewhandle", {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` }
  }), { store: shelfStore });
  assert.equal(getRes.status, 200);
  const restored = await getRes.json();
  assert.deepEqual(restored.crateIds, ["kind-of-blue", "a-love-supreme"]);
  assert.equal(restored.albumRatings["kind-of-blue"], 5);

  // 5. Explicit allowEmptyOverwrite: true still permits intentionally emptying the shelf
  const clearRes = await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=brandnewhandle", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ crateIds: [], allowEmptyOverwrite: true })
  }), { store: shelfStore });
  assert.equal(clearRes.status, 200);
  const cleared = await clearRes.json();
  assert.deepEqual(cleared.crateIds, []);
});

test("145. iOS OAuth uses ASWebAuthenticationSession with endgroove:// callback handoff and opens streaming apps natively", () => {
  const wv = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(wv.includes("import AuthenticationServices"));
  assert.ok(wv.includes("ASWebAuthenticationSession("));
  assert.ok(wv.includes('callbackURLScheme: "endgroove"'));
  assert.ok(wv.includes("startOAuthSession(url: url)"));
  assert.ok(wv.includes("isStreamingAppURL(url)"));
  assert.ok(wv.includes("UIApplication.shared.open(url)"));

  const authSrc = fs.readFileSync("netlify/functions/auth.mjs", "utf8");
  assert.ok(authSrc.includes('url.searchParams.get("ios_oauth") === "1"'));
  assert.ok(authSrc.includes("endgroove://auth"));

  const discogsOAuthSrc = fs.readFileSync("netlify/functions/discogs-oauth.mjs", "utf8");
  assert.ok(discogsOAuthSrc.includes('url.searchParams.get("ios_oauth") === "1"'));
  assert.ok(discogsOAuthSrc.includes("endgroove://auth"));
});

test("146. Open Full Album renders above tracklist rows and single Wantlist syncs with shelf.mjs and discogs.mjs", async () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    const a = { id: "wl146", title: "Kind of Blue", artist: "Miles Davis", year: "1959", label: "Columbia", catalogNo: "CL 1355", tracks: [{ side: "A1", title: "So What", length: "9:22" }], discogs: { releaseId: 12345 } };
    ALBUMS["wl146"] = a;
    state.selectedAlbumId = "wl146";
    state.activeTab = "story";
    state.storySection = "tracks";
    render();
  `);
  const tracksHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  const openBtnIdx = tracksHtml.indexOf('id="open-full-album-stream-btn"');
  const firstTrackIdx = tracksHtml.indexOf('class="track-play-link');
  assert.ok(openBtnIdx !== -1 && firstTrackIdx !== -1 && openBtnIdx < firstTrackIdx, "Open Full Album button must appear ABOVE the tracklist");

  // Bookmark into Wantlist with store tag, price, condition, then move to Shelf
  evalInApp(`
    enableStoreMode({ name: "Radio-Active Records", address: "5975 N Federal Hwy" });
    toggleWantlist("wl146", { forceAdd: true, storePrice: "28", condition: "VG+" });
    state.activeTab = "crate";
    state.shelfSection = "wantlist";
    render();
  `);
  const wantHtml = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(wantHtml.includes("Radio-Active Records"), "Wantlist card should show spotted store name");
  assert.ok(wantHtml.includes("$28"), "Wantlist card should show sticker price");
  assert.ok(wantHtml.includes("Scanned in Store"), "Wantlist card should show Scanned in Store origin badge");

  evalInApp(`moveWantlistToShelf("wl146");`);
  assert.equal(evalInApp(`state.crateIds.includes("wl146")`), true, "Move to Shelf adds record to crateIds");
  assert.equal(evalInApp(`state.wantlistIds.includes("wl146")`), false, "Move to Shelf removes record from wantlistIds");

  // Verify shelf.mjs persists wantlistIds, wantlistMeta & storeSessions
  const { handleShelfRequest } = await import("../netlify/functions/shelf.mjs");
  const mem = new Map();
  const mockStore = {
    async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, JSON.stringify(v)); }
  };
  const postRes = await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=vinylfan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      crateIds: ["wl146"],
      wantlistIds: ["wl999"],
      wantlistMeta: { wl999: { storeName: "Radio-Active Records", storePrice: "25", condition: "NM" } },
      storeSessions: [{ id: "s1", dateKey: "2026-12-27", storeName: "Radio-Active Records", scannedIds: ["wl999"], savedIds: ["wl999"], boughtIds: [] }]
    })
  }), { store: mockStore });
  assert.equal(postRes.status, 200);
  const saved = await postRes.json();
  assert.deepEqual(saved.wantlistIds, ["wl999"]);
  assert.equal(saved.wantlistMeta.wl999.storeName, "Radio-Active Records");
  assert.equal(saved.storeSessions.length, 1);

  // Verify discogs.mjs wantlist_add & wantlist_import endpoints
  const discogsMod = await import("../netlify/functions/discogs.mjs");
  const origFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedMethod = "";
  globalThis.fetch = async (u, opts) => {
    capturedUrl = String(u);
    capturedMethod = (opts && opts.method) || "GET";
    return new Response(JSON.stringify({ id: 12345, notes: "Spotted at Radio-Active Records" }), { status: 201 });
  };
  try {
    const res = await discogsMod.default(new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "wantlist_add", token: "tok", username: "emil", releaseId: 12345, notes: "Spotted at Radio-Active Records" })
    }));
    assert.equal(res.status, 200);
    assert.equal(capturedMethod, "PUT");
    assert.ok(capturedUrl.includes("/users/emil/wants/12345"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("147. Live camera video allows tap-to-capture, analyzes light/glare/focus, and identify.mjs supports front+back covers and candidates", async () => {
  assert.ok(INDEX_HTML.includes('id="live-camera-video" autoplay playsinline muted class="w-full h-full object-cover pointer-events-none"'), "Video must have pointer-events-none so iOS taps bubble to #live-vf-stage");
  assert.ok(INDEX_HTML.includes("function analyzeCanvasFrameQuality("), "Must include live frame quality analyzer");
  assert.ok(INDEX_HTML.includes('triggerNativeHaptic("selection")'), "Must fire native haptic on focus/light lock");

  const identSrc = fs.readFileSync("netlify/functions/identify.mjs", "utf8");
  assert.ok(identSrc.includes("secondaryImageBase64"), "identify.mjs must support 2-shot front+back/barcode refinement");
  assert.ok(identSrc.includes("either FRONT cover artwork or BACK cover"), "Vision prompt must explicitly support both front and back covers");
  assert.ok(identSrc.includes("candidates"), "identify.mjs must return medium-confidence candidate matches");
});

test("148. nearby-stores.mjs detects record shops via Overpass and iOS bridges CoreLocation & audio route", async () => {
  const { handleNearbyStoresRequest, haversineMeters } = await import("../netlify/functions/nearby-stores.mjs");
  assert.ok(haversineMeters(26.19, -80.11, 26.1902, -80.1101) < 50);

  const mockFetch = async () => new Response(JSON.stringify({
    elements: [
      { type: "node", id: 101, lat: 26.1901, lon: -80.1101, tags: { name: "Radio-Active Records", shop: "music", "addr:street": "N Federal Hwy" } },
      { type: "node", id: 102, lat: 26.1930, lon: -80.1101, tags: { name: "Farther Vinyl Shop", shop: "records" } }
    ]
  }), { status: 200 });

  const res = await handleNearbyStoresRequest(new Request("https://endgroove.netlify.app/.netlify/functions/nearby-stores", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lat: 26.1900, lng: -80.1100, radiusMeters: 400 })
  }), { fetchImpl: mockFetch });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.currentStore.name, "Radio-Active Records");
  assert.equal(data.currentStore.inStore, true);
  assert.equal(data.stores.length, 2);

  const plist = fs.readFileSync("ios/Endgroove/Info.plist", "utf8");
  assert.ok(plist.includes("NSLocationWhenInUseUsageDescription"), "iOS Info.plist must include When-In-Use location usage description");
  const swift = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(swift.includes("CLLocationManagerDelegate"), "EndgrooveWebView.swift must implement CoreLocation delegate");
  assert.ok(swift.includes('case "requestLocation":'), "EndgrooveWebView.swift must handle requestLocation");
  assert.ok(swift.includes('case "getAudioRoute":'), "EndgrooveWebView.swift must handle getAudioRoute for headphone-safe Store Mode");
});

test("149. Record Store Mode shows Already Own It banner, sticker price verdict, and speaker guard", () => {
  const { evalInApp } = createClientHarness();
  evalInApp(`
    const owned = { id: "own149", title: "A Love Supreme", artist: "John Coltrane", year: "1965", label: "Impulse!", catalogNo: "A-77", tracks: [{ side: "A1", title: "Acknowledgement", length: "7:47" }] };
    ALBUMS["own149"] = owned;
    state.crateIds = ["own149"];
    state.selectedAlbumId = "own149";
    state.albumPricesCache["own149"] = { ok: true, discogs: { lowestPrice: "$28.00", medianPrice: "$40.00", highestPrice: "$85.00" } };
    enableStoreMode({ name: "Radio-Active Records" });
    state.storePriceDraftById["own149"] = "30";
    state.storeHeadphonesConnected = false;
    state.activeTab = "story";
    state.storySection = "pressing";
    render();
  `);
  const html = evalInApp(`document.getElementById("app-viewport").innerHTML`);
  assert.ok(html.includes('id="already-own-banner"'), "Must show Already on Your Shelf duplicate alert");
  assert.ok(html.includes('id="store-mode-result-card"'), "Must show Record Store Mode price check card");
  assert.ok(html.includes("Great deal"), "Sticker $30 vs $40 median must show Great deal verdict");
  assert.ok(html.includes('id="store-save-and-next-btn"'), "Must show 1-tap Wantlist & Scan Next button");
});


// ============================================================================
// 150. Plan & AI Key Modal + Settings Plan Card
// ============================================================================
test("150. Settings displays Plan & AI Scans card and Plan Modal lets users switch to BYOK unlimited", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    state.activeTab = "settings";
    state.planQuota = { tier: "free", used: 12, limit: 15, remaining: 3, unlimited: false };
    render();
    const settingsHtml = document.getElementById("app-viewport").innerHTML;
    openPlanModal("quota");
    const modalHtml = document.getElementById("app-viewport").innerHTML;
    closePlanModal();
    return {
      hasPlanCard: settingsHtml.includes('id="settings-plan-card"') && settingsHtml.includes("3/15 AI scans left"),
      hasRunTourBtn: settingsHtml.includes('id="settings-advanced-tour-btn"') && !settingsHtml.includes('id="settings-run-tour-btn"'),
      modalShowsPro: modalHtml.includes("Endgroove Pro") && modalHtml.includes("$2.99/mo"),
      modalShowsByok: modalHtml.includes('id="plan-byok-form"') && modalHtml.includes("Bring Your Own AI Key") && modalHtml.includes('value="custom"') && settingsHtml.includes('id="settings-header-tour-btn"')
    };
  })()`);
  assert.equal(res.hasPlanCard, true);
  assert.equal(res.hasRunTourBtn, true);
  assert.equal(res.modalShowsPro, true);
  assert.equal(res.modalShowsByok, true);
});

// ============================================================================
// 151. 5-Step Re-Runnable Guided Tour Walkthrough
// ============================================================================
test("151. Guided Tour walks through 6 steps (Account first, inline Discogs dialogs, Haptics & Test Albums), saves completion, and can be re-run anytime", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    const autoOpened = maybeAutoOpenGuidedTour(true);
    render();
    const s0 = document.getElementById("app-viewport").innerHTML;
    openGuidedTour(1);
    const s1 = document.getElementById("app-viewport").innerHTML;
    openGuidedTour(2);
    const s2 = document.getElementById("app-viewport").innerHTML;
    openGuidedTour(3);
    const s3 = document.getElementById("app-viewport").innerHTML;
    openGuidedTour(4);
    const s4 = document.getElementById("app-viewport").innerHTML;
    openGuidedTour(5);
    const s5 = document.getElementById("app-viewport").innerHTML;
    closeGuidedTour(true);
    const autoSecond = maybeAutoOpenGuidedTour(true);
    return {
      autoOpened,
      step0Ok: s0.includes("Welcome to Endgroove") && s0.includes("15 Free AI Scans"),
      step1Ok: s1.includes("Create Your Endgroove Account") && s1.includes('id="tour-create-account-btn"'),
      step2Ok: s2.includes("Connect Discogs") && s2.includes('id="tour-discogs-oauth-btn"') && s2.includes('id="tour-discogs-pat-form"'),
      step3Ok: s3.includes("Choose Your Streaming Service") && s3.includes("Spotify"),
      step4Ok: s4.includes("Record Store Mode") && s4.includes("System Haptics") && s4.includes('id="tour-test-haptic-btn"') && s4.includes('id="tour-enable-location-btn"'),
      step5Ok: s5.includes("Ready to Spin") && s5.includes("Kind of Blue") && s5.includes("The Dark Side of the Moon") && s5.includes("Rumours"),
      openedSample: openTourTestAlbum("kind-of-blue") && state.selectedAlbumId === "kind-of-blue" && Boolean(ALBUMS["kind-of-blue"] && ALBUMS["kind-of-blue"].cover && ALBUMS["kind-of-blue"].cover.startsWith("data:image/")) && state.activeTab === "story" && state.storySection === "pressing",
      autoSecond
    };
  })()`);
  assert.equal(res.autoOpened, true);
  assert.equal(res.step0Ok, true);
  assert.equal(res.step1Ok, true);
  assert.equal(res.step2Ok, true);
  assert.equal(res.step3Ok, true);
  assert.equal(res.step4Ok, true);
  assert.equal(res.step5Ok, true);
  assert.equal(res.openedSample, true, "Tapping a test album in the guide should open it directly in Pressing view");
  assert.equal(res.autoSecond, false, "Once completed, tour should not auto-open again unless user clicks Run Guided Tour");
});

// ============================================================================
// 152. Real Round Deadwax / Barcode Quality Lock & Instant Motion Reset
// ============================================================================
test("152. analyzeCanvasFrameQuality requires real round deadwax/barcode geometry and clears immediately on motion", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    const w = 96, h = 96;
    function makeCtx(fillFn) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const v = fillFn(x, y);
          const idx = (y * w + x) * 4;
          data[idx] = data[idx + 1] = data[idx + 2] = v;
          data[idx + 3] = 255;
        }
      }
      return { getImageData: () => ({ data }) };
    }
    const noiseCtx = makeCtx((x, y) => ((x + y) % 2 === 0 ? 150 : 90));
    const qNoisePressing = analyzeCanvasFrameQuality(noiseCtx, w, h, "pressing");

    const deadwaxCtx = makeCtx((x, y) => {
      const r = Math.hypot(x - 48, y - 48);
      if (r <= 19) return ((x * 3 + y) % 4 === 0) ? 210 : 170;
      return ((x + y * 2) % 3 === 0) ? 75 : 45;
    });
    const qDeadwax = analyzeCanvasFrameQuality(deadwaxCtx, w, h, "pressing");

    const shiftedCtx = makeCtx((x, y) => ((x > 48) ? 200 : 40));
    const qMoving = analyzeCanvasFrameQuality(shiftedCtx, w, h, "pressing", { prevGray: qDeadwax.gray });

    const horizCtx = makeCtx((x, y) => (y % 4 < 2 ? 210 : 40));
    const qHorizBarcode = analyzeCanvasFrameQuality(horizCtx, w, h, "barcode");
    const vertCtx = makeCtx((x, y) => (x % 4 < 2 ? 210 : 40));
    const qVertBarcode = analyzeCanvasFrameQuality(vertCtx, w, h, "barcode");

    return {
      noisePressingLocked: qNoisePressing.locked,
      deadwaxLocked: qDeadwax.locked,
      movingLocked: qMoving.locked,
      movingStatus: qMoving.status,
      horizBarcodeLocked: qHorizBarcode.locked,
      vertBarcodeLocked: qVertBarcode.locked
    };
  })()`);
  assert.equal(res.noisePressingLocked, false, "Checkerboard noise without round label must NOT lock in pressing mode");
  assert.equal(res.deadwaxLocked, true, "Concentric bright label + dark deadwax ring should lock in pressing mode");
  assert.equal(res.movingLocked, false, "Camera movement must immediately clear lock state");
  assert.equal(res.movingStatus, "moving");
  assert.equal(res.horizBarcodeLocked, false, "Horizontal lines must NOT lock in barcode mode");
  assert.equal(res.vertBarcodeLocked, true, "Crisp vertical barcode stripes should lock in barcode mode");
});

// ============================================================================
// 153. iOS OAuth Safari-Control Bounce, Prepared Haptics, & Case-Insensitive Discogs Key Sync
// ============================================================================
test("153. iOS OAuth bounces ?ios_oauth=1 to endgroove://auth, Swift retains/prepares haptics, and auth.mjs normalizes accountId case", async () => {
  const { evalInApp } = createClientHarness();
  const bounceUrl = evalInApp(`(() => {
    let redirected = "";
    const fakeLoc = {
      search: "?ios_oauth=1",
      hash: "#access_token=abc123&token_type=bearer",
      replace(u) { redirected = u; }
    };
    handleIosOAuthBounce(fakeLoc);
    return redirected;
  })()`);
  assert.equal(bounceUrl, "endgroove://auth#access_token=abc123&token_type=bearer");

  const wvSwift = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(wvSwift.includes("private let hapticMedium = UIImpactFeedbackGenerator"), "Swift must retain persistent haptic generators");
  assert.ok(wvSwift.includes('case "prepareHaptic"'), "Swift must support prepareHaptic bridge action");
  assert.ok(wvSwift.includes('URLQueryItem(name: "ios_oauth", value: "1")'), "Swift startOAuthSession must pass ios_oauth=1 for Netlify Identity");

  const appSwift = fs.readFileSync("ios/Endgroove/EndgrooveApp.swift", "utf8");
  assert.ok(appSwift.includes("ios_oauth"), "EndgrooveApp must strip ios_oauth query param on deep-link return");

  const { handleAuthRequest, signToken } = await import("../netlify/functions/auth.mjs");
  const mockStoreData = new Map();
  const mockStore = {
    async get(k) { return mockStoreData.has(k) ? mockStoreData.get(k) : null; },
    async setJSON(k, v) { mockStoreData.set(k, v); },
    async delete(k) { mockStoreData.delete(k); }
  };
  const upperTok = signToken({ sub: "User@Example.COM", email: "User@Example.COM", handle: "user" });
  const lowerTok = signToken({ sub: "user@example.com", email: "user@example.com", handle: "user" });

  const saveRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${upperTok}` },
    body: JSON.stringify({ action: "savediscogscreds", discogsToken: "PAT_SECRET_123", discogsUsername: "emilvinyl" })
  }), { store: mockStore });
  assert.equal(saveRes.status, 200);

  const getRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${lowerTok}` },
    body: JSON.stringify({ action: "getapikeys" })
  }), { store: mockStore });
  const getJson = await getRes.json();
  assert.equal(getRes.status, 200);
  assert.equal(getJson.apiKeys.discogs.token, "PAT_SECRET_123", "Discogs PAT must persist regardless of accountId casing");
});


// ============================================================================
// 154. Bulletproof iOS OAuth Cookie Bounce & Discogs iOS Keychain Mirror
// ============================================================================
test("154. auth.mjs ios_identity_start sets eg_ios_oauth=1 cookie, index.html bounces even if query stripped, and Discogs mirrors to iOS Keychain", async () => {
  const { handleAuthRequest } = await import("../netlify/functions/auth.mjs");
  const startRes = await handleAuthRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/auth?action=ios_identity_start&provider=google&ios_oauth=1", {
    method: "GET"
  }));
  assert.equal(startRes.status, 302);
  const loc = startRes.headers.get("location") || "";
  const cookie = startRes.headers.get("set-cookie") || "";
  assert.ok(loc.includes("/.netlify/identity/authorize?provider=google"), "Must redirect to Netlify Identity authorize");
  assert.ok(cookie.includes("eg_ios_oauth=1"), "Must set eg_ios_oauth=1 cookie so bounce works even if GoTrue strips redirect_to");

  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    let redirected = "";
    document.cookie = "eg_ios_oauth=1";
    const fakeLoc = {
      search: "",
      hash: "#access_token=tok_no_query&token_type=bearer",
      replace(u) { redirected = u; }
    };
    handleIosOAuthBounce(fakeLoc);

    const posted = [];
    window.webkit = { messageHandlers: { EndgrooveiOS: { postMessage(m) { posted.push(m); } } } };
    state.discogsToken = "PAT_IOS_KC_999";
    state.discogsUsername = "";
    saveDiscogsAuthLocal();
    const kcWrite = posted.find(m => m && m.action === "setSecret" && m.key === "endgroove_discogs_creds_v1");
    return {
      redirected,
      kcSaved: Boolean(kcWrite && kcWrite.value && kcWrite.value.includes("PAT_IOS_KC_999"))
    };
  })()`);
  assert.equal(res.redirected, "endgroove://auth#access_token=tok_no_query&token_type=bearer", "Must bounce via eg_ios_oauth cookie even when query string is empty");
  assert.equal(res.kcSaved, true, "Discogs token must mirror to iOS Keychain via saveSecretToNative");

  const wvSwift = fs.readFileSync("ios/Endgroove/EndgrooveWebView.swift", "utf8");
  assert.ok(wvSwift.includes('"ios_identity_start"'), "EndgrooveWebView.swift must route Netlify Identity authorize through ios_identity_start");
});


// ============================================================================
// 155. Basic vs Advanced Settings Drawer & 3-Layer Cross-Device Preference Sync
// ============================================================================
test("155. Settings collapses Advanced controls by default and persists all user preferences across cloud & iOS Keychain", async () => {
  const { handleAuthRequest, signToken } = await import("../netlify/functions/auth.mjs");
  const mockStoreData = new Map();
  const mockStore = {
    async get(k) { return mockStoreData.has(k) ? mockStoreData.get(k) : null; },
    async setJSON(k, v) { mockStoreData.set(k, v); },
    async delete(k) { mockStoreData.delete(k); }
  };
  const tok = signToken({ sub: "Emil@Endgroove.app", email: "Emil@Endgroove.app", handle: "emil" });

  const saveRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
    body: JSON.stringify({
      action: "saveprefs",
      prefs: {
        themeMode: "day",
        language: "ru",
        streamingService: "spotify",
        cameraAutoCapture: true,
        crateViewMode: "crate",
        guidedTourDone: true,
        updatedAt: 1735300000000
      }
    })
  }), { store: mockStore });
  assert.equal(saveRes.status, 200);

  const tok2 = signToken({ sub: "emil@endgroove.app", email: "emil@endgroove.app", handle: "emil" });
  const getRes = await handleAuthRequest(new Request("https://endgroove.netlify.app/.netlify/functions/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok2}` },
    body: JSON.stringify({ action: "getprefs" })
  }), { store: mockStore });
  const getJson = await getRes.json();
  assert.equal(getRes.status, 200);
  assert.equal(getJson.prefs.themeMode, "day");
  assert.equal(getJson.prefs.language, "ru");
  assert.equal(getJson.prefs.streamingService, "spotify");
  assert.equal(getJson.prefs.cameraAutoCapture, true);
  assert.equal(getJson.prefs.guidedTourDone, true);

  const { evalInApp } = createClientHarness();
  const ui = evalInApp(`(() => {
    state.activeTab = "settings";
    state.showAdvancedSettings = false;
    render();
    const collapsedHtml = document.getElementById("app-viewport").innerHTML;
    openAiKeySettings();
    const expandedHtml = document.getElementById("app-viewport").innerHTML;

    const posted = [];
    window.webkit = { messageHandlers: { EndgrooveiOS: { postMessage(m) { posted.push(m); } } } };
    applyUserPreferences({
      themeMode: "day",
      language: "ru",
      streamingService: "spotify",
      cameraAutoCapture: true,
      guidedTourDone: true,
      updatedAt: 1735300000000
    }, { fromCloud: true });
    const kcWrite = posted.find(m => m && m.action === "setSecret" && m.key === "endgroove_user_prefs_v1");

    return {
      hasDrawerCollapsed: collapsedHtml.includes('id="settings-advanced-drawer"') && !collapsedHtml.includes('id="settings-advanced-drawer" class="group rounded-2xl bg-zinc-900/80 border border-zinc-800/80 overflow-hidden" open'),
      drawerExpandedOnAiKey: expandedHtml.includes('id="settings-advanced-drawer" class="group rounded-2xl bg-zinc-900/80 border border-zinc-800/80 overflow-hidden" open'),
      appliedPrefsOk: state.themeMode === "day" && state.language === "ru" && state.streamingService === "spotify" && state.cameraAutoCapture === true,
      mirroredToKeychain: Boolean(kcWrite && kcWrite.value && kcWrite.value.includes('"streamingService":"spotify"'))
    };
  })()`);
  assert.equal(ui.hasDrawerCollapsed, true, "Advanced Settings drawer must be collapsed by default");
  assert.equal(ui.drawerExpandedOnAiKey, true, "openAiKeySettings() must auto-expand Advanced Settings");
  assert.equal(ui.appliedPrefsOk, true, "applyUserPreferences must hydrate theme, language, streaming & camera settings");
  assert.equal(ui.mirroredToKeychain, true, "Preferences must mirror to iOS Keychain to survive app updates & reinstalls");
});

test("156. Discogs import buttons disable until connected, garbage collectors are pruned, auth session mirrors to Keychain, and Guided Tour skips returning users", async () => {
  const { evalInApp } = createClientHarness();

  // 1. Discogs import buttons disabled when Discogs is not connected
  const disabledCheck = evalInApp(`(() => {
    state.discogsToken = "";
    state.discogsOAuthToken = "";
    state.discogsOAuthSecret = "";
    state.discogsUsername = "";
    state.crateIds = [];
    state.activeTab = "crate";
    render();
    const html = renderCrateView();
    return {
      emptyDisabled: html.includes('id="empty-import-discogs-btn" disabled'),
      crateDisabled: html.includes('id="shelf-sync-discogs-btn"') && html.includes('disabled')
    };
  })()`);
  assert.equal(disabledCheck.emptyDisabled, true, "Empty shelf Import My Discogs Collection button must be disabled when Discogs is not set up");
  assert.equal(disabledCheck.crateDisabled, true, "Shelf header Import button must be disabled when Discogs is not set up");

  // Enabled once Discogs is connected
  const enabledCheck = evalInApp(`(() => {
    state.discogsUsername = "emil_vinyl";
    state.discogsToken = "pat_valid_123";
    render();
    const html = renderCrateView();
    return {
      emptyEnabled: html.includes('id="empty-import-discogs-btn"') && !html.includes('id="empty-import-discogs-btn" disabled'),
      crateEnabled: html.includes('id="shelf-sync-discogs-btn"') && !html.includes('id="shelf-sync-discogs-btn" disabled')
    };
  })()`);
  assert.equal(enabledCheck.emptyEnabled, true, "Empty shelf Import button must enable once Discogs is connected");
  assert.equal(enabledCheck.crateEnabled, true, "Shelf header Import button must enable once Discogs is connected");

  // 2. Auth session mirrors to iOS Keychain on save and clears on sign-out
  const kcCalls = evalInApp(`(() => {
    const log = [];
    window.__origSaveSecret = saveSecretToNative;
    saveSecretToNative = (k, v) => { log.push({ k, v }); };
    state.authUser = { id: "usr_1", handle: "emilrasamat", nickname: "Emil" };
    state.authToken = "jwt_tok_123";
    state.authRefreshToken = "ref_tok_456";
    saveAuthSessionLocal();
    state.authUser = null;
    state.authToken = "";
    state.authRefreshToken = "";
    saveAuthSessionLocal();
    saveSecretToNative = window.__origSaveSecret;
    return log;
  })()`);
  assert.equal(kcCalls.length, 2);
  assert.equal(kcCalls[0].k, "endgroove_auth_session_v1");
  assert.ok(kcCalls[0].v.includes("jwt_tok_123") && kcCalls[0].v.includes("ref_tok_456"));
  assert.equal(kcCalls[1].k, "endgroove_auth_session_v1");
  assert.equal(kcCalls[1].v, "");

  // 3. Guided Tour skips returning signed-in users & auto-closes on native Keychain guidedTourDone
  const tourSkipped = evalInApp(`(() => {
    localStorage.removeItem("endgroove_tour_done_v1");
    state.showGuidedTour = false;
    state.authUser = { id: "usr_1", handle: "emilrasamat" };
    state.authToken = "tok";
    const opened = maybeAutoOpenGuidedTour(false);
    // Also verify fromNative auto-closes open tour
    state.showGuidedTour = true;
    applyUserPreferences({ guidedTourDone: true, updatedAt: Date.now() }, { fromNative: true });
    return { opened, closedByNative: !state.showGuidedTour };
  })()`);
  assert.equal(tourSkipped.opened, false, "Returning signed-in users should not auto-open Guided Tour");
  assert.equal(tourSkipped.closedByNative, true, "Keychain guidedTourDone should auto-close Guided Tour");

  // 4. social.mjs filters & prunes garbage collectors ("collector", "collector_abcd", "testuser")
  const { handleSocialRequest } = await import("../netlify/functions/social.mjs");
  const mkStore = (seed = {}) => {
    const m = new Map(Object.entries(seed));
    return {
      async get(k, opts) { const v = m.get(k); if (v === undefined) return null; return opts && opts.type === "json" ? structuredClone(v) : v; },
      async setJSON(k, v) { m.set(k, structuredClone(v)); },
      async delete(k) { m.delete(k); }
    };
  };
  const shelfStore = mkStore({
    _public_directory: {
      emilrasamat: { username: "emilrasamat", nickname: "Emil", profilePublic: true, updatedAt: 200 },
      collector: { username: "collector", nickname: "collector", profilePublic: true, updatedAt: 300 },
      testuser: { username: "testuser", nickname: "Test", profilePublic: true, updatedAt: 250 }
    }
  });
  const feedStore = mkStore({
    recent_posts: [
      { id: "p1", username: "maximzalkind", title: "Buckshot LeFonque", createdAt: 200 },
      { id: "p2", username: "collector", title: "Abbey Road", createdAt: 100 },
      { id: "p3", username: "collector_9x2a", title: "Demo LP", createdAt: 90 }
    ]
  });
  const dirRes = await handleSocialRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/social?action=directory"), { shelfStore, feedStore });
  const dirData = await dirRes.json();
  assert.deepEqual(dirData.users.map(u => u.username), ["emilrasamat"]);
  const feedRes = await handleSocialRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/social?action=feed"), { shelfStore, feedStore });
  const feedData = await feedRes.json();
  assert.deepEqual(feedData.posts.map(p => p.username), ["maximzalkind"]);
  // Anonymous share rejected
  const anonShare = await handleSocialRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "share", username: "", album: { title: "Test LP" } })
  }), { shelfStore, feedStore });
  assert.equal(anonShare.status, 400);
});

// 157. Viewed record history browsing (recent tab, reopen, dedupe, retention pruning, clear & empty state)
test("157. Viewed record history browsing records visits, deduplicates & promotes latest, reopens Record view, prunes expired entries, and clears cleanly", () => {
  const { evalInApp } = createClientHarness();
  const out = evalInApp(`(() => {
    state.recentHistory = [];
    state.historyRetentionDays = 7;
    state.historyMaxCount = 100;

    ALBUMS["hist-1"] = { id: "hist-1", artist: "The Dave Brubeck Quartet", title: "Time Out", year: "1959", label: "Columbia", catalogNo: "CL 1397", tracks: [], story: [], pressing: {} };
    ALBUMS["hist-2"] = { id: "hist-2", artist: "John Coltrane", title: "Blue Train", year: "1957", label: "Blue Note", catalogNo: "BLP 1577", tracks: [], story: [], pressing: {} };

    openAlbumStory("hist-1");
    openAlbumStory("hist-2");
    // Revisit hist-1: should deduplicate and move hist-1 back to the top
    openAlbumStory("hist-1");

    // Inject an expired 10-day-old record and prune
    state.recentHistory.push({ id: "hist-old", artist: "Archive Artist", title: "Expired LP", viewedAt: Date.now() - 10 * 86400000 });
    saveRecentHistory();
    const orderAfterRevisit = state.recentHistory.map(x => x.id);

    // Browse Collection -> Recent tab
    state.activeTab = "crate";
    state.shelfSection = "recent";
    render();
    const recentHtml = document.getElementById("app-viewport").innerHTML;

    // Clear history and verify clean empty state
    state.recentHistory = [];
    saveRecentHistory();
    render();
    const clearedHtml = document.getElementById("app-viewport").innerHTML;

    return {
      orderAfterRevisit,
      hasRecentPanel: recentHtml.includes('id="recent-history-panel"'),
      showsTimeOut: recentHtml.includes("Time Out"),
      showsBlueTrain: recentHtml.includes("Blue Train"),
      hidesExpired: !recentHtml.includes("Expired LP"),
      clearedCount: state.recentHistory.length,
      clearedHasPanel: clearedHtml.includes('id="recent-history-panel"')
    };
  })()`);

  assert.deepEqual(Array.from(out.orderAfterRevisit), ["hist-1", "hist-2"], "Revisiting an album must deduplicate it, promote it to top, and prune expired entries");
  assert.equal(out.hasRecentPanel, true, "Recent history panel must render under Collection -> Recent");
  assert.equal(out.showsTimeOut, true);
  assert.equal(out.showsBlueTrain, true);
  assert.equal(out.hidesExpired, true, "Expired entries must be pruned from viewed record history");
  assert.equal(out.clearedCount, 0);
  assert.equal(out.clearedHasPanel, true, "Recent history panel must render cleanly when empty");
});

// 158. Large & XL font alignment and wrapping safeguards across Record, Feed, Pressing, and Settings
test("158. Large and XL font sizes apply root scale, un-truncate titles, and keep Record, Feed, and Visual Surface controls wrapping cleanly without overflow", () => {
  assert.ok(INDEX_HTML.includes('html[data-font-size="large"]'), "Large root font scale rule must exist");
  assert.ok(INDEX_HTML.includes('html[data-font-size="xlarge"]'), "XL root font scale rule must exist");
  assert.ok(INDEX_HTML.includes('#story-view .eg-action-row'), "Large/XL CSS must target Record header action row");
  assert.ok(INDEX_HTML.includes('body.font-size-xlarge button'), "XL CSS must cap button width to prevent overflow");
  assert.ok(INDEX_HTML.includes('body.font-size-xlarge select'), "XL CSS must cap select width to prevent overflow");

  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    setFontSize("xlarge");
    const xlRootPx = document.documentElement.style.fontSize;
    const xlFontSize = state.fontSize;
    const xlStored = localStorage.getItem("endgroove_font_size_v1");

    ALBUMS["xl-test"] = {
      id: "xl-test",
      title: "A Very Long Album Title That Should Wrap Nicely At XL Font Size",
      artist: "An Equally Long Artist Ensemble Name",
      year: "1964",
      label: "Blue Note",
      catalogNo: "BST 84163",
      tracks: [],
      story: ["Liner notes paragraph."],
      pressing: { hallmarks: ["RVG stamped", "Ear / Plastylite P"] }
    };
    state.crateIds = ["xl-test"];
    state.activeTab = "story";
    state.selectedAlbumId = "xl-test";
    state.storySection = "pressing";
    render();
    const storyHtml = document.getElementById("app-viewport").innerHTML;

    state.activeTab = "social";
    state.socialSection = "feed";
    state.username = "emil";
    state.sharedFeed = [
      { id: "xl-p1", username: "alice", nickname: "Alice", albumId: "xl-test", type: "spin", title: "Long Feed Title", artist: "Artist Name", createdAt: Date.now() - 1000 }
    ];
    state.readFeedIds = [];
    render();
    const feedHtml = document.getElementById("app-viewport").innerHTML;

    return {
      xlRootPx,
      xlFontSize,
      xlStored,
      heroWraps: storyHtml.includes('eg-action-row flex flex-wrap items-center justify-between gap-2'),
      gradeRowWraps: storyHtml.includes('flex flex-wrap items-center justify-between gap-2') && storyHtml.includes('id="surface-play-grade-select"') && storyHtml.includes('id="surface-sleeve-grade-select"'),
      feedToolbarWraps: feedHtml.includes('id="social-feed-actions" class="flex flex-wrap items-center justify-between gap-2"') && feedHtml.includes('flex flex-wrap items-center gap-1.5 min-w-0')
    };
  })()`);

  assert.equal(res.xlFontSize, "xlarge", "Setting XL font size must update state.fontSize");
  assert.equal(res.xlRootPx, "20px", "Setting XL font size must set root font-size to 20px");
  assert.equal(res.xlStored, "xlarge", "Setting XL font size must persist xlarge in localStorage");
  assert.equal(res.heroWraps, true, "Record hero action bar must wrap cleanly at Large/XL font sizes");
  assert.equal(res.gradeRowWraps, true, "Visual Surface Check play-grade row must wrap cleanly at Large/XL font sizes");
  assert.equal(res.feedToolbarWraps, true, "Community feed toolbar must wrap cleanly at Large/XL font sizes");
});

// 159. Record Store Mode never auto-enables without a real nearby store and omits "Local Record Store" placeholder
test("159. Record Store Mode stays off when no nearby store is found and manual mode renders Record Store Mode without placeholder", async () => {
  assert.equal(INDEX_HTML.includes("Local Record Store"), false, "index.html must not contain generic 'Local Record Store' placeholder");

  const { evalInApp, ctx } = createClientHarness();
  const prevFetch = ctx.fetch;
  ctx.fetch = async (url) => {
    if (String(url).includes("/.netlify/functions/nearby-stores")) {
      return new Response(JSON.stringify({ ok: true, currentStore: null, stores: [] }), { status: 200 });
    }
    return prevFetch ? prevFetch(url) : new Response("{}", { status: 200 });
  };

  await evalInApp(`(async () => {
    canCallCloudApi = () => true;
    await lookupNearbyStoresAtCoords(26.1224, -80.1373);
  })()`);

  const afterEmptyLookup = evalInApp(`({ storeMode: state.storeMode, storeName: state.storeName, detecting: state.storeDetecting })`);
  assert.equal(afterEmptyLookup.storeMode, false, "Store Mode must stay off when no nearby record store is found");
  assert.equal(afterEmptyLookup.detecting, false, "Detecting flag must reset after empty lookup");

  const manual = evalInApp(`(() => {
    enableStoreMode({ name: "", address: "" });
    state.activeTab = "scan";
    render();
    const html = document.getElementById("app-viewport").innerHTML;
    return {
      storeMode: state.storeMode,
      storeName: state.storeName,
      showsGenericLabel: html.includes("Record Store Mode"),
      hasRenameBtn: html.includes('id="edit-store-name-btn"'),
      hasExitBtn: html.includes('id="exit-store-mode-btn"'),
      hasPlaceholder: html.includes("Local Record Store")
    };
  })()`);
  assert.equal(manual.storeMode, true);
  assert.equal(manual.storeName, "");
  assert.equal(manual.showsGenericLabel, true, "Manual Store Mode banner must read 'Record Store Mode'");
  assert.equal(manual.hasRenameBtn, true, "Manual Store Mode must keep Rename button");
  assert.equal(manual.hasExitBtn, true, "Manual Store Mode must keep Exit button");
  assert.equal(manual.hasPlaceholder, false, "Manual Store Mode must not render 'Local Record Store'");
});

test("161. Transfer Discogs Remove uses inline two-step confirmation + busy lock and iOS WKUIDelegate handles JS confirm/alert", () => {
  const recStart = INDEX_HTML.indexOf("async function reconcileTransferDiscogs(");
  const recEnd = INDEX_HTML.indexOf("function renderTransferModalHtml()");
  const recFn = INDEX_HTML.slice(recStart, recEnd);
  assert.ok(!recFn.includes("confirm("), "reconcileTransferDiscogs must not rely on window.confirm() which fails silently in iOS WKWebView");
  assert.ok(recFn.includes("state.confirmTransferRemoveId = transferId;"), "Remove from Discogs should trigger inline two-step confirmation");
  assert.ok(recFn.includes("state.transferReconcileBusy[busyKey] = true;"), "reconcileTransferDiscogs should guard against double-taps with transferReconcileBusy");
  assert.ok(recFn.includes('action: "identity"'), "reconcileTransferDiscogs should auto-resolve missing Discogs username via identity");
  assert.ok(recFn.includes("if (!cloudUpdated)"), "reconcileTransferDiscogs should still update local transfer state if cloud reconcile lags");

  const swift = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveWebView.swift"), "utf8");
  assert.ok(swift.includes("runJavaScriptConfirmPanelWithMessage"), "EndgrooveWebView.swift WKUIDelegate must implement runJavaScriptConfirmPanelWithMessage");
  assert.ok(swift.includes("runJavaScriptAlertPanelWithMessage"), "EndgrooveWebView.swift WKUIDelegate must implement runJavaScriptAlertPanelWithMessage");

  const { evalInApp } = createClientHarness();
  const step1Html = evalInApp(`(() => {
    state.username = "alice";
    state.currentUser = "alice";
    state.activeTab = "social";
    state.socialSection = "transfers";
    state.confirmTransferRemoveId = null;
    state.transfers = [{
      id: "xfer_confirm_1",
      type: "offer",
      initiator: "alice",
      fromUser: "alice",
      toUser: "bob",
      albumId: "kob-1",
      albumSnapshot: { id: "kob-1", title: "Kind of Blue", artist: "Miles Davis", discogs: { releaseId: "249504" } },
      releaseId: "249504",
      status: "accepted",
      discogsRemovalStatus: "pending",
      discogsAddStatus: "pending"
    }];
    reconcileTransferDiscogs("xfer_confirm_1", "remove", false, false);
    return document.getElementById("app-viewport").innerHTML;
  })()`);
  assert.ok(step1Html.includes("Confirm Remove"), "First tap on Remove from Discogs should show inline Confirm Remove button");
  assert.ok(step1Html.includes("transfer-cancel-remove-btn"), "Inline confirmation should include a Cancel button");
});

test("162. Swipe-left Remove across Shelf/Wantlist/Recent, Shelf Media/Sleeve selects, and 3-way merge Discogs condition sync", () => {
  const { evalInApp } = createClientHarness();

  // 1. Verify 3-way merge algorithm across all 5 cases
  const mergeCases = evalInApp(`(() => ({
    noop: mergeConditionThreeWay("VG+", "VG+", "VG+"),
    pullRemote: mergeConditionThreeWay("VG", "NM", "VG"),
    pushLocal: mergeConditionThreeWay("NM", "VG", "VG"),
    conflictBothNonEmpty: mergeConditionThreeWay("VG+", "G+", "VG"),
    conflictLocalEmpty: mergeConditionThreeWay("", "VG+", "VG")
  }))()`);
  assert.equal(mergeCases.noop.action, "noop");
  assert.equal(mergeCases.noop.value, "VG+");
  assert.equal(mergeCases.pullRemote.action, "pull");
  assert.equal(mergeCases.pullRemote.value, "NM");
  assert.equal(mergeCases.pullRemote.newBase, "NM");
  assert.equal(mergeCases.pushLocal.action, "push");
  assert.equal(mergeCases.pushLocal.value, "NM");
  assert.equal(mergeCases.conflictBothNonEmpty.action, "push");
  assert.equal(mergeCases.conflictBothNonEmpty.value, "VG+");
  assert.equal(mergeCases.conflictBothNonEmpty.conflict, true);
  assert.equal(mergeCases.conflictLocalEmpty.action, "pull");
  assert.equal(mergeCases.conflictLocalEmpty.value, "VG+");

  // 2. Verify Shelf Media/Sleeve selects + swipe-left Remove on Shelf, Wantlist, Recent
  const uiChecks = evalInApp(`(() => {
    const alb = { id: "alb_swipe_1", title: "Blue Train", artist: "John Coltrane", year: "1957", cover: "https://example.com/bt.jpg", discogs: { releaseId: "12345" } };
    ALBUMS[alb.id] = alb;
    state.crateIds = [alb.id];
    state.wantlistIds = [alb.id];
    state.recentHistory = [{ id: alb.id, title: alb.title, artist: alb.artist, year: alb.year, cover: alb.cover, viewedAt: Date.now() }];
    state.activeTab = "crate";
    state.crateViewMode = "list";

    // Set condition locally while disconnected -> saves local grade and preserves empty base for future 3-way push
    setAlbumCondition(alb.id, { media: "NM", sleeve: "VG+", autoSync: false });
    const gAfterSet = loadVinylGradesStore()[alb.id];

    // Reconcile against unchanged Discogs remote ("") -> should queue push!
    const recPush = reconcileAlbumConditionThreeWay(alb.id, "", "");

    // Now simulate Discogs updated remotely after base was synced to NM/VG+
    const gStore = loadVinylGradesStore();
    gStore[alb.id].discogsBaseMedia = "NM";
    gStore[alb.id].discogsBaseSleeve = "VG+";
    saveVinylGradesStore(gStore);
    const recPull = reconcileAlbumConditionThreeWay(alb.id, "Very Good Plus (VG+)", "Near Mint (NM or M-)");
    const gAfterPull = loadVinylGradesStore()[alb.id];

    state.shelfSection = "shelf";
    render();
    const shelfHtml = document.getElementById("app-viewport").innerHTML;

    state.shelfSection = "wantlist";
    render();
    const wantlistHtml = document.getElementById("app-viewport").innerHTML;

    state.shelfSection = "recent";
    render();
    const recentHtml = document.getElementById("app-viewport").innerHTML;

    removeRecentRecordView(alb.id);
    const recentCountAfterRemove = state.recentHistory.length;

    return { gAfterSet, recPush, recPull, gAfterPull, shelfHtml, wantlistHtml, recentHtml, recentCountAfterRemove };
  })()`);

  assert.equal(uiChecks.gAfterSet.playGrade, "NM");
  assert.equal(uiChecks.gAfterSet.sleeveGrade, "VG+");
  assert.equal(uiChecks.recPush.needsPush, true, "Local edit ahead of Discogs base must queue push");
  assert.equal(uiChecks.recPull.pulled, true, "Remote Discogs edit ahead of base must pull locally");
  assert.equal(uiChecks.gAfterPull.playGrade, "VG+");
  assert.equal(uiChecks.gAfterPull.sleeveGrade, "NM");
  assert.equal(uiChecks.gAfterPull.discogsBaseMedia, "VG+");
  assert.equal(uiChecks.gAfterPull.discogsBaseSleeve, "NM");

  assert.ok(uiChecks.shelfHtml.includes('data-shelf-media-grade="alb_swipe_1"'), "Shelf card should render Media condition selector");
  assert.ok(uiChecks.shelfHtml.includes('data-shelf-sleeve-grade="alb_swipe_1"'), "Shelf card should render Sleeve condition selector");
  assert.ok(uiChecks.shelfHtml.includes('data-swipe-remove-list="shelf"'), "Shelf card should include swipe-left Remove action");
  assert.ok(uiChecks.wantlistHtml.includes('data-swipe-remove-list="wantlist"'), "Wantlist card should include swipe-left Remove action");
  assert.ok(uiChecks.recentHtml.includes('data-swipe-remove-list="recent"'), "Recent card should include swipe-left Remove action");
  assert.equal(uiChecks.recentCountAfterRemove, 0, "removeRecentRecordView should remove the swiped item from Recent history");
});

test("163. Records tab merges Record & My Shelf, Back button returns to originating Lookup/Records tab, Lookup button renamed, and Shelf summary only in Shelf subtab", () => {
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    const alb = { id: "alb_nav_1", title: "Time Out", artist: "Dave Brubeck", year: "1959", cover: "https://example.com/to.jpg", label: "Columbia", catalogNo: "CL 1397", genre: "Jazz", story: ["Classic."], tracks: [], personnel: [], sessionFacts: [], bestPressings: [], similarAlbums: [], ratings: { historic: { score: 9.5, note: "" }, audiophile: { score: 9.0, note: "" } }, pressing: { editionName: "1st", runoutSample: "", catalog: "CL 1397", country: "US", plants: "", hallmarks: [], marketRange: "", versionsCount: "1" }, discogs: { releaseId: "999" } };
    ALBUMS[alb.id] = alb;
    state.crateIds = [alb.id];

    // 1. Open from Lookup (scan) -> Back button shows Lookup
    state.activeTab = "scan";
    openAlbumStory(alb.id);
    const fromScanHtml = document.getElementById("app-viewport").innerHTML;
    const originFromScan = state.storyOriginTab;

    // 2. Open from Records (crate) -> Back button shows Records
    state.activeTab = "crate";
    openAlbumStory(alb.id);
    const fromCrateHtml = document.getElementById("app-viewport").innerHTML;
    const originFromCrate = state.storyOriginTab;

    // 3. Check Records view subtabs: Shelf summary appears ONLY on Shelf subtab, and CTA says Lookup
    state.activeTab = "crate";
    state.shelfSection = "shelf";
    render();
    const shelfSubtabHtml = document.getElementById("app-viewport").innerHTML;

    state.shelfSection = "wantlist";
    render();
    const wantlistSubtabHtml = document.getElementById("app-viewport").innerHTML;

    state.shelfSection = "recent";
    render();
    const recentSubtabHtml = document.getElementById("app-viewport").innerHTML;

    return { originFromScan, fromScanHtml, originFromCrate, fromCrateHtml, shelfSubtabHtml, wantlistSubtabHtml, recentSubtabHtml };
  })()`);

  assert.equal(res.originFromScan, "scan");
  assert.ok(res.fromScanHtml.includes('id="back-to-scan"') && res.fromScanHtml.includes("<span>Lookup</span>"), "Record opened from Lookup should show Lookup back button");
  assert.equal(res.originFromCrate, "crate");
  assert.ok(res.fromCrateHtml.includes('id="back-to-scan"') && res.fromCrateHtml.includes("<span>Records</span>"), "Record opened from Records should show Records back button");
  assert.ok(!res.shelfSubtabHtml.includes('id="crate-go-scan"'), "Redundant Lookup button is removed from the Records header");
  assert.ok(!res.shelfSubtabHtml.includes('id="shelf-summary-line"'), "Standalone shelf-summary-line removed in favor of combined bars");
  assert.ok(!res.wantlistSubtabHtml.includes('id="shelf-crates-count-btn"'), "Wantlist subtab must not show Shelf crates count pill");
  assert.ok(!res.recentSubtabHtml.includes('id="shelf-crates-count-btn"'), "Recent subtab must not show Shelf crates count pill");
});

test("164. v0.1.79 unified record lists, state-aware Record View pills, Pressing+Discogs merge, Creators rename, active-only retailers, purchase price tracking, cross-device persistence, and blur/account cleanup", async () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });

  // 1. Merged Pressing + Discogs into 4-way segmented control + Creators rename + no top blur
  const storyHtml = evalInApp(`(() => {
    state.selectedAlbumId = "kind-of-blue";
    state.activeTab = "story";
    state.storySection = "pressing";
    return renderStoryView();
  })()`);
  assert.ok(storyHtml.includes("Creators"), "Who Plays must be renamed to Creators");
  assert.ok(!storyHtml.includes("Who Plays"), "Old Who Plays label must be gone");
  assert.ok(storyHtml.includes("grid-cols-4"), "Segmented control must be 4-way (Pressing | Story | Creators | Tracks)");
  assert.ok(storyHtml.includes('id="pressing-discogs-card"'), "Discogs card must be merged inside Pressing tab");
  assert.ok(!storyHtml.includes('data-story-section="discogs"'), "Standalone Discogs segment button must be removed");
  assert.ok(!storyHtml.includes("bg-[#0c0c0f]/95 backdrop-blur-md"), "Top sticky segmented bar must not be blurred");

  // 2. State-aware Record View action pills
  const notOwnedPills = evalInApp(`(() => {
    state.crateIds = [];
    state.wantlistIds = [];
    state.discogsCollectionIds = [];
    state.transfers = [];
    state.selectedAlbumId = "kind-of-blue";
    return renderStoryView();
  })()`);
  assert.ok(notOwnedPills.includes("Add to Shelf"), "Unowned record shows Add to Shelf pill");
  assert.ok(notOwnedPills.includes("Add to Discogs"), "Unsynced record shows Add to Discogs pill");
  assert.ok(notOwnedPills.includes("Add to Wantlist"), "Unwanted record shows Add to Wantlist pill");
  assert.ok(notOwnedPills.includes("Just Bought"), "Record View shows Just Bought pill");

  const transferPills = evalInApp(`(() => {
    state.authUser = { handle: "alice", username: "alice", nickname: "Alice" };
    state.username = "alice";
    state.crateIds = ["kind-of-blue"];
    state.transfers = [{
      id: "tr_in_1",
      albumId: "kind-of-blue",
      type: "offer",
      fromUser: "bob",
      toUser: "alice",
      initiator: "bob",
      status: "pending",
      albumSnapshot: { title: "Kind of Blue", artist: "Miles Davis" }
    }];
    state.selectedAlbumId = "kind-of-blue";
    return renderStoryView();
  })()`);
  assert.ok(transferPills.includes("Accept Transfer"), "Incoming pending transfer shows Accept Transfer pill");

  const cancelPills = evalInApp(`(() => {
    state.transfers = [{
      id: "tr_out_1",
      albumId: "kind-of-blue",
      type: "offer",
      fromUser: "alice",
      toUser: "bob",
      initiator: "alice",
      status: "pending",
      albumSnapshot: { title: "Kind of Blue", artist: "Miles Davis" }
    }];
    return renderStoryView();
  })()`);
  assert.ok(cancelPills.includes("Cancel Transfer"), "Outgoing pending transfer shows Cancel Transfer pill");

  // 3. Purchase price tracking + Store Mode sticker scan & Just Bought button
  const storeHtml = evalInApp(`(() => {
    state.storeMode = true;
    state.storeName = "Amoeba SF";
    setAlbumPurchaseInfo("kind-of-blue", { price: 32.5, source: "store", storeName: "Amoeba SF" });
    return renderStoryView();
  })()`);
  assert.ok(storeHtml.includes('id="store-scan-sticker-btn"'), "Store Mode includes Scan Price Sticker button");
  assert.ok(storeHtml.includes('id="store-just-bought-btn"'), "Store Mode includes Just Bought button");
  assert.ok(storeHtml.includes("Paid $32.50"), "Recorded purchase price displays in Record View");

  // 4. Unified record lists
  const shelfHtml = evalInApp(`(() => {
    state.shelfSection = "shelf";
    state.crateIds = ["kind-of-blue"];
    return renderCrateView();
  })()`);
  assert.ok(!shelfHtml.includes('id="account-sign-in-btn"') && !shelfHtml.includes("Cloud Shelf Profile"), "User account control must not appear in Shelf view");

  const wantHtml = evalInApp(`(() => {
    state.shelfSection = "wantlist";
    state.wantlistIds = ["kind-of-blue"];
    state.selectedWantlistIds = ["kind-of-blue"];
    return renderCrateView();
  })()`);
  assert.ok(wantHtml.includes('id="wantlist-select-all-btn"'), "Wantlist has Select All");
  assert.ok(wantHtml.includes('id="toggle-wantlist-bulk-edit-btn"'), "Wantlist shows Bulk button when selected");
  assert.ok(!wantHtml.includes('data-shelf-media-grade="kind-of-blue"'), "Wantlist omits Media condition selector");
  assert.ok(wantHtml.includes('data-share-crate-album="kind-of-blue"'), "Wantlist has Share button");
  assert.ok(wantHtml.includes('data-remove-wantlist="kind-of-blue"') && wantHtml.includes("trash-2"), "Wantlist uses trash icon delete");

  const recentHtml = evalInApp(`(() => {
    state.shelfSection = "recent";
    state.recentHistory = [{ id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", viewedAt: Date.now() }];
    state.selectedRecentIds = ["kind-of-blue"];
    return renderCrateView();
  })()`);
  assert.ok(recentHtml.includes('id="recent-select-all-btn"'), "Recent has Select All");
  assert.ok(recentHtml.includes('id="toggle-recent-bulk-edit-btn"'), "Recent shows Bulk button when selected");
  assert.ok(recentHtml.includes('data-remove-recent="kind-of-blue"'), "Recent has trash icon delete");
  assert.ok(!recentHtml.includes(">Open</button>"), "Recent removes verbal Open button");

  const transfersHtml = evalInApp(`(() => {
    state.socialSection = "transfers";
    state.selectedTransferIds = ["tr_out_1"];
    return renderSocialView();
  })()`);
  assert.ok(transfersHtml.includes('id="toggle-transfer-filters-btn"'), "Transfers has Filter button");
  assert.ok(transfersHtml.includes('id="transfer-select-all-btn"'), "Transfers has Select All");
  assert.ok(transfersHtml.includes('id="toggle-transfer-bulk-edit-btn"'), "Transfers shows Bulk button when selected");
  assert.ok(transfersHtml.includes('data-transfer-view="crate"'), "Transfers has 3D View toggle");
  assert.ok(transfersHtml.includes('data-swipe-list="transfers"'), "Transfers has swipe-left Remove");
  assert.ok(transfersHtml.includes('data-remove-transfer="tr_out_1"'), "Transfers has trash icon delete");
  assert.ok(transfersHtml.includes('data-open-transfer-album="tr_out_1"'), "Transfers items tap to open Record View");

  // 5. Settings full retailers list + custom retailer add
  const settingsHtml = evalInApp(`(() => {
    addCustomRetailer("Plaid Room", "https://www.plaidroomrecords.com/search?q={query}");
    return renderSettingsView();
  })()`);
  assert.ok(settingsHtml.includes('id="settings-retailers-card"'), "Settings includes Online Vinyl Retailers card");
  assert.ok(settingsHtml.includes("Plaid Room"), "Custom retailer appears in Settings");

  // 6. Cross-device persistence in shelf.mjs & transfers.mjs delete action
  const { handleShelfRequest } = await import("../netlify/functions/shelf.mjs");
  const { handleTransfersRequest } = await import("../netlify/functions/transfers.mjs");
  const mem = new Map();
  const mockStore = {
    async get(k) { return mem.has(k) ? mem.get(k) : null; },
    async setJSON(k, v) { mem.set(k, v); }
  };
  const putRes = await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=alice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      crateIds: ["kind-of-blue"],
      wantlistIds: ["kind-of-blue"],
      recentHistory: [{ id: "kind-of-blue", title: "Kind of Blue", viewedAt: 1700000000000 }],
      albumPurchaseInfo: { "kind-of-blue": { price: 32.5, source: "store" } },
      retailersConfig: [{ id: "turntablelab", name: "Turntable Lab", enabled: true }],
      vinylGrades: { "kind-of-blue": { playGrade: "NM", sleeveGrade: "VG+" } }
    })
  }), { store: mockStore });
  assert.equal(putRes.status, 200);
  const getRes = await handleShelfRequest(new Request("https://endgroove.netlify.app/.netlify/functions/shelf?user=alice"), { store: mockStore });
  const synced = await getRes.json();
  assert.equal(synced.recentHistory.length, 1, "shelf.mjs persists recentHistory across devices");
  assert.equal(synced.albumPurchaseInfo["kind-of-blue"].price, 32.5, "shelf.mjs persists albumPurchaseInfo across devices");
  assert.equal(synced.retailersConfig.length, 1, "shelf.mjs persists retailersConfig across devices");
  assert.equal(synced.vinylGrades["kind-of-blue"].playGrade, "NM", "shelf.mjs persists vinylGrades across devices");

  const trMem = new Map([["all_transfers", [{ id: "t1", fromUser: "alice", toUser: "bob" }, { id: "t2", fromUser: "alice", toUser: "bob" }]]]);
  const trStore = { async get(k) { return trMem.get(k) || null; }, async setJSON(k, v) { trMem.set(k, v); } };
  const delRes = await handleTransfersRequest(new Request("https://endgroove.netlify.app/.netlify/functions/transfers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "delete", user: "alice", transferId: "t1" })
  }), { transferStore: trStore, shelfStore: mockStore });
  const delData = await delRes.json();
  assert.equal(delData.ok, true);
  assert.equal(delData.transfers.length, 1, "transfers.mjs deletes transfer across devices");

  // 7. iOS WebView disables iOS 26 topEdgeEffect blur
  const swiftSrc = fs.readFileSync(path.join(ROOT, "ios/Endgroove/EndgrooveWebView.swift"), "utf8");
  assert.ok(swiftSrc.includes("topEdgeEffect.isHidden = true"), "EndgrooveWebView.swift disables iOS 26 top edge blur");
});

test("165. 3D View shows only records matching the current filtered list in exact list order and caption line taps open Record View without Open Record button", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  const res = evalInApp(`(() => {
    const thirdId = ALBUM_ORDER.find(id => id !== "kind-of-blue" && id !== "abbey-road");
    state.crateIds = ["kind-of-blue", "abbey-road", thirdId];
    state.wantlistIds = [thirdId];
    state.recentHistory = [
      { id: "abbey-road", title: "Abbey Road", artist: "The Beatles", viewedAt: Date.now() },
      { id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", viewedAt: Date.now() - 1000 }
    ];
    state.crateViewMode = "crate";
    state.shelfSection = "wantlist";
    renderCrateView();
    const wantFlow = (state._activeFlowAlbums || []).map(a => a.id);

    state.shelfSection = "recent";
    renderCrateView();
    const recentFlow = (state._activeFlowAlbums || []).map(a => a.id);

    state.shelfSection = "shelf";
    state.crateQuery = "abbey";
    const shelfCrateHtml = renderCrateView();
    const filteredShelfFlow = (state._activeFlowAlbums || []).map(a => a.id);
    applyCrateFlowIndex(0, state._activeFlowAlbums);
    const captionOpenId = document.getElementById("shelf-crate-caption").dataset.openRecord;

    return { thirdId, wantFlow, recentFlow, filteredShelfFlow, shelfCrateHtml, captionOpenId };
  })()`);
  assert.deepEqual([...res.wantFlow], [res.thirdId], "Wantlist 3D view shows only wantlist records");
  assert.deepEqual([...res.recentFlow], ["abbey-road", "kind-of-blue"], "Recent 3D view preserves exact recent order");
  assert.deepEqual([...res.filteredShelfFlow], ["abbey-road"], "Filtered Shelf 3D view shows only matching records");
  assert.ok(!res.shelfCrateHtml.includes('id="shelf-crate-open-btn"'), "Open Record button must be removed from 3D view caption");
  assert.ok(res.shelfCrateHtml.includes('id="shelf-crate-caption" data-open-record="abbey-road"'), "3D view caption carries active record id");
  assert.equal(res.captionOpenId, "abbey-road", "applyCrateFlowIndex updates caption data-open-record");
  assert.ok(!INDEX_HTML.includes('id="shelf-crate-open-btn"'), "shelf-crate-open-btn removed from HTML");
  assert.ok(!INDEX_HTML.includes('id="friend-shelf-crate-open-btn"'), "friend-shelf-crate-open-btn removed from HTML");
  assert.ok(INDEX_HTML.includes('shelfCaptionEl.addEventListener("click"'), "3D view caption click opens Record View");
  assert.ok(INDEX_HTML.includes('friendCaptionEl.addEventListener("click"'), "Friend 3D view caption click opens Record View");
});

test("166. v0.1.82 nav bar icons hotfix (#crate-badge null guard) and combined Discogs pill + Select All/Crates bar", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  const res = evalInApp(`(() => {
    const origGet = document.getElementById;
    document.getElementById = (id) => (id === "crate-badge" ? null : origGet(id));
    let calls = 0;
    window.lucide = { createIcons: () => { calls++; } };
    state.discogsUsername = "emil";
    state.discogsToken = "tok_123";
    state.crateIds = ["kind-of-blue", "abbey-road"];
    state.discogsCollectionIds = ["kind-of-blue"];
    state.crates = [{ id: "c1", name: "Jazz" }, { id: "c2", name: "Rock" }];
    state.shelfSection = "shelf";
    state.crateViewMode = "list";
    state.activeTab = "crate";
    render();
    const shelfHtml = renderCrateView();
    state.crateIds = [];
    render();
    document.getElementById = origGet;
    return { calls, shelfHtml };
  })()`);
  assert.equal(res.calls, 2, "render() must complete and call lucide.createIcons() when #crate-badge is null");
  assert.ok(res.shelfHtml.includes("Sync Discogs (1)"), "Unified Sync Discogs button shows synced count");
  assert.ok(!res.shelfHtml.includes('id="crate-import-discogs-btn"') && res.shelfHtml.includes('id="shelf-sync-discogs-btn"'), "Duplicate top Discogs button removed; unified Sync Discogs button remains");
  assert.ok(res.shelfHtml.includes('id="shelf-crates-count-btn"') && res.shelfHtml.includes("2 crates"), "Select All row includes combined Y crates pill");
  assert.ok(!res.shelfHtml.includes('id="shelf-summary-line"'), "Standalone shelf summary line is removed");
  assert.ok(!INDEX_HTML.includes('id="digging-sessions-card"'), "Recent Digging Sessions section is removed");
});

test("167. v0.1.84 Wantlist origin badges & filters (Scanned, Scanned in Store, From Discogs), no condition/genre in Wantlist, and Shelf library icon", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  const res = evalInApp(`(() => {
    state.wantlistIds = [];
    state.wantlistMeta = {};
    state.storeSessions = [];
    state.storeMode = false;
    state.storeName = "";

    // 1. Regular scan (not in store)
    ALBUMS["kind-of-blue"].fromScan = true;
    ALBUMS["kind-of-blue"].scannedInStore = false;
    toggleWantlist("kind-of-blue", { forceAdd: true });

    // 2. Scanned in store
    state.storeMode = true;
    state.storeName = "Newbury Comics";
    ALBUMS["abbey-road"].fromScan = true;
    ALBUMS["abbey-road"].scannedInStore = true;
    ALBUMS["abbey-road"].scannedStoreName = "Newbury Comics";
    toggleWantlist("abbey-road", { forceAdd: true });
    state.storeMode = false;
    state.storeName = "";

    // 3. Imported from Discogs
    state.wantlistIds.push("rumours");
    state.wantlistMeta["rumours"] = { addedAt: Date.now(), fromDiscogs: true, discogsSynced: true, discogsReleaseId: "999" };

    state.shelfSection = "wantlist";
    state.crateViewMode = "list";
    state.showShelfFilters = true;
    state.showWantlistBulkEdit = true;
    state.wantlistStoreFilter = "all";
    const allHtml = renderCrateView();

    state.wantlistStoreFilter = "scan";
    const scanHtml = renderCrateView();

    state.wantlistStoreFilter = "spotted";
    const storeHtml = renderCrateView();

    state.wantlistStoreFilter = "discogs";
    const discogsHtml = renderCrateView();

    return {
      allHtml,
      scanHtml,
      storeHtml,
      discogsHtml,
      origScan: getWantlistOrigin("kind-of-blue"),
      origStore: getWantlistOrigin("abbey-road"),
      origDiscogs: getWantlistOrigin("rumours")
    };
  })()`);

  // Origin resolution
  assert.equal(res.origScan.fromScan, true);
  assert.equal(res.origScan.scannedInStore, false);
  assert.equal(res.origStore.fromScan, true);
  assert.equal(res.origStore.scannedInStore, true);
  assert.equal(res.origStore.storeName, "Newbury Comics");
  assert.equal(res.origDiscogs.fromDiscogs, true);

  // Badges in Wantlist
  assert.ok(res.allHtml.includes("Scanned in Store · Newbury Comics"), "Shows Scanned in Store badge with store name");
  assert.ok(res.allHtml.includes("From Discogs"), "Shows From Discogs badge");
  assert.ok(res.allHtml.includes('data-lucide="camera"') && res.allHtml.includes("<span>Scanned"), "Shows Scanned badge for non-store scan");

  // Filter chips work
  assert.ok(res.scanHtml.includes("Kind of Blue") && res.scanHtml.includes("Abbey Road") && !res.scanHtml.includes("Rumours"), "Scanned filter shows only scanned records");
  assert.ok(res.storeHtml.includes("Abbey Road") && !res.storeHtml.includes("Kind of Blue") && !res.storeHtml.includes("Rumours"), "Scanned in Store filter shows only in-store scans");
  assert.ok(res.discogsHtml.includes("Rumours") && !res.discogsHtml.includes("Kind of Blue"), "From Discogs filter shows Discogs records");

  // Condition selectors and genre pill removed from Wantlist
  assert.ok(!res.allHtml.includes("data-shelf-media-grade="), "Wantlist cards must not include Media condition select");
  assert.ok(!res.allHtml.includes("data-shelf-sleeve-grade="), "Wantlist cards must not include Sleeve condition select");
  assert.ok(!res.allHtml.includes('id="wantlist-bulk-genre-input"'), "Wantlist bulk edit must not include genre input");
  assert.ok(!res.allHtml.includes('id="wantlist-bulk-cond-select"'), "Wantlist bulk edit must not include condition select");

  // Shelf bottom nav uses standing-records library icon and Shelf header uses unified Scope Switcher
  assert.ok(/data-tab="crate"[^>]*>[\s\S]*?data-lucide="library"/.test(INDEX_HTML), "Shelf bottom nav tab uses standing-records library icon");
  assert.ok(res.allHtml.includes('id="shelf-scope-switcher-btn"') && !res.allHtml.includes('id="shelf-section-toggle"'),
    "Shelf header uses unified Scope Switcher instead of duplicate legacy section toggle");
});

test("168. v0.1.84 Split Filter and Sort with unified Filter | Sort | List View | 3D View toolbar across Shelf, Wantlist, Recent, and Transfers", () => {
  const { evalInApp } = createClientHarness({ seedTestFixtures: true });
  const res = evalInApp(`(() => {
    state.authAccount = { id: "acc-emil", username: "emil", email: "emil@example.com" };
    state.activeUser = "emil";
    state.username = "emil";
    state.currentUser = "emil";
    state.crateIds = ["kind-of-blue", "abbey-road"];
    state.wantlistIds = ["kind-of-blue", "abbey-road"];
    state.wantlistMeta = {
      "kind-of-blue": { addedAt: 1000, fromScan: true },
      "abbey-road": { addedAt: 2000, fromDiscogs: true }
    };
    const nowTs = Date.now();
    state.recentHistory = [
      { id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", year: "1959", viewedAt: nowTs - 2000 },
      { id: "abbey-road", title: "Abbey Road", artist: "The Beatles", year: "1969", viewedAt: nowTs - 1000 }
    ];
    state.transfers = [
      { id: "tr1", albumId: "kind-of-blue", fromUser: "emil", toUser: "alex", status: "pending", updatedAt: "2026-12-28T00:00:00Z", albumSnapshot: { title: "Kind of Blue", artist: "Miles Davis" } },
      { id: "tr2", albumId: "abbey-road", fromUser: "alex", toUser: "emil", status: "accepted", updatedAt: "2026-12-29T00:00:00Z", albumSnapshot: { title: "Abbey Road", artist: "The Beatles" } }
    ];

    // Shelf: Filter open, Sort closed
    state.shelfSection = "shelf";
    state.showShelfFilters = true;
    state.showShelfSort = false;
    const shelfFilterOnly = renderCrateView();

    // Shelf: Sort open, Filter closed
    state.showShelfFilters = false;
    state.showShelfSort = true;
    const shelfSortOnly = renderCrateView();

    // Wantlist: Sort by title asc
    state.shelfSection = "wantlist";
    state.wantlistSortBy = "title";
    state.wantlistSortDir = "asc";
    const wantSortHtml = renderCrateView();

    // Recent: Sort by artist asc
    state.shelfSection = "recent";
    state.recentSortBy = "artist";
    state.recentSortDir = "asc";
    const recentSortHtml = renderCrateView();

    // Transfers: Sort open
    state.socialSection = "transfers";
    state.showTransferFilters = false;
    state.showTransferSort = true;
    state.transferSortBy = "title";
    state.transferSortDir = "asc";
    const transferSortHtml = renderSocialView();

    return { shelfFilterOnly, shelfSortOnly, wantSortHtml, recentSortHtml, transferSortHtml };
  })()`);

  // Unified 4-button toolbar on all 4 lists
  for (const [label, html] of [
    ["Shelf", res.shelfFilterOnly],
    ["Wantlist", res.wantSortHtml],
    ["Recent", res.recentSortHtml],
    ["Transfers", res.transferSortHtml]
  ]) {
    assert.ok(html.includes("list-filter-sort-group"), `${label} groups Filter & Sort separately`);
    assert.ok(html.includes("list-view-toggle-group"), `${label} visually separates List/3D toggle`);
    assert.ok(html.includes(">Filter<"), `${label} has Filter button`);
    assert.ok(html.includes(">Sort<"), `${label} has Sort button`);
    assert.ok(!html.includes('id="toggle-shelf-select-btn"') && !html.includes('id="toggle-transfer-select-btn"'), `${label} omits toolbar Select button`);
    assert.ok(html.includes(">List View<"), `${label} has List View button`);
    assert.ok(html.includes(">3D View<"), `${label} has 3D View button`);
  }

  // Split Filter vs Sort on Shelf
  assert.ok(res.shelfFilterOnly.includes('id="shelf-genre-filter"') && !res.shelfFilterOnly.includes('id="shelf-sort-select"'), "Shelf Filter panel excludes Sort controls");
  assert.ok(res.shelfSortOnly.includes('id="shelf-sort-select"') && !res.shelfSortOnly.includes('id="shelf-genre-filter"'), "Shelf Sort panel excludes Filter controls");

  // Wantlist, Recent, Transfers Sort panels & ordering
  assert.ok(res.wantSortHtml.includes('id="wantlist-sort-select"'), "Wantlist renders Sort panel");
  assert.ok(res.wantSortHtml.indexOf("Abbey Road") < res.wantSortHtml.indexOf("Kind of Blue"), "Wantlist sorts by title asc");
  assert.ok(res.recentSortHtml.includes('id="recent-sort-select"'), "Recent renders Sort panel");
  assert.ok(res.recentSortHtml.indexOf("Miles Davis") < res.recentSortHtml.indexOf("The Beatles"), "Recent sorts by artist asc");
  assert.ok(res.transferSortHtml.includes('id="transfer-sort-select"'), "Transfers renders Sort panel");
  assert.ok(res.transferSortHtml.indexOf("Abbey Road") < res.transferSortHtml.indexOf("Kind of Blue"), "Transfers sorts by title asc");
  assert.ok(!res.recentSortHtml.includes('id="recent-clear-history-btn"'), "Recent omits standalone Clear button in favor of Bulk Edit");
});

test("169. v0.1.84 Select mode with list-specific actions, bulk & single Transfer, bulk Condition, and Record View Condition/Crate/Remove controls", async () => {
  const mockTransfers = [];
  const { evalInApp } = createClientHarness({
    seedTestFixtures: true,
    fetchHandler: async (url, opts) => {
      if (String(url).includes("/.netlify/functions/transfers")) {
        const body = JSON.parse(opts.body || "{}");
        const ticket = {
          id: `tr_${mockTransfers.length + 1}`,
          type: body.type,
          fromUser: body.initiator,
          toUser: body.counterparty,
          albumId: body.album && body.album.id,
          albumSnapshot: body.album,
          status: "pending"
        };
        mockTransfers.push(ticket);
        return { ok: true, status: 200, json: async () => ({ ok: true, transfer: ticket, transfers: [...mockTransfers] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });
  const res = await evalInApp(`(async () => {
    state.username = "emil";
    state.currentUser = "emil";
    state.crateIds = ["kind-of-blue", "abbey-road"];
    state.wantlistIds = ["rumours", "abbey-road"];
    const nowTs = Date.now();
    state.recentHistory = [
      { id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", year: "1959", viewedAt: nowTs - 2000 },
      { id: "rumours", title: "Rumours", artist: "Fleetwood Mac", year: "1977", viewedAt: nowTs - 1000 }
    ];

    // 0. Default Shelf (0 selected, saved non-default sort, panels closed) -> Filter/Sort NOT solid amber & Bulk button hidden
    state.shelfSection = "shelf";
    state.showShelfFilters = false;
    state.showShelfSort = false;
    state.crateSortBy = "artist";
    state.selectedCrateIds = [];
    const shelfDefaultHtml = renderCrateView();

    // 1. Shelf with 2 selected + Bulk panel open -> Discogs, Transfer, Crate, Condition, Rating, Remove
    state.selectedCrateIds = ["kind-of-blue", "abbey-road"];
    state.showBulkEditPanel = true;
    const shelfSelHtml = renderCrateView();

    // Apply bulk condition edit on selected Shelf items
    bulkEditShelfAlbums(["kind-of-blue", "abbey-road"], { mediaCond: "NM", sleeveCond: "VG+" });
    const gradesAfterBulk = loadVinylGradesStore();

    // Bulk Transfer modal with 2 selected records -> creates 2 pending transfers
    openTransferModal({ type: "offer", albumIds: ["kind-of-blue", "abbey-road"], targetUser: "jazzcat" });
    const bulkModalHtml = renderTransferModalHtml();
    await submitTransferRequest();
    const createdTransfersCount = (state.transfers || []).filter(tr => tr.toUser === "jazzcat").length;

    // 2. Wantlist: 0 selected hides Bulk button; 2 selected shows Add to Shelf & Remove
    state.shelfSection = "wantlist";
    state.selectedWantlistIds = [];
    const wantEmptySelHtml = renderCrateView();
    state.selectedWantlistIds = ["rumours", "abbey-road"];
    state.showWantlistBulkEdit = true;
    const wantSelHtml = renderCrateView();

    // 3. Recent: 0 selected hides Bulk button; 2 selected shows Add to Wantlist & Remove
    state.shelfSection = "recent";
    state.selectedRecentIds = [];
    const recentEmptySelHtml = renderCrateView();
    state.selectedRecentIds = ["kind-of-blue", "rumours"];
    state.showRecentBulkEdit = true;
    const recentSelHtml = renderCrateView();

    // 4. Record View for a Shelf record -> Condition, Crate, Transfer, Remove from Shelf
    state.activeTab = "story";
    state.storyReturnTab = "crate";
    state.shelfSection = "shelf";
    state.transfers = [];
    state.selectedAlbumId = "kind-of-blue";
    state.showStoryConditionEditor = true;
    state.showStoryCrateEditor = true;
    const storyShelfHtml = renderStoryView();

    // Remove from Shelf inside Record View
    toggleCrate("kind-of-blue");
    const stillInShelf = state.crateIds.includes("kind-of-blue");

    // Record View for a Wantlist record -> Remove from Wantlist
    state.selectedAlbumId = "rumours";
    const storyWantHtml = renderStoryView();

    return {
      shelfDefaultHtml,
      shelfSelHtml,
      gradesAfterBulk,
      bulkModalHtml,
      createdTransfersCount,
      wantEmptySelHtml,
      wantSelHtml,
      recentEmptySelHtml,
      recentSelHtml,
      storyShelfHtml,
      stillInShelf,
      storyWantHtml
    };
  })()`);

  // Default Shelf: Filter & Sort panels closed (not solid amber) and Bulk button hidden when 0 selected
  assert.ok(!/id="toggle-shelf-filters-btn"[^>]*bg-amber-400/.test(res.shelfDefaultHtml), "Shelf Filter button is not solid amber when closed");
  assert.ok(!/id="toggle-shelf-sort-btn"[^>]*bg-amber-400/.test(res.shelfDefaultHtml), "Shelf Sort button is not solid amber when closed even with saved sort");
  assert.ok(!res.shelfDefaultHtml.includes('id="toggle-bulk-edit-btn"'), "Shelf hides Bulk button when 0 items are selected");
  assert.ok(!res.wantEmptySelHtml.includes('id="toggle-wantlist-bulk-edit-btn"'), "Wantlist hides Bulk button when 0 items are selected");
  assert.ok(!res.recentEmptySelHtml.includes('id="toggle-recent-bulk-edit-btn"'), "Recent hides Bulk button when 0 items are selected");

  // Shelf Bulk panel when selected
  assert.ok(res.shelfSelHtml.includes('id="bulk-add-discogs-btn"'), "Shelf Bulk panel includes Add to Discogs");
  assert.ok(res.shelfSelHtml.includes('id="bulk-shelf-transfer-btn"'), "Shelf Select includes Transfer");
  assert.ok(res.shelfSelHtml.includes('id="bulk-edit-crate-select"'), "Shelf Select includes Change Crate");
  assert.ok(res.shelfSelHtml.includes('id="bulk-edit-media-cond-select"'), "Shelf Select includes Media Condition");
  assert.ok(res.shelfSelHtml.includes('id="bulk-edit-sleeve-cond-select"'), "Shelf Select includes Sleeve Condition");
  assert.ok(res.shelfSelHtml.includes('id="bulk-remove-shelf-btn"'), "Shelf Select includes Remove");
  assert.ok(res.shelfSelHtml.includes('data-offer-transfer-album="kind-of-blue"'), "Shelf cards include single-record Transfer button");

  // Bulk condition persisted
  assert.strictEqual(res.gradesAfterBulk["kind-of-blue"].playGrade, "NM", "Bulk edit saves Media grade");
  assert.strictEqual(res.gradesAfterBulk["abbey-road"].sleeveGrade, "VG+", "Bulk edit saves Sleeve grade");

  // Bulk transfer modal & creation
  assert.ok(res.bulkModalHtml.includes("Offer 2 Records to Collector"), "Bulk Transfer modal lists multi-record count");
  assert.ok(res.bulkModalHtml.includes("Send 2 Offers"), "Bulk Transfer modal submit button shows count");
  assert.strictEqual(res.createdTransfersCount, 2, "Bulk Transfer creates 2 transfer tickets");

  // Wantlist Select mode
  assert.ok(res.wantSelHtml.includes('id="bulk-wantlist-to-shelf-btn"') && res.wantSelHtml.includes("Add to Shelf (2)"), "Wantlist Select offers Add to Shelf");
  assert.ok(res.wantSelHtml.includes('id="bulk-remove-wantlist-btn"') && res.wantSelHtml.includes("Remove (2)"), "Wantlist Select offers Remove");

  // Recent Select mode
  assert.ok(res.recentSelHtml.includes('id="bulk-recent-to-wantlist-btn"') && res.recentSelHtml.includes("Add to Wantlist (2)"), "Recent Select offers Add to Wantlist");
  assert.ok(res.recentSelHtml.includes('id="bulk-remove-recent-btn"') && res.recentSelHtml.includes("Remove (2)"), "Recent Select offers Remove");

  // Record View contextual actions
  assert.ok(res.storyShelfHtml.includes('id="story-offer-transfer-btn"'), "Record View has Transfer pill");
  assert.ok(res.storyShelfHtml.includes('id="story-condition-btn"') && res.storyShelfHtml.includes('id="story-media-grade-select"'), "Record View has Condition pill & editor");
  assert.ok(res.storyShelfHtml.includes('id="story-crate-btn"') && res.storyShelfHtml.includes('id="story-crate-select"'), "Record View has Crate pill & editor");
  assert.ok(res.storyShelfHtml.includes('id="story-remove-shelf-btn"') && res.storyShelfHtml.includes("Remove from Shelf"), "Record View has Remove from Shelf pill");
  assert.strictEqual(res.stillInShelf, false, "Remove from Shelf removes album from crateIds");
  assert.ok(res.storyWantHtml.includes('id="story-remove-wantlist-btn"') && res.storyWantHtml.includes("Remove from Wantlist"), "Record View has Remove from Wantlist pill");
});

test("170. v0.1.86: Recent two-line origin, Shelf & Wantlist Sync Discogs counts/dots, Discogs condition sync OAuth+folder fix, and Shelf transfer status badge", async () => {
  // Part A: Backend discogs.mjs update_condition generates fresh OAuth nonces per request & resolves non-1 folder_id
  const { default: discogsHandler } = await import("../netlify/functions/discogs.mjs");
  const origFetch = globalThis.fetch;
  const origKey = process.env.DISCOGS_CONSUMER_KEY;
  const origSecret = process.env.DISCOGS_CONSUMER_SECRET;
  process.env.DISCOGS_CONSUMER_KEY = "test_ck";
  process.env.DISCOGS_CONSUMER_SECRET = "test_cs";

  const capturedCalls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    capturedCalls.push({ url: u, method: opts.method || "GET", auth: opts.headers && opts.headers.Authorization });
    if (u.includes("/collection/releases/12345") && (!opts.method || opts.method === "GET")) {
      return new Response(JSON.stringify({
        releases: [{ instance_id: 998877, folder_id: 42 }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/collection/folders/42/releases/12345/instances/998877/fields/")) {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ message: "Unexpected URL " + u }), { status: 404 });
  };

  try {
    const req = new Request("http://localhost/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update_condition",
        username: "emilvinyl",
        releaseId: "12345",
        instanceId: "998877",
        oauthToken: "tok_abc",
        oauthTokenSecret: "sec_xyz",
        mediaCondition: "Near Mint (NM or M-)",
        sleeveCondition: "Very Good Plus (VG+)"
      })
    });
    const resp = await discogsHandler(req);
    const body = await resp.json();
    assert.strictEqual(resp.status, 200, "update_condition returns 200 even when instanceId is cached in folder 42");
    assert.strictEqual(body.ok, true, "update_condition returns ok: true");
    assert.strictEqual(body.folderId, 42, "update_condition resolves folder_id 42");
    assert.strictEqual(capturedCalls.length, 3, "Makes 1 lookup + 2 field POST calls");
    const nonces = capturedCalls.map(c => {
      const m = String(c.auth || "").match(/oauth_nonce="([^"]+)"/);
      return m ? m[1] : "";
    });
    assert.strictEqual(new Set(nonces.filter(Boolean)).size, 3, "Every outbound Discogs OAuth request uses a unique oauth_nonce");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.DISCOGS_CONSUMER_KEY; else process.env.DISCOGS_CONSUMER_KEY = origKey;
    if (origSecret === undefined) delete process.env.DISCOGS_CONSUMER_SECRET; else process.env.DISCOGS_CONSUMER_SECRET = origSecret;
  }

  // Part B: Frontend Recent layout, Sync Discogs counts/dots, client discogsApiFetch, and Shelf Transfer badge
  const { evalInApp } = createClientHarness();
  const res = evalInApp(`(() => {
    state.username = "emil";
    state.discogsUsername = "emilvinyl";
    state.discogsToken = "pat_test_123";
    state.crateIds = ["kind-of-blue", "abbey-road"];
    state.discogsCollectionIds = ["kind-of-blue"];
    ALBUMS["kind-of-blue"] = { id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", year: "1959", label: "Columbia", genre: "Jazz", cover: "", discogs: { releaseId: "12345" } };
    ALBUMS["abbey-road"] = { id: "abbey-road", title: "Abbey Road", artist: "The Beatles", year: "1969", label: "Apple", genre: "Rock", cover: "" };
    ALBUMS["rumours"] = { id: "rumours", title: "Rumours", artist: "Fleetwood Mac", year: "1977", label: "Warner", genre: "Rock", cover: "" };
    state.discogsLibraryCount = 128;
    state.discogsWantlistCount = 19;
    state.discogsShelfSyncStatus = "in_sync";
    state.discogsWantlistSyncStatus = "in_sync";
    state.wantlistIds = ["rumours"];
    state.wantlistMeta = { rumours: { addedAt: Date.now(), fromDiscogs: true } };
    state.recentHistory = [
      { id: "kind-of-blue", title: "Kind of Blue", artist: "Miles Davis", year: "1959", viewedAt: Date.now() }
    ];
    state.transfers = [
      {
        id: "tr_shelf_1",
        albumId: "kind-of-blue",
        fromUser: "emil",
        toUser: "alexvinyl",
        initiator: "emil",
        type: "offer",
        status: "pending",
        createdAt: Date.now()
      }
    ];

    // 1. Shelf in_sync -> yellow dot + count (128) + Transfer Pending badge
    state.shelfSection = "shelf";
    const shelfInSyncHtml = renderCrateView();

    // 2. Local change marks Shelf out_of_sync -> red dot
    setAlbumRating("kind-of-blue", 5);
    const shelfOutOfSyncHtml = renderCrateView();

    // 3. Right after sync -> green dot
    setDiscogsSyncStatus("shelf", "just_synced");
    const shelfJustSyncedHtml = renderCrateView();

    // 4. Wantlist in_sync (yellow, count 19) -> local change (red) -> post-sync (green)
    state.shelfSection = "wantlist";
    const wantInSyncHtml = renderCrateView();
    toggleWantlist("abbey-road");
    const wantOutOfSyncHtml = renderCrateView();
    setDiscogsSyncStatus("wantlist", "just_synced");
    const wantJustSyncedHtml = renderCrateView();

    // 5. Recent view: Seen on its own line above origin badge row
    state.shelfSection = "recent";
    const recentHtml = renderCrateView();

    const hasDiscogsApiFetch = typeof discogsApiFetch === "function";

    return {
      shelfInSyncHtml,
      shelfOutOfSyncHtml,
      shelfJustSyncedHtml,
      wantInSyncHtml,
      wantOutOfSyncHtml,
      wantJustSyncedHtml,
      recentHtml,
      hasDiscogsApiFetch
    };
  })()`);

  assert.strictEqual(res.hasDiscogsApiFetch, true, "discogsApiFetch helper is defined for syncConditionToDiscogs");

  // Shelf Sync Discogs button + counts + 3 dot states
  assert.ok(res.shelfInSyncHtml.includes('id="shelf-sync-discogs-btn"') && res.shelfInSyncHtml.includes("Sync Discogs (128)"), "Shelf shows Sync Discogs button with Discogs library count");
  assert.ok(/data-discogs-sync-dot="shelf"[^>]*data-sync-state="in_sync"[^>]*bg-amber-400/.test(res.shelfInSyncHtml), "Shelf shows yellow dot when in sync");
  assert.ok(/data-discogs-sync-dot="shelf"[^>]*data-sync-state="out_of_sync"[^>]*bg-rose-500/.test(res.shelfOutOfSyncHtml), "Shelf switches to red dot after local change");
  assert.ok(/data-discogs-sync-dot="shelf"[^>]*data-sync-state="just_synced"[^>]*bg-emerald-400/.test(res.shelfJustSyncedHtml), "Shelf shows green dot right after sync");

  // Shelf card Transfer status badge
  assert.ok(res.shelfInSyncHtml.includes('data-shelf-transfer-status="pending"') && res.shelfInSyncHtml.includes("Transfer Pending · @alexvinyl"), "Shelf record card displays active Transfer status badge");

  // Wantlist Sync Discogs button + counts + 3 dot states
  assert.ok(res.wantInSyncHtml.includes('id="import-discogs-wantlist-btn"') && res.wantInSyncHtml.includes("Sync Discogs (19)"), "Wantlist shows Sync Discogs button with Discogs wantlist count");
  assert.ok(/data-discogs-sync-dot="wantlist"[^>]*data-sync-state="in_sync"[^>]*bg-amber-400/.test(res.wantInSyncHtml), "Wantlist shows yellow dot when in sync");
  assert.ok(/data-discogs-sync-dot="wantlist"[^>]*data-sync-state="out_of_sync"[^>]*bg-rose-500/.test(res.wantOutOfSyncHtml), "Wantlist switches to red dot after local change");
  assert.ok(/data-discogs-sync-dot="wantlist"[^>]*data-sync-state="just_synced"[^>]*bg-emerald-400/.test(res.wantJustSyncedHtml), "Wantlist shows green dot right after sync");

  // Recent view: Seen line is separate from origin badges row
  assert.ok(res.recentHtml.includes('class="recent-seen-line') && res.recentHtml.includes('class="recent-origin-row'), "Recent view places Seen timestamp and origin badges on separate lines");
  assert.ok(res.recentHtml.indexOf('recent-seen-line') < res.recentHtml.indexOf('recent-origin-row'), "Origin badges appear on the line below Seen");
});

test("171. v0.1.86: Condition sync JSON-404 preservation, Wantlist two-way Discogs sync, and all-list rem font scaling", async () => {
  const html = fs.readFileSync("index.html", "utf8");
  const discogsFn = fs.readFileSync("netlify/functions/discogs.mjs", "utf8");

  // 1. callDiscogsApi preserves JSON 404 errors from Netlify proxy instead of falling through to Unsupported Discogs action
  assert.ok(html.includes('if (res.status !== 404 || ct.includes("application/json"))'), "callDiscogsApi checks content-type before falling through on 404");

  // 2. discogs.mjs matches custom field options & uses makeFreshHeaders on add and wantlist endpoints
  assert.ok(discogsFn.includes("matchDiscogsOption"), "discogs.mjs update_condition matches custom Discogs field options");
  assert.ok(discogsFn.includes("wantlist_add") && discogsFn.includes("wantlist_remove"), "discogs.mjs supports wantlist_add and wantlist_remove");

  // 3. Record View condition selects delegate to setAlbumCondition
  assert.ok(!html.includes('Saved sleeve condition: ${surfSleeveSel.value}'), "surfSleeveSel no longer bypasses setAlbumCondition");
  assert.ok(!html.includes('Saved media condition: ${surfPlaySel.value}'), "surfPlaySel no longer bypasses setAlbumCondition");

  // 4. All 4 lists use responsive rem typography & large/xlarge wrapping CSS
  assert.ok(html.includes("body.font-size-large .wantlist-item-card .truncate"), "Wantlist cards wrap cleanly on Large font size");
  assert.ok(html.includes("body.font-size-large .recent-history-card .truncate"), "Recent cards wrap cleanly on Large font size");
  assert.ok(html.includes("body.font-size-large [data-transfer-card] .truncate"), "Transfers cards wrap cleanly on Large font size");
  assert.ok(html.includes("body.font-size-large .eg-card-inline-actions") && (html.match(/eg-card-inline-actions/g) || []).length >= 5, "All 4 lists move inline action buttons onto a second row on Large/Extra Large fonts");
  assert.ok(html.includes("body.font-size-large .eg-card-chevron") && (html.match(/eg-card-chevron/g) || []).length >= 4, "Chevron hidden only on Large/Extra Large fonts");
  assert.ok(html.includes("body.font-size-large .eg-card-main-btn") && (html.match(/eg-card-main-btn/g) || []).length >= 5, "All 4 lists expand album title/description to full width on Large/Extra Large fonts");
  assert.ok(html.includes("body.font-size-large .eg-card-select-btn") && (html.match(/eg-card-select-btn/g) || []).length >= 5, "All 4 lists move selection checkbox onto the second row with action buttons on Large/Extra Large fonts");
  assert.ok(!html.includes("apply-wantlist-bulk-edit-btn"), "Removed dead Wantlist genre/condition bulk handler");

  // 5. Runtime verification of Wantlist two-way sync (username included, removals pushed, unsynced items pushed, pages pulled)
  const calls = [];
  const { evalInApp } = createClientHarness({
    fetchHandler: async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      calls.push({ url, body });
      if (body.action === "wantlist_remove") {
        return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ ok: true, removed: true }) };
      }
      if (body.action === "wantlist_add") {
        return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ ok: true, id: body.releaseId }) };
      }
      if (body.action === "search") {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({
            ok: true,
            results: [{ id: "discogs-88888", releaseId: "88888", artist: "Bill Evans", title: "Waltz for Debby" }]
          })
        };
      }
      if (body.action === "wantlist_import") {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({
            ok: true,
            pagination: { page: 1, pages: 1, items: 1 },
            items: [
              { id: "discogs-55555", releaseId: 55555, title: "Blue Train", artist: "John Coltrane", year: "1958", label: "Blue Note", catalogNo: "BLP 1577", genre: "Jazz", coverUrl: "", notes: "", dateAdded: "2026-12-29T00:00:00Z" }
            ]
          })
        };
      }
      return { ok: false, status: 404, headers: { get: () => "application/json" }, json: async () => ({ error: "Record is not in your Discogs collection" }) };
    }
  });

  const res = await evalInApp(`(async () => {
    window.__ENDGROOVE_TEST_FAST_TIMERS__ = true;
    state.discogsUsername = "emilvinyl";
    state.discogsToken = "pat_test_123";
    ALBUMS["discogs-99999"] = { id: "discogs-99999", title: "Local Want", artist: "Miles Davis", discogs: { releaseId: 99999 } };
    ALBUMS["ai-scan-debby"] = { id: "ai-scan-debby", title: "Waltz for Debby", artist: "Bill Evans", discogs: {} };
    state.wantlistIds = ["discogs-99999", "ai-scan-debby"];
    state.wantlistMeta = {
      "discogs-99999": { addedAt: Date.now(), discogsSynced: true, discogsReleaseId: "99999" },
      "ai-scan-debby": { addedAt: Date.now(), fromScan: true, discogsSynced: false }
    };
    state.pendingWantlistDiscogsRemovals = ["77777"];

    await importDiscogsWantlist();

    // Verify callDiscogsApi surfaces JSON 404 error instead of Unsupported Discogs action
    let condErr = "";
    try {
      await callDiscogsApi({ action: "update_condition", username: "emilvinyl", releaseId: 12345, mediaCondition: "Near Mint (NM or M-)" });
    } catch (e) {
      condErr = e.message;
    }

    return {
      wantlistIds: [...state.wantlistIds],
      localSynced: Boolean(state.wantlistMeta["discogs-99999"] && state.wantlistMeta["discogs-99999"].discogsSynced),
      scannedSynced: Boolean(state.wantlistMeta["ai-scan-debby"] && state.wantlistMeta["ai-scan-debby"].discogsSynced),
      scannedRelId: state.wantlistMeta["ai-scan-debby"] && state.wantlistMeta["ai-scan-debby"].discogsReleaseId,
      pendingRemovals: [...state.pendingWantlistDiscogsRemovals],
      wantCount: state.discogsWantlistCount,
      wantStatus: state.discogsWantlistSyncStatus,
      condErr
    };
  })()`);

  const removeCall = calls.find(c => c.body.action === "wantlist_remove");
  const addCalls = calls.filter(c => c.body.action === "wantlist_add");
  assert.ok(removeCall && removeCall.body.username === "emilvinyl" && String(removeCall.body.releaseId) === "77777", "Wantlist two-way sync pushes pending removals with username");
  assert.ok(addCalls.some(c => c.body.username === "emilvinyl" && String(c.body.releaseId) === "99999"), "Wantlist sync reconciles and pushes local item even if stale discogsSynced flag was true");
  assert.ok(addCalls.some(c => c.body.username === "emilvinyl" && String(c.body.releaseId) === "88888"), "Wantlist sync auto-resolves scanned item without releaseId via Discogs search and pushes wantlist_add");
  assert.strictEqual(res.localSynced, true, "Local wantlist item marked discogsSynced after push");
  assert.strictEqual(res.scannedSynced, true, "Scanned wantlist item marked discogsSynced after lookup + push");
  assert.strictEqual(String(res.scannedRelId), "88888", "Scanned wantlist item persists resolved Discogs releaseId");
  assert.strictEqual(res.pendingRemovals.length, 0, "Pending removals cleared after push");
  assert.ok(res.wantlistIds.includes("discogs-55555"), "Remote Discogs wantlist item imported during two-way sync");
  assert.strictEqual(res.wantCount, 3, "Discogs wantlist count reflects 1 remote + 2 pushed items");
  assert.strictEqual(res.wantStatus, "just_synced", "Wantlist status transitions to just_synced (green dot)");
  assert.strictEqual(res.condErr, "Record is not in your Discogs collection", "callDiscogsApi surfaces real JSON 404 error message instead of Unsupported Discogs action");
  assert.ok(!html.includes('id="recent-configure-depth-btn"'), "Settings button removed from Recent view");
  assert.ok(html.includes('id="shelf-panel" class="space-y-3"') && html.includes('id="wantlist-panel" class="space-y-3"'), "Shelf and Wantlist share identical space-y-3 panel structure");
  assert.ok(html.includes("const OPEN_TRAVEL = 96") && html.includes("cubic-bezier(0.22, 1.32, 0.36, 1)"), "Swipe-left uses wider 96px travel and spring overshoot physics");

  // Verify removing a local Wantlist or Shelf item does NOT call Discogs until explicit sync
  const callsBeforeRemove = calls.length;
  const rmRes = await evalInApp(`(() => {
    toggleWantlist("discogs-55555", { silent: true });
    toggleCrate("discogs-99999");
    return {
      wantStatus: state.discogsWantlistSyncStatus,
      shelfStatus: state.discogsShelfSyncStatus,
      pendingWantRemovals: [...state.pendingWantlistDiscogsRemovals]
    };
  })()`);
  assert.strictEqual(calls.length, callsBeforeRemove, "Local Shelf and Wantlist removals make zero Discogs API calls before explicit Sync");
  assert.strictEqual(rmRes.wantStatus, "out_of_sync", "Local Wantlist removal marks Wantlist out of sync");
  assert.strictEqual(rmRes.shelfStatus, "out_of_sync", "Local Shelf removal marks Shelf out of sync");
  assert.ok(rmRes.pendingWantRemovals.includes("55555"), "Local Wantlist removal queues releaseId for next explicit Sync");

  // Verify state-aware swipe-right actions omit already-present states across all 4 lists
  assert.ok(html.includes('data-swipe-right-action="move-to-shelf"') && html.includes('!state.crateIds.includes(a.id)'), "Wantlist swipe-right omits To Shelf when already on Shelf");
  assert.ok(html.includes('data-swipe-right-action="add-shelf"') && html.includes('data-swipe-right-action="add-wantlist"'), "Recent swipe-right offers + Shelf / + Wantlist only for missing lists");
  assert.ok(html.includes('data-swipe-right-action="transfer"') && html.includes('!getActiveTransferForAlbum(album.id)'), "Shelf swipe-right omits Transfer when an active transfer already exists");
  assert.ok(html.includes('data-swipe-right-action="accept-transfer"') && html.includes('data-swipe-right-travel="${canRespond ? 96 : 0}"'), "Transfers swipe-right offers Accept only when canRespond is true");
});

test("v0.1.92: Lookup tab header, iOS 26 top blur fix, and Record View multi-photo glare/keystone/crop + Shelf persistence", async () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const webViewSwift = fs.readFileSync(path.join(ROOT, "ios", "Endgroove", "EndgrooveWebView.swift"), "utf8");
  const contentSwift = fs.readFileSync(path.join(ROOT, "ios", "Endgroove", "ContentView.swift"), "utf8");

  // 1. Lookup tab header replaced Endgroove icon + caption with Lookup caption
  assert.ok(html.includes('id="lookup-tab-heading"') && html.includes('${t("tabScan") || "Lookup"}'), "Lookup tab header uses Lookup caption");
  assert.ok(!html.includes('<h1 class="text-lg font-bold tracking-tight text-white leading-tight truncate">Endgroove</h1>'), "Endgroove caption removed from Lookup tab header");

  // 2. iOS 26 top-of-screen blur fix (PWA + native iOS)
  assert.ok(html.includes('name="apple-mobile-web-app-status-bar-style" content="black"'), "Status bar meta switched off black-translucent");
  assert.ok(html.includes('id="ios-top-edge-guard"'), "Fixed opaque top-edge guard present for iOS 26 WebKit");
  assert.ok(webViewSwift.includes("suppressScrollEdgeEffects(on: webView)"), "EndgrooveWebView reinforces scroll edge suppression");
  assert.ok(contentSwift.includes("scrollEdgeEffectHidden(true, for: .all)"), "ContentView suppresses SwiftUI iOS 26 scroll edge blur");

  // 3. Evaluate CV pipeline (keystone, auto-crop, glare reduction) and Shelf photo persistence in app
  const { evalInApp } = createClientHarness();
  const res = await evalInApp(`(() => {
    // Build synthetic 100x100 image: dark gray table (20,20,20) with a tilted blue trapezoidal sleeve + white glare hotspot
    const W = 100, H = 100;
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        // Trapezoid: top y=15 (x: 22..78), bottom y=84 (x: 12..88)
        let inSleeve = false;
        if (y >= 15 && y <= 84) {
          const t = (y - 15) / 69;
          const xL = 22 - 10 * t;
          const xR = 78 + 10 * t;
          if (x >= xL && x <= xR) inSleeve = true;
        }
        if (inSleeve) {
          // Glare hotspot at center (44..55, 44..55)
          const isGlare = x >= 44 && x <= 55 && y >= 44 && y <= 55;
          rgba[i] = isGlare ? 252 : 40;
          rgba[i + 1] = isGlare ? 252 : 110;
          rgba[i + 2] = isGlare ? 252 : 200;
          rgba[i + 3] = 255;
        } else {
          rgba[i] = 20; rgba[i + 1] = 20; rgba[i + 2] = 20; rgba[i + 3] = 255;
        }
      }
    }

    const quadRes = detectRecordQuad(rgba, W, H);
    const warped = rectifyKeystoneQuad(rgba, W, H, quadRes.quad, 64, 64);
    const glareRes = reduceSpecularGlare(warped, 64, 64);

    // Check corner pixel of rectified square is now blue sleeve (not dark gray table)
    const cIdx = (4 * 64 + 4) * 4;
    const cornerBlue = warped[cIdx + 2];

    // Check center glare pixel was attenuated from ~252 down significantly
    const midIdx = (32 * 64 + 32) * 4;
    const beforeLum = 0.299 * warped[midIdx] + 0.587 * warped[midIdx + 1] + 0.114 * warped[midIdx + 2];
    const afterLum = 0.299 * glareRes.data[midIdx] + 0.587 * glareRes.data[midIdx + 1] + 0.114 * glareRes.data[midIdx + 2];

    // Verify multi-photo persistence + automatic Shelf keeping + Record view UI
    const sampleId = "test-rec-photo";
    ALBUMS[sampleId] = {
      id: sampleId,
      title: "Kind of Blue",
      artist: "Miles Davis",
      year: "1959",
      label: "Columbia",
      catalogNo: "CL 1355",
      genre: "Jazz",
      cover: "https://example.com/cover.jpg",
      tagline: "Modal jazz landmark",
      story: ["Recorded in 1959."],
      sessionFacts: [],
      personnel: [],
      tracks: [],
      similarAlbums: [],
      discogs: { releaseId: "1355" }
    };
    state.crateIds = state.crateIds.filter(id => id !== sampleId);
    const r1 = addRecordPhoto(sampleId, {
      dataUrl: "data:image/jpeg;base64,/9j/test1",
      width: 64,
      height: 64,
      corrections: { glareReduced: true, keystoneCorrected: true, autoCropped: true }
    });
    const r2 = addRecordPhoto(sampleId, {
      dataUrl: "data:image/jpeg;base64,/9j/test2",
      width: 64,
      height: 64,
      corrections: { glareReduced: false, keystoneCorrected: true, autoCropped: true }
    });
    const savedPhotos = getRecordPhotos(sampleId);
    const inShelfAfterPhoto = state.crateIds.includes(sampleId);

    state.selectedAlbumId = sampleId;
    state.activeTab = "story";
    const storyHtml = renderStoryView();
    const shelfCardHtml = renderShelfAlbumCard(ALBUMS[sampleId]);

    removeRecordPhoto(sampleId, r1.entry.id);
    const afterRemoveCount = getRecordPhotos(sampleId).length;

    return {
      keystoneCorrected: quadRes.keystoneCorrected,
      autoCropped: quadRes.autoCropped,
      cornerBlue,
      glareReduced: glareRes.glareReduced,
      beforeLum,
      afterLum,
      savedCount: savedPhotos.length,
      inShelfAfterPhoto,
      addedToShelfFirst: r1.addedToShelf,
      hasPhotosSection: storyHtml.includes('id="record-photos-section"') && storyHtml.includes('id="record-photos-strip"'),
      hasShelfPhotoBadge: shelfCardHtml.includes('data-shelf-photo-count="2"'),
      afterRemoveCount
    };
  })()`);

  assert.strictEqual(res.keystoneCorrected, true, "detectRecordQuad detects trapezoidal keystone distortion");
  assert.strictEqual(res.autoCropped, true, "detectRecordQuad detects margin auto-crop");
  assert.ok(res.cornerBlue > 150, "rectifyKeystoneQuad warps tilted sleeve cleanly to output corners");
  assert.strictEqual(res.glareReduced, true, "reduceSpecularGlare detects specular glare hotspot");
  assert.ok(res.afterLum < res.beforeLum - 25, "reduceSpecularGlare attenuates glare hotspot luminance");
  assert.strictEqual(res.savedCount, 2, "Multiple photos are stored for a record");
  assert.strictEqual(res.inShelfAfterPhoto, true, "Saving a photo keeps the record on the Shelf");
  assert.strictEqual(res.addedToShelfFirst, true, "First photo reports auto-adding record to Shelf");
  assert.strictEqual(res.hasPhotosSection, true, "Record View renders the Record Photos section and thumbnail strip");
  assert.strictEqual(res.hasShelfPhotoBadge, true, "Shelf card displays saved photo count badge");
  assert.strictEqual(res.afterRemoveCount, 1, "Deleting a record photo updates stored count cleanly");
  assert.ok(html.includes('${recentItems.length} of ${recentAll.length} shown'), "Recent view uses same X of Y shown counter as Shelf & Wantlist");
  assert.ok(!html.includes('up to ${state.historyMaxCount} records'), "Recent view removes Last N weeks / up to M records label");
  assert.ok(!html.includes('id="settings-night-tab-style"') && !html.includes('night-tabs-recessed'), "Temporary tab style selector and unused Option B are removed from Settings");
  assert.ok(html.includes('body:not(.theme-day) .eg-inpage-tab-bar') && html.includes('body.theme-day .eg-inpage-tab-bar'), "Option A borderless underline in-page tabs and elevated dock are permanent across both Day and Night modes");
  assert.ok(html.includes("state.cameraLive ? 'justify-between' : 'justify-center'"), "Vision Ready • Align Jacket pill centers horizontally when idle");
  assert.ok(html.includes('data-vf-corner="tl"') && html.includes('id="vf-barcode-decoded-pill"') && html.includes('deadwaxCrisp'), "Live viewfinder provides real-time square jacket corner lock, barcode decoded badge, and deadwax sharpness feedback");
  assert.ok(html.includes('#8fb599') && html.includes('vf-stage-locked') && !html.includes('border-color: #34d399'), "Viewfinder uses calm sage green instead of neon emerald");
  const robotsTxt = fs.readFileSync(path.join(__dirname, "..", "robots.txt"), "utf8");
  const netlifyToml = fs.readFileSync(path.join(__dirname, "..", "netlify.toml"), "utf8");
  assert.ok(robotsTxt.includes("User-agent: *") && robotsTxt.includes("Allow: /"), "robots.txt explicitly allows crawlers");
  assert.ok(!netlifyToml.includes("no-store") && netlifyToml.includes('X-Robots-Tag = "index, follow"'), "netlify.toml uses crawler-friendly Cache-Control and X-Robots-Tag headers");
  assert.ok(html.includes('name="description"') && html.includes('property="og:title"') && html.includes('<noscript>'), "index.html includes SEO/OG metadata and static crawler fallback");
});
