import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const MANIFEST_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

/**
 * Boot Endgroove's inline client script inside an isolated VM with a strict
 * mock fetch firewall — ZERO real network calls or Discogs writes can occur.
 */
function createClientHarness({ fetchHandler, protocol = "https:", hostname = "endgroove.netlify.app" } = {}) {
  const m = INDEX_HTML.match(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, "index.html must contain the main inline script block");

  const storage = new Map();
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
    setTimeout: (fn) => { return 0; },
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
    btoa: (s) => Buffer.from(s, "utf8").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("utf8"),
    fetch: safeFetch,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    navigator: { language: "en-US", languages: ["en-US", "ru-RU"] },
    lucide: { createIcons: noop },
    window: {
      location: { protocol, hostname, origin: `${protocol}//${hostname}`, pathname: "/", search: "", hash: "" },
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
  vm.runInContext(m[1], ctx);

  return {
    ctx,
    evalInApp: (code) => vm.runInContext(code, ctx),
    recordedRequests,
    storage,
    elements
  };
}

// ============================================================================
// 1. Crate -> Click Imported Discogs Album -> Story Tab & Async Hydration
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

  // 1. Import collection from mocked Discogs (zero live calls)
  await evalInApp(`importDiscogsCollection("vinyl_collector")`);
  const crateIds = evalInApp(`state.crateIds`);
  assert.ok(crateIds.includes("discogs-1187429"), "Imported album must be added to My Crate");

  // 2. Render My Crate and verify the clickable row exists
  const crateHtml = evalInApp(`renderCrateView()`);
  assert.ok(crateHtml.includes('data-open-crate-album="discogs-1187429"'), "Crate row must carry data-open-crate-album");
  assert.ok(crateHtml.includes("In Rainbows"), "Crate row must render album title");

  // 3. Click the record (openAlbumStory) — immediately navigates to Story tab without crashing
  evalInApp(`openAlbumStory("discogs-1187429")`);
  assert.equal(evalInApp(`state.activeTab`), "story", "Clicking crate album must switch activeTab to 'story'");
  assert.equal(evalInApp(`state.selectedAlbumId`), "discogs-1187429", "Clicking crate album must select that album");

  // Wait for async loadFullStoryForAlbum to finish
  await new Promise((r) => setTimeout(r, 25));

  // 4. Verify ALL 4 Story subtabs render with hydrated Discogs + AI story data and zero 'undefined'/'NaN'
  for (const sec of ["story", "personnel", "pressing", "discogs"]) {
    const html = evalInApp(`state.storySection = "${sec}"; renderStoryView();`);
    assert.ok(html.includes("In Rainbows"), `Section '${sec}' must render album title`);
    assert.ok(!html.includes(">undefined<"), `Section '${sec}' must not leak 'undefined'`);
    assert.ok(!html.includes(">NaN<"), `Section '${sec}' must not leak 'NaN'`);
  }

  const storyHtml = evalInApp(`state.storySection = "story"; renderStoryView();`);
  assert.ok(storyHtml.includes("15 Step"), "Hydrated Discogs tracklist must appear in Story tab");
  assert.ok(storyHtml.includes("Tottenham House"), "Hydrated AI liner story must appear in Story tab");

  const pressHtml = evalInApp(`state.storySection = "pressing"; renderStoryView();`);
  assert.ok(pressHtml.includes("9.6"), "Hydrated numeric rating score must render cleanly");
  assert.ok(pressHtml.includes("XLLP 324 A-1"), "Hydrated matrix/runout identifier must render cleanly");

  // Confirm ZERO live Discogs writes were attempted
  const discogsWrites = recordedRequests.filter(
    (r) => r.url.includes("api.discogs.com") && r.method !== "GET"
  );
  assert.equal(discogsWrites.length, 0, "Test must NEVER write to real Discogs");
});

