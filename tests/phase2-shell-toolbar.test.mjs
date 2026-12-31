import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = path.resolve(__dirname, "..", "index.html");

function loadPhase2Sandbox() {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const start = html.indexOf("const ENDGROOVE_LOCAL_DB_NAME =");
  const end = html.indexOf('const RECORD_PHOTOS_STORAGE_KEY = "endgroove_record_photos_v1";');
  assert.ok(start > 0 && end > start, "Phase 1 + Phase 2 blocks must exist in index.html");
  const snippet = html.slice(start, end);

  const navEl = { classList: { hidden: false, toggle(cls, force) { if (cls === "hidden") this.hidden = !!force; } } };
  const bulkEl = { classList: { hidden: true, toggle(cls, force) { if (cls === "hidden") this.hidden = !!force; } } };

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
    APP_VERSION: "0.2.2",
    formatVersionDisplay: () => "v0.2.2-dev",
    escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    render: () => {},
    document: {
      getElementById: (id) => (id === "bottom-nav" ? navEl : id === "bulk-action-bar" ? bulkEl : null)
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    ALBUMS: {},
    state: {
      activeTab: "crate",
      crateViewMode: "list",
      activitySection: "in_hand",
      crateIds: [],
      wantlistIds: [],
      wantlistOrigins: {},
      albumCrateMap: {},
      viewedHistory: [],
      transferRecords: [],
      settingsModalOpen: false,
      settingsDebugUnlocked: false,
      discogsUsername: "vinylhead",
      profileVisibility: "friends"
    },
    getRecordPhotos: () => [],
    BUNDLED_LANGS: ["en", "ru", "es", "fr", "de", "it", "pt", "ja"],
    getLanguageDisplayName: (c) => ({ en: "English", ru: "Русский", es: "Español", fr: "Français", de: "Deutsch", it: "Italiano", pt: "Português", ja: "日本語" }[c] || c),
    t: (k) => {
      const en = {
        tabScan: "Lookup", tabActivity: "Activity", tabCrate: "Records",
        tabHolding: "Holding", tabHistory: "History", estTotal: "Est. Total",
        addStore: "Add Store", notHoldingTitle: "Not holding any records",
        putBack: "Put Back", checkoutLabel: "Checkout", noHistoryTitle: "No lookup history yet",
        recentLookupsSub: "Recent lookups & decisions", clearHistory: "Clear History",
        confirmClearAll: "Confirm Clear All?", decBought: "Bought", decWant: "Want",
        decPassed: "Passed", decHeld: "Held", decViewed: "Viewed",
        cancelBtn: "Cancel", selectedCount: "selected", clearAllBtn: "Clear All",
        selectAllBtn: "Select All", selectRecords: "Select records",
        settingsModalTitle: "Settings", settingsSecAccount: "Account & Profile",
        settingsSecDiscogs: "Discogs Sync", settingsSecDefaults: "In-Store & Defaults",
        settingsSecData: "Data & App", settingsDebugTools: "Debug Tools",
        settingsCurrencyLabel: "Display Currency", settingsLanguageLabel: "Language"
      };
      return en[k] || k;
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(snippet + '; globalThis.__localDB = EndgrooveLocalDB;', sandbox);
  sandbox.EndgrooveLocalDB = sandbox.__localDB;
  return { sb: sandbox, html, navEl, bulkEl };
}

test("Phase 2.1: Bottom navigation collapses strictly to 3 surfaces (Scan, Activity, Shelf) with no Settings or Community tab", () => {
  const { html } = loadPhase2Sandbox();
  const navMatch = html.match(/<nav id="bottom-nav"[\s\S]*?<\/nav>/);
  assert.ok(navMatch, "Bottom nav #bottom-nav must exist");
  const navHtml = navMatch[0];
  const tabs = [...navHtml.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ["crate", "scan", "activity"], "Top-level nav order is Records -> Lookup -> Activity");
  assert.ok(!navHtml.includes('data-tab="settings"'), "Settings is never a bottom tab");
  assert.ok(!navHtml.includes('data-tab="social"'), "Community is removed from bottom tabs");
  assert.ok(html.includes('id="bulk-action-bar"'), "Bulk Action Bar exists to replace bottom nav in selection mode");
});

test("Phase 2.2: Unified ListToolbar enforces browse|selection union, 3D locked to Shelf, 3D->2D auto-yield, visibleIds Select All, and swipe disable", () => {
  const { sb, navEl, bulkEl } = loadPhase2Sandbox();
  const ctrl = sb.createListToolbarController();

  // 3D is supported ONLY on Shelf
  assert.equal(ctrl.getCapabilities("shelf").supports3D, true);
  assert.equal(ctrl.getCapabilities("in_hand").supports3D, false);
  assert.equal(ctrl.getCapabilities("bin_log").supports3D, false);
  assert.equal(ctrl.getCapabilities("wantlist").supports3D, false);

  // Switch Shelf to 3D, then enter Selection -> auto-yields to 2D list, hides bottom nav, shows bulk bar, disables swipe
  ctrl.setSurface("shelf");
  ctrl.setViewMode("3d");
  assert.equal(ctrl.getState().viewMode, "3d");
  assert.equal(ctrl.canRowSwipe(), true);

  ctrl.enterSelection("rec-1");
  const selState = ctrl.getState();
  assert.equal(selState.mode, "selection");
  assert.equal(selState.viewMode, "list", "3D view auto-yields to 2D list rows in Selection Mode");
  assert.equal(selState.returnViewMode, "3d", "returnViewMode preserves 3D for restore on exit");
  assert.equal(ctrl.canRowSwipe(), false, "Row swipe gestures disable in Selection Mode");
  assert.equal(navEl.classList.hidden, true, "Bottom nav hides in Selection Mode");
  assert.equal(bulkEl.classList.hidden, false, "Bulk Action Bar shows in Selection Mode");

  // Select All is scoped strictly to visibleIds
  ctrl.selectAll(["rec-1", "rec-2"]);
  assert.deepEqual([...ctrl.getState().selectedIds], ["rec-1", "rec-2"]);

  // Exiting Selection restores 3D view and bottom nav
  ctrl.exitSelection();
  assert.equal(ctrl.getState().mode, "browse");
  assert.equal(ctrl.getState().viewMode, "3d", "Exiting selection restores returnViewMode=3d");
  assert.equal(navEl.classList.hidden, false);
  assert.equal(bulkEl.classList.hidden, true);

  // Route/surface change auto-exits selection and forces 2D on Activity
  ctrl.enterSelection("rec-1");
  ctrl.setSurface("in_hand");
  assert.equal(ctrl.getState().mode, "browse", "Surface change exits selection automatically");
  assert.equal(ctrl.getState().viewMode, "list");
  ctrl.setViewMode("3d");
  assert.equal(ctrl.getState().viewMode, "list", "3D cannot be enabled on Activity/In Hand");

  // Rendered Activity toolbar omits 3D toggle button
  const actToolbar = sb.renderUnifiedListToolbar({ title: "Activity", count: 2, surface: "in_hand" });
  assert.ok(!actToolbar.includes('id="ltb-toggle-3d-btn"'), "3D toggle is not rendered on Activity");
  const shelfToolbar = sb.renderUnifiedListToolbar({ title: "My Shelf", count: 5, surface: "shelf" });
  assert.ok(shelfToolbar.includes('id="ltb-toggle-3d-btn"'), "3D toggle renders on Shelf");
  assert.ok(shelfToolbar.includes('id="open-settings-modal-btn"'), "Settings modal button renders on Shelf");
});

test("Phase 2.3: Activity renders In Hand & Bin Log, and Settings Modal renders 4 sections + 5-tap debug unlock", () => {
  const { sb } = loadPhase2Sandbox();
  sb.EndgrooveLocalDB.put("store_session_items", { item_id: "ih-1", title: "Kind of Blue", artist: "Miles Davis", sticker_price: 38 });
  sb.EndgrooveLocalDB.put("bin_log", { log_id: "bl-1", album_id: "a1", triage_action: "passed", sticker_price: 55, store_name: "Village Vinyl", created_at: 1700000000000 });

  const inHandHtml = sb.renderActivityView();
  assert.ok(inHandHtml.includes("Holding (1)") && inHandHtml.includes("Est. Total: $38"));
  sb.state.activitySection = "bin_log";
  const binLogHtml = sb.renderActivityView();
  assert.ok(binLogHtml.includes("History (1)") && binLogHtml.includes("Passed $55"));

  // Settings Modal: 4 sections + debug tools hidden until 5 taps on version footer
  sb.openSettingsModal();
  const smClosedDebug = sb.renderSettingsModalHtml();
  assert.ok(smClosedDebug.includes('id="settings-sec-account"'));
  assert.ok(smClosedDebug.includes('id="settings-sec-discogs"'));
  assert.ok(smClosedDebug.includes('id="settings-sec-defaults"'));
  assert.ok(smClosedDebug.includes('id="settings-sec-data"'));
  assert.ok(!smClosedDebug.includes('id="settings-debug-panel"'), "Debug tools stay hidden before 5 taps");

  for (let i = 0; i < 4; i++) assert.equal(sb.handleSettingsVersionFooterTap(), false);
  assert.equal(sb.handleSettingsVersionFooterTap(), true, "5th tap unlocks debug panel");
  const smOpenDebug = sb.renderSettingsModalHtml();
  assert.ok(smOpenDebug.includes('id="settings-debug-panel"'), "Debug panel renders after 5 taps");
});
