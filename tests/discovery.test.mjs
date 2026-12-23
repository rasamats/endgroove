import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

function setup(motion = true) {
  const events = {};
  class Image {
    isConnected = true;
    src = "https://example.test/cover.jpg";
    matches() { return true; }
    fades = 0;
    animate() { this.fades++; }
  }
  const ctx = {
    window: {}, HTMLImageElement: Image, matchMedia: () => ({matches: motion}),
    document: {
      addEventListener(event, fn) { events[event] = fn; },
      createElement() {
        return { children: [], dataset: {}, setAttribute() {}, append(...args) { this.children.push(...args); } };
      }
    },
  };
  vm.runInNewContext(fs.readFileSync(new URL("../side-a/discovery.js", import.meta.url), "utf8"), ctx);
  return {Image, events, ...ctx.window.egDiscovery};
}

test("A cover fades only the first time its URL loads and respects reduced motion", () => {
  const { Image, events } = setup();
  const first = new Image(), redraw = new Image();
  events.load({target: first});
  events.load({target: redraw});
  assert.equal(first.fades, 1);
  assert.equal(redraw.fades, 0);
  const reduced = setup(false), next = new reduced.Image();
  reduced.events.load({target:next});
  assert.equal(next.fades, 0);
});

test("Store rolls only changed digits, retaining the exact USD label for screen readers", () => {
  let children;
  const comparison = {
    value: "$12.50 under your limit",
    querySelector(key) {
      return key !== ".sa-rec-limit" ? null : {
        textContent: this.value, querySelector: () => null,
        replaceChildren(...args) { children = args; },
      };
    },
    set innerHTML(value) { this.value = value; }
  };
  setup().refreshPrices(comparison, "$10.50 under your limit");
  assert.equal(children[0].textContent, "$10.50 under your limit");
  const digits = children[1].children[1].children;
  assert.equal(digits[0], "1");
  assert.equal(digits[1].children[0].dataset.from, "2");
  assert.equal(digits[1].children[0].textContent, "0");
  children = null;
  setup(false).refreshPrices(comparison, "$9.50 under your limit");
  assert.equal(children, null);
  assert.equal(comparison.value, "$9.50 under your limit");
});