// ============================================================================
// 2. Multilingual Story & UI Translation Across All 8 Bundled Languages
// ============================================================================
test("All curated albums render across all 4 Story tabs and all 8 bundled languages without errors", () => {
  const { evalInApp } = createClientHarness();
  const langs = ["en", "ru", "es", "fr", "de", "it", "pt", "ja"];
  const albumIds = evalInApp(`ALBUM_ORDER`);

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
// 3. Discogs Add / Remove / Bulk Add Contract (Mocked — Zero Live Writes)
// ============================================================================
test("Single & bulk Discogs Collection sync sends exact proxy payloads without touching live Discogs", async () => {
  const proxyCalls = [];
  const { evalInApp } = createClientHarness({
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

  // Simulate signed-in OAuth session
  evalInApp(`
    state.discogsOAuthToken = "mock-oauth-tok";
    state.discogsOAuthSecret = "mock-oauth-sec";
    state.discogsUsername = "test_spinner";
  `);

  // Add Kind of Blue to Discogs
  await evalInApp(`toggleDiscogsCollection("kind-of-blue")`);
  assert.equal(proxyCalls.length, 1);
  assert.equal(proxyCalls[0].action, "add");
  assert.equal(proxyCalls[0].releaseId, "2252871");
  assert.equal(proxyCalls[0].folderId, 1);
  assert.equal(proxyCalls[0].oauthToken, "mock-oauth-tok");
  assert.ok(evalInApp(`state.discogsCollectionIds.includes("kind-of-blue")`));
  assert.equal(evalInApp(`state.discogsInstanceMap["kind-of-blue"]`), "inst-777");

  // Remove Kind of Blue using captured instanceId
  await evalInApp(`toggleDiscogsCollection("kind-of-blue")`);
  assert.equal(proxyCalls.length, 2);
  assert.equal(proxyCalls[1].action, "remove");
  assert.equal(proxyCalls[1].instanceId, "inst-777");
  assert.ok(!evalInApp(`state.discogsCollectionIds.includes("kind-of-blue")`));
});

// ============================================================================
// 4. Netlify Functions Integration Tests (Strict Outbound Fetch Firewall)
// ============================================================================
test("Netlify function discogs.mjs constructs exact read/write/release Discogs API calls (mocked fetch)", async () => {
  const { default: discogsHandler } = await import(path.join(ROOT, "netlify/functions/discogs.mjs"));
  const origFetch = globalThis.fetch;
  const intercepted = [];

  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    intercepted.push({ url: urlStr, method: (init.method || "GET").toUpperCase(), headers: init.headers || {} });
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
    // Test add endpoint formatting & User-Agent without hitting real Discogs
    const addReq = new Request("https://endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add", token: "fake-pat", username: "lena", releaseId: "2252871", folderId: 1 })
    });
    const addRes = await discogsHandler(addReq);
    assert.equal(addRes.status, 200);
    const addJson = await addRes.json();
    assert.equal(addJson.ok, true);
    assert.equal(addJson.instanceId, 55501);
    assert.equal(intercepted[0].method, "POST");
    assert.equal(intercepted[0].url, "https://api.discogs.com/users/lena/collection/folders/1/releases/2252871");
    assert.equal(intercepted[0].headers["Authorization"], "Discogs token=fake-pat");
    assert.ok(intercepted[0].headers["User-Agent"].startsWith("EndgrooveApp/"));

    // Test release detail hydration endpoint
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
// 5. Day Theme CSS Coverage, Apple Music Universal Links & Brand Hygiene
// ============================================================================
test("Day theme covers all translucent zinc backgrounds and language buttons with cool-neutral palette", () => {
  const styleMatch = INDEX_HTML.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, "index.html must contain <style> block");
  const css = styleMatch[1];

  // Every bg-zinc-950/* and bg-zinc-900/* class used in HTML must have a body.theme-day override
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
  assert.ok(css.includes("#f4f6f9"), "Day theme must use crisp cool-neutral daylight background");
  assert.ok(!css.includes("#f7f5f0"), "Old warm-cream Day background must be removed");
});

test("Apple Music links avoid broken iOS /us/search fallback for curated albums", () => {
  const { evalInApp } = createClientHarness();
  for (const id of evalInApp(`ALBUM_ORDER`)) {
    const albUrl = evalInApp(`streamingAlbumUrl(ALBUMS["${id}"])`);
    const artUrl = evalInApp(`streamingArtistUrl(ALBUMS["${id}"])`);
    const trkUrl = evalInApp(`streamingTrackUrl(ALBUMS["${id}"], ALBUMS["${id}"].tracks[0].title)`);
    assert.ok(albUrl.includes("music.apple.com/us/album/"), `${id} album URL must be direct`);
    assert.ok(artUrl.includes("music.apple.com/us/artist/"), `${id} artist URL must be direct`);
    assert.ok(!trkUrl.includes("/us/search?term="), `${id} track fallback must not drop iOS users to Apple Music Home`);
  }
});

test("Brand hygiene: Endgroove everywhere across HTML, manifest, package.json, and Netlify functions", () => {
  assert.equal(MANIFEST_JSON.name, "Endgroove");
  assert.equal(MANIFEST_JSON.short_name, "Endgroove");
  assert.equal(PACKAGE_JSON.name, "endgroove");
  assert.ok(INDEX_HTML.includes("<title>Endgroove"));

  const filesToCheck = [
    "index.html",
    "manifest.json",
    "package.json",
    "README.md",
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
