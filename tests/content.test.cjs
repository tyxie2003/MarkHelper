"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const rubricContext = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../rubric.js"), "utf8"), rubricContext);
const activeRubric = rubricContext.__CMGradingRubric, activeFingerprint = rubricContext.__CMGradingRubricFingerprint;
const { Blob } = require("node:buffer");
const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8");
const errorSource = fs.readFileSync(path.join(__dirname, "../grading-errors.js"), "utf8");
const selectionSource = fs.readFileSync(path.join(__dirname, "../question-page-selection.js"), "utf8");
const clean = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const IMAGE_URL = "https://cdn.example.test/student-alice@example.test/answer.png?signature=PRIVATE_SIGNATURE";
const PAGE_URL = "https://app.crowdmark.com/grading/student-alice@example.test?student_id=PRIVATE_STUDENT_ID";
const RAW_ERROR = "PRIVATE_ERROR: " + IMAGE_URL;
function phaseReply(message) {
  const base = { status: "ok", requestId: message.requestId };
  if (message.type === "CM_GRADING_PREPARE") return { ...base, phase: "prepared", next_index: 0 };
  if (message.type === "CM_GRADING_FETCH_PAGE") return { ...base, phase: "page_fetched", page_index: message.page_index, next_index: message.page_index + 1 };
  if (message.type === "CM_GRADING_RUN") return { ...base, phase: "complete", analysis: {} };
  return base;
}

