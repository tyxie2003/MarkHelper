"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../grading-ui.js"), "utf8");
const errorSource = fs.readFileSync(path.join(__dirname, "../grading-errors.js"), "utf8");
const rubric = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/spherical-pendulum.json"), "utf8"));
const clean = value => JSON.parse(JSON.stringify(value));
const box = () => ({ x: .2, y: .3, width: .3, height: .06 });
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
function correctAnalysis() {
  return { criteria: rubric.criteria.map(item => ({ id: item.id, status: "correct", page_id: "p1", box: box(), transcription: "m l² is written here", explanation: "Equivalent result.", error_ids: [] })), errors: [], review_notes: [] };
}
function addError(analysis, id, criterion, propagated = []) {
  analysis.errors.push({ id, criterion_id: criterion, page_id: "p1", box: box(), comment: "A sign was lost in this step." });
  const origin = analysis.criteria.find(item => item.id === criterion); origin.status = "independent_error"; origin.error_ids.push(id);
  for (const target of propagated) { const item = analysis.criteria.find(item => item.id === target); item.status = "propagated"; item.error_ids.push(id); }
  return analysis;
}
function scoring() {
  const context = vm.createContext({}); vm.runInContext(source, context);
  return (analysis, pages = [{ id: "p1" }]) => context.__CMGradingTools.validateAnalysis(analysis, pages, rubric);
}
function withBase(drafts) { return [{ id: "base", maximum: 1, points: "1" }, ...drafts]; }

test("the fixed base plus all nine correct criteria is exactly 17", () => {
  const context = vm.createContext({}); vm.runInContext(source, context);
  const result = context.__CMGradingTools.validateAnalysis(correctAnalysis(), [{ id: "p1" }], rubric);
  assert.equal(result.drafts.reduce((sum, item) => sum + Number(item.points), 0), 16);
  assert.deepEqual(clean(context.__CMGradingTools.proposedScore(withBase(result.drafts))), { total: 17, knownPoints: 17, unresolved: 0, maximum: 17 });
});

test("one original mistake deducts once even when it propagates through several parts", () => {
  const result = scoring()(addError(correctAnalysis(), "E1", "c_energy", ["d", "e_curvature", "f"]));
  assert.equal(result.drafts.find(item => item.id === "c_energy").points, "1");
  assert.equal(result.drafts.find(item => item.id === "f").points, "3");
  assert.equal(result.drafts.reduce((sum, item) => sum + Number(item.points), 1), 16);
  assert.equal(result.errorCount, 1);
});

test("separate original mistakes each cost one point at their own criterion", () => {
  const analysis = addError(addError(correctAnalysis(), "E1", "a"), "E2", "d", ["f"]);
  const result = scoring()(analysis);
  assert.equal(result.drafts.reduce((sum, item) => sum + Number(item.points), 1), 15);
  assert.equal(result.drafts.find(item => item.id === "f").points, "3");
});

test("missing or unreadable evidence and excess independent errors require a manual score", () => {
  const analysis = correctAnalysis();
  Object.assign(analysis.criteria[0], { status: "uncertain", page_id: null, box: null, transcription: "", explanation: "Cannot read this line." });
  const result = scoring()(analysis); assert.equal(result.drafts[0].points, "");
  const tooMany = addError(addError(correctAnalysis(), "E1", "b_tension"), "E2", "b_tension");
  tooMany.errors[1].comment = "A separate lever arm was used incorrectly.";
  assert.equal(scoring()(tooMany).drafts.find(item => item.id === "b_tension").points, "");
});

test("malformed rubric membership, references, statuses and locations are rejected", () => {
  const variants = [
    a => a.criteria.pop(),
    a => { a.criteria[0].id = "unknown"; },
    a => { a.criteria[1].id = "a"; },
    a => { a.criteria[0].error_ids = ["missing"]; },
    a => { a.criteria[0].box.width = 0; },
    a => { a.criteria[0].box.x = .99; },
    a => { a.criteria[0].page_id = "p900"; },
    a => { a.criteria[0].status = "independent_error"; },
    a => { a.criteria[0].status = "propagated"; },
    a => { a.criteria[0].transcription = ""; }
  ];
  for (const mutate of variants) { const analysis = correctAnalysis(); mutate(analysis); assert.throws(() => scoring()(analysis), /invalid_analysis/); }
});

test("duplicate roots and cyclic propagation cannot turn into reliable score proposals", () => {
  const duplicate = addError(correctAnalysis(), "E1", "a"); duplicate.errors.push(clean(duplicate.errors[0]));
  assert.throws(() => scoring()(duplicate), /invalid_analysis/);
  const cycle = addError(addError(correctAnalysis(), "E1", "a"), "E2", "d");
  cycle.criteria.find(item => item.id === "a").error_ids.push("E2");
  cycle.criteria.find(item => item.id === "d").error_ids.push("E1");
  assert.throws(() => scoring()(cycle), /invalid_analysis/);
});

// Purpose-built UI fixture: verifies decisions and asynchronous cancellation,
// not Safari layout, native Crowdmark handlers, or real AI interpretation.
function harness(options = {}) {
  const state = { requests: [], notes: [], previewScrolls: 0, revealCalls: [], selections: [], forbiddenAccesses: [], syntheticEvents: [] };
  class Element {
    constructor(tag = "div") { this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.style = {}; this.events = {}; this._text = ""; this._value = ""; this.checked = false; this.disabled = false; this.hidden = false; this.isConnected = true; this.rect = { left: 400, top: 20, width: 700, height: 990, right: 1100, bottom: 1010 }; }
    get id() { return this.attributes.id || ""; } set id(value) { this.attributes.id = value; }
    get value() { return this._value; } set value(value) { this._value = String(value); }
    set textContent(value) { this._text = String(value); this.children = []; } get textContent() { return this._text + this.children.map(child => child.textContent).join(""); }
    set innerHTML(html) { this.markup = html; this.replaceChildren(); for (const match of html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bid="([^"]+)"[^>]*>/g)) { const element = new Element(match[1]); element.id = match[2]; this.append(element); } }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    append(...nodes) { for (const node of nodes) { if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(child => child !== node); node.parentNode = this; this.children.push(node); } }
    replaceChildren(...nodes) { this.children = []; this._text = ""; this.append(...nodes); }
    getElementById(id) { if (this.id === id) return this; for (const child of this.children) { const found = child.getElementById(id); if (found) return found; } return null; }
    getRootNode() { return this.parentNode ? this.parentNode.getRootNode() : this; }
    getBoundingClientRect() { return { ...this.rect }; }
    scrollIntoView() { state.previewScrolls++; }
    click() { state.syntheticEvents.push("click"); throw new Error("Synthetic native interaction is forbidden"); }
    dispatchEvent() { state.syntheticEvents.push("dispatchEvent"); throw new Error("Synthetic native interaction is forbidden"); }
    addEventListener(type, callback) { (this.events[type] ||= []).push(callback); }
    removeEventListener(type, callback) { this.events[type] = (this.events[type] || []).filter(fn => fn !== callback); }
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; this.isConnected = false; }
  }
  const document = { createElement: tag => new Element(tag) }, window = new Element("window"); window.scrollBy = () => {};
  const host = new Element(), shadow = new Element("shadow-root"), panel = new Element("aside"), mount = new Element("section");
  panel.id = "panel";
  const body = new Element(), dock = new Element("footer"), dockStatus = new Element("p");
  body.id = "panel-body"; body.scrollTop = 0; dock.id = "panel-action-dock"; dockStatus.id = "panel-action-status";
  body.append(mount); dock.append(dockStatus); panel.append(body, dock); shadow.append(panel);
  const pageURL = "https://app.crowdmark.com/PRIVATE_SUBMISSION";
  const image = new Element("img"); image.currentSrc = "https://private-cdn.example.test/PRIVATE_IMAGE.jpg?signature=PRIVATE_TOKEN"; image.naturalWidth = 1250; image.naturalHeight = 1768;
  const pages = [{ id: "p1", element: image, source: image.currentSrc, pageURL, selected: true }];
  for (let index = 2; index <= (options.pageCount || (options.twoPages ? 2 : 1)); index++) {
    const next = new Element("img"); next.currentSrc = `https://private-cdn.example.test/PRIVATE_IMAGE_${index}.jpg`;
    pages.push({ id: `p${index}`, element: next, source: next.currentSrc, pageURL, selected: false });
  }
  if (options.selection !== undefined) {
    pages.selection = clean(options.selection);
    for (const page of pages) { page.contextKey = pages.selection?.key || ""; page.autoSelected = options.autoSelected?.includes(page.id) === true; }
  }
  for (const page of pages) if (options.offscreen?.includes(page.id)) page.element.rect.top = 6000;
  const context = vm.createContext({ document, window, location: new URL(pageURL), innerHeight: 900, innerWidth: 1200, console, __CMGradingRubric: clean(options.rubric || rubric) });
  if (options.stamp) context.__CMPlaceCheckmark = options.stamp;
  if (options.comment) context.__CMPlaceComment = options.comment;
  context.__CMRevealPreview = (element, box, controls) => {
    state.revealCalls.push({ element, box: clean(box), controls }); state.previewScrolls++;
    if (options.reveal) return options.reveal(element, box, controls);
    controls.onScroll(); return true;
  };
  vm.runInContext(errorSource, context, { filename: "grading-errors.js" });
  vm.runInContext(source, context, { filename: "grading-ui.js" });
  state.pageReads = 0;
  const config = { host, shadow, mount, getPages: () => { state.pageReads++; return pages; },
    analyze: async (request, mode, onCriteria) => { state.requests.push(request); state.mode = mode; return options.analyze ? await options.analyze(request, mode, onCriteria) : { status: "ok", analysis: options.analysis || correctAnalysis() }; },
    note: value => state.notes.push(value), onSelectionChange: pages => state.selections.push(pages.map(page => page.id)) };
  if (options.legacyDependencies) {
    for (const name of ["native", "preparePage", "isOtherBusy", "isOtherOperationActive"]) {
      Object.defineProperty(config, name, { get() { state.forbiddenAccesses.push(name); throw new Error(`Legacy dependency accessed: ${name}`); } });
    }
  }
  const module = context.__CMCreateGradingUI(config);
  const node = id => shadow.getElementById("cm-grade-" + id);
  const event = extra => ({ type: "click", isTrusted: true, button: 0, ...extra });
  const h = { context, module, state, pages, image, shadow, panel, mount, body, dock, dockStatus, window, node,
    click: (id, extra) => node(id).onclick(event(extra)),
    input(id, value, trusted = true) { node(id).value = value; node(id).oninput(event({ isTrusted: trusted })); },
    check(id, value, trusted = true) { node(id).checked = value; node(id).onchange(event({ isTrusted: trusted })); },
    report: () => clean(module.report()),
    analyze: () => node("analyze").onclick(event()) };
  return h;
}
function questionSelection(ids, total, key = "auto:" + ids.join(",")) {
  return { available: true, reason: total === 1 ? "single_page" : "opacity_groups", key, selected_count: ids.length, dimmed_count: total - ids.length };
}
function changeQuestion(h, ids, key) {
  h.pages.selection = questionSelection(ids, h.pages.length, key);
  for (const page of h.pages) { page.contextKey = h.pages.selection.key; page.autoSelected = ids.includes(page.id); }
}

