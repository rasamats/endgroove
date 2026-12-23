import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const albumScript = fs.readFileSync(new URL("../side-a/album.js", import.meta.url), "utf8");
const helper = name => source.match(new RegExp("^    function " + name + "\\([\\s\\S]*?^    }", "m"))[0];
const current = {id: "mine", artist: "Miles Davis", title: "Kind of Blue", label: "Columbia",
  year: 1959, catalogNo: "CL 1355", pressing: {country: "US (1959)"}, discogs: {releaseId: "1", masterId: "42"}};
const second = {id: "discogs-2", artist: "Miles Davis", title: "Kind of Blue", label: "Columbia",
  year: "1977", catno: "CS 8163", country: "us", releaseId: "2", masterId: "42"};

function harness() {
  const start = source.indexOf("    function copyText(");
  const end = source.indexOf("    function fallbackCopy(", start);
  const events = {}, select = {}, attributes = {}, panel = {
    hidden: true, innerHTML: "", scrollIntoView() {},
    querySelector(s) { return s === "select" ? select : {}; }
  };
  const nodes = {
    "app-viewport": {querySelector(){ return null; }, addEventListener(key, fn) { events[key] = fn; }},
    "eg-compare": panel,
    "compare-pressings-btn": {setAttribute(k, v) { attributes[k] = v; }}
  };
  const ctx = vm.createContext({
    document: {getElementById: id => nodes[id]}, window: {matchMedia: () => ({matches: false})},
    navigator: {}, setTimeout() {}, clearTimeout() {}, showToast() {}, fallbackCopy: () => false,
    state: {selectedAlbumId: "mine", crateIds: [], manualLookupResults: []}, ALBUMS: {mine: current},
    canCallCloudApi: () => false, getDiscogsAuthPayload: () => ({})
  });
  for (const name of ["scanGuess", "catalogControl", "escapeHtml", "shelfIdentity", "discogsReleaseNumber", "normalizeArtistTitleKey", "parseDiscogsIdFromUrl"]) {
    vm.runInContext(helper(name), ctx);
  }
  vm.runInContext(source.slice(start, end), ctx);
  vm.runInContext(albumScript, ctx);
  const api = ctx.window.egAlbum;
  return {ctx, panel, attributes, select, events, api, toggle: () => api.toggleComparison(current)};
}

test("Compare pressings filters release and master IDs, gives shelf copies priority, and highlights only known differences", () => {
  const {ctx, panel, attributes, select, toggle} = harness();
  ctx.ALBUMS.second = {...second, id:"second", country:"", catno:"", catalogNo:"CS 8163"};
  ctx.state.crateIds = ["second"];
  ctx.state.manualLookupResults = [current, second, {...second, masterId:"5", releaseId:"3"},
    {...second, id:"discogs-4", releaseId:"4", catno:'<img src=x onerror="bad()">'},
    {artist:"Miles Davis", title:"Kind of Blue",id:"itunes-10",year:"1977"}];
  toggle();
  assert.equal(panel.hidden, false);
  assert.equal(attributes["aria-expanded"], "true");
  assert.equal(panel.innerHTML.match(/<option /g).length, 2);
  assert.match(panel.innerHTML, /Shelf · 1977/);
  assert.equal(panel.innerHTML.match(/eg-different/g).length, 2);
  assert.match(panel.innerHTML, /Country<\/th>\s*<td>US<\/td><td>—/);
  select.selectedIndex = 1;
  select.focus = () => {};
  select.onchange();
  assert.doesNotMatch(panel.innerHTML, /<img/);
  assert.match(panel.innerHTML, /data-copy-catalog="&lt;img/);
  assert.equal(panel.innerHTML.match(/eg-different/g).length, 2);
  toggle();
  assert.equal(panel.hidden, true);
  assert.equal(attributes["aria-expanded"], "false");
});

test("Discogs fallback is requested only on demand and stale results cannot change another album", async () => {
  const {ctx, panel, toggle, api} = harness();
  const calls = [];
  let finish;
  ctx.canCallCloudApi = () => true;
  ctx.callDiscogsApi = options => new Promise(resolve => { finish = resolve; calls.push(options); });
  assert.equal(calls.length, 0);
  toggle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "search");
  assert.match(panel.innerHTML, /Looking for other pressings/);
  ctx.state.selectedAlbumId = "other";
  api.afterRender();
  panel.innerHTML = "";
  finish({results:[second]});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.innerHTML, "");
});

test("Copy check appears only after a successful clipboard write", async () => {
  const {events, ctx} = harness();
  const classes = new Set();
  const button = {isConnected:true, dataset: {copyCatalog:"CS 8163"}, classList: classes, setAttribute() {}};
  const click = () => events.click({target:{closest: () => button}});
  await click();
  assert.equal(classes.size, 0);
  let copied = "";
  ctx.navigator.clipboard = {writeText: async value => {copied = value;}};
  await click();
  assert.equal(copied, "CS 8163");
  assert.equal(classes.has("eg-copied"), true);
});

test("Record artwork follows the displayed jacket, glints on movement and collapses at the viewport edge", () => {
  const {ctx, api, events} = harness();
  const viewport = ctx.document.getElementById("app-viewport");
  let edge = 120;
  const fields = {button: {}, strong: {}, span: {}, img: {}};
  const points = {};
  const art = {src: "https://example.test/back.jpg"};
  const sleeve = {
    querySelector: () => art,
    prepend(node) { this.wash = node; },
    append(node) { this.glint = node; },
    addEventListener(k, fn) { points[k] = fn; }
  };
  const hero = {querySelector: () => sleeve, getBoundingClientRect: () => ({bottom:edge})};
  const page = {querySelector: () => hero, prepend(node) { this.header = node; }};
  viewport.querySelector = () => page;
  viewport.getBoundingClientRect = () => ({top: 66});
  ctx.Image = class {};
  ctx.document.createElement = () => ({
    setAttribute(){}, querySelector: s => fields[s], classList: {toggle(){}, add(){}, remove(){}},
    getBoundingClientRect: () => ({width:80, height:80, top:0, left:0}),
    style: {setProperty(key, value) {this[key] = value;}}
  });
  api.afterRender();
  assert.equal(sleeve.wash.src, art.src);
  assert.equal(fields.strong.textContent, current.title);
  assert.equal(page.header.hidden, true);
  points.pointermove({clientX:80, clientY:40});
  assert.equal(sleeve.glint.style["--eg-angle"], "0rad");
  edge = 65;
  events.scroll({type:"scroll"});
  assert.equal(page.header.hidden, false);
  edge = 160;
  events.scroll({type:"scroll"});
  assert.equal(page.header.hidden, true);
});