// A behavioral DOM stub: no browser, rendering engine, network, or timers run.
function harness(options = {}) {
  const state = { listeners: new Set(), blobs: [], downloads: [], canvasReads: 0, tokens: 0, timer: 0, timers: new Map(),
    legacyFactoryCalls: [], gradingUICalls: [], panelResizeCalls: [], sentMessages: [] };
  class Node {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.style = {}; this.attributes = {};
      this.children = []; this.events = {}; this.isConnected = true;
      this.hidden = false; this.disabled = false; this.value = ""; this.textContent = "";
      this.rect = { left: 100, top: 80, width: 600, height: 700, right: 700, bottom: 780 };
    }
    addEventListener(type, fn) { (this.events[type] ||= new Set()).add(fn); }
    removeEventListener(type, fn) { this.events[type]?.delete(fn); }
    emit(type, target = this) { for (const fn of this.events[type] || []) fn({ target, stopPropagation() {} }); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    getBoundingClientRect() { return { ...this.rect }; }
    closest() { return this.hidden || this.attributes["aria-hidden"] === "true" ? this : null; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    append(node) {
      node.parentNode = this; this.children.push(node);
      if (this.tagName === "SELECT" && this.children.length === 1) this.value = node.value;
    }
    replaceChildren() { this.children = []; this.value = ""; }
    get options() { return this.children; }
    get parentElement() { return this.parentNode || null; }
    remove() {
      this.isConnected = false;
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(node => node !== this);
    }
    focus() {}
    click() {
      if (this.disabled) return;
      if (this.tagName === "A") state.downloads.push({ href: this.href, name: this.download });
      return this.onclick?.({ target: this });
    }
    attachShadow() {
      state.shadow = new Node("shadow-root"); state.shadow.nodes = {};
      state.shadow.getElementById = id => state.shadow.nodes[id];
      Object.defineProperty(state.shadow, "innerHTML", { set(html) {
        state.shadowHTML = html;
        for (const match of html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*\bid="([^"]+)"[^>]*>/gi)) {
          const node = new Node(match[1]); node.id = match[2];
          node.hidden = /\bhidden\b/.test(match[0]); this.nodes[node.id] = node;
        }
      } });
      return state.shadow;
    }
    getContext() {
      if (options.errorStage === "context") return null;
      const fail = stage => {
        if (options.pixelReadable || stage !== (options.errorStage || "read")) return;
        const error = new Error(RAW_ERROR); error.name = options.errorName || "SecurityError"; throw error;
      };
      return {
        drawImage() { fail("draw"); },
        getImageData() { state.canvasReads++; fail("read"); return { data: new Uint8ClampedArray([9, 123, 241, 87]) }; }
      };
    }
  }
  const image = new Node("img"); image.currentSrc = IMAGE_URL; image.attributes.src = IMAGE_URL;
  image.attributes.alt = "Handwritten answer by student-alice@example.test";
  image.naturalWidth = 1800; image.naturalHeight = 2100; image.complete = true;
  const document = new Node("document"); document.documentElement = new Node("html");
  const images = [image];
  if (options.twoImages) {
    const second = new Node("img"); second.currentSrc = IMAGE_URL.replace("answer.png", "answer-2.png"); second.attributes.src = second.currentSrc;
    second.naturalWidth = 1800; second.naturalHeight = 2100; second.complete = true;
    second.rect.top = 1000; second.rect.bottom = 1700; images.push(second);
  }
  for (const [index, element] of images.entries()) {
    element.css = options.imageStyles?.[index] || {};
    document.documentElement.append(element);
  }
  document.createElement = tag => new Node(tag);
  document.querySelectorAll = selector => {
    const tags = selector.split(",").map(tag => tag.toUpperCase());
    return images.filter(element => element.isConnected && tags.includes(element.tagName));
  };
  const window = new Node("window"), location = new URL(PAGE_URL);
  class TestURL extends URL {
    static createObjectURL(blob) { state.blobs.push(blob); return "blob:test-report-" + state.blobs.length; }
    static revokeObjectURL() {}
  }
  class Observer { observe() {} unobserve() {} disconnect() {} }
  const legacyFactories = Object.fromEntries(["__CMCreateNativeCommentTest", "__CMCreatePinPlacementTest", "__CMCreateGradingNative"].map(name => [name, () => {
    state.legacyFactoryCalls.push(name);
    throw new Error("review-only content must not construct " + name);
  }]));
  const context = vm.createContext({
    ...(options.legacyFactories ? legacyFactories : {}),
    ...(options.resizeFactory ? {
      __CMCreatePanelResize(config) {
        state.panelResizeConfig = config;
        return {
          fitViewport() { state.panelResizeCalls.push("fitViewport"); },
          destroy() { state.panelResizeCalls.push("destroy"); }
        };
      }
    } : {}),
    ...(options.gradingFactory ? {
      __CMCreateGradingUI(config) {
        state.gradingUIConfig = config;
        state.gradingSelectedPages = config.getPages().filter(page => page.selected);
        return {
          report() { return { phase: "grading_ui_fixture", analysis_requests: 0 }; },
          selectedPages() { return state.gradingSelectedPages.map(page => ({ ...page })); },
          refresh() { state.gradingUICalls.push(["refresh"]); },
          invalidate(reason) { state.gradingUICalls.push(["invalidate", reason]); },
          pause(value) { state.gradingUICalls.push(["pause", value]); },
          destroy() { state.gradingUICalls.push(["destroy"]); }
        };
      }
    } : {}),
    document, window, location, URL: TestURL, Blob,
    navigator: { userAgent: "Mozilla/5.0 Version/26.0 Safari/605.1.15" }, innerWidth: 1200, innerHeight: 900,
    crypto: { randomUUID: options.randomUUID || (() => "PRIVATE_SELECTION_TOKEN_" + ++state.tokens) },
    getComputedStyle: node => ({ display: "block", visibility: "visible", opacity: "1", filter: "none", ...node.css }),
    MutationObserver: Observer, ResizeObserver: Observer,
    requestAnimationFrame: () => ++state.timer, cancelAnimationFrame() {},
    setTimeout: (callback, delay) => { const id = ++state.timer; state.timers.set(id, { callback, delay }); return id; },
    clearTimeout: id => state.timers.delete(id), setInterval: () => ++state.timer, clearInterval() {},
    browser: { runtime: { id: "probe-extension", sendMessage(message) {
      state.sentMessages.push(clean(message));
      const custom = options.onRuntimeMessage?.(message);
      return custom === undefined ? Promise.resolve(phaseReply(message)) : Promise.resolve(custom);
    }, onMessage: {
      addListener: fn => state.listeners.add(fn), removeListener: fn => state.listeners.delete(fn)
    } } },
    fetch() { assert.fail("content probe must never fetch"); }
  });
  vm.runInContext(errorSource, context, { filename: "grading-errors.js" });
  vm.runInContext(selectionSource, context, { filename: "question-page-selection.js" });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../rubric.js"), "utf8"), context);
  vm.runInContext(source, context, { filename: "content.js" });
  const click = id => state.shadow.nodes[id].click();
  return {
    state, image, images, location, document, click,
    select() { click("use"); },
    async send(message, sender = { id: "probe-extension" }) {
      const listener = [...state.listeners][0]; let replied = false, reply;
      const result = listener?.(message, sender, value => { replied = true; reply = value; });
      return clean(replied ? reply : await result);
    },
    async selection() { return this.send({ type: "CM_GET_IMAGE_SELECTION" }); },
    async result(token, extra = {}) {
      return this.send({ type: "CM_IMAGE_ACCESS_RESULT", token, status: "readable", byte_count: 1234,
        mime_type: "image/png", ...extra });
    },
    async report() { click("report"); return JSON.parse(await state.blobs.at(-1).text()); }
  };
}

test("non-Crowdmark host exits without touching DOM or extension APIs", () => {
  const unexpected = new Proxy({}, { get() { assert.fail("non-Crowdmark page was accessed"); } });
  vm.runInNewContext(source, { location: { hostname: "other.example.test" }, document: unexpected, browser: unexpected });
});

test("selection URLs and results are restricted to this extension", async () => {
  const h = harness(); h.select();
  const selected = await h.selection(); assert.equal(selected.available, true);
  assert.equal(selected.url, IMAGE_URL); assert.equal(selected.source_origin, "https://cdn.example.test");
  for (const sender of [{ id: "other-extension" }, {}]) {
    assert.equal(await h.send({ type: "CM_GET_IMAGE_SELECTION" }, sender), undefined);
    assert.equal(await h.send({ type: "CM_IMAGE_ACCESS_RESULT", token: selected.token, status: "readable" }, sender), undefined);
  }
  assert.equal((await h.report()).selected_surface.extension_fetch.status, "not-tested");
});