test("automatic selection includes every highlighted question page even when offscreen", async () => {
  const h = harness({ pageCount: 3, selection: questionSelection(["p1", "p3"], 3), autoSelected: ["p1", "p3"], offscreen: ["p3"] });
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1", "p3"]);
  assert.equal(h.node("page-p2").checked, false); assert.equal(h.node("page-p3").checked, true);
  assert.equal(h.pages[2].element.rect.top, 6000); assert.equal(h.report().selection_mode, "automatic");
  assert.equal(h.report().automatic_selection_reason, "opacity_groups"); assert.equal(h.report().dimmed_page_count, 1);
  assert.match(h.node("selection-status").textContent, /2 question pages; 1 dimmed page excluded/);
  assert.equal(h.state.requests.length, 0, "detecting a question never starts analysis");
  await h.analyze(); assert.deepEqual(clean(h.state.requests[0].map(page => page.id)), ["p1", "p3"]);
  assert.ok(h.state.requests[0].every(page => page.contextKey === "auto:p1,p3"));
});

test("manual override survives a stable question and Auto-select restores its full detected group", async () => {
  const h = harness({ pageCount: 3, selection: questionSelection(["p1", "p3"], 3), autoSelected: ["p1", "p3"] });
  h.check("page-p3", false, false); assert.equal(h.node("page-p3").checked, true); assert.equal(h.report().selection_mode, "automatic");
  h.check("page-p3", false); h.check("page-p2", true); const row = h.node("page-p1");
  h.module.refresh(); assert.equal(h.node("page-p1"), row); await h.click("rescan");
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1", "p2"]);
  assert.equal(h.report().selection_mode, "manual"); assert.equal(h.node("auto").disabled, false);
  await h.analyze(); assert.equal(h.report().proposal_count, 10);
  await h.click("auto", { isTrusted: false }); assert.equal(h.report().selection_mode, "manual");
  await h.click("auto"); assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1", "p3"]);
  assert.equal(h.report().selection_mode, "automatic"); assert.equal(h.node("auto").disabled, true);
  assert.equal(h.report().proposal_count, 0); assert.equal(h.state.requests.length, 1);
});

test("unrelated dim candidate changes preserve manual choices, edited points and completed judgments", async () => {
  const h = harness({ pageCount: 4, selection: questionSelection(["p1", "p3"], 4), autoSelected: ["p1", "p3"] });
  h.check("page-p3", false); await h.analyze(); h.input("points-a", "2");
  const card = h.node("card-a"), dim = h.pages[1];
  const remainsCurrent = () => {
    assert.equal(h.report().selection_mode, "manual"); assert.equal(h.node("card-a"), card);
    assert.equal(h.report().proposal_count, 10); assert.equal(h.report().context_current, true);
    assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1"]);
    assert.equal(h.node("page-p3").checked, false); assert.equal(h.node("points-a").value, "2");
    assert.equal(h.state.requests.length, 1); assert.equal(h.state.revealCalls.length, 1, "ordinary refresh must not re-center");
  };
  dim.element.currentSrc += "_RELOADED"; dim.source = dim.element.currentSrc; h.module.refresh(); remainsCurrent();
  h.pages.splice(1, 1); h.pages.selection.dimmed_count = 1; h.module.refresh(); remainsCurrent();
  h.pages.splice(1, 0, dim); h.pages.selection.dimmed_count = 2; h.module.refresh(); remainsCurrent();
});

test("unselected candidates can change or disappear without clearing a no-contrast manual review", async () => {
  const selection = { available: false, reason: "no_contrast", key: "manual:no_contrast", selected_count: 0, dimmed_count: 0 };
  const h = harness({ twoPages: true, selection }); h.check("page-p1", true); await h.analyze();
  const card = h.node("card-a"); h.pages[1].element.currentSrc += "_RELOADED"; h.pages[1].source = h.pages[1].element.currentSrc;
  h.module.refresh(); assert.equal(h.node("card-a"), card); assert.equal(h.report().context_current, true);
  h.pages.pop(); h.module.refresh();
  assert.equal(h.node("card-a"), card); assert.equal(h.report().proposal_count, 10); assert.equal(h.report().selection_mode, "manual");
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1"]); assert.equal(h.state.requests.length, 1);
});

test("selected manual images becoming stale invalidate completed and pending results in either selection mode", async () => {
  for (const automatic of [true, false]) for (const pending of [true, false]) {
    const selection = automatic ? questionSelection(["p1", "p3"], 4)
      : { available: false, reason: "no_contrast", key: "manual:no_contrast", selected_count: 0, dimmed_count: 0 };
    const wait = deferred(), h = harness({ pageCount: 4, selection, autoSelected: automatic ? ["p1", "p3"] : [],
      analyze: () => pending ? wait.promise : { status: "ok", analysis: correctAnalysis() } });
    if (automatic) h.check("page-p3", false); else h.check("page-p1", true);
    h.check("page-p2", true); const analysis = h.analyze(); await tick();
    if (pending) { h.pages[1].element.currentSrc += "_NEW"; h.pages[1].source = h.pages[1].element.currentSrc; }
    else { h.pages.splice(1, 1); if (automatic) h.pages.selection.dimmed_count = 1; }
    h.module.refresh();
    if (pending) wait.resolve({ status: "ok", analysis: correctAnalysis() });
    await analysis;
    assert.equal(h.report().proposal_count, 0); assert.equal(h.report().context_current, false);
    assert.equal(h.report().analysis_completed, pending ? 0 : 1); assert.equal(h.state.requests.length, 1);
    assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1"]);
  }
});

test("ordinary refresh detects a different highlighted question and removes the previous review", async () => {
  const h = harness({ twoPages: true, selection: questionSelection(["p1"], 2), autoSelected: ["p1"] });
  await h.analyze(); await h.click("preview-a");
  const overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
  assert.equal(overlay.hidden, false);
  changeQuestion(h, ["p2"]); h.module.refresh();
  assert.equal(overlay.hidden, true); assert.equal(h.report().proposal_count, 0); assert.equal(h.report().context_current, false);
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p2"]);
  assert.equal(h.report().selection_mode, "automatic"); assert.equal(h.state.requests.length, 1);
});

test("a group change invalidates pending analysis and selects the new group after it settles", async () => {
  const wait = deferred(), h = harness({ twoPages: true, selection: questionSelection(["p1"], 2), autoSelected: ["p1"], analyze: () => wait.promise });
  const pending = h.analyze(); await tick(); const oldRow = h.node("page-p1");
  changeQuestion(h, ["p2"]); h.module.refresh();
  assert.equal(h.node("page-p1"), oldRow); assert.equal(h.node("page-p1").disabled, true);
  assert.deepEqual(clean(h.module.selectedPages()), []); assert.equal(h.report().page_list_refresh_pending, true);
  wait.resolve({ status: "ok", analysis: correctAnalysis() }); await pending;
  assert.equal(h.report().proposal_count, 0); assert.equal(h.report().analysis_completed, 0);
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p2"]);
  assert.equal(h.state.requests.length, 1); assert.equal(h.state.notes.includes("grading-analysis-completed"), false);
});

test("a response cannot use a changed question group even before the next ordinary refresh", async () => {
  const wait = deferred(), h = harness({ twoPages: true, selection: questionSelection(["p1"], 2), autoSelected: ["p1"], analyze: () => wait.promise });
  const pending = h.analyze(); await tick(); changeQuestion(h, ["p2"]);
  wait.resolve({ status: "ok", analysis: correctAnalysis() }); await pending;
  assert.equal(h.report().proposal_count, 0); assert.equal(h.report().last_error, "stale_pages");
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p2"]);
});

test("source or URL replacement resets a manual override to the current automatic group", () => {
  for (const replace of [h => { h.image.currentSrc += "_NEW"; h.pages[0].source = h.image.currentSrc; }, h => {
    h.context.location.href += "/next"; for (const page of h.pages) page.pageURL = h.context.location.href;
  }]) {
    const h = harness({ twoPages: true, selection: questionSelection(["p1"], 2), autoSelected: ["p1"] });
    h.check("page-p1", false); h.check("page-p2", true); assert.equal(h.report().selection_mode, "manual");
    replace(h); h.module.refresh(); assert.equal(h.report().selection_mode, "automatic");
    assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1"]); assert.equal(h.state.requests.length, 0);
  }
});

