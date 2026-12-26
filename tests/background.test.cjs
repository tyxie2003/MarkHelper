"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../background.js"), "utf8");
const clean = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const chosen = (url = "https://cdn.example.test/answer.png?signature=PRIVATE_SIGNATURE", token = "selection-token") =>
  ({ available: true, url, token, source_origin: new URL(url).origin });
function response(options = {}) {
  const state = { reads: 0, cancelled: 0, released: 0 };
  const chunks = options.chunks || [new Uint8Array([11, 22]), new Uint8Array([33, 44, 55])];
  const reader = {
    async read() {
      const index = state.reads++;
      if (options.onRead) await options.onRead(index);
      return index < chunks.length ? { done: false, value: chunks[index] } : { done: true };
    },
    async cancel() { state.cancelled++; },
    releaseLock() { state.released++; }
  };
  return { state, value: {
    ok: options.ok ?? true, status: options.status ?? 200, redirected: options.redirected ?? false,
    headers: { get(name) {
      if (name === "content-type") return options.mime ?? "image/png; charset=binary";
      if (name === "content-length") return options.length === undefined ? null : String(options.length);
      return null;
    } }, body: options.body === null ? null : { getReader: () => reader }
  } };
}
function harness(options = {}) {
  const state = { selection: chosen(), reads: 0, permissionCalls: [], fetchCalls: [], deliveries: [], timers: new Map() };
  let listener, timerNumber = 0;
  const fakeResponse = options.response || response();
  const browser = {
    runtime: { id: "probe-test", getURL: file => `safari-web-extension://probe-test/${file}`,
      onMessage: { addListener(fn) { listener = fn; } } },
    tabs: { async sendMessage(tabId, message) {
      assert.equal(tabId, 7);
      if (message.type === "CM_GET_IMAGE_SELECTION") {
        state.reads++; return { ...state.selection };
      }
      assert.equal(message.type, "CM_IMAGE_ACCESS_RESULT");
      state.deliveries.push(clean(message));
      return options.ack === undefined ? { accepted: true } : options.ack;
    } },
    permissions: { async contains(value) {
      state.permissionCalls.push(clean(value));
      return options.permission ? await options.permission(state) : options.permitted !== false;
    } }
  };
  const context = vm.createContext({ URL, AbortController, browser,
    setTimeout(fn, ms) { const id = ++timerNumber; state.timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { state.timers.delete(id); },
    async fetch(url, config) {
      state.fetchCalls.push({ url, config });
      return options.fetch ? await options.fetch(state, config) : fakeResponse.value;
    }
  });
  vm.runInContext(source, context, { filename: "background.js" });
  return { context, state, fakeResponse,
    call(message = {}, sender = { id: "probe-test", url: browser.runtime.getURL("popup.html") }) {
      return listener({ type: "CM_TEST_SELECTED_IMAGE", tabId: 7, token: "selection-token", ...message }, sender);
    } };
}

test("only this extension's popup may initiate a read", async () => {
  for (const sender of [
    { id: "other", url: "safari-web-extension://probe-test/popup.html" },
    { id: "probe-test", url: "https://app.crowdmark.com/grading" },
    { id: "probe-test", url: "safari-web-extension://probe-test/popup.html?unexpected=1" }
  ]) {
    const h = harness();
    assert.equal((await h.call({}, sender)).status, "unavailable");
    assert.equal(h.state.reads, 0); assert.equal(h.state.fetchCalls.length, 0);
  }
});

test("URL guards reject non-HTTPS, credentials, local and private literal destinations", () => {
  const h = harness();
  const invalid = ["http://cdn.example.test/a", "file:///a", "data:image/png,abc",
    "https://user:pass@cdn.example.test/a", "https://localhost/a", "https://localhost./a",
    "https://machine.local/a", "https://intranet/a", "https://127.0.0.1/a", "https://127.1/a",
    "https://2130706433/a", "https://0x7f000001/a", "https://10.2.3.4/a", "https://172.16.0.1/a",
    "https://192.168.0.1/a", "https://169.254.169.254/a", "https://100.64.0.1/a",
    "https://[::1]/a", "https://[fc00::1]/a", "https://[::ffff:127.0.0.1]/a"];
  for (const url of invalid) assert.equal(h.context.validateImageUrl(url), null, url);
  assert.ok(h.context.validateImageUrl("https://cdn.example.test/a.png?signature=abc"));
  assert.equal(h.context.validateImageUrl("https://cdn.example.test/" + "x".repeat(32768)), null);
});

test("missing origin permission makes no request and records permission_required", async () => {
  const h = harness({ permitted: false });
  assert.equal((await h.call()).status, "permission_required");
  assert.equal(h.state.fetchCalls.length, 0);
  assert.deepEqual(h.state.permissionCalls, [{ origins: ["https://cdn.example.test/*"] }]);
  assert.equal(h.state.deliveries[0].status, "permission_required");
});

test("the fetched URL comes from content, never the caller; fetch is credential-free GET without redirects", async () => {
  const h = harness();
  const result = clean(await h.call({ url: "https://unrelated.example.test/collect" }));
  assert.deepEqual(result, { status: "readable", byte_count: 5, mime_type: "image/png" });
  assert.equal(h.state.fetchCalls[0].url, h.state.selection.url);
  const config = h.state.fetchCalls[0].config;
  assert.equal(config.method, "GET"); assert.equal(config.credentials, "omit");
  assert.equal(config.redirect, "error"); assert.equal(config.referrerPolicy, "no-referrer");
  assert.equal(config.cache, "no-store"); assert.ok(config.signal);
  assert.equal(h.fakeResponse.state.reads, 3); assert.equal(h.fakeResponse.state.released, 1);
  assert.equal(h.state.timers.size, 0);
  assert.deepEqual(Object.keys(h.state.deliveries[0]).sort(), ["byte_count", "mime_type", "status", "token", "type"]);
  assert.doesNotMatch(JSON.stringify([result, h.state.deliveries]), /PRIVATE_SIGNATURE|https:|answer\.png/);
});

test("bad selection origins or URLs stop before any permission check or fetch", async () => {
  for (const selected of [chosen("https://127.0.0.1/a"), { ...chosen(), source_origin: "https://other.example.test" }]) {
    const h = harness(); h.state.selection = selected;
    assert.equal((await h.call()).status, "unavailable");
    assert.equal(h.state.permissionCalls.length, 0); assert.equal(h.state.fetchCalls.length, 0);
  }
});

test("HTTP errors, redirects, non-image MIME and advertised oversize never read the body", async () => {
  for (const [options, status] of [
    [{ ok: false, status: 403 }, "http_error"], [{ redirected: true }, "network_error"],
    [{ mime: "text/html" }, "unsupported_mime"], [{ length: 20 * 1024 * 1024 + 1 }, "too_large"]
  ]) {
    const mock = response(options), h = harness({ response: mock });
    const result = await h.call();
    assert.equal(result.status, status); assert.equal(mock.state.reads, 0);
    if (status === "http_error") assert.equal(result.http_status, 403);
  }
});

test("stream cap cancels a response even when its advertised size is small", async () => {
  const mock = response({ length: 1, chunks: [{ byteLength: 20 * 1024 * 1024 }, { byteLength: 1 }] });
  const h = harness({ response: mock });
  assert.equal((await h.call()).status, "too_large");
  assert.equal(mock.state.cancelled, 1); assert.equal(mock.state.released, 1);
});

test("an exactly 20 MiB complete response is accepted, while empty/missing bodies are not", async () => {
  const h = harness({ response: response({ chunks: [{ byteLength: 20 * 1024 * 1024 }] }) });
  assert.equal((await h.call()).byte_count, 20 * 1024 * 1024);
  for (const mock of [response({ chunks: [] }), response({ body: null })])
    assert.equal((await harness({ response: mock }).call()).status, "unavailable");
});

test("a stale initial token does not trigger a network request", async () => {
  const h = harness();
  assert.equal((await h.call({ token: "previous-answer" })).status, "stale_selection");
  assert.equal(h.state.fetchCalls.length, 0); assert.equal(h.state.deliveries.length, 0);
});

test("token changes and same-token URL changes during permission checking prevent the fetch", async () => {
  for (const change of [state => { state.selection.token = "new-token"; },
    state => { state.selection = chosen("https://cdn.example.test/next.png"); }]) {
    const h = harness({ permission: async state => { change(state); return true; } });
    assert.equal((await h.call()).status, "stale_selection");
    assert.equal(h.state.fetchCalls.length, 0); assert.equal(h.state.deliveries.length, 0);
  }
});

test("token changes and same-token URL changes during the fetch cannot publish old results", async () => {
  for (const change of [state => { state.selection.token = "new-token"; },
    state => { state.selection = chosen("https://cdn.example.test/next.png"); }]) {
    const h = harness({ fetch: async state => { change(state); return response().value; } });
    assert.equal((await h.call()).status, "stale_selection");
    assert.equal(h.state.fetchCalls.length, 1); assert.equal(h.state.deliveries.length, 0);
  }
});

test("a rejected or missing content acknowledgment becomes stale_selection", async () => {
  for (const ack of [{ accepted: false }, null, {}])
    assert.equal((await harness({ ack }).call()).status, "stale_selection");
});

test("timeout aborts the request and exposes no exception text or URL", async () => {
  const h = harness({ fetch: async (_state, config) => new Promise((_resolve, reject) => {
    config.signal.addEventListener("abort", () => reject(Object.assign(new Error("PRIVATE_SIGNATURE"), { name: "AbortError" })));
  }) });
  const pending = h.call(); await tick();
  assert.equal(h.state.fetchCalls.length, 1);
  const timer = [...h.state.timers.values()][0]; assert.equal(timer.ms, 15000); timer.fn();
  const result = clean(await pending);
  assert.deepEqual(result, { status: "timeout", error_name: "AbortError" });
  assert.equal(h.state.timers.size, 0);
});

test("unknown error names and messages never enter results", async () => {
  const h = harness({ fetch: async () => { throw Object.assign(new Error("PRIVATE_SIGNATURE"), { name: "PRIVATE_SIGNATURE" }); } });
  assert.deepEqual(clean(await h.call()), { status: "network_error", error_name: "Error" });
});