test("tainted-canvas errors retain the safe name and read stage, never the raw error", async () => {
  const h = harness(); h.select(); const report = await h.report();
  assert.equal(report.selected_surface.pixel_access, "blocked");
  assert.equal(report.selected_surface.pixel_error_name, "SecurityError");
  assert.equal(report.selected_surface.pixel_error_stage, "read");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_ERROR|PRIVATE_SIGNATURE|student-alice/);
});

test("drawing failure and missing canvas context are not mislabeled as CORS", async () => {
  for (const [options, name, stage] of [
    [{ errorStage: "draw", errorName: "InvalidStateError" }, "InvalidStateError", "draw"],
    [{ errorStage: "context" }, "Error", "context"]
  ]) {
    const h = harness(options); h.select(); const selected = (await h.report()).selected_surface;
    assert.equal(selected.pixel_access, "failed"); assert.equal(selected.pixel_error_name, name);
    assert.equal(selected.pixel_error_stage, stage);
  }
});

test("reselections rotate tokens and reject late results for the previous selection", async () => {
  const h = harness(); h.select(); const previous = await h.selection();
  h.select(); const current = await h.selection(); assert.notEqual(current.token, previous.token);
  assert.deepEqual(await h.result(previous.token), { accepted: false });
  assert.equal((await h.report()).selected_surface.extension_fetch.status, "not-tested");
  assert.deepEqual(await h.result(current.token), { accepted: true });
  assert.deepEqual((await h.report()).selected_surface.extension_fetch,
    { status: "readable", byte_count: 1234, mime_type: "image/png" });
});

for (const [name, mutate] of [
  ["image source changes", h => { h.image.currentSrc = "https://cdn.example.test/other-answer.png"; }],
  ["navigation URL changes", h => { h.location.href = "https://app.crowdmark.com/grading/next-answer"; }],
  ["selected image removal", h => { h.image.isConnected = false; }]
]) test(name + " reject old results immediately, without waiting for an observer", async () => {
  const h = harness(); h.select(); const selected = await h.selection(); mutate(h);
  assert.deepEqual(await h.result(selected.token), { accepted: false });
  assert.equal((await h.selection()).available, false); assert.equal((await h.report()).selected_surface, null);
});

test("pause and image reload invalidate a pending selection", async () => {
  for (const invalidate of [h => h.click("pause"), h => h.document.emit("load", h.image)]) {
    const h = harness(); h.select(); const selected = await h.selection(); invalidate(h);
    assert.deepEqual(await h.result(selected.token), { accepted: false });
    assert.equal((await h.selection()).available, false);
  }
});

test("export only includes structural and allowlisted result metadata", async () => {
  const h = harness({ pixelReadable: true }); h.select(); const selected = await h.selection();
  assert.deepEqual(await h.result(selected.token, {
    error_name: RAW_ERROR, http_status: "200 PRIVATE_STUDENT_ID", url: IMAGE_URL,
    error_message: RAW_ERROR, page: PAGE_URL, pixels: [9, 123, 241, 87], student: "student-alice@example.test"
  }), { accepted: true });
  const report = await h.report(), serialized = JSON.stringify(report);
  assert.equal(h.state.canvasReads, 1); assert.equal(report.selected_surface.pixel_access, "readable");
  assert.deepEqual(report.selected_surface.extension_fetch,
    { status: "readable", byte_count: 1234, mime_type: "image/png" });
  for (const secret of [IMAGE_URL, PAGE_URL, selected.token, RAW_ERROR, "PRIVATE_SIGNATURE", "PRIVATE_STUDENT_ID",
    "student-alice", "cdn.example.test", "[9,123,241,87]"])
    assert.equal(serialized.includes(secret), false, "report leaked " + secret);
  const keys = [];
  function walk(value) {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) { keys.push(key); walk(child); }
  }
  walk(report);
  for (const key of ["url", "token", "pixels", "student", "error_message", "page"])
    assert.equal(keys.includes(key), false, "report retained forbidden field " + key);
  assert.equal(h.state.downloads.at(-1).name, "crowdmark-compatibility-report.json");
});

test("unknown statuses are rejected and malformed metadata cannot enter the report", async () => {
  const h = harness(); h.select(); const selected = await h.selection();
  assert.deepEqual(await h.result(selected.token, { status: RAW_ERROR }), { accepted: false });
  assert.deepEqual(await h.result(selected.token, {
    status: "network_error", byte_count: 20 * 1024 * 1024 + 1,
    mime_type: "image/png;student=PRIVATE_STUDENT_ID", error_name: "UnexpectedPrivateError", http_status: 700
  }), { accepted: true });
  assert.deepEqual((await h.report()).selected_surface.extension_fetch, { status: "network_error" });
});

test("closing the probe unregisters its message handler", async () => {
  const h = harness(); h.select(); h.click("close");
  assert.equal(h.state.listeners.size, 0); assert.equal(await h.selection(), undefined);
});

test("v0.8.6 reports checkmark-capable review mode without legacy placement sections", async () => {
  const h = harness({ gradingFactory: true, legacyFactories: true });
  const report = await h.report();
  assert.equal(report.probe_version, 7);
  assert.equal(report.extension_version, "0.8.6");
  assert.equal(report.mode, "review_with_annotations");
  assert.equal(report.native_writes_enabled, false);
  assert.deepEqual(report.grading_pilot, { phase: "grading_ui_fixture", analysis_requests: 0 });
  for (const key of ["native_comment_test", "pin_placement_test", "grading_native"])
    assert.equal(Object.hasOwn(report, key), false, "review-only report retained " + key);
  assert.equal(report.limitations.ai_judgments_verified_automatically, false);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|student-alice|https:/);
});