test("without reliable contrast the explicit metadata selects nothing until the user checks pages", async () => {
  const selection = { available: false, reason: "no_contrast", key: "manual:no_contrast", selected_count: 0, dimmed_count: 0 };
  const h = harness({ twoPages: true, selection, autoSelected: ["p1", "p2"] });
  assert.deepEqual(clean(h.module.selectedPages()), []); assert.equal(h.node("analyze").disabled, true); assert.equal(h.node("auto").disabled, true);
  assert.equal(h.report().selection_mode, "manual"); assert.match(h.node("selection-status").textContent, /distinct question group was not detected/);
  h.check("page-p2", true); h.module.refresh(); assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p2"]);
  assert.equal(h.state.requests.length, 0);
  const single = harness({ selection: questionSelection(["p1"], 1), autoSelected: ["p1"] });
  assert.equal(single.node("page-p1").checked, true); assert.equal(single.report().automatic_selection_reason, "single_page");
});

test("malformed automatic metadata falls back to manual and private metadata never enters reports", () => {
  for (const alter of [s => { s.selected_count = 99; }, s => { s.dimmed_count = -1; }, s => { s.reason = "PRIVATE_STYLE"; }, s => { s.key = "x".repeat(2049); }]) {
    const selection = questionSelection(["p1"], 2, "PRIVATE_GROUP_KEY"); alter(selection);
    const h = harness({ twoPages: true, selection, autoSelected: ["p1"] });
    assert.equal(h.report().automatic_selection_available, false); assert.equal(h.node("page-p1").checked, false);
    h.check("page-p1", true); assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1"]);
    assert.doesNotMatch(JSON.stringify(h.report()), /PRIVATE|contextKey|https:/);
  }
});

test("analysis is explicit, needs no native module, and shows local suggestions for 17 points", async () => {
  const h = harness({ twoPages: true });
  await h.click("analyze", { isTrusted: false }); assert.equal(h.state.requests.length, 0);
  await h.analyze(); assert.equal(h.state.requests.length, 1); assert.equal(h.state.requests[0].length, 1);
  assert.equal(h.report().analysis_requests, 1); assert.equal(h.report().proposal_count, 10);
  assert.match(h.node("summary").textContent, /Suggested total: 17\/17.*verify Crowdmark score/);
  assert.match(h.node("status").textContent, /highlights the evidence/);
  assert.equal(h.node("points-base").value, "1"); assert.equal(h.node("points-base").disabled, true);
  assert.equal(h.report().mode, "review_with_annotations"); assert.equal(h.report().native_writes_enabled, false);
  for (const name of ["applied_comment_count", "blocked_comment_count", "other_write_blocked", "applying", "score_effect_measured"]) assert.equal(name in h.report(), false, name);
});

test("legacy writers and readiness gates are never read during the review lifecycle", async () => {
  const h = harness({ twoPages: true, legacyDependencies: true });
  assert.ok(h.node("page-p1")); assert.equal(h.node("page-p2").disabled, false);
  h.check("page-p2", true); await h.click("rescan"); await h.click("view-p2");
  await h.analyze(); await h.click("preview-a"); h.input("points-a", "2");
  assert.match(h.node("summary").textContent, /16\/17/);
  h.module.pause(true); h.module.pause(false); h.module.refresh();
  await h.analyze(); h.module.invalidate("answer-image-loaded"); h.module.destroy();
  assert.deepEqual(h.state.forbiddenAccesses, []); assert.deepEqual(h.state.syntheticEvents, []);
  assert.equal(h.state.requests.length, 2);
});

test("cards contain judgment text, previews and hidden feedback inputs until partial credit", async () => {
  const h = harness(); await h.analyze();
  const allNodes = element => [element, ...element.children.flatMap(allNodes)];
  const cards = allNodes(h.node("cards"));
  assert.equal(cards.filter(element => element.tagName === "BUTTON").length, 9);
  assert.ok(cards.filter(element => element.tagName === "BUTTON").every(element => element.textContent === "Preview location"));
  assert.equal(cards.filter(element => element.tagName === "TEXTAREA").length, 10);
  assert.equal(h.node("feedback-a").parentNode.hidden, true);
  assert.equal(h.node("preview-base"), null);
  for (const id of ["comment-a", "approve-a", "relocate-a", "location-page-a", "skip-a", "clear", "clean-confirm", "write-block"]) assert.equal(h.node(id), null, id);
  assert.equal(h.node("judgment-a").tagName, "P"); assert.match(h.node("judgment-a").textContent, /^Judgment: /);
  assert.match(h.node("card-a").textContent, /Read from the answer: m l²/);
  assert.match(h.node("card-a").textContent, /Explanation: Equivalent result/);
  assert.match(h.node("card-a").textContent, /Suggested points/);
  assert.doesNotMatch(h.mount.markup, /Save|Cleanup|tracking|comment tool/);
  assert.match(h.mount.markup, /Select answer pages/);
  assert.doesNotMatch(h.mount.markup, /17 points|16 rubric points|independent mistake costs/);
  assert.ok(h.mount.markup.indexOf('id="cm-grade-cards"') < h.mount.markup.indexOf("Only approved comments apply"));
});

test("Preview location draws only a noninteractive highlight and follows the answer geometry", async () => {
  const h = harness(); await h.analyze();
  const overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
  assert.equal(overlay.hidden, false);
  await h.click("preview-a", { isTrusted: false }); assert.equal(h.state.previewScrolls, 1);
  await h.click("preview-a"); assert.equal(h.state.previewScrolls, 2); assert.equal(overlay.hidden, false);
  assert.equal(h.state.revealCalls[0].element, h.image); assert.equal(h.state.revealCalls[0].controls.panel, h.panel);
  assert.deepEqual(h.state.revealCalls[0].box, box()); assert.equal(h.state.revealCalls.at(-1).controls.isCurrent(), true);
  assert.equal(overlay.style.left, "540px"); assert.equal(overlay.style.top, "317px");
  assert.equal(overlay.style.width, "210px"); assert.ok(Math.abs(parseFloat(overlay.style.height) - 59.4) < 1e-9);
  assert.match(overlay.style.cssText, /pointer-events:none/);
  assert.match(h.node("status").textContent, /highlights the evidence/);
  h.image.rect.top = -100; for (const fn of h.window.events.scroll) fn();
  assert.equal(overlay.style.top, "197px");
  for (const name of ["click", "pointerdown", "mousedown"]) assert.equal(h.window.events[name], undefined, name);
  assert.deepEqual(h.state.syntheticEvents, []); assert.equal(h.state.requests.length, 1);
});

test("preview redraw callbacks follow corrected geometry and stop after pause or a group change", async () => {
  for (const stop of [h => h.module.pause(true), h => { changeQuestion(h, ["p2"]); }]) {
    const h = harness({ twoPages: true, selection: questionSelection(["p1"], 2), autoSelected: ["p1"] });
    await h.analyze();
    const controls = h.state.revealCalls[0].controls, overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
    h.image.rect.top = 100; controls.onScroll(); assert.equal(overlay.style.top, "397px");
    stop(h); assert.equal(controls.isCurrent(), false); h.module.refresh();
    controls.onScroll(); assert.equal(overlay.hidden, true); assert.deepEqual(h.state.syntheticEvents, []);
  }
});

test("a stale group hides the highlight immediately through helper guards or scroll without a refresh", async () => {
  const triggers = [h => h.state.revealCalls[0].controls.isCurrent(), h => h.state.revealCalls[0].controls.onScroll(),
    h => h.window.events.scroll.forEach(fn => fn()), h => h.window.events.resize.forEach(fn => fn())];
  for (const trigger of triggers) {
    const h = harness({ twoPages: true, selection: questionSelection(["p1"], 2), autoSelected: ["p1"] });
    await h.analyze();
    const overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
    assert.equal(overlay.hidden, false); changeQuestion(h, ["p2"]);
    trigger(h); assert.equal(overlay.hidden, true);
    assert.equal(h.state.revealCalls.length, 1); assert.equal(h.state.requests.length, 1);
  }
});

test("an older preview callback cannot hide the newer preview's highlight", async () => {
  const h = harness(); await h.analyze();
  const older = h.state.revealCalls[0].controls; await h.click("next");
  const newer = h.state.revealCalls[1].controls, overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
  assert.equal(overlay.hidden, false); assert.equal(older.isCurrent(), false); older.onScroll();
  assert.equal(overlay.hidden, false); assert.equal(newer.isCurrent(), true);
});

test("a failed or missing preview helper reports failure without falling back to native interactions", async () => {
  for (const missing of [false, true]) {
    const h = harness({ reveal: () => false });
    if (missing) delete h.context.__CMRevealPreview;
    await h.analyze();
    const overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
    assert.equal(overlay.hidden, true); assert.match(h.node("status").textContent, /could not be brought into view/);
    assert.equal(h.state.previewScrolls, missing ? 0 : 1); assert.deepEqual(h.state.syntheticEvents, []);
  }
});

test("the original mistake is located and deducted once while its propagated consequences retain credit", async () => {
  const analysis = addError(correctAnalysis(), "E1", "c_energy", ["d", "e_curvature", "f"]);
  analysis.errors[0].page_id = "p2"; analysis.errors[0].box = { x: .1, y: .2, width: .4, height: .1 };
  const h = harness({ analysis, twoPages: true }); h.check("page-p2", true); await h.analyze();
  assert.equal(h.node("points-c_energy").value, "1"); assert.equal(h.node("points-f").value, "3");
  assert.match(h.node("summary").textContent, /16\/17/); assert.equal(h.report().independent_error_count, 1);
  assert.match(h.node("judgment-c_energy").textContent, /A sign was lost/);
  assert.match(h.node("card-f").textContent, /no new deduction/);
  while (h.node("card-c_energy").hidden) await h.click("next");
  const overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
  assert.equal(overlay.style.left, "470px"); assert.equal(overlay.style.top, "218px");
  assert.match(h.node("status").textContent, /page 2/);
});

