"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const rubricContext = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../rubric.js"), "utf8"), rubricContext);
const activeRubric = rubricContext.__CMGradingRubric, activeFingerprint = rubricContext.__CMGradingRubricFingerprint;
const scripts = ["rubric.js", "background.js", "grading-errors.js", "grading-background.js"].map(name => fs.readFileSync(path.join(__dirname, "..", name), "utf8"));
const token = "connection_code_for_mocked_local_service_123456789";
const requestId = "12345678-1234-4321-1234-123456789012";
const nextRequestId = "22345678-1234-4321-1234-123456789012";
const content = { id: "extension-id", url: "https://app.crowdmark.com/grading", tab: { id: 7 }, frameId: 0 };
const popup = { id: "extension-id", url: "safari-web-extension://test/popup.html" };
const defaultPages = [{ id: "p1", url: "https://cdn.example.test/answer.jpg?PRIVATE_SIGNATURE", source_origin: "https://cdn.example.test" }];
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const progress = (changes = {}) => ({ local_service_checked: false, analysis_request_sent: false, analysis_response_received: false, images_fetched: 0, ...changes });
const transferred = (count = 1) => progress({ local_service_checked: true, analysis_request_sent: true, analysis_response_received: true, images_fetched: count });
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } }); }
function healthy() { return json({ status: "ok", version: "0.6.5", post_check: true, model: "gpt-6.2-astra", rubric_total: activeRubric.total_points, rubric_fingerprint: activeFingerprint }); }
function picture() { return new Response(Buffer.from([255, 216, 255, 224, 1, 2]), { headers: { "content-type": "image/jpeg" } }); }
function assertProgress(value, expected) {
  for (const [key, item] of Object.entries(expected)) assert.equal(value.diagnostics?.[key], item, key);
}
function assertError(value, code, nonce = requestId) {
  assert.equal(value.status, "error"); assert.equal(value.code, code); assert.equal(value.requestId, nonce);
}

// No browser, real timers, sockets, images or provider credentials are used.
function harness(options = {}) {
  const listeners = [], removed = [], requests = [], permissions = [], timers = new Map();
  const store = clone(options.store || (options.empty ? {} : { cmGradingBridgeConnection: { token } }));
  const pages = clone(options.pages || defaultPages);
  let now = 1700000000000, timerId = 0, reverseCalls = 0;
  class Clock extends Date { static now() { return now; } }
  const browser = {
    runtime: { id: "extension-id", getURL: name => "safari-web-extension://test/" + name, onMessage: { addListener: fn => listeners.push(fn) } },
    storage: { local: {
      async get(key) { if (options.storageGet) await options.storageGet(key, store); return clone({ [key]: store[key] }); },
      async set(data) { if (options.storageSet) await options.storageSet(data, store); Object.assign(store, clone(data)); },
      async remove(key) { if (options.storageRemove) await options.storageRemove(key, store); delete store[key]; }
    } },
    permissions: { async contains(data) { permissions.push(clone(data)); return options.permission ? options.permission(data) : true; } },
    tabs: {
      sendMessage() { reverseCalls++; throw new Error("Reverse tab messaging is forbidden in the phased protocol"); },
      onRemoved: { addListener: fn => removed.push(fn) }
    }
  };
  const context = vm.createContext({ browser, URL, Date: Clock, AbortController, Uint8Array, TextDecoder,
    setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, due: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    btoa: s => Buffer.from(s, "binary").toString("base64"),
    fetch: async (url, config) => {
      requests.push({ url, config });
      if (options.fetch) { const result = await options.fetch(url, config, requests); if (result) return result; }
      if (url.endsWith("/health")) return healthy();
      if (url.endsWith("/analyze")) return json({ status: "ok", analysis: { criteria: [], errors: [], review_notes: [] } });
      return picture();
    }
  });
  for (const source of scripts) vm.runInContext(source, context);
  return {
    requests, permissions, store, pages,
    now: () => now,
    reverseCalls: () => reverseCalls,
    async advance(milliseconds, fire = true) {
      now += milliseconds;
      if (fire) for (const [id, timer] of [...timers]) if (timer.due <= now && timers.delete(id)) timer.fn();
      await tick();
    },
    async removeTab(tabId) { for (const fn of removed) await fn(tabId, { isWindowClosing: false }); await tick(); await tick(); },
    async call(message, sender = content) {
      for (const fn of listeners) { const result = fn(clone(message), clone(sender)); if (result !== undefined) return clone(await result); }
      return undefined;
    },
    prepare(nonce = requestId, snapshot = pages, sender = content) { return this.call({ type: "CM_GRADING_PREPARE", requestId: nonce, pages: snapshot }, sender); },
    fetchPage(index = 0, nonce = requestId, sender = content) { return this.call({ type: "CM_GRADING_FETCH_PAGE", requestId: nonce, page_index: index }, sender); },
    runPrepared(nonce = requestId, sender = content) { return this.call({ type: "CM_GRADING_RUN", requestId: nonce }, sender); },
    cancel(nonce = requestId, sender = content) { return this.call({ type: "CM_GRADING_CANCEL", requestId: nonce }, sender); },
    async run(nonce = requestId, snapshot = pages, sender = content) {
      let result = await this.prepare(nonce, snapshot, sender);
      if (result.status !== "ok") return result;
      for (let index = 0; index < snapshot.length; index++) {
        result = await this.fetchPage(index, nonce, sender);
        if (result.status !== "ok") return result;
      }
      return this.runPrepared(nonce, sender);
    },
    setHosts(origins, pageCount, sender = content) { return this.call({ type: "CM_GRADING_SET_HOSTS", origins, page_count: pageCount }, sender); },
    getHosts(tabId = 7, sender = popup) { return this.call({ type: "CM_GRADING_GET_HOSTS", tabId }, sender); }
  };
}