test("content never constructs legacy comment factories or exposes legacy writer controls", async () => {
  const h = harness({ gradingFactory: true, legacyFactories: true });
  assert.deepEqual(h.state.legacyFactoryCalls, []);
  assert.deepEqual(Object.keys(h.state.gradingUIConfig).sort(),
    ["host", "shadow", "mount", "getPages", "analyze", "note", "onSelectionChange"].sort());
  assert.equal(h.state.gradingUIConfig.mount, h.state.shadow.nodes["grading-section"]);
  assert.match(h.state.shadowHTML, /Crowdmark formula review[^<]*v0\.8\.6/);
  assert.deepEqual(Object.keys(h.state.shadow.nodes).filter(id => /native|placement|approve|grading-stop/i.test(id)), []);
  assert.doesNotMatch(h.state.shadowHTML, /Stop applying comment|Approve (?:and|&|&amp;) place/i);
  assert.equal(h.state.gradingSelectedPages.length, 1, "page discovery needs only the review UI");
  const result = await h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages);
  assert.equal(result.status, "ok");
  h.click("pause"); h.click("pause"); h.click("close");
  assert.ok(h.state.gradingUICalls.some(([kind, value]) => kind === "pause" && value === true));
  assert.ok(h.state.gradingUICalls.some(([kind, value]) => kind === "pause" && value === false));
  assert.ok(h.state.gradingUICalls.some(([kind]) => kind === "destroy"));
  assert.deepEqual(h.state.legacyFactoryCalls, [], "analysis and lifecycle actions must remain review-only");
});

test("question-page selection follows transparency, including offscreen answer images", async () => {
  const h = harness({ gradingFactory: true, twoImages: true, imageStyles: [{ opacity: "0.25" }, { opacity: "1" }] });
  const pages = h.state.gradingUIConfig.getPages();
  assert.equal(pages.selection.available, true);
  assert.equal(pages.selection.reason, "opacity_groups");
  assert.deepEqual(clean(pages.map(page => page.selected)), [false, true]);
  assert.deepEqual(clean(pages.map(page => page.autoSelected)), [false, true]);
  assert.equal(pages[1].element, h.images[1]);
  assert.ok(h.images[1].rect.top > 900, "the selected page is outside the viewport");
  assert.equal(pages[1].contextKey, pages.selection.key);
  const report = await h.report();
  assert.deepEqual(report.question_page_detection, { available: true, reason: "opacity_groups", selected_count: 1,
    dimmed_count: 1, opacity_min: 0.25, opacity_max: 1 });
  assert.doesNotMatch(JSON.stringify(report), /contextKey|auto:p|PRIVATE_|student-alice|https:/);
  h.images[0].css.opacity = "1"; h.images[1].css.opacity = "1";
  const manual = h.state.gradingUIConfig.getPages();
  assert.equal(manual.selection.available, false);
  assert.equal(manual.selection.reason, "no_contrast");
  assert.equal(manual.some(page => page.selected), false, "equal-opacity pages need manual selection");
});

test("panel resize is wired to its own handle and destroyed on close; rubric is at the bottom", () => {
  const h = harness({ gradingFactory: true, resizeFactory: true });
  assert.equal(h.state.panelResizeConfig.panel, h.state.shadow.nodes.panel);
  assert.equal(h.state.panelResizeConfig.handle, h.state.shadow.nodes["resize-panel"]);
  h.click("minimize"); h.click("show-panel");
  assert.deepEqual(h.state.panelResizeCalls, ["fitViewport"]);
  const html = h.state.shadowHTML;
  for (const id of ["grading-section", "report", "pause", "close"])
    assert.ok(html.indexOf('id="rubric-details"') > html.indexOf('id="' + id + '"'), "rubric must follow " + id);
  assert.equal(h.state.shadow.nodes["rubric-summary"].textContent, `Your rubric · ${activeRubric.total_points} points · ${activeRubric.title}`);
  for (const item of activeRubric.criteria) assert.ok(h.state.shadow.nodes["rubric-breakdown"].textContent.includes(`${item.label}: ${item.max_points}${item.review_note ? " (human review)" : ""}`));
  h.click("close");
  assert.deepEqual(h.state.panelResizeCalls, ["fitViewport", "destroy"]);
});

