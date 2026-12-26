"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const errorSource = fs.readFileSync(path.join(__dirname, "..", "grading-errors.js"), "utf8");
const source = fs.readFileSync(path.join(__dirname, "..", "grading-popup.js"), "utf8");
const clone = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const token = "local_connection_code_for_testing_123456789";
const hostSummary = { status: "ok", available: true, origins: ["https://cdn.example.test", "https://images.example.test"], page_count: 3 };
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; }
function harness(options = {}) {
  const ids = ["cm-bridge-code", "cm-bridge-connect", "cm-bridge-forget", "cm-bridge-status", "cm-grading-hosts", "cm-grading-allow", "cm-grading-refresh"];
  const nodes = Object.fromEntries(ids.map(id => [id, { textContent: "", value: "", disabled: false, events: {}, addEventListener(type, fn) { this.events[type] = fn; } }]));
  const state = { messages: [], permissions: [], reads: 0, queries: 0, reverseMessages: 0, inGesture: false };
  const browser = {
    tabs: {
      async query() { state.queries++; return options.tabs ? options.tabs(state.queries) : [{ id: options.tabId ?? 7, url: options.pageURL || "https://app.crowdmark.com/grading" }]; },
      async sendMessage() { state.reverseMessages++; throw new Error("Reverse tab messaging is forbidden in the popup grading flow"); }
    },
    permissions: { request(value) {
      state.permissions.push({ value: clone(value), inGesture: state.inGesture });
      return options.permission ? options.permission() : Promise.resolve(true);
    } },
    runtime: { async sendMessage(message) {
      state.messages.push(clone(message));
      if (message.type === "CM_GRADING_GET_HOSTS") {
        assert.equal(message.tabId, 7); state.reads++;
        return options.hosts ? options.hosts(state.reads) : clone(hostSummary);
      }
      if (options.message) { const value = options.message(message); if (value !== undefined) return value; }
      if (message.type === "CM_BRIDGE_STATUS") return { status: "ok", configured: false };
      if (message.type === "CM_BRIDGE_CONNECT") return { status: "ok", model: "gpt-6.2-astra", rubric_total: 16 };
      if (message.type === "CM_BRIDGE_FORGET") return { status: "ok" };
      throw new Error("Unexpected runtime message");
    } }
  };
  const context = vm.createContext({ browser, URL, document: { getElementById: id => nodes[id] } });
  vm.runInContext(errorSource, context);
  vm.runInContext(source, context);
  return { nodes, state, async ready() { await tick(); }, click(id, isTrusted = true) {
    state.inGesture = isTrusted;
    const result = nodes[id].events.click({ isTrusted });
    state.inGesture = false;
    return result;
  } };
}

test("image permission is requested in the click gesture for cached exact origins only", async () => {
  const permission = deferred(), h = harness({ permission: () => permission.promise });
  await h.ready();
  assert.equal(h.nodes["cm-grading-allow"].disabled, false);
  assert.match(h.nodes["cm-grading-hosts"].textContent, /cdn\.example\.test.*images\.example\.test/);
  const pending = h.click("cm-grading-allow");
  assert.deepEqual(h.state.permissions, [{ value: { origins: ["https://cdn.example.test/*", "https://images.example.test/*"] }, inGesture: true }]);
  assert.equal(h.state.reads, 1);
  assert.equal(h.state.reverseMessages, 0);
  assert.deepEqual(h.state.messages.filter(m => m.type === "CM_GRADING_GET_HOSTS"), [{ type: "CM_GRADING_GET_HOSTS", tabId: 7 }]);
  assert.equal(h.nodes["cm-grading-allow"].disabled, true);
  permission.resolve(true); await pending;
  assert.match(h.nodes["cm-bridge-status"].textContent, /access allowed/);
  assert.equal(h.state.messages.some(m => m.type === "CM_GRADING_ANALYZE"), false);
  const text = Object.values(h.nodes).map(n => n.textContent).join(" ");
  assert.doesNotMatch(text, /PRIVATE_SIGNED_URL|OTHER_PRIVATE_URL|answer[23]?\.jpg/);
});

