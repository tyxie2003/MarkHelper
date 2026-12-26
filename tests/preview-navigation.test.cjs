"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const script = fs.readFileSync(path.join(__dirname, "..", "preview-navigation.js"), "utf8");

function harness({ width = 1200, height = 800, contentWidth = width, contentHeight = height } = {}) {
  const calls = [], frames = [], forbidden = [];
  const deny = operation => () => { forbidden.push(operation); throw new Error(`Forbidden: ${operation}`); };
  const limit = (value, low, high) => Math.max(low, Math.min(high, value));
  const document = { location: { href: "https://app.crowdmark.com/grading/one" }, createElement: deny("createElement") };
  const view = {
    innerWidth: width, innerHeight: height, scrollX: 0, scrollY: 0,
    location: document.location,
    getComputedStyle: node => node?.style || {},
    requestAnimationFrame: callback => { frames.push(callback); return frames.length; },
    scrollTo: options => {
      calls.push({ node: "window", ...options });
      view.scrollX = limit(options.left, 0, contentWidth - width);
      view.scrollY = limit(options.top, 0, contentHeight - height);
    }
  };
  const root = {
    clientWidth: width, clientHeight: height, scrollWidth: contentWidth, scrollHeight: contentHeight,
    style: { overflowX: "auto", overflowY: "auto", scrollBehavior: "smooth" }
  };
  Object.defineProperties(root, {
    scrollLeft: { get: () => view.scrollX, set: value => { calls.push({ node: "root", left: value }); view.scrollX = limit(value, 0, contentWidth - width); } },
    scrollTop: { get: () => view.scrollY, set: value => { calls.push({ node: "root", top: value }); view.scrollY = limit(value, 0, contentHeight - height); } }
  });
  document.documentElement = root; document.scrollingElement = root; document.defaultView = view;
  let serial = 0;
  function node({ parent = null, x = 0, y = 0, width: w = 900, height: h = 600,
    contentWidth: cw = w, contentHeight: ch = h, overflowX = "visible", overflowY = "visible", fixed = false, direction = "ltr" } = {}) {
    let scrollLeft = 0, scrollTop = 0;
    const element = {
      id: `element-${++serial}`, parentElement: parent, ownerDocument: document, isConnected: true,
      clientWidth: w, clientHeight: h, offsetWidth: w, offsetHeight: h, clientLeft: 0, clientTop: 0,
      scrollWidth: cw, scrollHeight: ch, currentSrc: "https://example.test/answer.jpg", hidden: false,
      style: { overflowX, overflowY, scrollBehavior: "smooth", direction },
      getAttribute: name => name === "src" ? element.currentSrc : null,
      getBoundingClientRect() {
        const outside = parent ? parent.getBoundingClientRect() : { left: -view.scrollX, top: -view.scrollY };
        const left = fixed ? x : outside.left + x - (parent?.scrollLeft || 0);
        const top = fixed ? y : outside.top + y - (parent?.scrollTop || 0);
        return { left, top, width: w, height: h, right: left + w, bottom: top + h };
      },
      scrollTo(options) {
        calls.push({ node: element.id, ...options });
        scrollLeft = limit(options.left, direction === "rtl" ? w - cw : 0, direction === "rtl" ? 0 : cw - w);
        scrollTop = limit(options.top, 0, ch - h);
      },
      scrollIntoView: deny("scrollIntoView image top"),
      click: deny("click"), dispatchEvent: deny("dispatchEvent"), setAttribute: deny("setAttribute"),
      appendChild: deny("appendChild"), focus: deny("focus")
    };
    Object.defineProperties(element, {
      scrollLeft: { get: () => scrollLeft, set: value => { calls.push({ node: element.id, left: value }); scrollLeft = limit(value, direction === "rtl" ? w - cw : 0, direction === "rtl" ? 0 : cw - w); } },
      scrollTop: { get: () => scrollTop, set: value => { calls.push({ node: element.id, top: value }); scrollTop = limit(value, 0, ch - h); } },
      value: { set: deny("value") }, textContent: { set: deny("textContent") }
    });
    return element;
  }
  const context = vm.createContext({ window: view, document, fetch: deny("fetch"), localStorage: new Proxy({}, { get: deny("storage") }) });
  vm.runInContext(script, context);
  function flush() {
    let count = 0;
    while (frames.length) {
      assert.ok(count++ < 12, "correction frames must be bounded");
      frames.shift()();
    }
    return count;
  }
  function boxRect(image, box) {
    const r = image.getBoundingClientRect();
    return { left: r.left + r.width * box.x, top: r.top + r.height * box.y,
      right: r.left + r.width * (box.x + box.width), bottom: r.top + r.height * (box.y + box.height) };
  }
  function assertVisible(image, box, panel = null) {
    const r = boxRect(image, box);
    let clip = { left: 0, top: 0, right: width, bottom: height };
    for (let parent = image.parentElement; parent; parent = parent.parentElement) {
      const port = parent.getBoundingClientRect();
      if (/^(auto|scroll|hidden|clip|overlay)$/.test(parent.style.overflowX)) {
        clip.left = Math.max(clip.left, port.left); clip.right = Math.min(clip.right, port.right);
      }
      if (/^(auto|scroll|hidden|clip|overlay)$/.test(parent.style.overflowY)) {
        clip.top = Math.max(clip.top, port.top); clip.bottom = Math.min(clip.bottom, port.bottom);
      }
    }
    assert.ok(r.left >= clip.left - 0.5 && r.right <= clip.right + 0.5 && r.top >= clip.top - 0.5 && r.bottom <= clip.bottom + 0.5,
      `Evidence ${JSON.stringify(r)} should fit inside all visible scrollports ${JSON.stringify(clip)}`);
    if (panel) {
      const p = panel.getBoundingClientRect();
      assert.ok(r.right <= p.left || r.left >= p.right || r.bottom <= p.top || r.top >= p.bottom,
        `Evidence ${JSON.stringify(r)} should avoid panel ${JSON.stringify(p)}`);
    }
    assert.deepEqual(forbidden, [], "preview may only change scroll offsets");
  }
  return { reveal: context.__CMRevealPreview, node, view, document, root, calls, frames, forbidden, flush, boxRect, assertVisible };
}