test("suggested points are locally editable, bounded, and never change the fixed base", async () => {
  const h = harness(); await h.analyze();
  h.input("points-a", "1", false); assert.equal(h.node("points-a").value, "3");
  h.input("points-base", "0"); assert.equal(h.node("points-base").value, "1");
  h.input("points-a", "2"); assert.match(h.node("summary").textContent, /16\/17/);
  for (const value of ["", "-1", "4", "1.5", "NaN"]) {
    h.input("points-a", value); assert.match(h.node("summary").textContent, /pending 1 review/);
    assert.equal(h.node("preview-a").disabled, false, "viewing evidence does not require a completed score");
  }
  h.input("points-a", "0"); assert.match(h.node("summary").textContent, /14\/17/);
  assert.equal(h.state.requests.length, 1); assert.deepEqual(h.state.syntheticEvents, []);
});

test("uncertain evidence stays flagged and unscored, with no invented location or relocation control", async () => {
  const analysis = correctAnalysis(); Object.assign(analysis.criteria[0], { status: "uncertain", page_id: null, box: null, transcription: "", explanation: "Cannot read this." });
  analysis.review_notes.push("Check the handwritten exponent.");
  const h = harness({ analysis }); await h.analyze();
  assert.equal(h.node("points-a").value, ""); assert.match(h.node("summary").textContent, /pending 1 review/);
  assert.equal(h.node("preview-a"), null); assert.equal(h.node("relocate-a"), null);
  assert.match(h.node("card-a").textContent, /Location not identified/); assert.match(h.node("card-a").textContent, /Cannot read this/);
  assert.match(h.node("notes").textContent, /Check the handwritten exponent/);
  h.input("points-a", "2"); assert.match(h.node("summary").textContent, /16\/17/);
  assert.match(h.node("card-a").textContent, /Uncertain judgment/); assert.equal(h.report().review_count, 1);
});

test("initial page scanning is one shot and ordinary refresh preserves accepted choices", async () => {
  const h = harness({ twoPages: true }); assert.equal(h.state.pageReads, 1);
  assert.equal(h.report().page_list_initialized, true); assert.equal(h.report().page_list_refresh_pending, false);
  h.check("page-p2", true); const firstRow = h.node("page-p1");
  h.module.refresh(); h.module.refresh();
  assert.ok(h.state.pageReads > 1, "current grouping is polled without rebuilding the controls");
  assert.equal(h.node("page-p1"), firstRow); assert.equal(h.node("page-p2").checked, true);
  await h.click("rescan"); assert.notEqual(h.node("page-p1"), firstRow); assert.equal(h.node("page-p2").checked, true);
});

test("invalidated rows refresh once, preserve unchanged choices, and leave replacement sources unchecked", () => {
  const h = harness({ twoPages: true }); h.check("page-p2", true);
  h.image.currentSrc = "https://private-cdn.example.test/REPLACEMENT_IMAGE.jpg"; h.pages[0].source = h.image.currentSrc;
  h.module.invalidate("answer-image-loaded");
  assert.equal(h.node("page-p1").checked, false); assert.equal(h.node("page-p2").checked, true);
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p2"]);
  const row = h.node("page-p2");
  h.module.refresh(); assert.equal(h.node("page-p2"), row);
  h.context.location.href = "https://app.crowdmark.com/NEW_PRIVATE_SUBMISSION";
  for (const page of h.pages) page.pageURL = h.context.location.href;
  h.module.invalidate("navigation");
  assert.equal(h.node("page-p1").checked, false); assert.equal(h.node("page-p2").checked, false);
  assert.equal(h.node("analyze").disabled, true);
});

test("a stale page list waits for analysis to end and then rebuilds once without retrying analysis", async () => {
  const wait = deferred(), h = harness({ twoPages: true, analyze: () => wait.promise });
  h.check("page-p2", true); const pending = h.analyze(); await tick();
  const oldRow = h.node("page-p1");
  h.image.currentSrc += "_REPLACED"; h.pages[0].source = h.image.currentSrc; h.module.invalidate("answer-image-loaded");
  assert.equal(h.node("page-p1"), oldRow); assert.equal(h.node("page-p1").disabled, true);
  assert.equal(h.report().page_list_refresh_pending, true);
  wait.resolve({ status: "ok", analysis: correctAnalysis() }); await pending;
  assert.notEqual(h.node("page-p1"), oldRow); assert.equal(h.node("page-p1").checked, false);
  assert.equal(h.node("page-p2").checked, true); assert.equal(h.report().page_list_refresh_pending, false);
  const row = h.node("page-p1"); h.module.refresh();
  assert.equal(h.node("page-p1"), row);
  assert.equal(h.state.requests.length, 1); assert.equal(h.report().proposal_count, 0);
});

test("untrusted checkbox changes cannot add an image or publish a selection", async () => {
  const h = harness({ twoPages: true }); assert.deepEqual(clean(h.state.selections), [["p1"]]);
  h.node("page-p2").checked = true; assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1"]);
  h.check("page-p2", true, false); assert.equal(h.node("page-p2").checked, false); assert.equal(h.state.selections.length, 1);
  await h.analyze(); assert.equal(h.state.requests[0].length, 1);
});

test("analysis blocks selection, viewing, rescanning and concurrent analysis until the response", async () => {
  const wait = deferred(), h = harness({ twoPages: true, analyze: () => wait.promise });
  h.check("page-p2", true); assert.deepEqual(clean(h.state.selections.at(-1)), ["p1", "p2"]);
  const pending = h.analyze(); await tick();
  const notifications = h.state.selections.length, row = h.node("page-p1");
  for (const id of ["page-p2", "view-p2", "rescan", "analyze"]) assert.equal(h.node(id).disabled, true, id);
  h.check("page-p2", false); await h.click("view-p2"); await h.click("rescan"); await h.analyze();
  assert.equal(h.node("page-p2").checked, true); assert.equal(h.state.selections.length, notifications);
  assert.equal(h.state.previewScrolls, 0); assert.equal(h.node("page-p1"), row); assert.equal(h.state.requests.length, 1);
  wait.resolve({ status: "ok", analysis: correctAnalysis() }); await pending;
  assert.equal(h.node("page-p2").disabled, false); assert.equal(h.node("preview-a").disabled, false);
});

test("View page identifies an unchecked image without selecting it", async () => {
  const h = harness({ twoPages: true });
  await h.click("view-p2", { isTrusted: false }); assert.equal(h.state.previewScrolls, 0);
  await h.click("view-p2"); assert.equal(h.state.previewScrolls, 1); assert.equal(h.node("page-p2").checked, false);
  assert.deepEqual(clean(h.module.selectedPages().map(page => page.id)), ["p1"]); assert.equal(h.state.requests.length, 0);
});

test("changed source or navigation during analysis discards the result before presenting judgments", async () => {
  for (const change of [h => { h.image.currentSrc += "CHANGED"; }, h => { h.context.location.href += "/next"; }]) {
    const wait = deferred(), h = harness({ analyze: () => wait.promise });
    const pending = h.analyze(); await tick(); change(h);
    wait.resolve({ status: "ok", analysis: correctAnalysis() }); await pending;
    assert.equal(h.report().proposal_count, 0); assert.equal(h.report().analysis_completed, 0); assert.equal(h.report().last_error, "stale_pages");
    assert.equal(h.state.notes.includes("grading-analysis-completed"), false);
  }
});

test("pause, explicit invalidation and destroy prevent late analysis results from returning", async () => {
  for (const stop of [h => h.module.pause(true), h => h.module.invalidate("navigation"), h => h.module.destroy()]) {
    const wait = deferred(), h = harness({ analyze: () => wait.promise }); const pending = h.analyze(); await tick();
    stop(h); wait.resolve({ status: "ok", analysis: correctAnalysis() }); await pending;
    assert.equal(h.report().proposal_count, 0); assert.equal(h.report().analysis_completed, 0); assert.equal(h.report().context_current, false);
    assert.equal(h.state.notes.includes("grading-analysis-completed"), false); assert.equal(h.state.requests.length, 1);
  }
});

test("page selection changes and stale sources remove completed judgments and highlights", async () => {
  const h = harness({ twoPages: true }); await h.analyze(); await h.click("preview-a");
  const overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
  h.check("page-p2", true); assert.equal(h.report().proposal_count, 0); assert.equal(overlay.hidden, true);
  await h.analyze(); const oldPreview = h.node("preview-a"), oldPoints = h.node("points-a"), scrolls = h.state.previewScrolls;
  h.image.isConnected = false; await oldPreview.onclick({ isTrusted: true, button: 0 });
  oldPoints.value = "0"; oldPoints.oninput({ isTrusted: true });
  assert.equal(oldPoints.value, "3"); assert.equal(h.state.previewScrolls, scrolls);
  h.module.refresh(); assert.equal(h.report().proposal_count, 0); assert.equal(h.node("preview-a"), null);
});

test("paused controls remain inactive and resume retries its dirty page scan only once", async () => {
  const h = harness({ twoPages: true }); h.check("page-p2", true); h.module.pause(true);
  const oldRow = h.node("page-p1");
  h.check("page-p2", false); await h.click("rescan"); await h.click("view-p2"); await h.analyze();
  assert.equal(h.node("page-p2").checked, true); assert.equal(h.node("page-p1"), oldRow); assert.equal(h.state.requests.length, 0);
  assert.equal(h.state.previewScrolls, 0); assert.equal(h.report().selection_lock_reason, "paused");
  h.module.pause(false); assert.notEqual(h.node("page-p1"), oldRow); assert.equal(h.node("page-p2").checked, true);
  const row = h.node("page-p1"); h.module.refresh(); h.module.refresh();
  assert.equal(h.node("page-p1"), row);
});

test("destroy removes the preview and its scroll listeners", async () => {
  const h = harness(); await h.analyze(); await h.click("preview-a"); h.module.destroy();
  assert.equal(h.shadow.children.some(element => element.getAttribute("data-cm-grade-preview") !== null), false);
  assert.equal(h.window.events.scroll.length, 0); assert.equal(h.window.events.resize.length, 0);
  assert.equal(h.mount.children.length, 0); assert.equal(h.report().phase, "destroyed");
});

