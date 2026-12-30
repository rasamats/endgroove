import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { handleDiscogsRequest } from "../netlify/functions/discogs.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = path.resolve(__dirname, "..", "index.html");

function createLocalDbSandbox() {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const start = html.indexOf("const ENDGROOVE_LOCAL_DB_NAME =");
  const end = html.indexOf('const RECORD_PHOTOS_STORAGE_KEY = "endgroove_record_photos_v1";');
  assert.ok(start > 0 && end > start, "Phase 1 local-first block must exist in index.html");
  const snippet = html.slice(start, end);

  const storage = new Map();
  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Promise,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    crypto: globalThis.crypto,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    ALBUMS: {},
    state: {
      crateIds: [],
      wantlistIds: [],
      wantlistOrigins: {},
      albumCrateMap: {},
      viewedHistory: [],
      transferRecords: []
    },
    getRecordPhotos: () => []
  };
  vm.createContext(sandbox);
  vm.runInContext(snippet, sandbox);
  return sandbox;
}

test("Phase 1.1: 7-table schema, duplicate instance_id copies, and wantlist UNIQUE release_id", () => {
  const sb = createLocalDbSandbox();
  const db = sb.createEndgrooveLocalDB();

  const expectedTables = [
    "shelf_records",
    "wantlist_items",
    "store_sessions",
    "store_session_items",
    "bin_log",
    "connected_friends",
    "transfers",
    "discogs_outbox"
  ];
  for (const t of expectedTables) {
    assert.ok(db.schema[t], `Schema must define table ${t}`);
  }

  // Two physical copies of the same Discogs release with distinct local_id and instance_id
  const c1 = db.put("shelf_records", {
    album_id: "kb-1",
    discogs_release_id: "12345",
    discogs_master_id: "5460",
    discogs_instance_id: "9001",
    media_condition: "VG+",
    sync_state: "synced"
  });
  const c2 = db.put("shelf_records", {
    album_id: "kb-2",
    discogs_release_id: "12345",
    discogs_master_id: "5460",
    discogs_instance_id: "9002",
    media_condition: "NM",
    sync_state: "synced"
  });
  assert.notEqual(c1.local_id, c2.local_id, "Duplicate copies get distinct local_id UUIDs");
  assert.equal(db.getAll("shelf_records").length, 2);

  // wantlist_items enforces UNIQUE discogs_release_id by upserting in place
  const w1 = db.put("wantlist_items", { discogs_release_id: "777", discogs_master_id: "888", sync_state: "local_only" });
  const w2 = db.put("wantlist_items", { discogs_release_id: "777", discogs_master_id: "888", sync_state: "synced" });
  assert.equal(w1.local_id, w2.local_id, "Duplicate wantlist release_id upserts into the existing row");
  assert.equal(db.getAll("wantlist_items").length, 1);
  assert.equal(db.get("wantlist_items", w1.local_id).sync_state, "synced");
});

test("Phase 1.2: Idempotent legacy localStorage migration & ownership/friend resolver priority", () => {
  const sb = createLocalDbSandbox();
  sb.ALBUMS["alb-1"] = {
    id: "alb-1",
    title: "Kind of Blue",
    artist: "Miles Davis",
    mediaCondition: "VG+",
    discogs: { releaseId: "101", masterId: "5460", instanceId: "55501", folderId: 1 }
  };
  sb.ALBUMS["alb-2"] = {
    id: "alb-2",
    title: "Blue Train",
    artist: "John Coltrane",
    discogs: { releaseId: "202", masterId: "32208" },
    inDiscogsWantlist: true
  };
  sb.state.crateIds = ["alb-1"];
  sb.state.wantlistIds = ["alb-2"];
  sb.state.viewedHistory = [
    { id: "alb-3", releaseId: "303", masterId: "9999", origin: "camera", triageAction: "passed", stickerPrice: 45, storeName: "Newbury Comics", viewedAt: 1700000000000 }
  ];

  const db = sb.createEndgrooveLocalDB();
  const first = db.migrateFromLegacyState();
  assert.deepEqual({ ...first }, { shelf: 1, wantlist: 1, binLog: 1, transfers: 0 });
  const second = db.migrateFromLegacyState();
  assert.deepEqual({ ...second }, { shelf: 0, wantlist: 0, binLog: 0, transfers: 0 }, "Migration is strictly idempotent");

  // Add a connected friend watching master 32208
  db.put("connected_friends", {
    friend_id: "f-1",
    handle: "crate_digger",
    display_name: "Alex",
    enable_store_alerts: true,
    cached_wantlist_masters_json: JSON.stringify(["32208"])
  });

  const ownRes = db.resolveRecordOwnership({ masterId: "5460" });
  assert.equal(ownRes.status, "in_shelf");
  assert.equal(ownRes.shelfCopies[0].discogs_instance_id, "55501");

  const wantRes = db.resolveRecordOwnership({ masterId: "32208" });
  assert.equal(wantRes.status, "on_wantlist");
  assert.equal(wantRes.friendWantlistHits.length, 1);
  assert.equal(wantRes.friendWantlistHits[0].display_name, "Alex");

  const passedRes = db.resolveRecordOwnership({ masterId: "9999" });
  assert.equal(passedRes.status, "passed_previously");
  assert.equal(passedRes.lastPassed.sticker_price, 45);
  assert.equal(passedRes.lastPassed.store_name, "Newbury Comics");

  const noneRes = db.resolveRecordOwnership({ masterId: "1234567" });
  assert.equal(noneRes.status, "not_in_collection");
});