test("reveals a formula deep in a long image using the box, not the image top", () => {
  const h = harness({ contentHeight: 6800 });
  const image = h.node({ x: 70, y: 120, width: 1000, height: 6000 });
  const box = { x: 0.2, y: 0.88, width: 0.2, height: 0.025 };
  let redraws = 0;
  assert.equal(h.reveal(image, box, { onScroll: () => redraws++ }), true);
  h.assertVisible(image, box);
  assert.ok(h.view.scrollY > 4500);
  assert.equal(h.flush(), 2);
  assert.equal(redraws, 3);
  assert.ok(h.calls.every(call => call.behavior === "instant"), "CSS smooth scrolling must not delay preview positioning");
  h.assertVisible(image, box);
});

test("scrolls Crowdmark's internal page container when the document cannot scroll", () => {
  const h = harness();
  const container = h.node({ x: 100, y: 120, width: 900, height: 580, contentHeight: 6500, overflowY: "auto" });
  const image = h.node({ parent: container, width: 900, height: 6000 });
  const box = { x: 0.4, y: 0.85, width: 0.2, height: 0.03 };
  assert.equal(h.reveal(image, box), true);
  h.flush();
  assert.ok(container.scrollTop > 4000);
  assert.equal(h.view.scrollY, 0);
  h.assertVisible(image, box);
});

test("reveals evidence through separate nested vertical and horizontal scrollers", () => {
  const h = harness();
  const horizontal = h.node({ x: 40, y: 80, width: 1000, height: 650, contentWidth: 4000, overflowX: "auto", overflowY: "hidden" });
  const vertical = h.node({ parent: horizontal, x: 2200, y: 30, width: 900, height: 540, contentHeight: 6500, overflowX: "hidden", overflowY: "auto" });
  const image = h.node({ parent: vertical, width: 900, height: 6000 });
  const box = { x: 0.7, y: 0.8, width: 0.2, height: 0.03 };
  assert.equal(h.reveal(image, box), true);
  h.flush();
  assert.ok(horizontal.scrollLeft > 1000);
  assert.ok(vertical.scrollTop > 3000);
  h.assertVisible(image, box);
});

test("an initially offscreen scrollport is revealed after its own page is positioned", () => {
  const h = harness({ contentHeight: 3300 });
  const container = h.node({ x: 100, y: 1800, width: 900, height: 500, contentHeight: 7000, overflowY: "auto" });
  const image = h.node({ parent: container, width: 900, height: 6500 });
  const box = { x: 0.4, y: 0.9, width: 0.2, height: 0.02 };
  assert.equal(h.reveal(image, box), true);
  h.flush();
  assert.ok(container.scrollTop > 5000 && h.view.scrollY > 1000);
  h.assertVisible(image, box);
});

test("clamps document edges while keeping the first and last formula visible", () => {
  const h = harness({ contentHeight: 6000 });
  const image = h.node({ width: 1000, height: 6000 });
  const bottom = { x: 0.1, y: 0.99, width: 0.2, height: 0.01 };
  assert.equal(h.reveal(image, bottom), true); h.flush();
  assert.equal(h.view.scrollY, 5200); h.assertVisible(image, bottom);
  const top = { x: 0.1, y: 0, width: 0.2, height: 0.02 };
  assert.equal(h.reveal(image, top), true); h.flush();
  assert.equal(h.view.scrollY, 0); h.assertVisible(image, top);
});

test("avoids a wide helper panel by placing evidence above it when horizontal movement is unavailable", () => {
  const h = harness();
  const container = h.node({ y: 90, width: 1000, height: 690, contentHeight: 6000, overflowY: "auto" });
  const image = h.node({ parent: container, width: 1000, height: 6000 });
  const panel = h.node({ fixed: true, y: 250, width: 420, height: 550 });
  const box = { x: 0.12, y: 0.8, width: 0.18, height: 0.02 };
  assert.equal(h.reveal(image, box, { panel }), true); h.flush();
  h.assertVisible(image, box, panel);
  assert.ok(h.boxRect(image, box).bottom < 250);
  assert.equal(panel.hidden, false, "navigation does not hide or resize the helper");
});

