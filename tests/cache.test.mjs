import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  CACHE_TTL_MS,
  clearMemoryCache,
  hashCacheKey,
  normalizeCacheToken,
  readCacheEntry,
  writeCacheEntry
} from "../netlify/functions/lib/cache.mjs";
import { handleIdentifyRequest, resetQuotaMemoryForTests } from "../netlify/functions/identify.mjs";
import { handleChatRequest } from "../netlify/functions/chat.mjs";
import { handleDiscogsRequest } from "../netlify/functions/discogs.mjs";
import { handleStreamResolveRequest } from "../netlify/functions/stream-resolve.mjs";
import { handlePricesRequest } from "../netlify/functions/prices.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

function makeBlobStore() {
  const map = new Map();
  return {
    _map: map,
    async get(key, opts) {
      if (!map.has(key)) return null;
      const val = map.get(key);
      if (opts && opts.type === "json") return structuredClone(val);
      return JSON.stringify(val);
    },
    async setJSON(key, value) {
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
    }
  };
}

function bootClientForCacheTests({ customFetch, webkitBridge } = {}) {
  const scriptMatches = [...INDEX_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const appScript = scriptMatches[scriptMatches.length - 1][1];
  const lsData = new Map();
  const localStorage = {
    getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
    setItem: (k, v) => lsData.set(k, String(v)),
    removeItem: (k) => lsData.delete(k),
    clear: () => lsData.clear(),
    _map: lsData
  };

  const elements = new Map();
  const noop = () => {};
  const makeEl = (id) => {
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
      addEventListener: (ev, fn) => { listeners[ev] = [fn]; },
      click: () => { (listeners.click || []).forEach(fn => fn({ preventDefault: noop, stopPropagation: noop, target: el, currentTarget: el })); },
      querySelectorAll: () => [],
      setAttribute: noop,
      getAttribute: () => null,
      focus: noop,
      blur: noop
    };
    return el;
  };

  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };

  const fetchCalls = [];
  const fetchImpl = async (url, opts = {}) => {
    fetchCalls.push({ url: String(url), method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
    if (customFetch) return customFetch(String(url), opts);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    RegExp,
    Error,
    Number,
    String,
    Boolean,
    parseFloat,
    parseInt,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    localStorage,
    fetch: fetchImpl,
    AbortController,
    lucide: { createIcons: noop },
    navigator: { userAgent: "Mozilla/5.0 EndgrooveiOS/0.1.62", language: "en-US", languages: ["en-US"], clipboard: { writeText: async () => {} } },
    window: {
      location: { protocol: "https:", hostname: "dev--endgroove.netlify.app", origin: "https://dev--endgroove.netlify.app", pathname: "/", search: "", hash: "" },
      history: { replaceState: noop },
      matchMedia: () => ({ matches: false, addEventListener: noop }),
      addEventListener: noop,
      webkit: webkitBridge ? { messageHandlers: { EndgrooveiOS: webkitBridge } } : undefined
    },
    document: {
      documentElement: { style: {}, lang: "en" },
      body: makeEl("body"),
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag),
      addEventListener: noop
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.window.localStorage = localStorage;
  sandbox.window.navigator = sandbox.navigator;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(appScript, ctx, { filename: "index.html" });

  return {
    evalInApp: (code) => vm.runInContext(code, ctx),
    fetchCalls,
    localStorage,
    sandbox
  };
}

// ============================================================================
// 1. Core cache.mjs: L1/L2, TTL expiration, forceRefresh, eviction, corruption
// ============================================================================
test("Cache 1: L1 memory hit, cold-start L2 Blob backfill, TTL expiry, forceRefresh, 250-item eviction, and corrupt/throwing store resilience", async () => {
  clearMemoryCache();
  const store = makeBlobStore();

  // Key determinism & accent/punctuation folding
  assert.equal(normalizeCacheToken("Björk — Homogenic!"), "bjork homogenic");
  assert.notEqual(hashCacheKey("a", "bc"), hashCacheKey("ab", "c"), "Key delimiter must prevent boundary collisions");

  // Write populates both L1 and L2
  await writeCacheEntry(store, "k1", { name: "Kind of Blue" }, { ttlMs: 120_000, useMemoryL1: true });
  assert.equal((await readCacheEntry(store, "k1", { useMemoryL1: true })).hit, true);

  // Cold start (L1 cleared) -> falls back to L2 Blob store and backfills L1
  clearMemoryCache();
  const l2Hit = await readCacheEntry(store, "k1", { useMemoryL1: true });
  assert.equal(l2Hit.hit, true);
  assert.equal(l2Hit.value.name, "Kind of Blue");

  // Delete from L2 -> L1 backfill still serves hit
  await store.delete("k1");
  assert.equal((await readCacheEntry(store, "k1", { useMemoryL1: true })).hit, true);

  // forceRefresh bypasses both L1 and L2
  assert.equal((await readCacheEntry(store, "k1", { forceRefresh: true, useMemoryL1: true })).hit, false);

  // TTL expiry in L2 & L1
  clearMemoryCache();
  await store.setJSON("expired_key", { v: 1, cachedAt: Date.now() - 20_000, expiresAt: Date.now() - 1000, value: { stale: true } });
  assert.equal((await readCacheEntry(store, "expired_key", { useMemoryL1: true })).hit, false, "Expired L2 entry must miss");

  // Eviction cap (>250 L1 entries must not crash and must evict oldest)
  clearMemoryCache();
  for (let i = 0; i < 260; i++) {
    await writeCacheEntry(null, `evict_${i}`, { i }, { ttlMs: 120_000, useMemoryL1: true });
  }
  assert.equal((await readCacheEntry(null, "evict_0", { useMemoryL1: true })).hit, false, "Oldest entry must be evicted past 250-entry L1 cap");
  assert.equal((await readCacheEntry(null, "evict_259", { useMemoryL1: true })).hit, true, "Newest entry must remain in L1");

  // Resilience against corrupted values & throwing Blob store
  clearMemoryCache();
  const brokenStore = {
    async get() { throw new Error("Blob network outage"); },
    async setJSON() { throw new Error("Blob write outage"); }
  };
  assert.equal((await readCacheEntry(brokenStore, "any", { useMemoryL1: false })).hit, false, "Throwing store.get must fail open cleanly");
  assert.equal(await writeCacheEntry(brokenStore, "any", { ok: true }, { useMemoryL1: false }), false, "Throwing store.setJSON must fail open cleanly");

  const corruptStore = makeBlobStore();
  corruptStore._map.set("corrupt", "not-an-object");
  assert.equal((await readCacheEntry(corruptStore, "corrupt", { useMemoryL1: false })).hit, false, "Corrupted non-object cache entry must miss cleanly");
});

// ============================================================================
// 2. identify.mjs Story Cache: hit, language isolation, forceRefresh, no-cache-on-error
// ============================================================================
test("Cache 2: identify.mjs story cache hits across users, isolates languages, reloads on forceRefresh, and never caches AI errors", async () => {
  clearMemoryCache();
  resetQuotaMemoryForTests();
  const cacheStore = makeBlobStore();
  const quotaStore = makeBlobStore();
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = "test-gem-key";

  let gemCalls = 0;
  let shouldFail = false;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("generativelanguage.googleapis.com")) {
      gemCalls += 1;
      if (shouldFail) return new Response("Upstream 500", { status: 500 });
      const payload = JSON.stringify({
        artist: "Miles Davis",
        title: "Kind of Blue",
        year: "1959",
        label: "Columbia",
        catalogNo: "CL 1355",
        tagline: `Story gen #${gemCalls}`,
        story: [`Paragraph 1 (call #${gemCalls})`, `Paragraph 2 (call #${gemCalls})`]
      });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: payload }] } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const makeStoryReq = (extra = {}) => new Request("https://dev--endgroove.netlify.app/.netlify/functions/identify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "story",
      artist: "Miles Davis",
      title: "Kind of Blue",
      year: "1959",
      releaseId: "123456",
      language: "en",
      ...extra
    })
  });

  try {
    // 1. Cold miss -> invokes Gemini
    const r1 = await (await handleIdentifyRequest(makeStoryReq(), { cacheStore, quotaStore })).json();
    assert.equal(r1.ok, true);
    assert.equal(r1.cached, false);
    assert.equal(gemCalls, 1);

    // 2. Warm hit -> 0 Gemini calls
    const r2 = await (await handleIdentifyRequest(makeStoryReq(), { cacheStore, quotaStore })).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.cached, true);
    assert.equal(r2.album.tagline, r1.album.tagline);
    assert.equal(gemCalls, 1, "Cached story must skip Gemini completely");

    // 3. Language isolation -> Spanish must NOT return English cache
    const rEs = await (await handleIdentifyRequest(makeStoryReq({ language: "es" }), { cacheStore, quotaStore })).json();
    assert.equal(rEs.ok, true);
    assert.equal(rEs.cached, false);
    assert.equal(gemCalls, 2, "Different language must miss English story cache");

    // 4. forceRefresh -> reloads live & overwrites cache
    const rFresh = await (await handleIdentifyRequest(makeStoryReq({ forceRefresh: true }), { cacheStore, quotaStore })).json();
    assert.equal(rFresh.ok, true);
    assert.equal(rFresh.cached, false);
    assert.equal(gemCalls, 3);
    assert.notEqual(rFresh.album.tagline, r1.album.tagline);

    // 5. Subsequent normal request gets the newly refreshed story from cache
    const rAfterFresh = await (await handleIdentifyRequest(makeStoryReq(), { cacheStore, quotaStore })).json();
    assert.equal(rAfterFresh.cached, true);
    assert.equal(rAfterFresh.album.tagline, rFresh.album.tagline);
    assert.equal(gemCalls, 3);

    // 6. Failed AI call on a new album must NOT cache an error
    shouldFail = true;
    const rErr = await handleIdentifyRequest(makeStoryReq({ releaseId: "999999", artist: "Unknown", title: "Failure Test" }), { cacheStore, quotaStore });
    const errJson = await rErr.json();
    assert.equal(cacheStore._map.has("story:v1:en:r-999999"), false, "Failed story generation must not write error into cache");
    assert.ok(errJson !== null);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