test("model strings render as plain judgment text and reports omit work, sources, scores and secrets", async () => {
  const analysis = addError(correctAnalysis(), "E1", "a"); analysis.errors[0].comment = '<img src=x onerror="PRIVATE_STUDENT_TEXT">';
  const h = harness({ analysis }); await h.analyze();
  assert.match(h.node("judgment-a").textContent, /<img/); assert.equal(h.node("comment-a"), null);
  assert.equal(h.node("card-a").children.some(element => element.tagName === "IMG"), false);
  const report = JSON.stringify(h.report());
  for (const text of ["PRIVATE", "http", "questionKey", "transcription", "awarded_points", "suggested_points"]) assert.equal(report.includes(text), false, text);
  assert.equal(h.report().rubric_total, 17); assert.equal(h.report().base_points, 1);
});

test("backend errors use only safe messages and count the explicit analysis request", async () => {
  const h = harness({ analyze: () => ({ status: "error", code: "permission_required", message: "PRIVATE_PROVIDER_BODY" }) });
  await h.analyze(); assert.match(h.node("status").textContent, /Image access/);
  assert.equal(h.node("status").textContent.includes("PRIVATE"), false); assert.equal(h.report().analysis_requests, 1);
  assert.equal(h.report().proposal_count, 0);
});

test("previously hidden bridge failures retain their exact codes in the grading report", async () => {
  for (const code of ["api_request_failed", "incomplete_analysis", "invalid_provider_response", "analysis_unavailable", "provider_response_too_large", "bridge_invalid_response", "invalid_image", "api_request_rejected", "api_provider_error", "api_billing_error", "api_response_failed"]) {
    const h = harness({ analyze: () => ({ status: "error", code, message: "PRIVATE_PROVIDER_BODY" }) });
    await h.analyze();
    assert.equal(h.report().last_error, code);
    assert.deepEqual(h.report().last_analysis_error, { code, diagnostics: null });
    assert.ok(h.report().errors.includes(code));
    assert.ok(h.node("status").textContent.includes(code));
    assert.doesNotMatch(h.node("status").textContent, /PRIVATE/);
    assert.equal(h.state.forbiddenAccesses.length, 0); assert.equal(h.report().proposal_count, 0);
  }
});

test("the report and panel preserve useful failure metadata but exclude raw provider content", async () => {
  const diagnostics = { stage: "api_request", http_status: 400, provider_code: "invalid_json_schema", parameter: "text.format.schema" };
  const h = harness({ analyze: () => ({ status: "error", code: "api_request_rejected", message: "PRIVATE_PROVIDER_MESSAGE", diagnostics: { ...diagnostics, api_key: "sk-PRIVATE_KEY", message: "PRIVATE_STUDENT_TEXT", request_id: "PRIVATE_ID" } }) });
  await h.analyze();
  assert.deepEqual(h.report().last_analysis_error, { code: "api_request_rejected", diagnostics });
  assert.match(h.node("status").textContent, /HTTP 400/); assert.match(h.node("status").textContent, /text\.format\.schema/);
  assert.doesNotMatch(JSON.stringify(h.report()) + h.node("status").textContent, /PRIVATE|sk-/);
});

test("token-limit failures explain the stopping reason and a later success clears the diagnostic", async () => {
  let calls = 0;
  const h = harness({ analyze: () => ++calls === 1 ? { status: "error", code: "incomplete_analysis", diagnostics: { stage: "api_response", response_status: "incomplete", incomplete_reason: "max_output_tokens" } } : { status: "ok", analysis: correctAnalysis() } });
  await h.analyze();
  assert.match(h.node("status").textContent, /response token limit/);
  assert.equal(h.report().last_analysis_error.diagnostics.incomplete_reason, "max_output_tokens");
  assert.equal(calls, 1); assert.equal(h.state.forbiddenAccesses.length, 0);
  await h.analyze();
  assert.equal(h.report().last_analysis_error, null); assert.equal(h.report().last_error, null);
  assert.equal(h.report().analysis_completed, 1); assert.equal(h.report().proposal_count, 10);
});

test("unexpected error strings and diagnostic values never enter the report or panel", async () => {
  const h = harness({ analyze: () => ({ status: "error", code: "PRIVATE_ERROR", diagnostics: { stage: "api_request", parameter: "PRIVATE_KEY", provider_code: "PRIVATE_STUDENT_TEXT", http_status: "400 PRIVATE_URL" } }) });
  await h.analyze();
  assert.deepEqual(h.report().last_analysis_error, { code: "analysis_failed", diagnostics: null });
  assert.doesNotMatch(JSON.stringify(h.report()) + h.node("status").textContent, /PRIVATE/);
});

test("local origin rejection retains only its safe category and method in the report", async () => {
  const diagnostics = { stage: "request_validation", origin_kind: "null", request_method: "POST" };
  const h = harness({ analyze: () => ({ status: "error", code: "invalid_origin", diagnostics: { ...diagnostics, origin: "PRIVATE_EXTENSION_ORIGIN", authorization: "PRIVATE_CONNECTION_CODE" } }) });
  await h.analyze();
  assert.deepEqual(h.report().last_analysis_error, { code: "invalid_origin", diagnostics });
  assert.match(h.node("status").textContent, /origin kind: null/);
  assert.match(h.node("status").textContent, /request method: POST/);
  assert.doesNotMatch(JSON.stringify(h.report()) + h.node("status").textContent, /PRIVATE/);
  assert.equal(h.report().proposal_count, 0); assert.equal(h.state.forbiddenAccesses.length, 0);
});

test("selection handshake diagnostics reach the report without asserting a page changed", async () => {
  const diagnostics = { stage: "selection_validation", selection_checkpoint: "before_image", selection_reason: "no_reply", local_service_checked: true, images_fetched: 0, analysis_request_sent: false, analysis_response_received: false };
  const h = harness({ analyze: () => ({ status: "error", code: "selection_check_failed", diagnostics: { ...diagnostics, url: "PRIVATE_IMAGE", requestId: "PRIVATE_NONCE" } }) });
  await h.analyze();
  assert.deepEqual(h.report().last_analysis_error, { code: "selection_check_failed", diagnostics });
  assert.match(h.node("status").textContent, /message channel/);
  assert.match(h.node("status").textContent, /selection checkpoint: before_image/);
  assert.doesNotMatch(h.node("status").textContent, /pages changed|PRIVATE/);
  assert.doesNotMatch(JSON.stringify(h.report()), /PRIVATE/);
  assert.equal(h.state.forbiddenAccesses.length, 0);
});

test("a missing RUN reply reports uncertain API receipt and never presents a safe-to-retry claim", async () => {
  const diagnostics = { stage: "selection_validation", selection_checkpoint: "before_upload", selection_reason: "no_reply", local_service_checked: true, images_fetched: 2, analysis_command_sent: true };
  const h = harness({ analyze: () => ({ status: "error", code: "selection_check_failed", diagnostics }) });
  await h.analyze();
  assert.deepEqual(h.report().last_analysis_error, { code: "selection_check_failed", diagnostics });
  assert.match(h.node("status").textContent, /Whether it reached OpenAI is unknown/);
  assert.doesNotMatch(h.node("status").textContent, /no API|never reached|try again|retry/i);
  assert.equal(h.report().proposal_count, 0); assert.equal(h.state.forbiddenAccesses.length, 0);
});


test("active rubric has no base card and requires manual scoring for part d", async () => {
  const active = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/rotating-spring-system.json"), "utf8"));
  const analysis = { criteria: active.criteria.map(item => ({ id: item.id, status: item.review_note ? "uncertain" : "correct", page_id: "p1", box: box(), transcription: "Relevant working", explanation: "Review evidence", error_ids: [] })), errors: [], review_notes: [] };
  const h = harness({ rubric: active, analysis });
  await h.analyze();
  assert.equal(h.report().rubric_total, 16);
  assert.equal(h.report().base_points, 0);
  assert.equal(h.report().proposal_count, 9);
  assert.equal(h.node("points-d_normal_force").value, "");
  assert.equal(h.node("points-d_diagram").value, "");
  assert.match(h.node("summary").textContent, /pending 2 reviews.*12 points/);
  for (let i = 0; i < 7; i++) await h.click("next");
  h.input("points-d_normal_force", "2"); await h.click("next"); h.input("points-d_diagram", "2");
  assert.match(h.node("summary").textContent, /16\/16/);
  analysis.criteria.find(item => item.id === "d_normal_force").status = "correct";
  assert.throws(() => h.context.__CMGradingTools.validateAnalysis(analysis, [{ id: "p1" }], active), /invalid_analysis/);
});

test("revised seven-criterion rubric permits automatic grading for part d", async () => {
  const active = JSON.parse(fs.readFileSync(path.join(__dirname, "../rubric.json"), "utf8"));
  const analysis = { criteria: active.criteria.map(item => ({ id: item.id, status: "correct", page_id: "p1", box: box(), transcription: "Relevant working", explanation: "Equivalent result", error_ids: [] })), errors: [], review_notes: [] };
  const h = harness({ rubric: active, analysis }); await h.analyze();
  assert.equal(h.report().proposal_count, 7);
  assert.equal(h.node("points-d_normal_force").value, "2");
  assert.equal(h.node("points-d_diagram").value, "2");
  assert.match(h.node("summary").textContent, /16\/16/);
  Object.assign(analysis.criteria[6], {status:"uncertain", page_id:null, box:null, transcription:""});
  const uncertain = harness({rubric:active, analysis}); await uncertain.analyze();
  assert.equal(uncertain.node("points-d_diagram").value, "");
  assert.match(uncertain.node("summary").textContent, /pending 1 review/);
});

