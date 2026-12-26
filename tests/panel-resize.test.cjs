"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../panel-resize.js"), "utf8");

function harness(options = {}) {
  class Target {
    constructor() { this.listeners = new Map(); this.hidden = false; this.disabled = false; this.isConnected = true; }
    addEventListener(type, callback, options) {
      const records = this.listeners.get(type) || [];
      records.push({ callback, options }); this.listeners.set(type, records);
    }
    removeEventListener(type, callback, options) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter(record => record.callback !== callback || record.options !== options));
    }
    emit(type, extra = {}) {
      const event = { type, isTrusted: true, pointerId: 7, isPrimary: true, button: 0, buttons: 1,
        clientX: 386, clientY: 444, prevented: false, stopped: false,
        preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
      for (const record of [...(this.listeners.get(type) || [])]) record.callback(event);
      return event;
    }
    listenerCount() { return [...this.listeners.values()].reduce((sum, records) => sum + records.length, 0); }
  }
  const view = new Target(); view.innerWidth = options.viewportWidth || 1200; view.innerHeight = options.viewportHeight || 900;
  const panel = new Target(), handle = new Target(), captured = new Set(), captures = [], releases = [], writes = [];
  panel.style = new Proxy({ left: "16px", bottom: "16px", width: "370px" }, {
    set(target, key, value) { writes.push(key); target[key] = value; return true; }
  });
  panel.getBoundingClientRect = () => {
    if (panel.hidden) return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    const width = parseFloat(panel.style.width), height = parseFloat(panel.style.height) || 440;
    const left = parseFloat(panel.style.left), bottom = view.innerHeight - parseFloat(panel.style.bottom);
    return { left, top: bottom - height, right: left + width, bottom, width, height };
  };
  if (options.capture !== "missing") {
    handle.setPointerCapture = id => {
      if (options.capture === "throws") throw new Error("Pointer capture unavailable");
      captured.add(id); captures.push(id);
    };
    handle.hasPointerCapture = id => captured.has(id);
    handle.releasePointerCapture = id => { captured.delete(id); releases.push(id); };
  }
  const context = vm.createContext({ window: view });
  vm.runInContext(source, context, { filename: "panel-resize.js" });
  const api = context.__CMCreatePanelResize({ panel, handle, ...(options.injectWindow ? { window: view } : {}) });
  return { api, panel, handle, view, captured, captures, releases, writes,
    down: extra => handle.emit("pointerdown", extra), move: extra => view.emit("pointermove", extra),
    up: extra => view.emit("pointerup", extra), key: (key, extra) => handle.emit("keydown", { key, ...extra }),
    size: () => ({ width: panel.getBoundingClientRect().width, height: panel.getBoundingClientRect().height }) };
}

test("top-right dragging expands right and upward while retaining left and bottom anchors", () => {
  const h = harness({ injectWindow: true }), before = h.panel.getBoundingClientRect();
  assert.equal(h.panel.style.height, undefined, "initial height remains automatic");
  const down = h.down(); assert.equal(down.prevented, true); assert.equal(down.stopped, true);
  const move = h.move({ clientX: 486, clientY: 364 });
  assert.equal(move.prevented, true);
  const after = h.panel.getBoundingClientRect();
  assert.deepEqual(h.size(), { width: 470, height: 520 });
  assert.equal(after.left, before.left); assert.equal(after.bottom, before.bottom);
  assert.equal(after.right, before.right + 100); assert.equal(after.top, before.top - 80);
  assert.equal(h.panel.style.left, "16px"); assert.equal(h.panel.style.bottom, "16px");
  assert.deepEqual([...new Set(h.writes)].sort(), ["height", "width"]);
  assert.deepEqual(h.captures, [7]); h.up(); assert.deepEqual(h.releases, [7]);
  h.move({ clientX: 900, clientY: 100 }); assert.deepEqual(h.size(), { width: 470, height: 520 });
});

test("drag dimensions clamp at minimum and viewport bounds, including small viewports", () => {
  const h = harness(); h.down();
  h.move({ clientX: -1000, clientY: 2000 }); assert.deepEqual(h.size(), { width: 280, height: 220 });
  h.move({ clientX: 4000, clientY: -4000 }); assert.deepEqual(h.size(), { width: 1168, height: 868 });
  h.move({ clientX: 400, clientY: 430 }); assert.deepEqual(h.size(), { width: 384, height: 454 });
  h.up();
  h.view.innerWidth = 240; h.view.innerHeight = 180; h.view.emit("resize");
  assert.deepEqual(h.size(), { width: 208, height: 148 });
  h.key("ArrowLeft", { shiftKey: true }); h.key("ArrowDown", { shiftKey: true });
  assert.deepEqual(h.size(), { width: 208, height: 148 }, "small viewports reduce both minimums");
});