test("an API key pasted into the code field is cleared without permissions or forwarding", async () => {
  const h = harness(); await h.ready();
  h.nodes["cm-bridge-code"].value = "sk-private-api-key-should-never-be-sent-123456789";
  await h.click("cm-bridge-connect");
  assert.equal(h.nodes["cm-bridge-code"].value, "");
  assert.equal(h.state.permissions.length, 0);
  assert.deepEqual(h.state.messages, [{ type: "CM_BRIDGE_STATUS" }, { type: "CM_GRADING_GET_HOSTS", tabId: 7 }]);
  assert.match(h.nodes["cm-bridge-status"].textContent, /API key in Terminal/);
  assert.doesNotMatch(JSON.stringify(h.state), /sk-private/);
});

test("Connect requests only localhost in the gesture, forwards the code once, clears it on success and keeps newer status", async () => {
  const initial = deferred(), permission = deferred();
  const h = harness({ permission: () => permission.promise, message: m => m.type === "CM_BRIDGE_STATUS" ? initial.promise : undefined });
  await h.ready(); h.nodes["cm-bridge-code"].value = "  " + token + "  ";
  const pending = h.click("cm-bridge-connect");
  assert.deepEqual(h.state.permissions, [{ value: { origins: ["http://127.0.0.1/*"] }, inGesture: true }]);
  assert.equal(h.state.messages.some(m => m.type === "CM_BRIDGE_CONNECT"), false);
  permission.resolve(true); await pending;
  assert.deepEqual(h.state.messages.filter(m => m.type === "CM_BRIDGE_CONNECT"), [{ type: "CM_BRIDGE_CONNECT", token }]);
  assert.equal(h.nodes["cm-bridge-code"].value, "");
  assert.match(h.nodes["cm-bridge-status"].textContent, /^Connected.*16 points/);
  initial.resolve({ status: "ok", configured: false }); await tick();
  assert.match(h.nodes["cm-bridge-status"].textContent, /^Connected/);
  assert.doesNotMatch(Object.values(h.nodes).map(n => n.textContent).join(" "), new RegExp(token));
});

test("denied permission, failed Connect and failed Forget cannot claim success", async () => {
  const denied = harness({ permission: () => Promise.resolve(false) }); await denied.ready();
  denied.nodes["cm-bridge-code"].value = token; await denied.click("cm-bridge-connect");
  assert.equal(denied.state.messages.some(m => m.type === "CM_BRIDGE_CONNECT"), false);
  assert.doesNotMatch(denied.nodes["cm-bridge-status"].textContent, /^Connected/);
  const failed = harness({ message: m => m.type === "CM_BRIDGE_CONNECT" ? { status: "error", code: "bridge_unauthorized", message: "PRIVATE_VALUE" } : undefined });
  await failed.ready(); failed.nodes["cm-bridge-code"].value = token; await failed.click("cm-bridge-connect");
  assert.match(failed.nodes["cm-bridge-status"].textContent, /does not match/);
  assert.doesNotMatch(failed.nodes["cm-bridge-status"].textContent, /PRIVATE_VALUE|^Connected/);
  const forgotten = harness({ message: m => m.type === "CM_BRIDGE_FORGET" ? { status: "error", code: "storage_unavailable" } : undefined });
  await forgotten.ready(); await forgotten.click("cm-bridge-forget");
  assert.doesNotMatch(forgotten.nodes["cm-bridge-status"].textContent, /connection forgotten/);
  assert.match(forgotten.nodes["cm-bridge-status"].textContent, /could not update/);
  const deniedImages = harness({ permission: () => Promise.resolve(false) }); await deniedImages.ready(); await deniedImages.click("cm-grading-allow");
  assert.match(deniedImages.nodes["cm-bridge-status"].textContent, /not granted/);
});

test("wrong tabs and stale refreshed host summaries cannot request image access", async () => {
  for (const options of [{ pageURL: "https://other.example.test/" }, { tabId: -1 }, { hosts: () => ({ status: "ok", available: false }) }]) {
    const h = harness(options); await h.ready(); await h.click("cm-grading-allow");
    assert.equal(h.nodes["cm-grading-allow"].disabled, true);
    assert.equal(h.state.permissions.length, 0);
    assert.equal(h.state.reverseMessages, 0);
    if (options.pageURL || options.tabId !== undefined) assert.equal(h.state.reads, 0);
  }
  const stale = harness({ hosts: n => n === 1 ? clone(hostSummary) : { status: "ok", available: false } });
  await stale.ready(); assert.equal(stale.nodes["cm-grading-allow"].disabled, false);
  await stale.click("cm-grading-refresh"); await stale.click("cm-grading-allow");
  assert.equal(stale.nodes["cm-grading-allow"].disabled, true);
  assert.equal(stale.state.permissions.length, 0);
  assert.match(stale.nodes["cm-grading-hosts"].textContent, /Choose this question/);
});