// ============================================================================
// 3. identify.mjs Vision Photo Hash Cache: quota protection, user isolation, mode & 2nd-shot isolation
// ============================================================================
test("Cache 3: Vision hash cache skips Gemini & protects quota, isolates users' quota payloads, isolates scanMode & 2nd-shot photos, and skips tiny stubs", async () => {
  clearMemoryCache();
  resetQuotaMemoryForTests();
  const cacheStore = makeBlobStore();
  const quotaStore = makeBlobStore();
  const prevKey = process.env.GEMINI_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = "test-gem-key";

  const REAL_PHOTO_B64 = Buffer.alloc(400, 0xAB).toString("base64");
  const SECOND_PHOTO_B64 = Buffer.alloc(400, 0xCD).toString("base64");
  let gemCalls = 0;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("generativelanguage.googleapis.com")) {
      gemCalls += 1;
      const payload = JSON.stringify({
        artist: "Pink Floyd",
        title: "Wish You Were Here",
        year: "1975",
        label: "Harvest",
        catalogNo: `SHVL 814-${gemCalls}`,
        confidence: "high"
      });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: payload }] } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const makeScanReq = (body, userIp = "10.0.0.1") => new Request("https://dev--endgroove.netlify.app/.netlify/functions/identify", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-nf-client-connection-ip": userIp },
    body: JSON.stringify({ scanMode: "cover", imageBase64: REAL_PHOTO_B64, mimeType: "image/jpeg", language: "en", ...body })
  });

  try {
    // 1. User A first scan -> invokes Gemini & deducts 1 quota
    const a1 = await (await handleIdentifyRequest(makeScanReq({}, "10.0.0.1"), { cacheStore, quotaStore })).json();
    assert.equal(a1.ok, true);
    assert.equal(a1.cached, false);
    assert.equal(a1.quota.used, 1);
    assert.equal(gemCalls, 1);

    // 2. User A repeat scan -> hits vision cache, 0 Gemini calls, 0 quota deducted
    const a2 = await (await handleIdentifyRequest(makeScanReq({}, "10.0.0.1"), { cacheStore, quotaStore })).json();
    assert.equal(a2.cached, true);
    assert.equal(a2.quota.used, 1, "Cached vision hit must NOT deduct free quota");
    assert.equal(gemCalls, 1);

    // 3. User B scans the exact same cover -> hits shared vision cache, gets User B's OWN quota (used: 0), NOT User A's!
    const b1 = await (await handleIdentifyRequest(makeScanReq({}, "10.0.0.2"), { cacheStore, quotaStore })).json();
    assert.equal(b1.cached, true);
    assert.equal(b1.quota.used, 0, "Cached response must return requesting user's own quota, never leaking another user's quota");
    assert.equal(gemCalls, 1);

    // 4. Different scanMode ("pressing") on same photo -> MUST NOT collide with "cover" cache
    const p1 = await (await handleIdentifyRequest(makeScanReq({ scanMode: "pressing" }, "10.0.0.1"), { cacheStore, quotaStore })).json();
    assert.equal(p1.cached, false);
    assert.equal(gemCalls, 2);

    // 5. Adding secondaryImageBase64 (2nd shot refinement) -> MUST NOT collide with single-shot cache
    const twoShot = await (await handleIdentifyRequest(makeScanReq({ secondaryImageBase64: SECOND_PHOTO_B64 }, "10.0.0.1"), { cacheStore, quotaStore })).json();
    assert.equal(twoShot.cached, false);
    assert.equal(gemCalls, 3);

    // 6. forceRefresh: true (Retry Same Photo) -> bypasses cache and calls Gemini fresh
    const retry = await (await handleIdentifyRequest(makeScanReq({ forceRefresh: true }, "10.0.0.1"), { cacheStore, quotaStore })).json();
    assert.equal(retry.cached, false);
    assert.equal(gemCalls, 4);

    // 7. Tiny stub (<256 bytes) is never cached
    const stub1 = await (await handleIdentifyRequest(makeScanReq({ imageBase64: "AAAA" }, "10.0.0.3"), { cacheStore, quotaStore })).json();
    const stub2 = await (await handleIdentifyRequest(makeScanReq({ imageBase64: "AAAA" }, "10.0.0.3"), { cacheStore, quotaStore })).json();
    assert.equal(stub1.cached, false);
    assert.equal(stub2.cached, false);
    assert.equal(gemCalls, 6);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

// ============================================================================
// 4. chat.mjs Cache: single-turn normalization hit, multi-turn bypass, BYOK gate before cache, no-cache-on-502
// ============================================================================
test("Cache 4: chat.mjs caches normalized single-turn Q&A, bypasses cache on multi-turn & forceRefresh, enforces iOS BYOK before cache, and never caches errors", async () => {
  clearMemoryCache();
  const cacheStore = makeBlobStore();
  const prevFetch = globalThis.fetch;
  let aiCalls = 0;
  let failNext = false;

  globalThis.fetch = async () => {
    aiCalls += 1;
    if (failNext) return new Response("Service unavailable", { status: 503 });
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: `Chat answer #${aiCalls}` }] } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const makeChatReq = (body) => new Request("https://dev--endgroove.netlify.app/.netlify/functions/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "gemini", apiKey: "user-key", ...body })
  });

  try {
    // 1. Single-turn miss -> hit with different case/punctuation
    const r1 = await (await handleChatRequest(makeChatReq({ messages: [{ role: "user", text: "Best pressing of Rumours?" }] }), { cacheStore })).json();
    assert.equal(r1.ok, true);
    assert.equal(r1.cached, false);
    assert.equal(aiCalls, 1);

    const r2 = await (await handleChatRequest(makeChatReq({ messages: [{ role: "user", text: "  best pressing of rumours!!!  " }] }), { cacheStore })).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.cached, true, "Normalized identical question must hit chat cache");
    assert.equal(aiCalls, 1);

    // 2. iOS client WITHOUT apiKey MUST still get 400 byokRequired even though question is cached
    const iosNoKey = await handleChatRequest(new Request("https://dev--endgroove.netlify.app/.netlify/functions/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "user-agent": "EndgrooveiOS/0.1.62" },
      body: JSON.stringify({ provider: "gemini", clientPlatform: "ios", requireUserAiKey: true, messages: [{ role: "user", text: "Best pressing of Rumours?" }] })
    }), { cacheStore });
    assert.equal(iosNoKey.status, 400, "iOS BYOK gate must run before serving shared cache");

    // 3. Multi-turn (>2 messages) MUST NOT hit or write shared cache
    const multi = [
      { role: "user", text: "I like Bill Evans" },
      { role: "assistant", text: "Try Waltz for Debby" },
      { role: "user", text: "Something darker?" }
    ];
    const m1 = await (await handleChatRequest(makeChatReq({ messages: multi }), { cacheStore })).json();
    const m2 = await (await handleChatRequest(makeChatReq({ messages: multi }), { cacheStore })).json();
    assert.equal(m1.cached, false);
    assert.equal(m2.cached, false, "Multi-turn conversations must never hit shared cache");
    assert.equal(aiCalls, 3);

    // 4. forceRefresh reloads fresh
    const rFresh = await (await handleChatRequest(makeChatReq({ messages: [{ role: "user", text: "Best pressing of Rumours?" }], forceRefresh: true }), { cacheStore })).json();
    assert.equal(rFresh.cached, false);
    assert.equal(aiCalls, 4);

    // 5. Failed AI call must NOT be cached
    failNext = true;
    const f1 = await handleChatRequest(makeChatReq({ messages: [{ role: "user", text: "Transient failure question" }] }), { cacheStore });
    assert.equal(f1.status, 502);
    failNext = false;
    const f2 = await (await handleChatRequest(makeChatReq({ messages: [{ role: "user", text: "Transient failure question" }] }), { cacheStore })).json();
    assert.equal(f2.ok, true);
    assert.equal(f2.cached, false, "Failed chat call must not have been cached");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ============================================================================
