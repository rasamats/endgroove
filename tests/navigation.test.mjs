import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const navigation = fs.readFileSync(new URL("../side-a/navigation.js", import.meta.url), "utf8");

function createNavigation() {
  const events = {}, state = {activeTab:"scan", username:"example"};
  const classes = new Set();
  const dock = {
    querySelectorAll: () => ["story","scan","crate","social","settings"].map(tab => ({dataset:{tab}})),
    style:{setProperty(k,v) {this[k]=v;}},
    classList:{toggle(k, on) {on ? classes.add(k) : classes.delete(k);}, add(k) {classes.add(k);}}
  };
  function scrollTo({top}) {this.scrollTop = top;}
  const viewport = {
    scrollTo, scrollTop:450, scrollHeight:1700, clientHeight:700,
    addEventListener(k,fn) {events[k]=fn;},
    getBoundingClientRect: () => ({top:66}), contains: () => true,
    querySelectorAll: selector => selector === "[data-search-hit-idx]" ? [row] : []
  };
  const results = {scrollTo, scrollTop:603, scrollLeft:0, parentElement:viewport};
  const row = {
    style:{}, parentElement:results, closest() {return this;},
    getBoundingClientRect: () => ({top:1340-results.scrollTop-viewport.scrollTop}),
    hasAttribute: k => k === "data-search-hit-idx", getAttribute: () => "9",
    classList: {add: key => classes.add(key)},
    focus(options) {this.focused = options.preventScroll;}
  };
  const label = {};
  const nodes = {
    "app-viewport":viewport,"lookup-result-list":results,"back-to-scan":{querySelector:() => label}
  };
  const ctx = {
    document:{querySelector:() => dock,getElementById:id => nodes[id]}, window:{matchMedia:()=>({matches:true})},
    state,performance:{now:()=>100},setTimeout(){},clearTimeout(){},
    render() {
      viewport.scrollTop=0;
      results.scrollTop=0;
      ctx.window.egNavigation.afterRender();
    }
  };
  vm.runInNewContext(navigation,ctx);
  const api = ctx.window.egNavigation;
  function open() {
    events.click({target:row});
    api.rememberRow("record-9");
    state.selectedAlbumId = "record-9";
    state.activeTab = "story";
    ctx.render();
  }
  return {api, state, open, events, dock, viewport, results, row, label, classes};
}

test("Record Back and the Lookup tab restore both scroll positions and the original search hit", () => {
  for (const byButton of [true,false]) {
    const {api, state, open, viewport, results, row, label, classes, dock} = createNavigation();
    open();
    assert.equal(label.textContent, "Results");
    assert.equal(dock.style["--slot"],0);
    assert.equal(byButton ? api.back() : api.tap("scan"),true);
    assert.equal(state.activeTab,"scan");
    assert.equal(viewport.scrollTop,450);
    assert.equal(results.scrollTop,603);
    assert.equal(row.focused,true);
    assert.equal(dock.style["--slot"],1);
    assert.ok(classes.has("eg-return-row"));
  }
});

test("Dock shrinks down, expands up and reverses a jump to the top", () => {
  const {api, viewport, results, events, classes} = createNavigation();
  events.scroll();
  assert.ok(classes.has("eg-compact"));
  viewport.scrollTop = 370;
  events.scroll();
  assert.equal(classes.has("eg-compact"),false);
  assert.equal(api.tap("scan"),true);
  assert.equal(viewport.scrollTop,0);
  assert.equal(results.scrollTop,0);
  events.scroll();
  assert.equal(api.tap("scan"),true);
  assert.equal(viewport.scrollTop,370);
  assert.equal(results.scrollTop,603);
  viewport.scrollTop = 0;
  assert.equal(api.tap("scan"),true);
  assert.equal(results.scrollTop,0);
  assert.equal(api.tap("scan"),true);
  assert.equal(results.scrollTop,603);
});

test("A record return never carries over to a different collector or record", () => {
  for(const change of [{username:"other"},{selectedAlbumId:"another"}]) {
    const {open,state,api} = createNavigation();
    open();
    Object.assign(state, change);
    api.afterRender();
    assert.equal(api.back(),false);
  }
});