test("grading requests require their active nonce, current pages and the owning extension", async () => {
  let resolve;
  const waiting = new Promise(done => { resolve = done; });
  const h = harness({ gradingFactory: true, onRuntimeMessage: message => message.type === "CM_GRADING_PREPARE" ? waiting : undefined });
  const pending = h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages);
  const request = h.state.sentMessages.find(message => message.type === "CM_GRADING_PREPARE");
  assert.ok(request?.requestId);
  assert.deepEqual(await h.send({ type: "CM_GET_GRADING_REQUEST", requestId: "wrong" }), { available: false, reason: "nonce_mismatch" });
  assert.equal(await h.send({ type: "CM_GET_GRADING_REQUEST", requestId: request.requestId }, { id: "foreign-extension" }), undefined);
  const snapshot = await h.send({ type: "CM_GET_GRADING_REQUEST", requestId: request.requestId });
  assert.equal(snapshot.available, true); assert.equal(snapshot.pages[0].url, IMAGE_URL);
  h.click("pause");
  assert.ok(h.state.sentMessages.some(message => message.type === "CM_GRADING_CANCEL" && message.requestId === request.requestId));
  assert.deepEqual(await h.send({ type: "CM_GET_GRADING_REQUEST", requestId: request.requestId }), { available: false, reason: "no_active_request" });
  resolve(phaseReply(request));
  assert.equal((await pending).code, "stale_selection");
});

test("grading snapshot replies are synchronous and export only safe messaging counters", async () => {
  let resolve;
  const h = harness({ gradingFactory: true, onRuntimeMessage: message => message.type === "CM_GRADING_PREPARE" ? new Promise(done => { resolve = done; }) : undefined });
  const pending = h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages);
  const request = h.state.sentMessages.find(message => message.type === "CM_GRADING_PREPARE");
  const listener = [...h.state.listeners][0]; let reply;
  const returned = listener({ type: "CM_GET_GRADING_REQUEST", requestId: request.requestId, checkpoint: "before_image" }, { id: "probe-extension" }, value => { reply = value; });
  assert.equal(returned, false); assert.equal(reply.available, true); assert.equal(reply.requestId, request.requestId);
  const report = await h.report();
  for (const [key, value] of Object.entries({ transport: "content_requests", commands_sent: 1, responses_received: 0, last_command: "prepare", received: 1, replied: 1, rejected_sender: 0, unavailable: 0, last_reply: "available", last_checkpoint: "before_image" })) assert.equal(report.grading_messaging[key], value);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|student-alice|https:/);
  resolve(phaseReply(request)); await pending;
});

// Exercise the real content/background message contract together. Only Safari's
// transport, the DOM, local service and image HTTP responses are simulated.
function gradingIntegration(options = {}) {
  const handlers = [], requests = [], commands = [];
  const requestId = "12345678-1234-4321-1234-123456789012", token = "integration_connection_code_1234567890";
  const storage = { cmGradingBridgeConnection: { token } };
  let h;
  const browser = {
    runtime: { id: "probe-extension", getURL: name => "safari-web-extension://test/" + name, onMessage: { addListener: fn => handlers.push(fn) } },
    storage: { local: {
      async get(key) { return clean({ [key]: storage[key] }); },
      async set(values) { Object.assign(storage, clean(values)); },
      async remove(key) { delete storage[key]; }
    } },
    permissions: { async contains() { return true; } },
    tabs: { async sendMessage() { assert.fail("grading must work without any background-to-content messaging"); } }
  };
  const context = vm.createContext({ browser, URL, AbortController, setTimeout, clearTimeout, Uint8Array, TextDecoder,
    btoa: s => Buffer.from(s, "binary").toString("base64"),
    fetch: async (url, config) => {
      requests.push({ url, config });
      if (url.endsWith("/health")) return new Response(JSON.stringify({ status: "ok", version: "0.6.5", post_check: true, model: "gpt-6.2-astra", rubric_total: activeRubric.total_points, rubric_fingerprint: activeFingerprint }));
      if (url.endsWith("/analyze")) return new Response(JSON.stringify({ status: "ok", analysis: { criteria: [], errors: [], review_notes: [] }, ...(options.statistics ? { statistics: options.statistics } : {}) }));
      return new Response(Buffer.from([255, 216, 255, 224, 1, 2]), { headers: { "content-type": "image/jpeg" } });
    }
  });
  for (const name of ["rubric.js", "background.js", "grading-errors.js", "grading-background.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", name), "utf8"), context, { filename: name });
  h = harness({ gradingFactory: true, legacyFactories: true, twoImages: true, imageStyles: options.imageStyles, randomUUID: () => requestId,
    onRuntimeMessage: async message => {
      commands.push(clean(message));
      for (const handler of handlers) {
        const result = handler(message, { id: "probe-extension", url: h?.location.href || PAGE_URL, documentId: "fixture-document", tab: { id: 7 }, frameId: 0 });
        if (result !== undefined) {
          const reply = await result;
          options.afterCommand?.(message, h);
          return message.type === options.dropReplyType ? undefined : reply;
        }
      }
    }
  });
  if (!options.useAutoSelection) h.state.gradingSelectedPages = h.state.gradingUIConfig.getPages();
  return { h, requests, commands, storage, async run(mode) { return clean(await h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages, mode)); } };
}