test("a two-page analysis advances through content requests without reverse tab messaging", async () => {
  const pages = [1, 2].map(n => ({ id: `p${n}`, url: `https://cdn.example.test/page-${n}.jpg?PRIVATE_SIGNATURE`, source_origin: "https://cdn.example.test" }));
  const h = harness({ pages });
  const prepared = await h.prepare();
  assert.deepEqual(prepared, { status: "ok", requestId, phase: "prepared", next_index: 0, diagnostics: progress({ local_service_checked: true }) });
  assert.deepEqual(h.requests.map(r => r.url), ["http://127.0.0.1:8765/health"]);
  for (let index = 0; index < 2; index++) {
    const fetched = await h.fetchPage(index);
    assert.deepEqual(fetched, { status: "ok", requestId, phase: "page_fetched", page_index: index, next_index: index + 1, diagnostics: progress({ local_service_checked: true, images_fetched: index + 1 }) });
    assert.equal(h.requests.some(r => r.url.endsWith("/analyze")), false);
  }
  const result = await h.runPrepared();
  assert.equal(result.status, "ok"); assert.equal(result.phase, "complete"); assert.equal(result.requestId, requestId);
  assert.deepEqual(result.diagnostics, transferred(2));
  assert.deepEqual(h.requests.map(r => r.url), ["http://127.0.0.1:8765/health", ...pages.map(p => p.url), "http://127.0.0.1:8765/analyze"]);
  const request = h.requests.at(-1);
  assert.equal(request.config.headers.Authorization, "Bearer " + token);
  assert.deepEqual(JSON.parse(request.config.body), { pages: [1, 2].map(n => ({ id: `p${n}`, data_url: "data:image/jpeg;base64,/9j/4AEC" })) });
  assert.doesNotMatch(request.config.body, /PRIVATE|https:|page-/);
  for (const image of h.requests.filter(r => r.url.startsWith("https:"))) {
    assert.equal(image.config.credentials, "omit"); assert.equal(image.config.redirect, "error"); assert.equal(image.config.headers, undefined);
  }
  assert.equal(h.reverseCalls(), 0);
  assertError(await h.runPrepared(), "job_expired");
  assert.equal(h.requests.filter(r => r.url.endsWith("/analyze")).length, 1);
});