test("Phase 1.3: DiscogsSyncQueue outbox coalescing cancels add+delete pairs and merges condition edits", () => {
  const sb = createLocalDbSandbox();
  const db = sb.createEndgrooveLocalDB();
  const gov = sb.createDiscogsRateLimitGovernor();
  const q = sb.createDiscogsSyncQueue(db, gov);

  // shelf_add + shelf_update_condition + shelf_delete -> 0 pending outbox items
  q.enqueueMutation("shelf_add", "loc-1", { releaseId: "101" }, 1000);
  q.enqueueMutation("shelf_update_condition", "loc-1", { mediaCondition: "VG+" }, 1100);
  const delRes = q.enqueueMutation("shelf_delete", "loc-1", { releaseId: "101" }, 1200);
  assert.equal(delRes.coalesced, true);
  assert.equal(delRes.cancelled, true);
  assert.equal(q.getPendingCount(), 0, "Pending shelf_add + shelf_delete cancels with zero network calls");

  // wantlist_add + wantlist_remove -> 0 pending outbox items
  q.enqueueMutation("wantlist_add", "wl-1", { releaseId: "202" }, 2000);
  const wlDel = q.enqueueMutation("wantlist_remove", "wl-1", { releaseId: "202" }, 2100);
  assert.equal(wlDel.cancelled, true);
  assert.equal(q.getPendingCount(), 0);

  // Consecutive shelf_update_condition coalesces into latest fields
  q.enqueueMutation("shelf_update_condition", "loc-2", { mediaCondition: "VG", sleeveCondition: "VG" }, 3000);
  const condMerge = q.enqueueMutation("shelf_update_condition", "loc-2", { mediaCondition: "NM" }, 3100);
  assert.equal(condMerge.coalesced, true);
  assert.equal(q.getPendingCount(), 1);
  const mergedPayload = JSON.parse(db.getAll("discogs_outbox")[0].payload_json);
  assert.deepEqual(mergedPayload, { mediaCondition: "NM", sleeveCondition: "VG" });
});

test("Phase 1.4: DiscogsRateLimitGovernor reserves 12 req/min for live scans and backs off 60s on 429", async () => {
  const sb = createLocalDbSandbox();
  const db = sb.createEndgrooveLocalDB();
  const gov = sb.createDiscogsRateLimitGovernor({ maxPerMin: 60, liveScanReserve: 12, backoff429Ms: 60000 });
  const q = sb.createDiscogsSyncQueue(db, gov);
  const t0 = 1_700_000_000_000;

  // When server remaining drops to 12, background yields while live_scan still dispatches
  gov.recordResponse({ status: 200, remaining: 12, now: t0 });
  assert.equal(gov.canDispatch("background", t0), false, "Background drains yield at remaining <= 12");
  assert.equal(gov.canDispatch("live_scan", t0), true, "Live scans draw from the 12 req/min reserve");

  // Enqueue background item while remaining=12 -> drain defers it
  q.enqueueMutation("shelf_add", "loc-defer", { releaseId: "555" }, t0);
  let calls = 0;
  const deferOut = await q.drainOutbox({
    now: t0,
    executor: async () => { calls++; return { ok: true }; }
  });
  assert.equal(calls, 0);
  assert.equal(deferOut.deferred, 1);

  // Restore budget, simulate 429 -> 60s backoff
  gov.reset();
  const fail429 = await q.drainOutbox({
    now: t0,
    executor: async () => ({ ok: false, status: 429 })
  });
  assert.equal(fail429.failed, 1);
  assert.equal(gov.canDispatch("live_scan", t0 + 30_000), false, "429 triggers 60s backoff");
  assert.equal(gov.canDispatch("live_scan", t0 + 60_001), true, "Backoff clears after 60s");
});