test("malformed host summaries and nonpublic or noncanonical origins cannot enable permission requests", async () => {
  const invalid = [
    { ...hostSummary, status: "error" }, { ...hostSummary, available: 1 },
    ...[0, 9, 1.5, "3"].map(page_count => ({ ...hostSummary, page_count })),
    { ...hostSummary, origins: [] }, { ...hostSummary, origins: null },
    { ...hostSummary, page_count: 1 },
    { ...hostSummary, origins: [hostSummary.origins[0], hostSummary.origins[0]] },
    ...["http://images.example.test", "https://user:pass@images.example.test", "https://images.example.test/", "https://images.example.test/path", "https://images.example.test?PRIVATE_QUERY", "https://images.example.test#PRIVATE_FRAGMENT", "https://images.example.test:443", "https://localhost", "https://host.local", "https://127.0.0.1", "https://192.168.0.1", "https://[::1]"].map(origin => ({ status: "ok", available: true, origins: [origin], page_count: 1 }))
  ];
  for (const reply of invalid) {
    const h = harness({ hosts: () => reply }); await h.ready(); await h.click("cm-grading-allow");
    assert.equal(h.nodes["cm-grading-allow"].disabled, true, JSON.stringify(reply));
    assert.equal(h.state.permissions.length, 0); assert.equal(h.state.reverseMessages, 0);
    assert.doesNotMatch(h.nodes["cm-grading-hosts"].textContent, /PRIVATE|user:pass/);
  }
});

test("a changed active tab discards a delayed host-cache response", async () => {
  for (const changed of [{ id: 8, url: "https://app.crowdmark.com/grading" }, { id: 7, url: "https://app.crowdmark.com/another-answer" }]) {
    const h = harness({ tabs: n => [n === 1 ? { id: 7, url: "https://app.crowdmark.com/grading" } : changed] });
    await h.ready(); await h.click("cm-grading-allow");
    assert.equal(h.state.reads, 1); assert.equal(h.state.queries, 2);
    assert.equal(h.nodes["cm-grading-allow"].disabled, true); assert.equal(h.state.permissions.length, 0);
    assert.equal(h.state.reverseMessages, 0);
  }
});

test("cached public origins can include a nondefault port but synthetic clicks cannot request permissions", async () => {
  const h = harness({ hosts: () => ({ status: "ok", available: true, origins: ["https://images.example.test:8443"], page_count: 1 }) });
  await h.ready(); assert.equal(h.nodes["cm-grading-allow"].disabled, false);
  await h.click("cm-grading-allow", false); assert.equal(h.state.permissions.length, 0);
  await h.click("cm-grading-allow");
  assert.deepEqual(h.state.permissions, [{ value: { origins: ["https://images.example.test:8443/*"] }, inGesture: true }]);
  assert.equal(h.state.reads, 1); assert.equal(h.state.reverseMessages, 0);
});

test("a rejected connection shows safe origin details without leaking the actual origin or token", async () => {
  const h = harness({ message: m => m.type === "CM_BRIDGE_CONNECT" ? { status: "error", code: "invalid_origin", message: "PRIVATE_PROVIDER_MESSAGE", diagnostics: { stage: "request_validation", origin_kind: "null", request_method: "POST", origin: "PRIVATE_EXTENSION_ORIGIN", token } } : undefined });
  await h.ready(); h.nodes["cm-bridge-code"].value = token;
  await h.click("cm-bridge-connect");
  const text = h.nodes["cm-bridge-status"].textContent;
  assert.match(text, /invalid_origin/); assert.match(text, /origin kind: null/); assert.match(text, /request method: POST/);
  assert.doesNotMatch(text, /PRIVATE|^Connected/); assert.equal(text.includes(token), false);
  assert.equal(h.state.messages.some(m => m.type === "CM_GRADING_ANALYZE"), false);
});