test("missing setup and permissions stop before fetching images or calling the service", async () => {
  for (const [options, code] of [[{ empty: true }, "bridge_not_connected"], [{ permission: () => false }, "local_permission_required"], [{ permission: p => p.origins[0].startsWith("http:") }, "image_permission_required"]]) {
    const h = harness(options), result = await h.prepare();
    assertError(result, code); assertProgress(result, progress()); assert.equal(h.requests.length, 0);
  }
});

test("only the owning extension top frame on Crowdmark can issue phase commands", async () => {
  for (const sender of [popup, { ...content, frameId: 1 }, { ...content, id: "other" }, { ...content, url: "https://evil.example/" }]) {
    const h = harness();
    for (const type of ["CM_GRADING_PREPARE", "CM_GRADING_FETCH_PAGE", "CM_GRADING_RUN", "CM_GRADING_CANCEL", "CM_GRADING_SET_HOSTS"]) {
      assert.equal((await h.call({ type, requestId, pages: h.pages, page_index: 0, origins: ["https://cdn.example.test"], page_count: 1 }, sender)).code, "unauthorized");
    }
    assert.equal(h.requests.length, 0);
  }
});

test("PREPARE validates source URLs IDs duplicates and origins without leaking them", async () => {
  const first = defaultPages[0];
  const cases = [
    [[], "invalid_pages"], [[null], "invalid_pages"],
    [[{ ...first, id: "PRIVATE_PAGE_ID" }], "invalid_page_id"],
    [[{ ...first, url: "https://127.0.0.1/PRIVATE" }], "invalid_source"],
    [[first, { ...first, url: "https://cdn.example.test/second.jpg" }], "duplicate_page"],
    [[first, { ...first, id: "p2", url: "https://cdn.example.test:443/answer.jpg?PRIVATE_SIGNATURE" }], "duplicate_source"],
    [[{ ...first, source_origin: "https://PRIVATE.invalid" }], "origin_mismatch"]
  ];
  for (const [pages, reason] of cases) {
    const h = harness(), result = await h.prepare(requestId, pages);
    assertError(result, "selection_check_failed");
    assert.equal(result.diagnostics.selection_reason, reason); assertProgress(result, progress());
    assert.equal(h.requests.length, 0); assert.doesNotMatch(JSON.stringify(result), /PRIVATE|https:/);
  }
});

test("the prepared canonical snapshot is isolated from later caller changes", async () => {
  const h = harness(), pages = clone(defaultPages);
  assert.equal((await h.prepare(requestId, pages)).status, "ok");
  pages[0].url = "https://different.example.test/PRIVATE"; pages[0].source_origin = "https://different.example.test";
  assert.equal((await h.fetchPage()).status, "ok");
  assert.equal(h.requests.at(-1).url, defaultPages[0].url);
  assert.equal((await h.runPrepared()).status, "ok");
});

test("wrong nonce phase and page order cannot read pages or submit an analysis", async () => {
  const h = harness();
  const malformed = await h.prepare("PRIVATE_NONCE_WITH_UNDERSCORES");
  assertError(malformed, "invalid_request", null); assert.doesNotMatch(JSON.stringify(malformed), /PRIVATE/);
  assertError(await h.fetchPage(), "job_expired");
  assertError(await h.runPrepared(), "job_expired");
  assert.equal((await h.prepare()).status, "ok");
  assertError(await h.prepare(), "invalid_phase");
  assertError(await h.prepare(nextRequestId), "busy", nextRequestId);
  const wrong = await h.fetchPage(0, nextRequestId);
  assertError(wrong, "job_expired", nextRequestId); assertProgress(wrong, progress());
  assertError(await h.runPrepared(), "invalid_phase");
  for (const index of [-1, 1, 0.5, "0"]) assert.equal((await h.fetchPage(index)).status, "error");
  assert.equal(h.requests.length, 1);
  assert.equal((await h.fetchPage()).status, "ok");
  assertError(await h.fetchPage(), "invalid_phase");
  assert.equal((await h.runPrepared()).status, "ok");
  assert.equal(h.requests.filter(r => r.url.endsWith("/analyze")).length, 1);
});