test("two selected pages complete via incoming commands with reverse messaging unavailable", async () => {
  const session = gradingIntegration(), result = await session.run();
  assert.equal(result.status, "ok");
  assert.deepEqual(session.commands.filter(message => ["CM_GRADING_PREPARE", "CM_GRADING_FETCH_PAGE", "CM_GRADING_RUN"].includes(message.type)).map(message => [message.type, message.page_index]),
    [["CM_GRADING_PREPARE", undefined], ["CM_GRADING_FETCH_PAGE", 0], ["CM_GRADING_FETCH_PAGE", 1], ["CM_GRADING_RUN", undefined]]);
  assert.equal(session.requests.filter(r => r.url.endsWith("/health")).length, 1);
  assert.equal(session.requests.filter(r => r.url.startsWith("https:")).length, 2);
  const uploads = session.requests.filter(r => r.url.endsWith("/analyze")); assert.equal(uploads.length, 1);
  assert.deepEqual(JSON.parse(uploads[0].config.body).pages.map(p => p.id), ["p1", "p2"]);
  assert.doesNotMatch(uploads[0].config.body, /PRIVATE_|student-alice|https:/);
  const report = await session.h.report();
  assert.equal(report.grading_messaging.transport, "content_requests");
  assert.equal(report.grading_messaging.commands_sent, 4); assert.equal(report.grading_messaging.responses_received, 4);
  assert.equal(report.grading_messaging.received, 0); assert.equal(report.grading_messaging.last_checkpoint, "after_analysis");
  assert.deepEqual(session.h.state.legacyFactoryCalls, []);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|student-alice|https:/);
});

test("lost phase replies halt without retry and a lost RUN reply preserves upload uncertainty", async () => {
  for (const [dropReplyType, checkpoint, checked, fetched, uploaded] of [["CM_GRADING_PREPARE", "initial", false, 0, false], ["CM_GRADING_FETCH_PAGE", "before_image", true, 0, false], ["CM_GRADING_RUN", "before_upload", true, 2, true]]) {
    const session = gradingIntegration({ dropReplyType }), result = await session.run();
    assert.equal(result.code, "selection_check_failed");
    assert.equal(result.diagnostics.selection_checkpoint, checkpoint);
    assert.equal(result.diagnostics.selection_reason, "no_reply");
    assert.equal(result.diagnostics.local_service_checked, checked);
    assert.equal(result.diagnostics.images_fetched, fetched);
    assert.equal(result.diagnostics.analysis_command_sent, uploaded);
    assert.equal(result.diagnostics.analysis_request_sent, uploaded ? undefined : false);
    assert.equal(result.diagnostics.analysis_response_received, uploaded ? undefined : false);
    assert.equal(session.requests.filter(r => r.url.endsWith("/analyze")).length, uploaded ? 1 : 0);
    assert.equal(session.commands.filter(message => message.type === dropReplyType).length, 1);
    assert.ok(session.commands.some(message => message.type === "CM_GRADING_CANCEL"));
    const report = await session.h.report();
    assert.equal(report.grading_messaging.responses_received, report.grading_messaging.commands_sent - 1);
    assert.ok(report.recent_event_categories.includes("grading-analysis-stopped"));
  }
});

test("every phase revalidates all captured pages before continuing or displaying a result", async () => {
  for (const [phase, index, imageCount, uploadCount] of [["CM_GRADING_PREPARE", undefined, 0, 0], ["CM_GRADING_FETCH_PAGE", 0, 1, 0], ["CM_GRADING_FETCH_PAGE", 1, 2, 0], ["CM_GRADING_RUN", undefined, 2, 1]]) {
    const session = gradingIntegration({ afterCommand(message, h) {
      if (message.type === phase && message.page_index === index) h.images[1].currentSrc += "&CHANGED=1";
    } }), result = await session.run();
    assert.equal(result.code, "stale_selection");
    assert.equal(result.diagnostics.selection_reason, "stale_page");
    assert.equal(session.requests.filter(r => r.url.startsWith("https:")).length, imageCount);
    assert.equal(session.requests.filter(r => r.url.endsWith("/analyze")).length, uploadCount);
    assert.deepEqual(session.h.state.legacyFactoryCalls, []);
  }
});

test("question changes expressed only through dimming invalidate every analysis phase", async () => {
  for (const [phase, fetched, uploaded] of [["CM_GRADING_PREPARE", 0, 0], ["CM_GRADING_FETCH_PAGE", 1, 0], ["CM_GRADING_RUN", 1, 1]]) {
    const session = gradingIntegration({ useAutoSelection: true, imageStyles: [{ opacity: "1" }, { opacity: "0.25" }],
      afterCommand(message, h) {
        if (message.type === phase) {
          h.images[0].css.opacity = "0.25";
          h.images[1].css.opacity = "1";
        }
      }
    });
    assert.equal(session.h.state.gradingSelectedPages.length, 1);
    const result = await session.run();
    assert.equal(result.code, "stale_selection");
    assert.equal(result.diagnostics.selection_reason, "stale_page");
    assert.equal(session.requests.filter(r => r.url.startsWith("https:")).length, fetched);
    assert.equal(session.requests.filter(r => r.url.endsWith("/analyze")).length, uploaded);
    assert.ok(session.commands.some(message => message.type === "CM_GRADING_CANCEL"));
  }
});

test("same-URL dimming changes clear stale popup metadata before publication", async () => {
  const h = harness({ gradingFactory: true, twoImages: true, imageStyles: [{ opacity: "1" }, { opacity: "0.25" }] });
  h.state.gradingUIConfig.onSelectionChange(h.state.gradingSelectedPages);
  h.images[0].css.opacity = "0.25"; h.images[1].css.opacity = "1";
  await new Promise(resolve => setImmediate(resolve));
  const publications = h.state.sentMessages.filter(message => message.type === "CM_GRADING_SET_HOSTS");
  assert.equal(publications.length, 1);
  assert.deepEqual(publications[0], { type: "CM_GRADING_SET_HOSTS", origins: [], page_count: 0 });
  assert.equal((await h.send({ type: "CM_GET_GRADING_PAGES" })).available, false);
});

