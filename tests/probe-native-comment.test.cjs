"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const QUESTION = "a".repeat(64);
const OTHER_QUESTION = "b".repeat(64);
const STORE = "cmGradingNativeLedger";

function fixture(options = {}) {
  const state = { events: [], textEvents: [], pointEvents: [], saves: 0, timers: new Map(), timerId: 0, gets: 0, writes: [], notes: [], scrolls: [], scrollX: 0, scrollY: 0, uuid: 0 };
  const storage = options.storage || {};
  let document, h;
  class FakeEvent {
    constructor(type, init = {}) { this.type = type; this.defaultPrevented = false; Object.assign(this, init); }
    preventDefault() { this.defaultPrevented = true; }
  }
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null; this.ownerDocument = document;
      this.attributes = {}; this.listeners = {}; this.hidden = false; this.disabled = false; this.readOnly = false;
      this._text = ""; this._value = ""; this.type = tag === "input" ? "text" : "button"; this.validity = { valid: true };
      this.rect = { left: 600, top: 320, width: 400, height: 320 }; this.fixed = true;
      this.scrollTop = 0; this.scrollLeft = 0; this.scrollWidth = this.clientWidth = 400; this.scrollHeight = this.clientHeight = 320;
    }
    get isConnected() {
      let node = this; while (node?.parentElement) node = node.parentElement;
      return node === document || Boolean(node?.host?.isConnected);
    }
    get isContentEditable() { return ["", "true", "plaintext-only"].includes(this.getAttribute("contenteditable")); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(""); }
    set textContent(value) { this._text = String(value); this.children = []; }
    get value() { return this._value; }
    set value(value) { this._value = String(value); }
    append(...children) { for (const child of children) { child.remove(); child.parentElement = this; child.ownerDocument = document; this.children.push(child); } }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    matches(selector) {
      return selector.split(",").some(raw => {
        const item = raw.trim(), tag = /^([a-z]+)/i.exec(item);
        if (tag && tag[1].toUpperCase() !== this.tagName) return false;
        for (const match of item.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)) {
          let value = match[1] === "type" ? this.type : match[1] === "hidden" ? this.hidden ? "" : null : this.getAttribute(match[1]);
          if (match[2] === undefined ? value === null : value !== match[2]) return false;
        }
        return Boolean(tag || item.startsWith("["));
      });
    }
    closest(selector) { for (let el = this; el && el !== document; el = el.parentElement) if (el.matches(selector)) return el; return null; }
    querySelectorAll(selector) {
      const found = [];
      for (const child of this.children) { if (child.matches(selector)) found.push(child); found.push(...child.querySelectorAll(selector)); }
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getRootNode() { let node = this; while (node.parentElement) node = node.parentElement; return node; }
    getBoundingClientRect() {
      const r = { ...this.rect };
      if (!this.fixed) { r.left -= state.scrollX; r.top -= state.scrollY; }
      return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top };
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatchEvent(event) {
      event.target = this;
      if (this === layer) state.events.push({ type: event.type, target: this, x: event.clientX, y: event.clientY });
      for (const fn of this.listeners[event.type] || []) fn(event);
      return !event.defaultPrevented;
    }
    click() { return this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true })); }
    focus() { document.activeElement = this; }
    scrollBy({ left = 0, top = 0 }) { this.scrollLeft += left; this.scrollTop += top; state.scrolls.push({ left, top, target: "element" }); }
  }
  class Textarea extends Element { constructor() { super("textarea"); } }
  class Input extends Element { constructor() { super("input"); } }
  for (const Type of [Textarea, Input]) Object.defineProperty(Type.prototype, "value", {
    get() { return this._value; }, set(value) { this._value = String(value); }, configurable: true
  });
  document = new Element("document"); document.ownerDocument = document;
  document.documentElement = new Element("html"); document.append(document.documentElement);
  document.body = new Element("body"); document.documentElement.append(document.body);
  document.body.rect = document.documentElement.rect = { left: 0, top: 0, width: 1200, height: 900 };
  const host = new Element("div"); document.body.append(host);
  const shadow = new Element("shadow-root"); shadow.host = host;
  const panel = new Element("section"); panel.rect = { left: 16, top: 450, width: 160, height: 400 }; shadow.append(panel);
  shadow.getElementById = id => id === "panel" ? panel : null;
  const page = new Element("div"), image = new Element("img"), layer = new Element("div");
  page.rect = image.rect = layer.rect = { left: 200, top: options.offscreen ? 1200 : 50, width: 900, height: 700 };
  page.fixed = image.fixed = layer.fixed = false;
  image.complete = true; image.naturalWidth = 900; image.naturalHeight = 700;
  page.append(image, layer); document.body.append(page);
  const popup = new Element("div"), editor = options.contenteditable ? new Element("div") : new Textarea(), points = new Input(), save = new Element("button");
  popup.rect = { left: 600, top: 320, width: 400, height: 320 };
  editor.rect = { left: 620, top: 340, width: 350, height: 140 };
  points.rect = { left: 620, top: 510, width: 80, height: 40 };
  save.rect = { left: 900, top: 510, width: 70, height: 40 };
  if (options.contenteditable) editor.setAttribute("contenteditable", "true");
  points.type = "number";
  save.disabled = options.disabledUntilInput !== false;
  if (!options.unlabelledSave) save.setAttribute("aria-label", "Save comment");
  popup.append(editor, points, save);
  const current = { element: image, source: "https://cdn.example.test/private-image.jpg?token=PRIVATE", token: "PRIVATE_SELECTION", pageURL: "https://app.crowdmark.com/PRIVATE_STUDENT" };
  image.currentSrc = current.source;
  let active = true;
  const window = {
    scrollBy({ left = 0, top = 0 }) { state.scrolls.push({ left, top, target: "window" }); state.scrollX += left; state.scrollY += top; }
  };
  document.elementsFromPoint = () => [layer];
  document.defaultView = window;
  const selection = { anchorNode: null, removeAllRanges() { this.anchorNode = null; }, addRange(range) { this.anchorNode = range.root; this.range = range; } };
  document.getSelection = () => selection;
  document.createRange = () => ({ selectNodeContents(node) { this.root = node; }, collapse(value) { this.collapsed = value; } });
  document.queryCommandSupported = () => !options.unsupportedEditable;
  document.execCommand = (command, _, value) => {
    assert.equal(command, "insertText"); assert.equal(document.activeElement, editor); assert.equal(selection.anchorNode, editor); assert.equal(selection.range.collapsed, true);
    editor.textContent = value; if (!options.saveAlwaysDisabled) save.disabled = false; return true;
  };
  editor.addEventListener("input", event => { if (!options.saveAlwaysDisabled) save.disabled = false; state.textEvents.push(event.type); options.onTextInput?.(h); });
  editor.addEventListener("change", event => state.textEvents.push(event.type));
  for (const type of ["input", "change"]) points.addEventListener(type, event => {
    state.pointEvents.push(event.type);
    if (type === "input") { if (!options.saveAlwaysDisabled) save.disabled = false; options.onPointInput?.(h); }
  });
  save.addEventListener("click", () => { state.saves++; options.onSave?.(h); if (!options.keepEditorOpen) popup.remove(); });
  const open = () => {
    if (popup.isConnected) return;
    page.append(popup);
    options.onOpen?.(h);
  };
  layer.addEventListener("pointerdown", event => {
    if (options.preventPointerDown) event.preventDefault();
    if ((options.openOn || "pointerdown") === "pointerdown") open();
    options.onPointerDown?.(h);
  });
  layer.addEventListener("mousedown", () => { if (options.openOn === "mousedown") open(); });
  const context = vm.createContext({
    document, window, location: new URL(current.pageURL), URL, console, Date, innerWidth: 1200, innerHeight: 900,
    HTMLTextAreaElement: Textarea, HTMLInputElement: Input, Event: FakeEvent, InputEvent: FakeEvent, MouseEvent: FakeEvent, PointerEvent: FakeEvent,
    getComputedStyle: el => ({ display: el.hidden ? "none" : "block", visibility: "visible", opacity: "1", transform: el.transform || "none", overflowX: "visible", overflowY: "visible" }),
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${(++state.uuid).toString(16).padStart(12, "0")}` },
    setTimeout: (fn, ms) => { const id = ++state.timerId; state.timers.set(id, { fn, ms }); return id; }, clearTimeout: id => state.timers.delete(id),
    browser: { storage: { local: {
      async get(key) { state.gets++; await options.onGet?.(h, state.gets); return { [key]: clone(storage[key]) }; },
      async set(value) { state.writes.push(clone(value)); await options.onSet?.(h, value); Object.assign(storage, clone(value)); }
    } } },
    fetch() { assert.fail("native adapter must not use a network endpoint"); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../probe-native-comment.js"), "utf8"), context);
  context.__CMSelectAnnotationTool = (_, doc, manual) => options.requireTool && !manual ? "required" : "ready";
  const module = {apply: (req) => context.__CMPlaceComment(image, {x: .3, y: .35, width: .2, height: .1}, req.comment, {panel, isCurrent: () => active && (!options.isOtherBusy || !options.isOtherBusy()), manualTool: req.manualTool, deduction: req.deduction})};
  h = { state, storage, context, module, image, layer, page, popup, editor, points, save, document, window, current, panel, selection,
    make: tag => tag === "input" ? new Input() : tag === "textarea" ? new Textarea() : new Element(tag),
    deactivate() { active = false; },
    open,
    request(extra = {}) { return { event: { type: "click", isTrusted: true, button: 0 }, comment: "Correct effective potential.", deduction: -1, anchor: { x: 0.6, y: 0.4 }, criterionId: "c_energy", questionKey: QUESTION, ...extra }; },
    async flush() { const timers = [...state.timers]; state.timers.clear(); for (const [, timer] of timers) timer.fn(); await tick(); },
    async settle(promise) {
      let done = false, result, error;
      promise.then(value => { done = true; result = value; }, value => { done = true; error = value; });
      for (let i = 0; i < 50 && !done; i++) { await tick(); await this.flush(); }
      assert.equal(done, true, "the operation must finish or cancel its timers");
      if (error) throw error;
      return clone(result);
    },
    run(extra = {}) { return this.settle(module.apply(this.request(extra))); },
    report() { return {}; }
  };
  return h;
}


test("probe press/release opens real native editor, enters text and negative points and saves once", async () => {
  const h = fixture(), result = await h.run();
  assert.equal(result.status, "visible");
  assert.equal(h.editor.value, "Correct effective potential.");
  assert.equal(h.points.value, "-1");
  assert.deepEqual(h.state.events.map(e=>e.type), ["pointerdown", "pointerup"]);
  assert.deepEqual(h.state.textEvents, ["input", "change"]);
  assert.deepEqual(h.state.pointEvents, ["input", "change"]); assert.equal(h.state.saves, 1);
});
test("probe falls back to mouse press when pointerdown has not opened an editor", async () => {
  const h = fixture({openOn:"mousedown",unlabelledSave:true});
  assert.equal((await h.run()).status,"visible");
  assert.deepEqual(h.state.events.map(e=>e.type),["pointerdown","mousedown","pointerup","mouseup"]);
  assert.equal(h.state.saves,1); assert.equal(h.points.value,"-1");
});
test("manual native tool selection is required before placement if no tool recognized",async()=>{
  const h=fixture({requireTool:true}); assert.equal((await h.run()).status,"tool_required"); assert.equal(h.state.events.length,0);
  assert.equal((await h.run({manualTool:true})).status,"visible"); assert.equal(h.state.saves,1);
});
test("supports probe's native contenteditable editor",async()=>{
  const h=fixture({contenteditable:true}); assert.equal((await h.run()).status,"visible"); assert.equal(h.editor.textContent,"Correct effective potential."); assert.equal(h.points.value,"-1");
});
test("pre-existing native editor is untouched",async()=>{
  const h=fixture(); h.open(); assert.equal((await h.run()).status,"manual"); assert.equal(h.state.saves,0); assert.equal(h.state.events.length,0);
});
test("nonblank points, existing text, ambiguous editors or unsafe Save never save",async()=>{
  for (const onOpen of [h=>h.points.value="-1", h=>h.editor.value="old comment", h=>h.popup.append(h.make("textarea")), h=>{const extra=h.make("button");extra.setAttribute("aria-label","Save comment");h.popup.append(extra);}]) {
    const h=fixture({onOpen}); const r=await h.run(); assert.equal(r.status,"unverified"); assert.equal(h.state.saves,0);assert.equal(h.state.pointEvents.length,0);
  }
});
test("stale page during text entry or missing editor cannot save or retry",async()=>{
  for(const options of [{onTextInput:h=>h.deactivate()}, {openOn:"never"}, {saveAlwaysDisabled:true}]){
    const h=fixture(options); assert.equal((await h.run()).status,"unverified"); assert.equal(h.state.saves,0);
  }
});
test("editor still open after save remains unverified, no second save",async()=>{
  const h=fixture({keepEditorOpen:true}); assert.equal((await h.run()).status,"unverified"); assert.equal(h.state.saves,1);
});

test("existing native comment pin near the proposed anchor blocks another placement",async()=>{
  const h=fixture(); const pin=h.make("div"); pin.rect={left:662,top:325,width:16,height:16}; pin.setAttribute("aria-label","Comment pin"); h.page.append(pin);
  assert.equal((await h.run()).status,"existing"); assert.equal(h.state.events.length,0); assert.equal(h.state.saves,0);
});


test("only negative integer deductions are accepted, and multi-point deductions are saved exactly", async()=>{
  for (const deduction of [undefined, 0, 1, -1.5, "-1", -Infinity]) {
    const h=fixture(); assert.equal((await h.run({deduction})).status,"manual"); assert.equal(h.state.events.length,0); assert.equal(h.state.saves,0);
  }
  const h=fixture({onSave:h=>assert.equal(h.points.value,"-4")});
  assert.equal((await h.run({deduction:-4})).status,"visible"); assert.equal(h.state.saves,1);
});
test("changed, invalid, or stale deduction never saves", async()=>{
  for (const onPointInput of [h=>h.points.value="1", h=>h.points.value="", h=>h.points.validity.valid=false, h=>h.deactivate()]) {
    const h=fixture({onPointInput}); assert.equal((await h.run()).status,"unverified"); assert.equal(h.state.saves,0);
  }
});