test("sender URL and document identity are bound across non-cancellation phases", async () => {
  for (const wrong of [{ ...content, documentId: "document-a", url: "https://app.crowdmark.com/grading/another" }, { ...content, documentId: "document-b" }]) {
    const owner = { ...content, documentId: "document-a" }, h = harness();
    assert.equal((await h.prepare(requestId, h.pages, owner)).status, "ok");
    assertError(await h.fetchPage(0, requestId, wrong), "job_expired");
    assert.equal(h.requests.some(r => r.url.startsWith("https:")), false);
  }
  const h = harness(); await h.prepare();
  assert.equal((await h.cancel(requestId, { ...content, url: "https://app.crowdmark.com/grading/next" })).status, "ok");
  assertError(await h.fetchPage(), "job_expired");
});

test("PREPARE reserves a job before its asynchronous health check completes", async () => {
  const held = deferred(), h = harness({ fetch: url => url.endsWith("/health") ? held.promise : null });
  const pending = h.prepare(); await tick();
  assertError(await h.prepare(), "invalid_phase");
  const busy = await h.prepare(nextRequestId); assertError(busy, "busy", nextRequestId); assertProgress(busy, progress());
  held.resolve(healthy()); assert.equal((await pending).status, "ok");
  await h.cancel();
});

test("a duplicate RUN cannot submit twice or abort the legitimate in-flight RUN", async () => {
  const held = deferred(), h = harness({ fetch: url => url.endsWith("/analyze") ? held.promise : null });
  await h.prepare(); await h.fetchPage();
  const pending = h.runPrepared(); await tick();
  assertError(await h.runPrepared(), "invalid_phase");
  assert.equal(h.requests.filter(r => r.url.endsWith("/analyze")).length, 1);
  held.resolve(json({ status: "ok", analysis: { criteria: [], errors: [], review_notes: [] } }));
  assert.equal((await pending).status, "ok");
});

test("permission revocation is checked before each image and before RUN", async () => {
  let imageAllowed = true, localAllowed = true;
  const h = harness({ permission: request => request.origins.every(origin => origin.startsWith("http:") ? localAllowed : imageAllowed) });
  await h.prepare(); imageAllowed = false;
  const imageFailure = await h.fetchPage(); assertError(imageFailure, "image_permission_required");
  assertProgress(imageFailure, progress({ local_service_checked: true }));
  assert.equal(h.requests.some(r => r.url.startsWith("https:")), false);
  imageAllowed = true; await h.prepare(nextRequestId); await h.fetchPage(0, nextRequestId); localAllowed = false;
  const runFailure = await h.runPrepared(nextRequestId); assertError(runFailure, "local_permission_required", nextRequestId);
  assertProgress(runFailure, progress({ local_service_checked: true, images_fetched: 1 }));
  assert.equal(h.requests.some(r => r.url.endsWith("/analyze")), false);
});

test("cancellation between phases and during image fetch prevents subsequent upload", async () => {
  const between = harness(); await between.prepare(); await between.fetchPage(); await between.cancel();
  assertError(await between.runPrepared(), "job_expired");
  assert.equal(between.requests.some(r => r.url.endsWith("/analyze")), false);
  const held = deferred(), during = harness({ fetch: url => url.startsWith("https:") ? held.promise : null });
  await during.prepare(); const pending = during.fetchPage(); await tick();
  await during.cancel(); held.resolve(picture());
  assert.equal((await pending).status, "error");
  assertError(await during.runPrepared(), "job_expired");
  assert.equal(during.requests.some(r => r.url.endsWith("/analyze")), false);
});

test("an old completion cannot remove or replace a newer job in the same tab", async () => {
  const held = deferred(); let healthCalls = 0;
  const h = harness({ fetch: url => url.endsWith("/health") && ++healthCalls === 1 ? held.promise : null });
  const old = h.prepare(); await tick(); await h.cancel();
  assert.equal((await h.prepare(nextRequestId)).status, "ok");
  held.resolve(healthy()); assert.equal((await old).status, "error");
  assert.equal((await h.fetchPage(0, nextRequestId)).status, "ok");
  assert.equal((await h.runPrepared(nextRequestId)).status, "ok");
});

