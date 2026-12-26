"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../popup.js"), "utf8");
const clean = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const selected = { available: true, token: "selected-token", source_origin: "https://cdn.example.test",
  url: "https://cdn.example.test/private/student-answer.png?signature=PRIVATE_SIGNATURE" };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness(options = {}) {
  const nodes = Object.fromEntries(["status", "host", "test", "refresh"].map(id => [id, {
    textContent: "", disabled: id === "test", events: {}, addEventListener(type, fn) { this.events[type] = fn; }
  }]));
  const state = { queries: 0, selections: 0, permissions: [], messages: [], reports: [], inGesture: false };
  const browser = {
    tabs: {
      async query() { state.queries++; return [{ id: 7, url: options.pageUrl || "https://app.crowdmark.com/grading" }]; },
      async sendMessage(tabId, message) {
        assert.equal(tabId, 7);
        if (message.type === "CM_IMAGE_ACCESS_RESULT") { state.reports.push(clean(message)); return { accepted: true }; }
        assert.equal(message.type, "CM_GET_IMAGE_SELECTION"); state.selections++;
        return options.read ? await options.read(state.selections) : { ...selected };
      }
    },
    permissions: { request(value) {
      state.permissions.push({ value: clean(value), inGesture: state.inGesture });
      return options.permission ? options.permission() : Promise.resolve(true);
    } },
    runtime: { async sendMessage(message) {
      state.messages.push(clean(message));
      return options.result ? await options.result() : { status: "readable", byte_count: 5, mime_type: "image/png" };
    } }
  };
  const context = vm.createContext({ URL, browser, document: { getElementById: id => nodes[id] } });
  vm.runInContext(source, context, { filename: "popup.js" });
  return { nodes, state, context, async ready() { await tick(); }, click() {
    state.inGesture = true;
    const result = nodes.test.events.click();
    state.inGesture = false; return result;
  } };
}

test("permission request occurs synchronously inside the click, for the selected origin only", async () => {
  const permission = deferred(), h = harness({ permission: () => permission.promise });
  await h.ready();
  const pending = h.click();
  assert.deepEqual(h.state.permissions, [{ value: { origins: ["https://cdn.example.test/*"] }, inGesture: true }]);
  assert.equal(h.state.messages.length, 0); assert.equal(h.nodes.test.disabled, true);
  permission.resolve(true); await pending;
  assert.deepEqual(h.state.messages, [{ type: "CM_TEST_SELECTED_IMAGE", tabId: 7, token: "selected-token" }]);
  assert.match(h.nodes.status.textContent, /readable/);
});

test("popup displays only the host and never signed URLs or answer paths", async () => {
  const h = harness(); await h.ready(); await h.click();
  assert.equal(h.nodes.host.textContent, "cdn.example.test");
  const text = Object.values(h.nodes).map(node => node.textContent).join(" ");
  assert.doesNotMatch(text, /PRIVATE_SIGNATURE|student-answer|private\/|https:/);
});

test("permission denial records metadata but never asks background to fetch", async () => {
  const h = harness({ permission: () => Promise.resolve(false) }); await h.ready(); await h.click();
  assert.equal(h.state.messages.length, 0);
  assert.deepEqual(h.state.reports, [{ type: "CM_IMAGE_ACCESS_RESULT", token: "selected-token", status: "permission_denied" }]);
  assert.match(h.nodes.status.textContent, /not granted/);
});

test("a synchronous permission exception is sanitized and recorded", async () => {
  const h = harness({ permission: () => { throw new Error("PRIVATE_SIGNATURE"); } });
  await h.ready(); await h.click();
  assert.equal(h.state.messages.length, 0); assert.equal(h.state.reports[0].status, "permission_denied");
  assert.doesNotMatch(h.nodes.status.textContent, /PRIVATE_SIGNATURE/);
});

test("non-Crowdmark tabs do not request selections or host permissions", async () => {
  const h = harness({ pageUrl: "https://other.example.test/" }); await h.ready(); await h.click();
  assert.equal(h.state.selections, 0); assert.equal(h.state.permissions.length, 0);
  assert.equal(h.nodes.test.disabled, true);
});

test("absent selections and origin mismatches cannot enable the test", async () => {
  for (const data of [{ available: false }, { ...selected, source_origin: "https://wrong.example.test" }]) {
    const h = harness({ read: async () => data }); await h.ready(); await h.click();
    assert.equal(h.nodes.test.disabled, true); assert.equal(h.state.permissions.length, 0);
  }
});

test("selection refreshes are serialized and cannot overwrite another pending refresh", async () => {
  const read = deferred(), h = harness({ read: () => read.promise });
  await h.ready(); assert.equal(h.nodes.refresh.disabled, true);
  await h.nodes.refresh.events.click();
  assert.equal(h.state.selections, 1);
  read.resolve({ ...selected }); await tick();
  assert.equal(h.nodes.host.textContent, "cdn.example.test"); assert.equal(h.nodes.refresh.disabled, false);
});

test("refresh and duplicate test clicks are ignored while a request is pending", async () => {
  const background = deferred(), h = harness({ result: () => background.promise });
  await h.ready(); const pending = h.click(); await tick();
  await h.nodes.refresh.events.click(); await h.click();
  assert.equal(h.state.selections, 1); assert.equal(h.state.permissions.length, 1); assert.equal(h.state.messages.length, 1);
  background.resolve({ status: "stale_selection" }); await pending;
  assert.match(h.nodes.status.textContent, /changed/); assert.equal(h.nodes.refresh.disabled, false);
});