test("a different criterion count and base credit work without changing the scoring code", async () => {
  const custom = { ...rubric, base_points: 3, total_points: 6, criteria: [rubric.criteria[0]] };
  const analysis = correctAnalysis(); analysis.criteria = analysis.criteria.slice(0, 1);
  const h = harness({ rubric: custom, analysis }); await h.analyze();
  assert.equal(h.report().proposal_count, 2);
  assert.equal(h.node("points-base").value, "3");
  assert.match(h.node("summary").textContent, /6\/6/);
});


test("one visible judgment, automatic preview, bounded navigation, and preserved edited scores", async () => {
  const analysis = correctAnalysis();
  analysis.criteria[1].box = { x: .1, y: .6, width: .3, height: .04 };
  const h = harness({ analysis });
  const visible = () => h.node("cards").children.filter(card => !card.hidden).map(card => card.id);
  assert.equal(h.node("navigation").hidden, true);
  await h.analyze();
  assert.deepEqual(visible(), ["cm-grade-card-a"]);
  assert.equal(h.node("progress").textContent, "1 / 9");
  assert.equal(h.node("previous").disabled, true);
  assert.equal(h.state.revealCalls.length, 1);
  h.input("points-a", "2");
  await h.click("previous"); await h.click("next", { isTrusted: false });
  assert.equal(h.state.revealCalls.length, 1);
  await h.click("next");
  const second = rubric.criteria[1].id;
  assert.deepEqual(visible(), [`cm-grade-card-${second}`]);
  assert.equal(h.node("progress").textContent, "2 / 9");
  assert.equal(h.node("preview-a").disabled, true);
  assert.equal(h.node(`preview-${second}`).disabled, false);
  assert.deepEqual(h.state.revealCalls[1].box, analysis.criteria[1].box);
  await h.click("preview-a"); h.input("points-a", "0");
  assert.equal(h.state.revealCalls.length, 2);
  await h.click("previous"); assert.equal(h.node("points-a").value, "2");
  assert.match(h.node("summary").textContent, /16\/17/);
  for (let i = 0; i < 8; i++) await h.click("next");
  assert.equal(h.node("progress").textContent, "9 / 9");
  assert.equal(h.node("next").disabled, true);
  const calls = h.state.revealCalls.length;
  await h.click("next"); h.module.refresh(); assert.equal(h.state.revealCalls.length, calls);
  assert.equal(h.state.requests.length, 1);
  await h.analyze(); assert.deepEqual(visible(), ["cm-grade-card-a"]);
  assert.equal(h.node("progress").textContent, "1 / 9");
});

test("navigation clears an old highlight for an unlocated criterion and invalidates on question change", async () => {
  const analysis = correctAnalysis();
  Object.assign(analysis.criteria[1], { status: "uncertain", page_id: null, box: null, transcription: "", explanation: "Unreadable" });
  const h = harness({ analysis, twoPages: true, selection: questionSelection(["p1"], 2), autoSelected: ["p1"] });
  await h.analyze();
  const older = h.state.revealCalls[0].controls;
  const overlay = h.shadow.children.find(element => element.getAttribute("data-cm-grade-preview") !== null);
  await h.click("next"); assert.equal(overlay.hidden, true);
  assert.equal(h.state.revealCalls.length, 1); assert.equal(older.isCurrent(), false);
  older.onScroll(); assert.equal(overlay.hidden, true);
  assert.match(h.node("status").textContent, /No reliable location/);
  assert.equal(h.node(`preview-${rubric.criteria[1].id}`), null);
  await h.click("previous"); assert.equal(overlay.hidden, false);
  changeQuestion(h, ["p2"]); await h.click("next");
  assert.equal(h.node("navigation").hidden, true); assert.equal(h.node("next").disabled, true);
  assert.equal(h.node("cards").children.length, 0); assert.equal(overlay.hidden, true);
  assert.equal(h.state.revealCalls.length, 2);
});

test("mode selection is passed to analysis, statistics show actual provider counts, and old results clear", async () => {
  const stats = {mode: "fast", model: "gpt-6.2-sol", effort: "low", api_ms: 1200, input_tokens: 500, cached_tokens: 100, output_tokens: 200, reasoning_tokens: 120, non_reasoning_output_tokens: 80, total_tokens: 700};
  const h = harness({ analyze: () => ({status: "ok", analysis: correctAnalysis(), statistics: stats}) });
  h.node("mode").value = "fast"; await h.analyze();
  assert.equal(h.state.mode, "fast");
  const text = h.node("statistics").textContent;
  for (const expected of ["gpt-6.2-sol · low", "API 1.2 s", "500 input", "100 cached input", "120 reasoning", "80 other output", "700 total"]) assert.ok(text.includes(expected));
  await h.click("next"); assert.equal(h.node("statistics").textContent, text); assert.equal(h.state.requests.length, 1);
  h.module.pause(true); assert.equal(h.node("statistics").textContent, "");
});
test("missing or malformed usage is not displayed as zero or raw provider text", () => {
  const context = vm.createContext({}); vm.runInContext(source, context);
  const f = context.__CMGradingTools.formatStatistics;
  assert.match(f(undefined, 1400), /Total 1.4 s.*\nTokens: not reported by API/);
  assert.equal(f({ model: "PRIVATE TEXT", effort: "low", input_tokens: "PRIVATE", reasoning_tokens: -1 }, 1000).includes("PRIVATE"), false);
});

test("Approve & Next makes one placement attempt, advances on visible mark, and never stamps again on backtracking", async () => {
  let calls = 0;
  const h = harness({ stamp: async (image, region, options) => { calls++; assert.equal(options.isCurrent(), true); return { status: "visible" }; } });
  await h.analyze(); assert.equal(calls, 0); assert.equal(h.node("approve").disabled, false);
  await h.click("approve", { isTrusted: false }); assert.equal(calls, 0);
  await h.click("approve"); assert.equal(calls, 1); assert.equal(h.node("progress").textContent, "2 / 9");
  assert.equal(h.report().checkmarks_confirmed, 1); assert.equal(h.state.requests.length, 1);
  await h.click("previous"); assert.match(h.node("approve").textContent, /Already confirmed/);
  await h.click("approve"); assert.equal(calls, 1); assert.equal(h.node("progress").textContent, "2 / 9");
  await h.analyze(); assert.match(h.node("approve").textContent, /Already confirmed/);
  await h.click("approve"); assert.equal(calls, 1);
});

test("unverified and unavailable placement require explicit confirmation and no retry", async () => {
  for (const status of ["unverified", "manual", "existing"]) {
    let calls = 0; const h = harness({ stamp: async () => { calls++; return { status }; } });
    await h.analyze(); await h.click("approve");
    assert.equal(h.node("progress").textContent, "1 / 9"); assert.match(h.node("approve").textContent, /Confirm/);
    assert.equal(h.report().checkmarks_confirmed, 0);
    await h.click("next"); await h.click("previous"); assert.match(h.node("status").textContent, /Verify/);
    await h.click("approve"); assert.equal(calls, 1); assert.equal(h.node("progress").textContent, "2 / 9");
    assert.equal(h.report().checkmarks_confirmed, 1);
  }
});

test("approval routes partial and zero credit to comments, and full credit including propagation to checkmarks", async () => {
  let stamps=0, comments=[];
  const stamp=async()=>{stamps++; return {status:"visible"};};
  const comment=async(image,region,text,options)=>{assert.equal(options.isCurrent(),true); comments.push([text,options.deduction]);return {status:"visible"};};
  const analysis=addError(correctAnalysis(),"E1","a",["d"]);
  const h=harness({analysis,stamp,comment}); await h.analyze();
  assert.equal(h.node("approve").disabled,false); assert.match(h.node("approve").textContent,/Comment/);
  assert.match(h.node("feedback-a").value,/sign was lost/);
  h.input("feedback-a","Please correct the sign."); h.input("points-a","0");
  assert.match(h.node("deduction-a").textContent, /-3/);
  await h.click("approve",{isTrusted:false}); assert.equal(comments.length,0);
  await h.click("approve"); assert.deepEqual(comments,[["Please correct the sign.",-3]]); assert.equal(stamps,0);
  assert.equal(h.report().comments_confirmed,1); assert.equal(h.node("progress").textContent,"2 / 9");
  await h.click("previous"); assert.equal(h.node("points-a").disabled,true); await h.click("approve"); assert.equal(comments.length,1);
  while(h.node("card-d").hidden) await h.click("next"); await h.click("approve"); assert.equal(stamps,1);
  assert.equal(h.state.requests.length,1);
  const h2=harness({stamp,comment}); await h2.analyze(); h2.input("points-a","2");
  assert.equal(h2.node("approve").disabled,true); h2.input("feedback-a","Missing step."); await h2.click("approve");
  assert.deepEqual(comments[1],["Missing step.",-1]);
});

test("uncertain evidence requires a score, and without a location uses manual confirmation only",async()=>{
  let calls=0; const analysis=correctAnalysis(); Object.assign(analysis.criteria[0],{status:"uncertain",page_id:null,box:null,transcription:"",explanation:"Missing evidence."});
  const h=harness({analysis,stamp:async()=>{calls++;},comment:async()=>{calls++;}}); await h.analyze();
  assert.equal(h.node("approve").disabled,true); h.input("points-a","1");
  assert.equal(h.node("approve").disabled,false); await h.click("approve");
  assert.equal(calls,0); assert.match(h.node("approve").textContent,/Confirm comment/);
  assert.match(h.node("status").textContent, /enter -2 in its points field/);
  await h.click("approve"); assert.equal(h.report().comments_confirmed,1); assert.equal(h.node("progress").textContent,"2 / 9");
});

test("unverified comments stay on current judgment and prevent repeat placement",async()=>{
  let calls=0;const h=harness({analysis:addError(correctAnalysis(),"E1","a"),comment:async()=>{calls++;return {status:"unverified"};}});
  await h.analyze(); await h.click("approve"); assert.equal(h.node("progress").textContent,"1 / 9");
  assert.equal(h.node("feedback-a").disabled,true); assert.match(h.node("status").textContent,/Do not duplicate/);
  await h.click("next"); await h.click("previous"); await h.click("approve");
  assert.equal(calls,1); assert.equal(h.report().comments_confirmed,1);
});