// 5. discogs.mjs Search & Release Cache: hit, empty-result no-cache, forceRefresh
// ============================================================================
test("Cache 5: discogs.mjs caches non-empty search & release results, never caches empty searches, and honors forceRefresh", async () => {
  clearMemoryCache();
  const cacheStore = makeBlobStore();
  const prevFetch = globalThis.fetch;
  let dgCalls = 0;

  globalThis.fetch = async (url) => {
    dgCalls += 1;
    const u = String(url);
    if (u.includes("/database/search") && u.includes("EMPTY_QUERY")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (u.includes("/database/search")) {
      return new Response(JSON.stringify({
        results: [{ id: 555, title: `Miles Davis - Kind of Blue #${dgCalls}`, year: 1959, label: ["Columbia"], catno: "CL 1355" }]
      }), { status: 200 });
    }
    if (u.includes("/releases/555")) {
      return new Response(JSON.stringify({
        id: 555,
        title: `Kind of Blue #${dgCalls}`,
        artists: [{ name: "Miles Davis" }],
        year: 1959,
        labels: [{ name: "Columbia", catno: "CL 1355" }],
        tracklist: [{ position: "A1", title: "So What", duration: "9:22" }],
        images: [{ type: "primary", uri: "https://img.discogs.com/front.jpg" }, { type: "secondary", uri: "https://img.discogs.com/back.jpg" }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  };

  const makeDgReq = (body) => new Request("https://dev--endgroove.netlify.app/.netlify/functions/discogs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  try {
    // Search miss -> hit -> forceRefresh
    const s1 = await (await handleDiscogsRequest(makeDgReq({ action: "search", query: "Kind of Blue" }), { cacheStore })).json();
    assert.equal(s1.cached, false);
    assert.equal(dgCalls, 1);

    const s2 = await (await handleDiscogsRequest(makeDgReq({ action: "search", query: "Kind of Blue" }), { cacheStore })).json();
    assert.equal(s2.cached, true);
    assert.equal(dgCalls, 1);

    const sFresh = await (await handleDiscogsRequest(makeDgReq({ action: "search", query: "Kind of Blue", forceRefresh: true }), { cacheStore })).json();
    assert.equal(sFresh.cached, false);
    assert.equal(dgCalls, 2);

    // Empty search must NOT be cached
    await handleDiscogsRequest(makeDgReq({ action: "search", query: "EMPTY_QUERY" }), { cacheStore });
    await handleDiscogsRequest(makeDgReq({ action: "search", query: "EMPTY_QUERY" }), { cacheStore });
    assert.equal(dgCalls, 4, "Empty Discogs searches must not be cached");

    // Release miss -> hit -> forceRefresh
    const rel1 = await (await handleDiscogsRequest(makeDgReq({ action: "release", releaseId: "555" }), { cacheStore })).json();
    assert.equal(rel1.cached, false);
    assert.equal(dgCalls, 5);

    const rel2 = await (await handleDiscogsRequest(makeDgReq({ action: "release", releaseId: "555" }), { cacheStore })).json();
    assert.equal(rel2.cached, true);
    assert.equal(dgCalls, 5);

    const relFresh = await (await handleDiscogsRequest(makeDgReq({ action: "release", releaseId: "555", forceRefresh: true }), { cacheStore })).json();
    assert.equal(relFresh.cached, false);
    assert.equal(dgCalls, 6);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ============================================================================
// 6. stream-resolve.mjs Cache: service isolation, track vs album isolation, no-cache-on-empty, forceRefresh
// ============================================================================
test("Cache 6: stream-resolve.mjs caches resolved URLs per service & track, never caches empty hits, and honors forceRefresh", async () => {
  clearMemoryCache();
  const cacheStore = makeBlobStore();
  const prevFetch = globalThis.fetch;
  let calls = 0;

  globalThis.fetch = async (url) => {
    calls += 1;
    const u = String(url);
    if (u.includes("itunes.apple.com") && u.includes("NO_MATCH")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (u.includes("itunes.apple.com")) {
      return new Response(JSON.stringify({
        results: [{
          wrapperType: "collection",
          artistName: "Miles Davis",
          collectionName: "Kind of Blue",
          collectionId: 100 + calls,
          collectionViewUrl: `https://music.apple.com/us/album/kind-of-blue/${100 + calls}`,
          trackName: "So What",
          trackViewUrl: `https://music.apple.com/us/album/so-what/${100 + calls}`
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };

  const makeStreamReq = (body) => new Request("https://dev--endgroove.netlify.app/.netlify/functions/stream-resolve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  try {
    // Album hit
    const a1 = await (await handleStreamResolveRequest(makeStreamReq({ service: "apple", artist: "Miles Davis", title: "Kind of Blue" }), { cacheStore })).json();
    assert.equal(a1.ok, true);
    assert.equal(a1.cached, false);
    const afterFirst = calls;

    const a2 = await (await handleStreamResolveRequest(makeStreamReq({ service: "apple", artist: "Miles Davis", title: "Kind of Blue" }), { cacheStore })).json();
    assert.equal(a2.cached, true);
    assert.equal(calls, afterFirst, "Cached Apple Music album link must make 0 upstream calls");

    // Track-level must NOT collide with album-level
    const t1 = await (await handleStreamResolveRequest(makeStreamReq({ service: "apple", artist: "Miles Davis", title: "Kind of Blue", trackTitle: "So What" }), { cacheStore })).json();
    assert.equal(t1.cached, false);
    assert.ok(calls > afterFirst);

    // forceRefresh bypasses cache
    const beforeRefresh = calls;
    const aFresh = await (await handleStreamResolveRequest(makeStreamReq({ service: "apple", artist: "Miles Davis", title: "Kind of Blue", forceRefresh: true }), { cacheStore })).json();
    assert.equal(aFresh.cached, false);
    assert.ok(calls > beforeRefresh);

    // Unresolved empty match must NOT be cached
    const beforeMiss = calls;
    const m1 = await (await handleStreamResolveRequest(makeStreamReq({ service: "apple", artist: "NO_MATCH", title: "NO_MATCH" }), { cacheStore })).json();
    const afterM1 = calls;
    const m2 = await (await handleStreamResolveRequest(makeStreamReq({ service: "apple", artist: "NO_MATCH", title: "NO_MATCH" }), { cacheStore })).json();
    assert.equal(m1.cached, false);
    assert.equal(m2.cached, false);
    assert.ok(calls > afterM1 && afterM1 > beforeMiss, "Empty stream resolution must never be cached");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ============================================================================
// 7. prices.mjs Cache: hit when pricedStoresCount > 0, no-cache when 0, forceRefresh
// ============================================================================
test("Cache 7: prices.mjs caches priced results, never caches zero-price scrape failures, and reloads on forceRefresh", async () => {
  clearMemoryCache();
  const cacheStore = makeBlobStore();
  const historyStore = makeBlobStore();
  const prevFetch = globalThis.fetch;
  let fetchCount = 0;
  let returnPrices = true;

  globalThis.fetch = async (url) => {
    fetchCount += 1;
    const u = String(url);
    if (returnPrices && u.includes("api.discogs.com/releases/777")) {
      return new Response(JSON.stringify({ id: 777, lowest_price: 42.5, num_for_sale: 18 }), { status: 200 });
    }
    if (returnPrices && u.includes("api.discogs.com/marketplace/stats/777")) {
      return new Response(JSON.stringify({ lowest_price: { value: 42.5, currency: "USD" }, num_for_sale: 18 }), { status: 200 });
    }
    return new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html" } });
  };

  const makePriceReq = (body) => new Request("https://dev--endgroove.netlify.app/.netlify/functions/prices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ artist: "Miles Davis", title: "Kind of Blue", releaseId: "777", ...body })
  });

  try {
    const p1 = await (await handlePricesRequest(makePriceReq(), { cacheStore, historyStore })).json();
    assert.equal(p1.ok, true);
    assert.equal(p1.cached, false);
    assert.ok(p1.pricedStoresCount >= 1);
    const afterFirst = fetchCount;

    // Warm hit -> 0 upstream fetches
    const p2 = await (await handlePricesRequest(makePriceReq(), { cacheStore, historyStore })).json();
    assert.equal(p2.cached, true);
    assert.equal(fetchCount, afterFirst, "Cached prices must make 0 upstream retailer scrapes");

    // forceRefresh -> scrapes fresh
    const pFresh = await (await handlePricesRequest(makePriceReq({ forceRefresh: true }), { cacheStore, historyStore })).json();
    assert.equal(pFresh.cached, false);
    assert.ok(fetchCount > afterFirst);

    // Zero-priced scrape failure must NOT be cached
    returnPrices = false;
    const z1 = await (await handlePricesRequest(makePriceReq({ releaseId: "888" }), { cacheStore, historyStore })).json();
    const afterZ1 = fetchCount;
    const z2 = await (await handlePricesRequest(makePriceReq({ releaseId: "888" }), { cacheStore, historyStore })).json();
    assert.equal(z1.pricedStoresCount, 0);
    assert.equal(z2.cached, false);
    assert.ok(fetchCount > afterZ1, "Zero-priced scrape results must not be cached");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ============================================================================
// 8. Client-Side Local Caches, Per-Album Refresh Context, Clear All Cache & Zero-AI Bridges
// ============================================================================
test("Cache 8: Client localStorage caches skip network, refreshAlbumContext only invalidates target album with forceRefresh:true, and native iOS Vision/ShazamKit skip AI", async () => {
  const visionActions = [];
  const webkitBridge = {
    postMessage(msg) {
      visionActions.push(msg);
      if (msg.action === "visionAnalyze") {
        setTimeout(() => {
          const payload = msg.mode === "pressing"
            ? { ok: true, barcode: "", textLines: ["BLUE NOTE", "BLP 1595"], catalogCandidates: ["BLP 1595"] }
            : { ok: true, barcode: "0074640816311", textLines: [], catalogCandidates: [] };
          app.sandbox.window.__endgrooveNativeVisionCallback(msg.callbackId, payload);
        }, 5);
      } else if (msg.action === "shazamRecognize") {
        setTimeout(() => {
          app.sandbox.window.__endgrooveNativeShazamCallback(msg.callbackId, {
            matched: true,
            artist: "Miles Davis",
            title: "So What",
            album: "Kind of Blue"
          });
        }, 5);
      }
    }
  };

  const app = bootClientForCacheTests({
    webkitBridge,
    customFetch: async (url, opts) => {
      const body = opts.body ? JSON.parse(opts.body) : {};
      if (url.includes("/.netlify/functions/discogs")) {
        return new Response(JSON.stringify({
          ok: true,
          results: [{ id: "discogs-1595", releaseId: "1595", artist: "Cannonball Adderley", title: "Somethin' Else", year: "1958", label: "Blue Note", catno: "BLP 1595" }],
          release: { title: "Kind of Blue", artist: "Miles Davis", year: "1959", label: "Columbia", tracks: [] }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/.netlify/functions/identify")) {
        return new Response(JSON.stringify({
          ok: true,
          album: { id: "discogs-100", artist: "Miles Davis", title: "Kind of Blue", story: ["Fresh live story"], storyLoaded: true }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/.netlify/functions/prices")) {
        return new Response(JSON.stringify({
          ok: true,
          checkedAt: Date.now(),
          pricedStoresCount: 1,
          discogs: { lowestPrice: "$39.00", numForSale: 10 }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/.netlify/functions/chat")) {
        return new Response(JSON.stringify({ ok: true, reply: `AI reply (forceRefresh=${Boolean(body.forceRefresh)})` }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
  });

  // 8a. Local story + price cache skips network completely
  app.fetchCalls.length = 0;
  await app.evalInApp(`(async () => {
    ALBUMS["alb-a"] = { id: "alb-a", artist: "Miles Davis", title: "Kind of Blue", year: "1959", discogs: { releaseId: "100" }, discogsReleaseId: "100", isDiscogsImport: true, storyLoaded: false };
    ALBUMS["alb-b"] = { id: "alb-b", artist: "John Coltrane", title: "Giant Steps", year: "1960", discogs: { releaseId: "200" }, discogsReleaseId: "200", isDiscogsImport: true, storyLoaded: false };
    setCachedAlbumStoryLocal("alb-a", "en", { tagline: "Cached locally", story: ["Cached story A"] });
    setCachedAlbumStoryLocal("alb-b", "en", { tagline: "Cached locally B", story: ["Cached story B"] });
    setCachedAlbumPriceLocal("alb-a", { ok: true, checkedAt: Date.now(), discogs: { lowestPrice: "$35.00" } });
    await loadFullStoryForAlbum("alb-a", false);
    await loadAlbumPrices("alb-a", { force: false });
  })()`);
  const storyOrPriceCalls = app.fetchCalls.filter(c => c.url.includes("/identify") || c.url.includes("/prices") || c.url.includes("/discogs"));
  assert.equal(storyOrPriceCalls.length, 0, "Warm localStorage story & price cache must make 0 network calls");
  assert.equal(app.evalInApp(`ALBUMS["alb-a"].tagline`), "Cached locally");

  // 8b. refreshAlbumContext("alb-a") invalidates ONLY alb-a, preserves alb-b, and sends forceRefresh: true to identify, discogs, and prices
  app.fetchCalls.length = 0;
  await app.evalInApp(`refreshAlbumContext("alb-a")`);
  const idRefresh = app.fetchCalls.find(c => c.url.includes("/.netlify/functions/identify") && c.body?.action === "story");
  const dgRefresh = app.fetchCalls.find(c => c.url.includes("/.netlify/functions/discogs") && c.body?.action === "release");
  const prRefresh = app.fetchCalls.find(c => c.url.includes("/.netlify/functions/prices"));
  assert.equal(idRefresh?.body?.forceRefresh, true, "refreshAlbumContext must send forceRefresh:true to identify story");
  assert.equal(dgRefresh?.body?.forceRefresh, true, "refreshAlbumContext must send forceRefresh:true to discogs release");
  assert.equal(prRefresh?.body?.forceRefresh, true, "refreshAlbumContext must send forceRefresh:true to prices");
  assert.ok(app.evalInApp(`getCachedAlbumStoryLocal("alb-b", "en") !== null`), "Refreshing alb-a must NOT wipe alb-b's local cache");

  // 8c. clearAllLocalCaches() wipes both alb-a and alb-b
  app.evalInApp(`clearAllLocalCaches()`);
  assert.equal(app.evalInApp(`getCachedAlbumStoryLocal("alb-b", "en")`), null, "clearAllLocalCaches must purge all local stories");
  assert.equal(app.evalInApp(`getCachedAlbumPriceLocal("alb-a")`), null, "clearAllLocalCaches must purge all local prices");

  // 8d. Native iOS Vision Barcode scan resolves via Discogs with 0 calls to /identify
  app.fetchCalls.length = 0;
  await app.evalInApp(`(async () => {
    state.customPhotoBase64 = "fakeBase64";
    state.customPhotoUrl = "data:image/jpeg;base64,fakeBase64";
    state.scanMode = "barcode";
    await triggerScan("barcode");
  })()`);
  assert.equal(app.fetchCalls.some(c => c.url.includes("/.netlify/functions/identify")), false, "On-device Vision barcode must skip /identify AI completely");
  assert.equal(app.fetchCalls.some(c => c.url.includes("/.netlify/functions/discogs") && c.body?.barcode === "0074640816311"), true, "On-device Vision barcode must query Discogs directly");

  // 8e. Native iOS Vision Label OCR extracts catalog number ("BLP 1595") -> queries Discogs with 0 calls to /identify
  app.fetchCalls.length = 0;
  await app.evalInApp(`(async () => {
    state.customPhotoBase64 = "fakeLabelBase64";
    state.customPhotoUrl = "data:image/jpeg;base64,fakeLabelBase64";
    state.scanMode = "pressing";
    await triggerScan("pressing");
  })()`);
  assert.equal(app.fetchCalls.some(c => c.url.includes("/.netlify/functions/identify")), false, "On-device Vision label OCR match must skip /identify AI completely");
  assert.equal(app.fetchCalls.some(c => c.url.includes("/.netlify/functions/discogs") && c.body?.catno === "BLP 1595"), true, "On-device Vision label OCR must search Discogs by catno");

  // 8f. Retry Same Photo (forceRefresh: true) bypasses on-device shortcut and sends forceRefresh: true to /identify
  app.fetchCalls.length = 0;
  await app.evalInApp(`(async () => {
    state.customPhotoBase64 = "fakeBase64";
    state.customPhotoUrl = "data:image/jpeg;base64,fakeBase64";
    await triggerScan("barcode", { forceRefresh: true });
  })()`);
  const retryIdentify = app.fetchCalls.find(c => c.url.includes("/.netlify/functions/identify"));
  assert.equal(retryIdentify?.body?.forceRefresh, true, "Retry scan must bypass cache and send forceRefresh:true to /identify");

  // 8g. Chat Refresh Context button bypasses deterministic local shelf answer and sends forceRefresh: true to /chat
  app.fetchCalls.length = 0;
  await app.evalInApp(`(async () => {
    state.crateIds = ["alb-a"];
    state.chatProvider = "gemini";
    state.chatApiKey = "user-key";
    state.chatMessages = [];
    // Normal send -> answered locally with 0 /chat calls
    await sendLookupChatMessage("How many records do I have on my shelf?");
  })()`);
  assert.equal(app.fetchCalls.some(c => c.url.includes("/.netlify/functions/chat")), false, "Factual shelf question must be answered locally with 0 AI calls");

  await app.evalInApp(`(async () => {
    // Force refresh -> bypasses local shortcut and hits agent with forceRefresh: true
    state.chatApiKey = "";
    state.chatProvider = "anthropic";
    state.chatApiKey = "user-anth-key";
    await sendLookupChatMessage("How many records do I have on my shelf?", { forceRefresh: true });
  })()`);
  const forcedChat = app.fetchCalls.find(c => c.url.includes("/.netlify/functions/chat"));
  assert.equal(forcedChat?.body?.forceRefresh, true, "Chat Refresh Context must bypass local shortcut and send forceRefresh:true");
});