test("supports negative horizontal scroll offsets in a right-to-left scrollport", () => {
  const h = harness();
  const container = h.node({ x: 100, y: 100, width: 800, height: 600, contentWidth: 2600, overflowX: "auto", direction: "rtl" });
  const image = h.node({ parent: container, x: -1800, width: 2600, height: 500 });
  const box = { x: 0.1, y: 0.3, width: 0.1, height: 0.1 };
  assert.equal(h.reveal(image, box), true); h.flush();
  assert.ok(container.scrollLeft < -1000); h.assertVisible(image, box);
});

test("an invalidated preview cannot scroll or redraw during queued corrections", () => {
  for (const invalidate of [
    (h, image, state) => { state.active = false; },
    (h, image) => { image.currentSrc = "https://example.test/other-student.jpg"; },
    h => { h.document.location.href = "https://app.crowdmark.com/grading/two"; },
    (h, image) => { image.isConnected = false; }
  ]) {
    const h = harness({ contentHeight: 6800 }), state = { active: true };
    const image = h.node({ width: 1000, height: 6000 });
    let redraws = 0;
    assert.equal(h.reveal(image, { x: 0.2, y: 0.8, width: 0.2, height: 0.02 },
      { isCurrent: () => state.active, onScroll: () => redraws++ }), true);
    const count = h.calls.length;
    invalidate(h, image, state); h.flush();
    assert.equal(h.calls.length, count); assert.equal(redraws, 1);
  }
});

test("a newer preview supersedes the previous preview's pending corrections", () => {
  const h = harness({ contentHeight: 6800 });
  const image = h.node({ width: 1000, height: 6000 });
  let first = 0, second = 0;
  const latest = { x: 0.2, y: 0.2, width: 0.2, height: 0.02 };
  h.reveal(image, { ...latest, y: 0.8 }, { onScroll: () => first++ });
  h.reveal(image, latest, { onScroll: () => second++ });
  h.flush();
  assert.equal(first, 1); assert.equal(second, 3); h.assertVisible(image, latest);
});

test("falls back to scroll offsets without scrollTo or requestAnimationFrame", () => {
  const h = harness({ contentHeight: 3300 });
  delete h.view.scrollTo; delete h.view.requestAnimationFrame;
  const container = h.node({ x: 100, y: 1800, width: 900, height: 500, contentHeight: 7000, overflowY: "auto" });
  delete container.scrollTo;
  const image = h.node({ parent: container, width: 900, height: 6500 });
  const box = { x: 0.4, y: 0.9, width: 0.2, height: 0.02 };
  assert.equal(h.reveal(image, box), true);
  assert.ok(container.scrollTop > 5000 && h.view.scrollY > 1000);
  assert.equal(h.frames.length, 0); h.assertVisible(image, box);
});

test("rejects invalid or unavailable target geometry without scrolling", () => {
  const h = harness({ contentHeight: 6800 });
  const image = h.node({ width: 1000, height: 6000 });
  for (const box of [null, {}, { x: 0, y: 0, width: 0, height: 1 }, { x: 0, y: 0.9, width: 0.1, height: 0.2 },
    { x: NaN, y: 0, width: 0.1, height: 0.1 }]) assert.equal(h.reveal(image, box), false);
  image.isConnected = false;
  assert.equal(h.reveal(image, { x: 0, y: 0, width: 0.1, height: 0.1 }), false);
  assert.equal(h.reveal(null, { x: 0, y: 0, width: 0.1, height: 0.1 }), false);
  assert.equal(h.calls.length, 0); assert.equal(h.frames.length, 0); assert.deepEqual(h.forbidden, []);
});

test("redraw exceptions and an unavoidable full-screen panel do not create a correction loop", () => {
  const h = harness({ contentHeight: 6800 });
  const image = h.node({ width: 1000, height: 6000 });
  const panel = h.node({ fixed: true, width: 1200, height: 800 });
  let callbacks = 0;
  assert.equal(h.reveal(image, { x: 0.2, y: 0.8, width: 0.2, height: 0.02 }, {
    panel, onScroll: () => { callbacks++; throw new Error("Redraw failed"); }
  }), true);
  assert.equal(h.flush(), 2); assert.equal(callbacks, 3);
  assert.equal(panel.hidden, false);
  h.assertVisible(image, { x: 0.2, y: 0.8, width: 0.2, height: 0.02 });
});

test("bounded frame corrections account for a changed rendered image size", () => {
  const h = harness({ contentHeight: 6800 });
  const image = h.node({ width: 1000, height: 6000 });
  const box = { x: 0.2, y: 0.8, width: 0.2, height: 0.02 };
  assert.equal(h.reveal(image, box), true);
  const initial = image.getBoundingClientRect.bind(image);
  image.getBoundingClientRect = () => {
    const r = initial();
    return { ...r, height: 6600, bottom: r.top + 6600 };
  };
  assert.equal(h.flush(), 2);
  h.assertVisible(image, box);
});