test("idle expiry and lost background state fail closed without rebuilding or retrying", async () => {
  const h = harness(); await h.prepare(); await h.advance(30001, false);
  assertError(await h.fetchPage(), "job_expired");
  assert.equal(h.requests.length, 1);
  await h.prepare(nextRequestId); await h.fetchPage(0, nextRequestId);
  const restarted = harness({ store: h.store });
  assertError(await restarted.runPrepared(nextRequestId), "job_expired", nextRequestId);
  assert.equal(restarted.requests.length, 0);
  await h.cancel(nextRequestId);
});

test("the idle deadline does not cancel a long active RUN", async () => {
  const held = deferred(), h = harness({ fetch: url => url.endsWith("/analyze") ? held.promise : null });
  await h.prepare(); await h.fetchPage();
  const pending = h.runPrepared(); await tick(); await h.advance(35000);
  held.resolve(json({ status: "ok", analysis: { criteria: [], errors: [], review_notes: [] } }));
  assert.equal((await pending).status, "ok");
  assert.equal(h.requests.filter(r => r.url.endsWith("/analyze")).length, 1);
});

test("forgetting a connection cancels a phase and prevents its late completion from restoring state", async () => {
  const held = deferred(), h = harness({ fetch: url => url.startsWith("https:") ? held.promise : null });
  await h.prepare(); const pending = h.fetchPage(); await tick();
  assert.equal((await h.call({ type: "CM_BRIDGE_FORGET" }, popup)).status, "ok");
  held.resolve(picture()); assert.equal((await pending).status, "error");
  assert.equal(h.store.cmGradingBridgeConnection, undefined);
  assert.equal(h.requests.some(r => r.url.endsWith("/analyze")), false);
  assertError(await h.runPrepared(), "job_expired");
});

test("a changed connection epoch invalidates a prepared job", async () => {
  const h = harness(); await h.prepare();
  assert.equal((await h.call({ type: "CM_BRIDGE_CONNECT", token }, popup)).status, "ok");
  assertError(await h.fetchPage(), "job_expired");
  assert.equal(h.requests.some(r => r.url.startsWith("https:")), false);
});

test("closing a tab discards its job and published host record", async () => {
  const h = harness(); await h.prepare();
  assert.equal((await h.getHosts()).available, true);
  await h.removeTab(7);
  assertError(await h.fetchPage(), "job_expired");
  assert.deepEqual(await h.getHosts(), { status: "ok", available: false, origins: [], page_count: 0 });
});

test("oversized unsupported and redirected image responses never reach RUN", async () => {
  for (const headers of [{ "content-type": "image/jpeg", "content-length": 9 * 1024 * 1024 }, { "content-type": "text/html" }]) {
    const h = harness({ fetch: url => url.startsWith("https:") ? new Response("bad", { headers }) : null });
    const result = await h.run(); assert.equal(result.status, "error"); assert.equal(result.requestId, requestId);
    assert.equal(h.requests.some(r => r.url.endsWith("/analyze")), false);
    assertError(await h.runPrepared(), "job_expired");
  }
  const redirect = harness({ fetch: url => { if (!url.startsWith("https:")) return null; const response = picture(); Object.defineProperty(response, "redirected", { value: true }); return response; } });
  assertError(await redirect.run(), "image_fetch_failed");
});

test("API failures preserve safe diagnostics progress and nonce and are never retried", async () => {
  const cases = [
    { code: "api_request_rejected", diagnostics: { stage: "api_request", http_status: 400, provider_code: "invalid_json_schema", parameter: "text.format.schema" } },
    { code: "incomplete_analysis", diagnostics: { stage: "api_response", response_status: "incomplete", incomplete_reason: "max_output_tokens" } },
    { code: "api_billing_error", diagnostics: { stage: "api_request", http_status: 429, provider_code: "insufficient_quota" } },
    { code: "api_provider_error", diagnostics: { stage: "api_request", http_status: 503, provider_code: "server_error" } }
  ];
  for (const expected of cases) {
    const h = harness({ fetch: url => url.endsWith("/analyze") ? json({ status: "error", ...expected, message: "PRIVATE_PROVIDER_TEXT", diagnostics: { ...expected.diagnostics, message: "PRIVATE_STUDENT_TEXT", api_key: "sk-PRIVATE_KEY" } }, 502) : null });
    const result = await h.run(); assertError(result, expected.code);
    assert.deepEqual(result.diagnostics, { ...expected.diagnostics, ...transferred() });
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|sk-|message/);
    assertError(await h.runPrepared(), "job_expired");
    assert.equal(h.requests.filter(r => r.url.endsWith("/analyze")).length, 1);
  }
});