test("stale pages cancel approval and normal navigation never calls native adapter", async () => {
  let calls = 0, complete, guard;
  const h = harness({ stamp: (image, region, options) => { calls++; guard = options.isCurrent; return new Promise(resolve => { complete = resolve; }); } });
  await h.analyze(); await h.click("next"); await h.click("previous"); assert.equal(calls, 0);
  const pending = h.click("approve"); assert.equal(h.node("next").disabled, true); assert.equal(h.node("approve").disabled, true);
  await h.click("approve"); assert.equal(calls, 1);
  h.module.invalidate("changed"); assert.equal(guard(), false); complete({ status: "visible" }); await pending;
  assert.equal(h.report().checkmarks_confirmed, 0); assert.equal(h.node("navigation").hidden, true);
});

 test("native tool selection prompt requires a second explicit approval, then advances without re-placement", async () => {
  let calls = []; const h = harness({stamp: async (image, region, options) => {calls.push(options.manualTool); return {status: options.manualTool ? "visible" : "tool_required"};}});
  await h.analyze(); await h.click("approve"); assert.equal(h.node("progress").textContent,"1 / 9"); assert.match(h.node("approve").textContent,/Place with selected tool/);
  await h.click("approve"); assert.deepEqual(calls,[false,true]); assert.equal(h.node("progress").textContent,"2 / 9");
  await h.click("previous"); await h.click("approve"); assert.equal(calls.length,2);
});

 test("completed checkmark gesture advances once even without a visible DOM marker; warning persists and no duplicate is sent", async () => {
  let calls=0; const h=harness({stamp:async()=>{calls++;return {status:"sent"};}});
  await h.analyze(); await h.click("approve");
  assert.equal(h.node("progress").textContent,"2 / 9"); assert.equal(calls,1);
  assert.equal(h.report().checkmarks_confirmed,0); assert.equal(h.report().checkmarks_sent_unverified,1);
  assert.match(h.node("summary").textContent,/Checkmarks sent but not verified/);
  await h.click("previous"); assert.match(h.node("approve").textContent,/Checkmark sent/);
  await h.click("approve"); assert.equal(calls,1); assert.equal(h.node("progress").textContent,"2 / 9");
  assert.equal(h.report().checkmarks_confirmed,0); assert.equal(h.report().checkmarks_sent_unverified,1);
});

test("streamed rows can be previewed and navigated but never approved before validation", async () => {
  const waiting = deferred(); let emit, writes = 0;
  const a = correctAnalysis();
  const h = harness({analyze: (_pages, _mode, callback) => { emit = callback; return waiting.promise; }, stamp: () => { writes++; }});
  const run = h.analyze(); await tick();
  emit(a.criteria.slice(0, 1));
  assert.equal(h.node("provisional").hidden, false);
  assert.match(h.node("provisional-text").textContent, /Correct or equivalent/);
  assert.match(h.node("provisional-progress").textContent, /1 \/ 1 available/);
  assert.equal(h.node("approve").disabled, true);
  assert.equal(h.report().proposal_count, 0);
  assert.equal(h.state.revealCalls.length, 1);
  await h.click("approve"); assert.equal(writes, 0);
  emit(a.criteria.slice(0, 2)); await h.click("next");
  assert.match(h.node("provisional-progress").textContent, /2 \/ 2 available/);
  waiting.resolve({status:"ok", analysis:a}); await run;
  assert.equal(h.node("provisional").hidden, true);
  assert.equal(h.node("approve").disabled, false);
  assert.equal(h.node("card-" + a.criteria[1].id).hidden, false);
  assert.match(h.node("statistics").textContent, /First judgement/);
});

test("failed or stale streams clear provisional evidence and never expose approval", async () => {
  for (const stale of [false, true]) {
    const waiting = deferred(); let emit;
    const h = harness({analyze: (_pages, _mode, callback) => { emit = callback; return waiting.promise; }});
    const run = h.analyze(); await tick(); emit(correctAnalysis().criteria.slice(0, 1));
    assert.equal(h.node("provisional").hidden, false);
    if (stale) { h.image.currentSrc += "changed"; h.module.refresh(); }
    waiting.resolve(stale ? {status:"ok", analysis:correctAnalysis()} : {status:"error",code:"incomplete_analysis"});
    await run;
    assert.equal(h.node("provisional").hidden, true);
    assert.equal(h.node("approve").disabled, true);
    assert.equal(h.report().proposal_count, 0);
  }
});


test("approval navigation remains in the dock and restores body scroll after native panel hiding", async () => {
  let h;
  h = harness({stamp: async (_image, _box, {manualTool, panel}) => {
    panel.hidden = true; h.body.scrollTop = 0; panel.hidden = false;
    return {status: manualTool ? "visible" : "tool_required"};
  }});
  assert.equal(h.dock.hidden, true);
  await h.analyze();
  const nav = h.node("navigation"), button = h.node("approve");
  assert.equal(nav.parentNode, h.dock); assert.equal(h.dock.hidden, false);
  h.body.scrollTop = 175;
  await h.click("approve");
  assert.equal(h.body.scrollTop, 175); assert.equal(h.node("approve"), button);
  assert.equal(h.node("navigation"), nav); assert.match(button.textContent, /Place with selected tool/);
  assert.match(h.dockStatus.textContent, /Select Crowdmark/);
  await h.click("approve"); assert.equal(h.node("progress").textContent, "2 / 9");
  assert.equal(h.node("approve"), button); assert.equal(nav.parentNode, h.dock);
  h.module.invalidate("navigation"); assert.equal(h.dock.hidden, true);
  h.module.destroy(); assert.equal(h.node("navigation"), null);
});


function keyboard(h, type = "keydown", overrides = {}) {
  const event = { type, key: " ", code: "Space", isTrusted: true, target: h.panel,
    preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...overrides };
  const results = (h.window.events[type] || []).map(fn => fn(event));
  return { event, done: Promise.all(results) };
}

test("Space runs the current approval action, including tool selection, once per physical press", async () => {
  const calls = [];
  const h = harness({stamp: async (_image, _box, {manualTool}) => { calls.push(manualTool); return {status: manualTool ? "visible" : "tool_required"}; }});
  await h.analyze();
  const first = keyboard(h); assert.equal(first.event.defaultPrevented, true); await first.done;
  assert.match(h.node("approve").textContent, /Place with selected tool/);
  await keyboard(h, "keydown", {repeat: true}).done; assert.deepEqual(calls, [false]);
  assert.equal(keyboard(h, "keyup").event.defaultPrevented, true);
  await keyboard(h).done; assert.deepEqual(calls, [false, true]); assert.equal(h.node("progress").textContent, "2 / 9");
  keyboard(h, "keyup"); assert.deepEqual(h.state.syntheticEvents, []);
});

test("Space does not approve while editing, hidden, paused, untrusted or using modifiers", async () => {
  let calls = 0; const h = harness({stamp: async () => { calls++; return {status:"visible"}; }});
  assert.equal(keyboard(h).event.defaultPrevented, undefined);
  await h.analyze();
  for (const overrides of [{target: {tagName:"TEXTAREA"}}, {target: {tagName:"INPUT"}}, {target:{isContentEditable:true}}, {composedPath:()=>[{tagName:"INPUT"},h.panel]}, {target:{closest:()=>({})}}, {isTrusted:false}, {repeat:true}, {shiftKey:true}, {ctrlKey:true}, {metaKey:true}, {altKey:true}, {isComposing:true}, {key:"Enter",code:"Enter"}]) {
    const press=keyboard(h,"keydown",overrides); await press.done; assert.equal(press.event.defaultPrevented,undefined);
  }
  h.panel.hidden=true; assert.equal(keyboard(h).event.defaultPrevented,undefined); h.panel.hidden=false;
  h.module.pause(true); assert.equal(keyboard(h).event.defaultPrevented,undefined);
  h.module.destroy(); assert.equal(h.window.events.keydown.length,0); assert.equal(h.window.events.keyup.length,0); assert.equal(calls,0);
});

test("Space routes reduced-credit approval to the existing native comment with deduction", async () => {
  const calls=[]; const h=harness({analysis:addError(correctAnalysis(),"E1","a"),comment:async (_image,_box,text,opts)=>{calls.push({text,deduction:opts.deduction});return {status:"visible"};}});
  await h.analyze(); await keyboard(h).done; keyboard(h,"keyup");
  assert.equal(calls.length,1); assert.equal(calls[0].deduction,-1); assert.equal(h.node("progress").textContent,"2 / 9");
});

test("Space cannot start a second placement while a native operation is pending", async () => {
  const waiting=deferred(); let calls=0; const h=harness({stamp:async()=>{calls++;return waiting.promise;}});
  await h.analyze(); const first=keyboard(h); await tick(); keyboard(h,"keyup");
  const busy=keyboard(h); await busy.done; assert.equal(busy.event.defaultPrevented,undefined); assert.equal(calls,1);
  waiting.resolve({status:"visible"}); await first.done; assert.equal(h.node("progress").textContent,"2 / 9");
});

const qKey = (h, type = "keydown", overrides = {}) => keyboard(h, type, {key:"q", code:"KeyQ", ...overrides});

test("Q invokes the existing analysis using selected pages and mode, once per press", async () => {
  const h = harness({pageCount:3, selection:questionSelection(["p1","p3"],3), autoSelected:["p1","p3"]});
  h.node("mode").value = "fast";
  const first = qKey(h); assert.equal(first.event.defaultPrevented,true); await first.done;
  assert.deepEqual(clean(h.state.requests[0].map(p=>p.id)),["p1","p3"]); assert.equal(h.state.mode,"fast");
  await qKey(h,"keydown",{repeat:true}).done; await qKey(h).done; assert.equal(h.state.requests.length,1);
  assert.equal(qKey(h,"keypress").event.defaultPrevented,true);
  assert.equal(qKey(h,"keyup").event.defaultPrevented,true);
  await qKey(h).done; assert.equal(h.state.requests.length,2); qKey(h,"keyup");
  assert.deepEqual(h.state.syntheticEvents,[]);
});