test("same-URL image reload cannot continue analysis even if the manual group key is unchanged", async () => {
  for (const invalidate of [image => { image.complete = false; }, image => { image.naturalWidth = 0; }]) {
    let resolve;
    const h = harness({ gradingFactory: true, twoImages: true, imageStyles: [{ opacity: "0.5" }, { opacity: "0.5" }],
      onRuntimeMessage: message => message.type === "CM_GRADING_PREPARE" ? new Promise(done => { resolve = done; }) : undefined });
    const pages = h.state.gradingUIConfig.getPages(), previousKey = pages.selection.key;
    const pending = h.state.gradingUIConfig.analyze([pages[0]]);
    const request = h.state.sentMessages.find(message => message.type === "CM_GRADING_PREPARE");
    invalidate(h.image);
    assert.equal(h.state.gradingUIConfig.getPages().selection.key, previousKey);
    assert.deepEqual(await h.send({ type: "CM_GET_GRADING_REQUEST", requestId: request.requestId }), { available: false, reason: "stale_page" });
    resolve(phaseReply(request));
    assert.equal((await pending).code, "stale_selection");
    assert.equal(h.state.sentMessages.some(message => ["CM_GRADING_FETCH_PAGE", "CM_GRADING_RUN"].includes(message.type)), false);
  }
});

test("wrong nonces and malformed phase acknowledgements cannot advance analysis", async () => {
  for (const mutate of [reply => { reply.requestId = "foreign-request"; }, reply => { reply.phase = "complete"; }, reply => { reply.next_index = 1; }]) {
    const h = harness({ gradingFactory: true, onRuntimeMessage(message) {
      if (message.type !== "CM_GRADING_PREPARE") return undefined;
      const reply = phaseReply(message); mutate(reply); return reply;
    } });
    const result = await h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages);
    assert.equal(result.code, "selection_check_failed");
    assert.equal(h.state.sentMessages.some(message => message.type === "CM_GRADING_FETCH_PAGE" || message.type === "CM_GRADING_RUN"), false);
    assert.equal(h.state.sentMessages.filter(message => message.type === "CM_GRADING_PREPARE").length, 1);
  }
});

test("a message that never settles times out once and never retries its command", async () => {
  for (const [type, delay] of [["CM_GRADING_PREPARE", 15000], ["CM_GRADING_FETCH_PAGE", 30000], ["CM_GRADING_RUN", 225000]]) {
    const h = harness({ gradingFactory: true, onRuntimeMessage: message => message.type === type ? new Promise(() => {}) : undefined });
    const pending = h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages);
    await new Promise(resolve => setImmediate(resolve));
    const timeout = [...h.state.timers.values()].find(timer => timer.delay === delay); assert.ok(timeout);
    timeout.callback(); const result = await pending;
    assert.equal(result.code, "selection_check_failed"); assert.equal(result.diagnostics.selection_reason, "no_reply");
    assert.equal(h.state.sentMessages.filter(message => message.type === type).length, 1);
    assert.ok(h.state.sentMessages.some(message => message.type === "CM_GRADING_CANCEL"));
    if (type === "CM_GRADING_RUN") { assert.equal(result.diagnostics.analysis_command_sent, true); assert.equal(Object.hasOwn(result.diagnostics, "analysis_request_sent"), false); }
  }
});

test("pause releases a hung phase immediately and ignores its later response", async () => {
  let resolve;
  const h = harness({ gradingFactory: true, onRuntimeMessage: message => message.type === "CM_GRADING_PREPARE" ? new Promise(done => { resolve = done; }) : undefined });
  const pending = h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages);
  const request = h.state.sentMessages.find(message => message.type === "CM_GRADING_PREPARE");
  h.click("pause");
  assert.equal((await pending).code, "stale_selection");
  resolve(phaseReply(request)); await new Promise(done => setImmediate(done));
  assert.equal(h.state.sentMessages.some(message => message.type === "CM_GRADING_FETCH_PAGE" || message.type === "CM_GRADING_RUN"), false);
});

test("popup publication includes only origins and counts and clears on pause and close", async () => {
  const h = harness({ gradingFactory: true, twoImages: true });
  h.state.gradingUIConfig.onSelectionChange(h.state.gradingUIConfig.getPages());
  await new Promise(resolve => setImmediate(resolve));
  let payload = h.state.sentMessages.filter(message => message.type === "CM_GRADING_SET_HOSTS").at(-1);
  assert.deepEqual(payload, { type: "CM_GRADING_SET_HOSTS", origins: ["https://cdn.example.test"], page_count: 2 });
  assert.doesNotMatch(JSON.stringify(payload), /PRIVATE_|student-alice|answer\.png/);
  h.click("pause"); await new Promise(resolve => setImmediate(resolve));
  payload = h.state.sentMessages.filter(message => message.type === "CM_GRADING_SET_HOSTS").at(-1);
  assert.deepEqual(payload, { type: "CM_GRADING_SET_HOSTS", origins: [], page_count: 0 });
  h.click("pause"); await new Promise(resolve => setImmediate(resolve));
  h.click("close"); await new Promise(resolve => setImmediate(resolve));
  payload = h.state.sentMessages.filter(message => message.type === "CM_GRADING_SET_HOSTS").at(-1);
  assert.equal(payload.page_count, 0); assert.deepEqual(payload.origins, []);
});