test("unknown provider errors and transport exceptions cannot become public strings", async () => {
  const unknown = harness({ fetch: url => url.endsWith("/analyze") ? json({ status: "error", code: "PRIVATE_UNKNOWN_CODE", message: "PRIVATE_MESSAGE", diagnostics: { stage: "PRIVATE_STAGE", provider_code: "PRIVATE_CODE" } }, 500) : null });
  const rejected = await unknown.run(); assertError(rejected, "bridge_invalid_response"); assertProgress(rejected, transferred());
  assert.doesNotMatch(JSON.stringify(rejected), /PRIVATE/);
  const network = harness({ fetch: url => { if (url.endsWith("/analyze")) throw new Error("PRIVATE_NETWORK_ERROR"); } });
  const failure = await network.run(); assertError(failure, "bridge_unavailable");
  assertProgress(failure, progress({ local_service_checked: true, images_fetched: 1, analysis_request_sent: true }));
  assert.doesNotMatch(JSON.stringify(failure), /PRIVATE/);
});

test("Connect verifies the small authenticated POST and remains popup-only", async () => {
  const h = harness({ empty: true });
  assert.equal((await h.call({ type: "CM_BRIDGE_CONNECT", token })).code, "unauthorized");
  assert.equal((await h.call({ type: "CM_BRIDGE_CONNECT", token }, popup)).status, "ok");
  assert.equal(h.requests.length, 1); const request = h.requests[0];
  assert.equal(request.url, "http://127.0.0.1:8765/health"); assert.equal(request.config.method, "POST");
  assert.equal(request.config.headers.Authorization, "Bearer " + token); assert.equal(request.config.credentials, "omit");
  assert.deepEqual(JSON.parse(request.config.body), { check: "connection" });
  assert.doesNotMatch(request.config.body, /pages|data:image|PRIVATE|api_key/);
  assert.equal(h.store.cmGradingBridgeConnection.token, token);
  assert.deepEqual(await h.call({ type: "CM_BRIDGE_STATUS" }, popup), { status: "ok", configured: true });
  assert.equal(h.reverseCalls(), 0);
});

test("a mismatched or unauthenticated service cannot replace a stored connection", async () => {
  for (const response of [json({ status: "ok", version: "0.5.0", rubric_total: 16, model: "wrong" }), json({ status: "ok", version: "0.6.5", rubric_total: activeRubric.total_points, rubric_fingerprint: activeFingerprint, model: "gpt-6.2-astra" }), json({ status: "ok", version: "0.6.5", post_check: true, rubric_total: activeRubric.total_points, rubric_fingerprint: "0".repeat(64), model: "gpt-6.2-astra" }), json({ status: "error", code: "unauthorized" }, 401)]) {
    const h = harness({ fetch: () => response });
    assert.equal((await h.call({ type: "CM_BRIDGE_CONNECT", token: "another_mock_connection_token_123456789" }, popup)).status, "error");
    assert.equal(h.store.cmGradingBridgeConnection.token, token);
  }
});

test("Forget prevents an outstanding connection health check or storage write from restoring credentials", async () => {
  const health = deferred(), first = harness({ empty: true, fetch: url => url.endsWith("/health") ? health.promise : null });
  const connecting = first.call({ type: "CM_BRIDGE_CONNECT", token }, popup); await tick();
  await first.call({ type: "CM_BRIDGE_FORGET" }, popup); health.resolve(healthy());
  assert.equal((await connecting).code, "cancelled"); assert.equal(first.store.cmGradingBridgeConnection, undefined);
  const write = deferred(), second = harness({ empty: true, storageSet: data => data.cmGradingBridgeConnection ? write.promise : undefined });
  const writing = second.call({ type: "CM_BRIDGE_CONNECT", token }, popup); await tick();
  const forgetting = second.call({ type: "CM_BRIDGE_FORGET" }, popup); write.resolve();
  assert.equal((await writing).code, "cancelled"); assert.equal((await forgetting).status, "ok");
  assert.equal(second.store.cmGradingBridgeConnection, undefined);
});