test("only trusted primary drags and the matching pointer can change dimensions", () => {
  const h = harness();
  for (const invalid of [{ isTrusted: false }, { isPrimary: false }, { button: 2 }, { pointerId: -1 }, { clientX: NaN }]) {
    assert.equal(h.down(invalid).prevented, false);
    h.move({ clientX: 800, clientY: 100 });
    assert.deepEqual(h.size(), { width: 370, height: 440 });
  }
  h.down();
  h.down({ pointerId: 8, clientX: 700 });
  h.move({ pointerId: 8, clientX: 800 }); h.move({ isTrusted: false, clientX: 800 }); h.up({ pointerId: 8 });
  assert.deepEqual(h.size(), { width: 370, height: 440 });
  assert.deepEqual(h.captures, [7]);
  h.move({ clientX: 396, clientY: 434 }); assert.deepEqual(h.size(), { width: 380, height: 450 });
  h.move({ buttons: 0, clientX: 600 });
  h.move({ clientX: 900, clientY: 100 }); assert.deepEqual(h.size(), { width: 380, height: 450 });
  assert.deepEqual(h.releases, [7]);
});

test("arrow keys resize from the anchored corner, Shift uses larger steps, and shortcuts are untouched", () => {
  const h = harness();
  assert.equal(h.key("ArrowRight").prevented, true); h.key("ArrowUp");
  assert.deepEqual(h.size(), { width: 380, height: 450 });
  h.key("ArrowLeft", { shiftKey: true }); h.key("ArrowDown", { shiftKey: true });
  assert.deepEqual(h.size(), { width: 340, height: 410 });
  for (const extra of [{ isTrusted: false }, { ctrlKey: true }, { metaKey: true }, { altKey: true }])
    assert.equal(h.key("ArrowRight", extra).prevented, false);
  assert.equal(h.key("Enter").prevented, false);
  h.handle.disabled = true; assert.equal(h.key("ArrowRight").prevented, false); assert.equal(h.down().prevented, false);
  assert.deepEqual(h.size(), { width: 340, height: 410 });
  assert.equal(h.panel.style.left, "16px"); assert.equal(h.panel.style.bottom, "16px");
});

test("pointer cancellation, lost capture, blur, and Escape release a drag without later movement", () => {
  for (const finish of [h => h.view.emit("pointercancel"), h => {
    h.captured.clear(); h.handle.emit("lostpointercapture");
  }, h => h.view.emit("blur"), h => h.key("Escape")]) {
    const h = harness(); h.down(); h.move({ clientX: 426, clientY: 404 });
    const before = h.size(); finish(h);
    assert.equal(h.captured.size, 0);
    h.move({ clientX: 900, clientY: 100 }); assert.deepEqual(h.size(), before);
    h.down({ pointerId: 9 }); assert.equal(h.captured.has(9), true, "a fresh drag can start after cancellation");
    h.api.destroy();
  }
});

test("window events provide dragging when pointer capture is absent or throws", () => {
  for (const capture of ["missing", "throws"]) {
    const h = harness({ capture }); h.down(); h.move({ clientX: 446, clientY: 384 });
    assert.deepEqual(h.size(), { width: 430, height: 500 });
    const moveListener = h.view.listeners.get("pointermove")[0];
    assert.equal(moveListener.options.capture, true, "shadow-root bubbling guards cannot swallow the fallback");
    h.up(); h.move({ clientX: 900 }); assert.deepEqual(h.size(), { width: 430, height: 500 });
    h.api.destroy();
  }
});

test("viewport fitting cancels active drags and preserves an adjusted size through minimize and restore", () => {
  const h = harness(); h.api.refresh(); assert.equal(h.panel.style.height, undefined);
  h.down(); h.move({ clientX: 886, clientY: 144 });
  h.view.innerWidth = 500; h.view.innerHeight = 400; h.view.emit("resize");
  assert.deepEqual(h.size(), { width: 468, height: 368 }); assert.equal(h.captured.size, 0);
  h.move({ clientX: 400, clientY: 400 }); assert.deepEqual(h.size(), { width: 468, height: 368 });
  h.panel.hidden = true; h.view.innerWidth = 400; h.view.innerHeight = 300; h.api.fitViewport();
  assert.equal(h.panel.style.width, "368px"); assert.equal(h.panel.style.height, "268px");
  h.panel.hidden = false; h.api.fitViewport(); assert.deepEqual(h.size(), { width: 368, height: 268 });
});

test("destroy releases capture and removes every listener without touching the panel anchors", () => {
  const h = harness(); h.down(); h.move({ clientX: 426, clientY: 404 });
  const before = h.size(); h.api.destroy(); h.api.destroy();
  assert.equal(h.handle.listenerCount(), 0); assert.equal(h.view.listenerCount(), 0);
  assert.deepEqual(h.releases, [7]);
  h.down(); h.move({ clientX: 900, clientY: 100 }); h.key("ArrowRight");
  h.view.innerWidth = 300; h.view.innerHeight = 250; h.view.emit("resize"); h.api.fitViewport();
  assert.deepEqual(h.size(), before);
  assert.equal(h.panel.style.left, "16px"); assert.equal(h.panel.style.bottom, "16px");
});