test("obsolete queued host metadata is skipped and navigation clears it before publication", async () => {
  for (const navigate of [false, true]) {
    const h = harness({ gradingFactory: true, twoImages: true });
    await new Promise(resolve => setImmediate(resolve));
    h.state.sentMessages.length = 0;
    h.state.gradingUIConfig.onSelectionChange(h.state.gradingUIConfig.getPages());
    if (navigate) h.location.href = "https://app.crowdmark.com/grading/new-answer";
    else h.state.gradingUIConfig.onSelectionChange([]);
    await new Promise(resolve => setImmediate(resolve));
    const publications = h.state.sentMessages.filter(message => message.type === "CM_GRADING_SET_HOSTS");
    assert.equal(publications.length, 1);
    assert.deepEqual(publications[0].origins, []); assert.equal(publications[0].page_count, 0);
  }
});

test("changed or reloaded grading pages cancel analysis even without a legacy selected surface", async () => {
  for (const mutation of [
    async h => { h.image.currentSrc += "&changed=1"; await h.report(); },
    async h => { h.document.emit("load", h.image); },
    async h => { h.location.href = "https://app.crowdmark.com/grading/new-answer"; await h.report(); }
  ]) {
    let resolve;
    const waiting = new Promise(done => { resolve = done; });
    const h = harness({ gradingFactory: true, onRuntimeMessage: message => message.type === "CM_GRADING_PREPARE" ? waiting : undefined });
    const pending = h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages);
    const request = h.state.sentMessages.find(message => message.type === "CM_GRADING_PREPARE");
    assert.equal((await h.selection()).available, false, "Analyze does not need a standalone diagnostic surface selection");
    await mutation(h);
    assert.ok(h.state.sentMessages.some(message => message.type === "CM_GRADING_CANCEL" && message.requestId === request.requestId));
    assert.ok(h.state.gradingUICalls.some(([kind]) => kind === "invalidate"));
    resolve(phaseReply(request));
    assert.equal((await pending).code, "stale_selection");
  }
});

test("popup grading-page metadata excludes stale pages and never exports them in the report", async () => {
  const h = harness({ gradingFactory: true });
  const active = await h.send({ type: "CM_GET_GRADING_PAGES" });
  assert.equal(active.available, true); assert.equal(active.pages[0].url, IMAGE_URL);
  h.image.currentSrc += "&replacement=1";
  const stale = await h.send({ type: "CM_GET_GRADING_PAGES" });
  assert.equal(stale.available, false); assert.deepEqual(stale.pages, []);
  assert.doesNotMatch(JSON.stringify(await h.report()), /PRIVATE_SIGNATURE|PRIVATE_STUDENT_ID|student-alice|PRIVATE_ANALYSIS/);
});

 test("selected mode and statistics traverse the content/background protocol", async () => {
  const statistics = { mode: "fast", model: "gpt-6.2-sol", effort: "low", api_ms: 1240, input_tokens: 100, output_tokens: 50, total_tokens: 150 };
  const session = gradingIntegration({statistics}), result = await session.run("fast");
  assert.equal(result.status, "ok"); assert.deepEqual(result.statistics, statistics);
  const request = session.requests.find(r => r.url.endsWith("/analyze"));
  assert.equal(JSON.parse(request.config.body).mode, "fast");
  assert.equal(session.requests.filter(r => r.url.endsWith("/analyze")).length, 1);
});

test("stream polling delivers provisional rows without replaying RUN, and stops on completion", async () => {
  let resolveRun, runMessage; const seen = [];
  const rows = [{id:activeRubric.criteria[0].id, status:"correct", page_id:"p1", box:{x:.1,y:.2,width:.3,height:.1}, transcription:"formula", explanation:"Correct."}];
  const h = harness({gradingFactory:true, onRuntimeMessage(message) {
    if (message.type === "CM_GRADING_RUN") { runMessage = message; return new Promise(done => { resolveRun = done; }); }
    if (message.type === "CM_GRADING_PROGRESS") return {status:"ok",requestId:message.requestId,phase:"streaming",criteria:rows};
  }});
  const pending = h.state.gradingUIConfig.analyze(h.state.gradingSelectedPages,"fast",value=>seen.push(clean(value)));
  await new Promise(resolve=>setImmediate(resolve));
  const timer = [...h.state.timers.values()].find(value=>value.delay===250); assert.ok(timer); await timer.callback();
  assert.deepEqual(seen,[rows]);
  resolveRun(phaseReply(runMessage)); assert.equal((await pending).status,"ok");
  assert.equal(h.state.sentMessages.filter(m=>m.type==="CM_GRADING_RUN").length,1);
  assert.equal(h.state.sentMessages.filter(m=>m.type==="CM_GRADING_PROGRESS").length,1);
});