test("host publication stores only bounded origin metadata and popup retrieval needs no content messaging", async () => {
  const h = harness();
  assert.equal((await h.setHosts(["https://cdn.example.test", "https://images.example.test"], 4)).status, "ok");
  assert.deepEqual(await h.getHosts(), { status: "ok", available: true, origins: ["https://cdn.example.test", "https://images.example.test"], page_count: 4 });
  const record = h.store.cmGradingPageHosts["7"];
  assert.deepEqual(Object.keys(record).sort(), ["expires_at", "origins", "page_count"]);
  assert.equal(record.expires_at, h.now() + 120000);
  assert.doesNotMatch(JSON.stringify(h.store.cmGradingPageHosts), /PRIVATE|answer.jpg|signature|data:image|requestId|student|grading/);
  assert.equal(h.reverseCalls(), 0);
  assert.equal((await h.getHosts(7, content)).code, "unauthorized");
  assert.equal((await h.setHosts(["https://cdn.example.test"], 1, popup)).code, "unauthorized");
});

test("host publisher rejects private hosts noncanonical origins malformed counts and duplicates", async () => {
  const h = harness();
  const bad = [
    [["http://cdn.example.test"], 1], [["https://127.0.0.1"], 1], [["https://localhost"], 1],
    [["https://cdn.example.test/path?PRIVATE"], 1], [["https://cdn.example.test/"], 1],
    [["https://user:PRIVATE@cdn.example.test"], 1], [["https://cdn.example.test", "https://cdn.example.test"], 2],
    [[], 1], [["https://cdn.example.test"], 0], [["https://cdn.example.test"], 9], [["https://cdn.example.test"], 1.5],
    [["https://cdn.example.test", "https://images.example.test"], 1]
  ];
  for (const [origins, count] of bad) assert.equal((await h.setHosts(origins, count)).code, "invalid_request");
  assert.deepEqual(await h.getHosts(), { status: "ok", available: false, origins: [], page_count: 0 });
});

test("zero-page publications clear cache records and expired records are unavailable", async () => {
  const h = harness(); await h.setHosts(["https://cdn.example.test"], 2);
  assert.equal((await h.setHosts([], 0)).status, "ok");
  assert.deepEqual(await h.getHosts(), { status: "ok", available: false, origins: [], page_count: 0 });
  await h.setHosts(["https://cdn.example.test"], 2); await h.advance(120001);
  assert.deepEqual(await h.getHosts(), { status: "ok", available: false, origins: [], page_count: 0 });
});