test("Q ignores editing, modifiers, repeat, untrusted events and unavailable analysis", async () => {
  const h = harness();
  for (const overrides of [{target:{tagName:"INPUT"}},{target:{tagName:"TEXTAREA"}},{target:{tagName:"SELECT"}},{target:{isContentEditable:true}},{composedPath:()=>[{tagName:"INPUT"},h.panel]},{target:{closest:()=>({})}},{isTrusted:false},{repeat:true},{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true},{defaultPrevented:true}]) {
    const press=qKey(h,"keydown",overrides); await press.done; assert.equal(press.event.stopped,undefined);
  }
  h.panel.hidden=true; assert.equal(qKey(h).event.defaultPrevented,undefined); h.panel.hidden=false;
  h.check("page-p1",false); assert.equal(h.node("analyze").disabled,true); assert.equal(qKey(h).event.defaultPrevented,undefined);
  h.check("page-p1",true); h.module.pause(true); assert.equal(qKey(h).event.defaultPrevented,undefined);
  h.module.destroy(); assert.equal(h.window.events.keydown.length,0); assert.equal(h.state.requests.length,0);
});

test("Q cannot duplicate an in-progress API request; Space remains available afterwards", async () => {
  const wait=deferred(); let stamps=0;
  const h=harness({analyze:()=>wait.promise,stamp:async()=>{stamps++;return {status:"visible"};}});
  const first=qKey(h); await tick(); qKey(h,"keyup");
  const busy=qKey(h); await busy.done; assert.equal(busy.event.defaultPrevented,undefined); assert.equal(h.state.requests.length,1);
  await keyboard(h).done; assert.equal(stamps,0);
  wait.resolve({status:"ok",analysis:correctAnalysis()}); await first.done;
  await keyboard(h).done; keyboard(h,"keyup"); assert.equal(stamps,1); assert.equal(h.state.requests.length,1);
});

test("Q does not interrupt an in-flight annotation and resets on window blur", async () => {
  const wait=deferred(); const h=harness({stamp:()=>wait.promise});
  await qKey(h).done;
  for(const cb of h.window.events.blur) cb({});
  await qKey(h).done; qKey(h,"keyup"); assert.equal(h.state.requests.length,2);
  const stamp=keyboard(h); await tick();
  const busy=qKey(h); await busy.done; assert.equal(busy.event.defaultPrevented,undefined); assert.equal(h.state.requests.length,2);
  wait.resolve({status:"visible"}); await stamp.done; keyboard(h,"keyup");
});

const navKey = (h, key, type = "keydown", overrides = {}) => keyboard(h, type, {key, code:"Key"+key.toUpperCase(), ...overrides});

test("N and P navigate final judgements and preview evidence without approving", async () => {
  let writes = 0; const h = harness({stamp:async()=>{writes++;return {status:"visible"};},comment:async()=>{writes++;return {status:"visible"};}});
  await h.analyze();
  assert.equal(navKey(h,"p").event.defaultPrevented,undefined);
  const first = navKey(h,"n"); await first.done;
  assert.equal(first.event.defaultPrevented,true); assert.equal(h.node("progress").textContent,"2 / 9");
  await navKey(h,"n","keydown",{repeat:true}).done; await navKey(h,"n").done;
  assert.equal(h.node("progress").textContent,"2 / 9");
  assert.equal(navKey(h,"n","keypress").event.defaultPrevented,true);
  assert.equal(navKey(h,"n","keyup").event.defaultPrevented,true);
  await navKey(h,"p").done; navKey(h,"p","keyup");
  assert.equal(h.node("progress").textContent,"1 / 9"); assert.equal(h.state.revealCalls.length,3);
  for(let i=0;i<8;i++){ await navKey(h,"n").done; navKey(h,"n","keyup"); }
  assert.equal(h.node("progress").textContent,"9 / 9");
  assert.equal(navKey(h,"n").event.defaultPrevented,undefined);
  assert.equal(writes,0); assert.equal(h.state.requests.length,1); assert.deepEqual(h.state.syntheticEvents,[]);
});

test("N/P respect editing, modifiers, hidden panel and pause, and reset on blur", async () => {
  const h=harness(); await h.analyze();
  for(const overrides of [{target:{tagName:"INPUT"}},{target:{tagName:"TEXTAREA"}},{target:{tagName:"SELECT"}},{target:{isContentEditable:true}},{composedPath:()=>[{tagName:"INPUT"},h.panel]},{target:{closest:()=>({})}},{isTrusted:false},{repeat:true},{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true},{defaultPrevented:true}]) {
    assert.equal(navKey(h,"n","keydown",overrides).event.stopped,undefined);
  }
  h.panel.hidden=true; assert.equal(navKey(h,"n").event.defaultPrevented,undefined); h.panel.hidden=false;
  await navKey(h,"n").done;
  for(const cb of h.window.events.blur) cb({});
  await navKey(h,"n").done; navKey(h,"n","keyup"); assert.equal(h.node("progress").textContent,"3 / 9");
  h.module.pause(true); assert.equal(navKey(h,"p").event.defaultPrevented,undefined);
  h.module.destroy(); assert.equal(h.window.events.keydown.length,0);
});

test("N/P navigate available streaming judgements and preserve selection on finalization", async () => {
  const wait=deferred(); let emit; const a=correctAnalysis();
  const h=harness({analyze:(_pages,_mode,cb)=>{emit=cb;return wait.promise;}});
  const run=h.analyze(); await tick();
  assert.equal(navKey(h,"n").event.defaultPrevented,undefined);
  emit(a.criteria.slice(0,3));
  await navKey(h,"n").done; navKey(h,"n","keyup");
  await navKey(h,"n").done; navKey(h,"n","keyup");
  assert.match(h.node("provisional-progress").textContent,/3 \/ 3 available/);
  assert.equal(navKey(h,"n").event.defaultPrevented,undefined);
  await navKey(h,"p").done; navKey(h,"p","keyup");
  assert.match(h.node("provisional-progress").textContent,/2 \/ 3 available/);
  assert.equal(h.node("approve").disabled,true);
  wait.resolve({status:"ok",analysis:a}); await run;
  assert.equal(h.node("progress").textContent,"2 / 9");
});

test("N/P do not interrupt a pending native annotation", async () => {
  const wait=deferred(); const h=harness({stamp:()=>wait.promise}); await h.analyze();
  const pending=keyboard(h); await tick(); keyboard(h,"keyup");
  assert.equal(navKey(h,"n").event.defaultPrevented,undefined);
  assert.equal(navKey(h,"p").event.defaultPrevented,undefined);
  wait.resolve({status:"visible"}); await pending.done;
  assert.equal(h.node("progress").textContent,"2 / 9");
});

test("rotating spring part (a) opens the fixed grading dock before any later result or final reply", async () => {
  const activeRubric = JSON.parse(fs.readFileSync(path.join(__dirname, "../rubric.json"), "utf8"));
  const a = {criteria: activeRubric.criteria.map(c=>({id:c.id,status:"correct",page_id:"p1",box:box(),transcription:"expected result",explanation:"Correct.",error_ids:[]})),errors:[],review_notes:[]};
  const pending = deferred(); let emit, writes=0;
  const h = harness({rubric:activeRubric,analyze:(_pages,_mode,cb)=>{emit=cb;return pending.promise;},stamp:()=>{writes++;}});
  const run=h.analyze(); await tick();
  assert.equal(h.dock.hidden,true);
  emit(a.criteria.slice(0,1));
  assert.equal(h.report().analyzing,true);
  assert.equal(h.node("provisional").hidden,false);
  assert.equal(h.dock.hidden,false);
  assert.equal(h.node("navigation").parentNode,h.dock);
  assert.match(h.node("provisional-title").textContent,/\(a\) Lagrangian/);
  assert.match(h.node("provisional-points").textContent,/4 \/ 4 \(provisional\)/);
  assert.match(h.node("provisional-progress").textContent,/6 pending/);
  assert.equal(h.state.revealCalls.length,1);
  assert.equal(h.node("next").disabled,true);
  assert.equal(h.node("approve").disabled,true);
  assert.match(h.node("approve").textContent,/approval pending/);
  h.module.refresh(); assert.equal(h.dock.hidden,false); assert.equal(h.state.revealCalls.length,1);
  await h.click("approve"); assert.equal(writes,0);
  emit(a.criteria.slice(0,2)); assert.equal(h.node("next").disabled,false);
  await h.click("next"); assert.match(h.node("provisional-title").textContent,/\(b\)/);
  pending.resolve({status:"ok",analysis:a}); await run;
  assert.equal(h.node("provisional").hidden,true);
  assert.equal(h.node("navigation").parentNode,h.dock);
  assert.equal(h.node("card-"+a.criteria[1].id).hidden,false);
  assert.equal(h.node("approve").disabled,false);
  assert.equal(h.state.requests.length,1);
});

test("early independent-error evidence displays no unvalidated deduction and disappears on failure", async () => {
  const pending=deferred(); let emit;
  const h=harness({analyze:(_p,_m,cb)=>{emit=cb;return pending.promise;}});
  const run=h.analyze(); await tick();
  const a=addError(correctAnalysis(),"E1",rubric.criteria[0].id);
  emit(a.criteria.slice(0,1));
  assert.equal(h.dock.hidden,false);
  assert.match(h.node("provisional-points").textContent,/Pending error validation/);
  assert.equal(h.node("approve").disabled,true);
  pending.resolve({status:"error",code:"incomplete_analysis"}); await run;
  assert.equal(h.dock.hidden,true);
  assert.equal(h.node("provisional").hidden,true);
});