test("Phase 1.5: Incremental launch pull (>4h), live-scan 24h cache, full reconcile & discogs.mjs early-stop", async () => {
  const sb = createLocalDbSandbox();
  const db = sb.createEndgrooveLocalDB();
  const gov = sb.createDiscogsRateLimitGovernor();
  const q = sb.createDiscogsSyncQueue(db, gov);
  const t0 = 1_700_000_000_000;

  // Seed one known instance
  db.put("shelf_records", {
    local_id: "existing-1",
    album_id: "a-existing",
    discogs_release_id: "100",
    discogs_master_id: "50",
    discogs_instance_id: "inst-old",
    sync_state: "synced"
  });

  // Incremental launch pull adds inst-new and stops at inst-old
  const pullRes = await q.runIncrementalLaunchPull({
    now: t0,
    fetcher: async ({ incremental, knownInstanceIds }) => {
      assert.equal(incremental, true);
      assert.ok(knownInstanceIds.includes("inst-old"));
      return {
        ok: true,
        rateLimit: { remaining: 55 },
        releases: [
          { id: 200, instance_id: "inst-new", folder_id: 1, basic_information: { id: 200, master_id: 60 } },
          { id: 100, instance_id: "inst-old", folder_id: 1, basic_information: { id: 100, master_id: 50 } }
        ]
      };
    }
  });
  assert.equal(pullRes.ok, true);
  assert.equal(pullRes.added, 1);
  assert.equal(pullRes.stoppedEarly, true);
  assert.equal(db.getAll("shelf_records").length, 2);

  // Within 4h window -> skipped as fresh
  const skipped = await q.runIncrementalLaunchPull({ now: t0 + 60_000, fetcher: async () => { throw new Error("should not call"); } });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "fresh");

  // Live scan 24h cache
  let liveCalls = 0;
  const s1 = await q.fetchLiveScanMetadata({
    releaseId: "200",
    masterId: "60",
    now: t0,
    fetcher: async () => { liveCalls++; return { ok: true, data: { median: 35 }, rateLimit: { remaining: 54 } }; }
  });
  const s2 = await q.fetchLiveScanMetadata({
    releaseId: "200",
    masterId: "60",
    now: t0 + 3_600_000,
    fetcher: async () => { liveCalls++; return { ok: true, data: { median: 99 } }; }
  });
  assert.equal(s1.fromCache, false);
  assert.equal(s2.fromCache, true);
  assert.equal(s2.data.median, 35);
  assert.equal(liveCalls, 1);

  // Full reconcile removes remotely deleted inst-old and adds inst-remote-3
  const rec = await q.runFullReconcile({
    now: t0 + 10_000,
    fetcher: async () => ({
      ok: true,
      pagination: { pages: 1 },
      rateLimit: { remaining: 53 },
      releases: [
        { id: 200, instance_id: "inst-new", folder_id: 1, basic_information: { id: 200, master_id: 60 } },
        { id: 300, instance_id: "inst-remote-3", folder_id: 1, basic_information: { id: 300, master_id: 70 } }
      ]
    })
  });
  assert.deepEqual({ ...rec }, { ok: true, added: 1, removed: 1 });
  assert.equal(db.findByField("shelf_records", "discogs_instance_id", "inst-old").length, 0);
  assert.equal(db.findByField("shelf_records", "discogs_instance_id", "inst-remote-3").length, 1);

  // Verify backend discogs.mjs incremental early-stop directly
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    pagination: { page: 1, pages: 3, items: 250 },
    releases: [
      { id: 901, instance_id: 5003, basic_information: { title: "Newest" } },
      { id: 902, instance_id: 5002, basic_information: { title: "Known" } },
      { id: 903, instance_id: 5001, basic_information: { title: "Older" } }
    ]
  }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "X-Discogs-Ratelimit": "60",
      "X-Discogs-Ratelimit-Remaining": "47",
      "X-Discogs-Ratelimit-Used": "13"
    }
  });
  try {
    const req = new Request("https://dev--endgroove.netlify.app/.netlify/functions/discogs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "import", username: "tester", page: 1, incremental: true, knownInstanceIds: ["5002"] })
    });
    const resp = await handleDiscogsRequest(req);
    const json = await resp.json();
    assert.equal(json.ok, true);
    assert.equal(json.stoppedEarly, true);
    assert.equal(json.releases.length, 1);
    assert.equal(json.releases[0].instance_id, 5003);
    assert.equal(json.rateLimit.remaining, 47);
  } finally {
    globalThis.fetch = origFetch;
  }
});