test("corrupted host-cache records are validated again before being returned", async () => {
  const badRecords = [
    { origins: ["https://127.0.0.1"], page_count: 1, expires_at: 1700000100000 },
    { origins: ["https://cdn.example.test/PRIVATE"], page_count: 1, expires_at: 1700000100000 },
    { origins: ["https://cdn.example.test"], page_count: 9, expires_at: 1700000100000 },
    { origins: ["https://cdn.example.test"], page_count: 1, expires_at: "PRIVATE_EXPIRY" },
    { origins: ["https://cdn.example.test"], page_count: 1, expires_at: 9999999999999 }
  ];
  for (const record of badRecords) {
    const h = harness({ store: { cmGradingBridgeConnection: { token }, cmGradingPageHosts: { "7": record } } });
    const result = await h.getHosts();
    assert.deepEqual(result, { status: "ok", available: false, origins: [], page_count: 0 });
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
});

test("host-cache writes serialize across tabs and are capped at twenty records", async () => {
  const held = deferred(); let blockFirst = true;
  const h = harness({ storageSet: data => { if (data.cmGradingPageHosts && blockFirst) { blockFirst = false; return held.promise; } } });
  const first = h.setHosts(["https://cdn.example.test"], 1); await tick();
  const second = h.setHosts(["https://images.example.test"], 2, { ...content, tab: { id: 8 } });
  const clearFirst = h.setHosts([], 0); held.resolve();
  await Promise.all([first, second, clearFirst]);
  assert.equal((await h.getHosts()).available, false); assert.equal((await h.getHosts(8)).available, true);
  for (let tabId = 10; tabId < 35; tabId++) {
    await h.advance(1);
    assert.equal((await h.setHosts(["https://cdn.example.test"], 1, { ...content, tab: { id: tabId } })).status, "ok");
  }
  assert.ok(Object.keys(h.store.cmGradingPageHosts).length <= 20);
  for (const record of Object.values(h.store.cmGradingPageHosts)) {
    assert.ok(record.expires_at > h.now() && record.expires_at <= h.now() + 120000);
    assert.deepEqual(Object.keys(record).sort(), ["expires_at", "origins", "page_count"]);
  }
});

test("cache publication failures are explicit while PREPARE can proceed without the optional cache", async () => {
  const h = harness({ storageSet: data => { if (data.cmGradingPageHosts) throw new Error("PRIVATE_STORAGE_ERROR"); } });
  const published = await h.setHosts(["https://cdn.example.test"], 1);
  assert.equal(published.code, "storage_unavailable"); assert.doesNotMatch(JSON.stringify(published), /PRIVATE/);
  assert.equal((await h.run()).status, "ok");
  assert.equal(h.requests.filter(r => r.url.endsWith("/analyze")).length, 1);
});

test("PREPARE publishes permitted host metadata even before image permission is granted", async () => {
  const h = harness({ permission: request => request.origins.every(origin => origin.startsWith("http:")) });
  assertError(await h.prepare(), "image_permission_required");
  assert.deepEqual(await h.getHosts(), { status: "ok", available: true, origins: ["https://cdn.example.test"], page_count: 1 });
  assert.equal(h.requests.length, 0);
});

test("NDJSON publishes read-only progress to only the active request, then returns final JSON", async () => {
  let controller;
  const stream = new ReadableStream({start(c) { controller = c; }});
  const enc = new TextEncoder();
  const row = {id: activeRubric.criteria[0].id, status:"correct", transcription:"formula", explanation:"Correct.", page_id:"p1", box:{x:.1,y:.2,width:.3,height:.1}};
  const a = {criteria:[],errors:[],review_notes:[]};
  const h = harness({fetch: url => url.endsWith("/analyze") ? new Response(stream, {headers:{"content-type":"application/x-ndjson"}}) : null});
  await h.prepare(); await h.fetchPage();
  const run = h.runPrepared(); await tick();
  const line = JSON.stringify({type:"criterion",criterion:row}) + "\n";
  controller.enqueue(enc.encode(line.slice(0,15))); await tick();
  const progressRequest = {type:"CM_GRADING_PROGRESS",requestId};
  assert.deepEqual((await h.call(progressRequest)).criteria, []);
  controller.enqueue(enc.encode(line.slice(15))); await tick();
  assert.deepEqual((await h.call(progressRequest)).criteria, [row]);
  assert.equal((await h.call({...progressRequest,requestId:nextRequestId})).status,"error");
  assert.equal((await h.call(progressRequest,{...content,documentId:"other"})).status,"error");
  controller.enqueue(enc.encode(JSON.stringify({type:"final",result:{status:"ok",analysis:a}})+"\n")); controller.close();
  const result = await run;
  assert.deepEqual(result.analysis,a); assert.equal(result.phase,"complete");
  assert.equal((await h.call(progressRequest)).status,"error");
  assert.equal(h.requests.filter(r=>r.url.endsWith("/analyze")).length,1);
});

test("a truncated NDJSON response cannot become a complete analysis", async () => {
  const h = harness({fetch: url => url.endsWith("/analyze") ? new Response('{"type":"criterion","criterion":{"id":"a"}}\n', {headers:{"content-type":"application/x-ndjson"}}) : null});
  const result = await h.run(); assert.equal(result.status,"error"); assert.equal(result.code,"bridge_invalid_response");
});
