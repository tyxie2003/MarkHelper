(() => {
  "use strict";
  const LOCAL = "http://127.0.0.1:8765";
  const LOCAL_PERMISSION = "http://127.0.0.1/*";
  const CONNECTION_KEY = "cmGradingBridgeConnection";
  const HOSTS_KEY = "cmGradingPageHosts";
  const HOSTS_TTL = 120000, HOSTS_RECORD_LIMIT = 20, IDLE_JOB_TIMEOUT = 30000;
  const MAX_IMAGE = 8 * 1024 * 1024, MAX_TOTAL = 24 * 1024 * 1024;
  const jobs = new Map();
  const { knownCode, isBridgeCode, safeDiagnostics, failure } = globalThis.__CMGradingErrors;
  let connectionEpoch = 0, connectionWrites = Promise.resolve(), hostWrites = Promise.resolve();
  function writeConnection(action, version = null) {
    const operation = connectionWrites.then(async () => {
      if (version !== null && version !== connectionEpoch) return false;
      await action();
      return version === null || version === connectionEpoch;
    });
    connectionWrites = operation.catch(() => {});
    return operation;
  }
  const tokenValid = value => typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
  const nonceValid = value => typeof value === "string" && /^[A-Za-z0-9-]{16,100}$/.test(value);
  const freshProgress = () => ({ local_service_checked: false, analysis_request_sent: false, analysis_response_received: false, images_fetched: 0 });
  const sameExtension = sender => sender?.id === browser.runtime.id;
  const popupSender = sender => sameExtension(sender) && sender.url === browser.runtime.getURL("popup.html");
  function contentSender(sender) {
    if (!sameExtension(sender) || !Number.isInteger(sender.tab?.id) || sender.tab.id < 0 || sender.frameId !== 0) return false;
    if (typeof sender.url !== "string" || (sender.documentId != null && (typeof sender.documentId !== "string" || !sender.documentId || sender.documentId.length > 256))) return false;
    try { const u = new URL(sender.url); return u.protocol === "https:" && u.hostname === "app.crowdmark.com" && !u.port; }
    catch { return false; }
  }
  async function connection() {
    const stored = await browser.storage.local.get(CONNECTION_KEY);
    const token = stored?.[CONNECTION_KEY]?.token;
    return tokenValid(token) ? token : null;
  }
  function validHostMetadata(origins, pageCount) {
    if (!Number.isInteger(pageCount) || pageCount < 0 || pageCount > 8 || !Array.isArray(origins) || origins.length > pageCount) return false;
    if ((pageCount === 0) !== (origins.length === 0) || new Set(origins).size !== origins.length) return false;
    return origins.every(origin => {
      if (typeof origin !== "string" || origin.length > 2048) return false;
      const parsed = validateImageUrl(origin + "/");
      return parsed?.origin === origin;
    });
  }
  function cleanHostRecords(value, now = Date.now()) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const entries = Object.entries(value);
    if (entries.length > HOSTS_RECORD_LIMIT) return {};
    const records = {};
    for (const [tabId, record] of entries) {
      if (!/^(?:0|[1-9][0-9]{0,9})$/.test(tabId) || !Number.isSafeInteger(Number(tabId)) || !record || typeof record !== "object" || Array.isArray(record)) continue;
      if (Object.keys(record).length !== 3 || !Object.hasOwn(record, "origins") || !Object.hasOwn(record, "page_count") || !Object.hasOwn(record, "expires_at")) continue;
      if (!validHostMetadata(record.origins, record.page_count) || record.page_count === 0 || !Number.isSafeInteger(record.expires_at) || record.expires_at <= now || record.expires_at > now + HOSTS_TTL) continue;
      records[tabId] = { origins: [...record.origins], page_count: record.page_count, expires_at: record.expires_at };
    }
    return records;
  }
  function writeHosts(tabId, origins, pageCount) {
    const operation = hostWrites.then(async () => {
      const stored = await browser.storage.local.get(HOSTS_KEY), now = Date.now();
      const records = cleanHostRecords(stored?.[HOSTS_KEY], now), key = String(tabId);
      delete records[key];
      if (pageCount > 0) records[key] = { origins: [...origins], page_count: pageCount, expires_at: now + HOSTS_TTL };
      const ordered = Object.entries(records).sort((a, b) => a[0] === b[0] ? 0 : a[0] === key ? -1 : b[0] === key ? 1 : b[1].expires_at - a[1].expires_at);
      await browser.storage.local.set({ [HOSTS_KEY]: Object.fromEntries(ordered.slice(0, HOSTS_RECORD_LIMIT)) });
    });
    hostWrites = operation.catch(() => {});
    return operation;
  }
  async function getHosts(message) {
    if (!Number.isSafeInteger(message.tabId) || message.tabId < 0) return failure("invalid_request");
    try {
      await hostWrites;
      const stored = await browser.storage.local.get(HOSTS_KEY);
      const record = cleanHostRecords(stored?.[HOSTS_KEY])[String(message.tabId)];
      return { status: "ok", available: Boolean(record), origins: record ? [...record.origins] : [], page_count: record?.page_count || 0 };
    } catch { return failure("storage_unavailable"); }
  }
  async function publishHosts(message, sender) {
    if (!validHostMetadata(message.origins, message.page_count)) return failure("invalid_request");
    try { await writeHosts(sender.tab.id, [...message.origins], message.page_count); return { status: "ok" }; }
    catch { return failure("storage_unavailable"); }
  }
  async function readJSON(response, limit = 2 * 1024 * 1024) {
    if (!response.body?.getReader) throw new Error("bridge_unavailable");
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read(); if (part.done) break;
        size += part.value.byteLength;
        if (size > limit) { await reader.cancel(); throw new Error("bridge_invalid_response"); }
        chunks.push(part.value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size); let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder().decode(bytes)); }
    catch { throw new Error("bridge_invalid_response"); }
  }
  async function readNDJSON(response, onCriterion) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("bridge_invalid_response");
    const decoder = new TextDecoder(); let pending = "", total = 0, final = null;
    function record(line) {
      if (!line.trim()) return;
      let value; try { value = JSON.parse(line); } catch { throw new Error("bridge_invalid_response"); }
      if (!value || final !== null) throw new Error("bridge_invalid_response");
      if (value.type === "criterion" && value.criterion && typeof value.criterion === "object") onCriterion(value.criterion);
      else if (value.type === "final" && value.result && typeof value.result === "object") final = value.result;
      else throw new Error("bridge_invalid_response");
    }
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > 4 * 1024 * 1024) throw new Error("bridge_invalid_response");
        pending += decoder.decode(part.value, {stream: true});
        let at; while ((at = pending.indexOf("\n")) >= 0) { record(pending.slice(0, at)); pending = pending.slice(at + 1); }
      }
      pending += decoder.decode(); if (pending.trim()) record(pending);
      if (final === null) throw new Error("bridge_invalid_response");
      return final;
    } finally { try { await reader.cancel(); } catch {} reader.releaseLock(); }
  }
  async function localRequest(path, token, body, externalSignal, timeout = 210000, progress = null, onCriterion = null) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    let expired = false;
    if (externalSignal?.aborted) throw new Error("cancelled");
    externalSignal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => { expired = true; controller.abort(); }, timeout);
    try {
      if (progress && path === "/analyze") progress.analysis_request_sent = true;
      const response = await fetch(LOCAL + path, {
        method: body ? "POST" : "GET", credentials: "omit", redirect: "error",
        cache: "no-store", referrerPolicy: "no-referrer", signal: controller.signal,
        headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}), ...(onCriterion ? { Accept: "application/x-ndjson" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      if (progress && path === "/analyze") progress.analysis_response_received = true;
      if (response.redirected) throw new Error("bridge_unavailable");
      if (response.status === 401) throw new Error("bridge_unauthorized");
      const streaming = response.headers.get("content-type")?.includes("application/x-ndjson");
      const result = streaming && onCriterion ? await readNDJSON(response, onCriterion) : await readJSON(response);
      if (externalSignal?.aborted) throw new Error("cancelled");
      if (expired) throw new Error("bridge_timeout");
      if (!response.ok || result?.status !== "ok") {
        const accepted = isBridgeCode(result?.code);
        const error = new Error(accepted ? result.code : "bridge_invalid_response");
        if (accepted) error.diagnostics = safeDiagnostics(result.diagnostics);
        throw error;
      }
      return result;
    } catch (error) {
      if (externalSignal?.aborted) throw new Error("cancelled");
      if (expired) throw new Error("bridge_timeout");
      if (knownCode(error?.message)) throw error;
      throw new Error("bridge_unavailable");
    } finally {
      clearTimeout(timer); externalSignal?.removeEventListener("abort", cancel); controller.abort();
    }
  }
  async function connect(message) {
    if (!tokenValid(message.token)) return failure("invalid_connection_code");
    const version = ++connectionEpoch;
    try {
      if (!await browser.permissions.contains({ origins: [LOCAL_PERMISSION] })) return failure("local_permission_required");
      const result = await localRequest("/health", message.token, { check: "connection" }, null, 8000);
      if (version !== connectionEpoch) return failure("cancelled");
      if (result.version !== "0.6.5" || result.post_check !== true || result.rubric_total !== globalThis.__CMGradingRubric?.total_points || result.rubric_fingerprint !== globalThis.__CMGradingRubricFingerprint || typeof result.model !== "string" || !/^[a-zA-Z0-9._:-]{1,100}$/.test(result.model)) return failure("bridge_version_mismatch");
      if (!await writeConnection(() => browser.storage.local.set({ [CONNECTION_KEY]: { token: message.token } }), version)) return failure("cancelled");
      return { status: "ok", model: result.model, rubric_total: result.rubric_total };
    } catch (error) { return failure(error?.message || "bridge_unavailable", error?.diagnostics); }
  }
  function selectionFailure(reason, checkpoint) {
    const stale = ["stale_page", "snapshot_changed", "cancelled"].includes(reason);
    const error = new Error(stale ? "stale_selection" : "selection_check_failed");
    error.diagnostics = { stage: "selection_validation", selection_checkpoint: checkpoint, selection_reason: reason };
    return error;
  }
  function validateSnapshot(values) {
    const checkpoint = "initial";
    if (!Array.isArray(values) || !values.length || values.length > 8) throw selectionFailure("invalid_pages", checkpoint);
    const ids = new Set(), urls = new Set(), pages = [];
    for (const item of values) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw selectionFailure("invalid_pages", checkpoint);
      if (typeof item.id !== "string" || !/^p\d{1,6}$/.test(item.id)) throw selectionFailure("invalid_page_id", checkpoint);
      const parsed = validateImageUrl(item.url);
      if (!parsed) throw selectionFailure("invalid_source", checkpoint);
      if (ids.has(item.id)) throw selectionFailure("duplicate_page", checkpoint);
      if (urls.has(parsed.url)) throw selectionFailure("duplicate_source", checkpoint);
      if (item.source_origin !== parsed.origin) throw selectionFailure("origin_mismatch", checkpoint);
      ids.add(item.id); urls.add(parsed.url); pages.push(Object.freeze({ id: item.id, ...parsed }));
    }
    return Object.freeze(pages);
  }
  async function imageData(page, signal) {
    const controller = new AbortController(), cancel = () => controller.abort();
    let expired = false;
    if (signal.aborted) throw new Error("cancelled");
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => { expired = true; controller.abort(); }, 20000);
    let reader;
    try {
      const response = await fetch(page.url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal });
      if (!response.ok || response.redirected) throw new Error("image_fetch_failed");
      const mime = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) throw new Error("unsupported_mime");
      if (Number(response.headers.get("content-length")) > MAX_IMAGE) throw new Error("too_large");
      if (!response.body?.getReader) throw new Error("image_fetch_failed");
      reader = response.body.getReader(); const chunks = []; let count = 0;
      while (true) {
        const part = await reader.read(); if (part.done) break;
        count += part.value.byteLength;
        if (count > MAX_IMAGE) { await reader.cancel(); throw new Error("too_large"); }
        chunks.push(part.value);
      }
      if (!count) throw new Error("invalid_image");
      const bytes = new Uint8Array(count); let at = 0;
      for (const part of chunks) { bytes.set(part, at); at += part.byteLength; }
      let binary = "";
      for (let i = 0; i < count; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { id: page.id, data_url: `data:${mime};base64,${btoa(binary)}`, byteCount: count };
    } catch (error) {
      if (signal.aborted) throw new Error("cancelled");
      if (expired) throw new Error("image_timeout");
      if (["image_fetch_failed", "unsupported_mime", "too_large", "invalid_image"].includes(error?.message)) throw error;
      throw new Error("image_fetch_failed");
    } finally { clearTimeout(timer); signal.removeEventListener("abort", cancel); reader?.releaseLock(); controller.abort(); }
  }
  function protocolFailure(requestId, code, progress = freshProgress(), diagnostics) {
    return { ...failure(code, { ...(safeDiagnostics(diagnostics) || {}), ...progress }), requestId: nonceValid(requestId) ? requestId : null };
  }
  function jobReply(job, fields) {
    return { status: "ok", requestId: job.requestId, ...fields, diagnostics: { ...job.progress } };
  }
  function releaseJob(job) {
    clearTimeout(job.idleTimer); job.idleTimer = null; job.expiresAt = 0;
    job.controller.abort(); job.images.length = 0; job.pages = []; job.previews = []; job.token = null;
    if (jobs.get(job.tabId) === job) jobs.delete(job.tabId);
  }
  function activateJob(job, phase) {
    clearTimeout(job.idleTimer); job.idleTimer = null; job.expiresAt = 0; job.phase = phase;
  }
  function idleJob(job) {
    job.phase = "ready"; job.expiresAt = Date.now() + IDLE_JOB_TIMEOUT;
    clearTimeout(job.idleTimer);
    job.idleTimer = setTimeout(() => {
      if (jobs.get(job.tabId) === job && job.phase === "ready" && job.expiresAt <= Date.now()) releaseJob(job);
    }, IDLE_JOB_TIMEOUT);
    // Browser timers are numeric; this only keeps offline Node tests from waiting.
    job.idleTimer?.unref?.();
  }
  function assertActive(job) {
    if (job.controller.signal.aborted) throw new Error("cancelled");
    if (jobs.get(job.tabId) !== job || job.connectionEpoch !== connectionEpoch) throw new Error("job_expired");
  }
  function contextMatches(job, sender) {
    return job.senderURL === sender.url && job.documentId === (typeof sender.documentId === "string" ? sender.documentId : null);
  }
  function commandJob(message, sender, checkpoint) {
    const job = jobs.get(sender.tab.id);
    if (!job || job.requestId !== message.requestId) return { error: protocolFailure(message.requestId, "job_expired", freshProgress(), { stage: "selection_validation", selection_checkpoint: checkpoint, selection_reason: "no_active_request" }) };
    if (!contextMatches(job, sender) || job.connectionEpoch !== connectionEpoch || job.controller.signal.aborted || (job.phase === "ready" && job.expiresAt <= Date.now())) {
      const result = protocolFailure(message.requestId, "job_expired", job.progress, { stage: "selection_validation", selection_checkpoint: checkpoint, selection_reason: "no_active_request" });
      releaseJob(job); return { error: result };
    }
    return { job };
  }
  function failedJob(job, error) {
    const code = knownCode(error?.message) ? error.message : "bridge_unavailable";
    const diagnostics = code === "cancelled"
      ? { stage: "selection_validation", selection_checkpoint: job.checkpoint, selection_reason: "cancelled" }
      : error?.diagnostics;
    const result = protocolFailure(job.requestId, code, job.progress, diagnostics);
    releaseJob(job); return result;
  }
  async function prepare(message, sender) {
    const requestId = message.requestId, tabId = sender.tab.id;
    if (!nonceValid(requestId)) return protocolFailure(requestId, "invalid_request");
    let previous = jobs.get(tabId);
    if (previous?.phase === "ready" && previous.expiresAt <= Date.now()) { releaseJob(previous); previous = null; }
    if (previous) return protocolFailure(requestId, previous.requestId === requestId ? "invalid_phase" : "busy");
    let pages;
    try { pages = validateSnapshot(message.pages); }
    catch (error) { return protocolFailure(requestId, knownCode(error?.message) ? error.message : "invalid_request", freshProgress(), error?.diagnostics); }
    const job = { requestId, tabId, senderURL: sender.url, documentId: typeof sender.documentId === "string" ? sender.documentId : null,
      connectionEpoch, pages, images: [], nextIndex: 0, total: 0, token: null, phase: "preparing", checkpoint: "initial",
      controller: new AbortController(), progress: freshProgress(), expiresAt: 0, idleTimer: null };
    // Reserve before the first asynchronous operation so competing commands cannot
    // create two jobs or replace this immutable page snapshot.
    jobs.set(tabId, job);
    try {
      const origins = [...new Set(pages.map(page => page.origin))];
      // Origin-only popup metadata is optional for an already authorized analysis.
      await writeHosts(tabId, origins, pages.length).catch(() => {}); assertActive(job);
      job.token = await connection(); assertActive(job);
      if (!job.token) throw new Error("bridge_not_connected");
      if (!await browser.permissions.contains({ origins: [LOCAL_PERMISSION] })) throw new Error("local_permission_required");
      assertActive(job);
      if (!await browser.permissions.contains({ origins: origins.map(origin => origin + "/*") })) throw new Error("image_permission_required");
      assertActive(job);
      const health = await localRequest("/health", job.token, { check: "connection" }, job.controller.signal, 8000);
      assertActive(job);
      if (health.version !== "0.6.5" || health.post_check !== true || health.rubric_total !== globalThis.__CMGradingRubric?.total_points || health.rubric_fingerprint !== globalThis.__CMGradingRubricFingerprint) throw new Error("bridge_version_mismatch");
      job.progress.local_service_checked = true; idleJob(job);
      return jobReply(job, { phase: "prepared", next_index: 0 });
    } catch (error) { return failedJob(job, error); }
  }
  async function fetchPage(message, sender) {
    if (!nonceValid(message.requestId)) return protocolFailure(message.requestId, "invalid_request");
    const found = commandJob(message, sender, "before_image"); if (found.error) return found.error;
    const job = found.job;
    if (job.phase !== "ready" || !Number.isInteger(message.page_index) || message.page_index !== job.nextIndex || message.page_index >= job.pages.length) return protocolFailure(message.requestId, "invalid_phase", job.progress);
    const pageIndex = message.page_index, page = job.pages[pageIndex];
    activateJob(job, "fetching"); job.checkpoint = "before_image";
    try {
      const parsed = validateImageUrl(page.url);
      if (!parsed || parsed.url !== page.url || parsed.origin !== page.origin) throw selectionFailure("invalid_source", job.checkpoint);
      if (!await browser.permissions.contains({ origins: [page.origin + "/*"] })) throw new Error("image_permission_required");
      assertActive(job);
      const image = await imageData(page, job.controller.signal); assertActive(job);
      job.progress.images_fetched++; job.total += image.byteCount;
      if (job.total > MAX_TOTAL) throw new Error("too_large");
      job.images.push({ id: image.id, data_url: image.data_url }); job.nextIndex++;
      idleJob(job);
      return jobReply(job, { phase: "page_fetched", page_index: pageIndex, next_index: job.nextIndex });
    } catch (error) { return failedJob(job, error); }
  }
  async function runAnalysis(message, sender) {
    if (!nonceValid(message.requestId)) return protocolFailure(message.requestId, "invalid_request");
    const found = commandJob(message, sender, "before_upload"); if (found.error) return found.error;
    const job = found.job;
    if (job.phase !== "ready" || job.nextIndex !== job.pages.length || job.images.length !== job.pages.length) return protocolFailure(message.requestId, "invalid_phase", job.progress);
    // Flip state before awaiting permissions: duplicate RUN commands cannot upload.
    activateJob(job, "running"); job.checkpoint = "before_upload"; job.previews = [];
    try {
      if (!await browser.permissions.contains({ origins: [LOCAL_PERMISSION] })) throw new Error("local_permission_required");
      assertActive(job);
      const mode = message.mode;
      if (mode !== undefined && !["fast", "standard", "thorough"].includes(mode)) throw new Error("invalid_request");
      const result = await localRequest("/analyze", job.token, { pages: job.images, ...(mode === undefined ? {} : { mode }) }, job.controller.signal, 210000, job.progress, row => {
        assertActive(job);
        if (job.previews.length < globalThis.__CMGradingRubric.criteria.length && !job.previews.some(item => item.id === row.id)) job.previews.push(row);
      });
      job.checkpoint = "after_analysis"; assertActive(job);
      if (!result.analysis || typeof result.analysis !== "object" || Array.isArray(result.analysis)) throw new Error("bridge_invalid_response");
      const reply = jobReply(job, { phase: "complete", analysis: result.analysis, ...(result.statistics ? { statistics: result.statistics } : {}) });
      releaseJob(job); return reply;
    } catch (error) { return failedJob(job, error); }
  }
  function readProgress(message, sender) {
    const job = jobs.get(sender.tab.id);
    if (!nonceValid(message.requestId) || !job || job.requestId !== message.requestId || !contextMatches(job, sender) || job.connectionEpoch !== connectionEpoch || job.controller.signal.aborted || job.phase !== "running") return protocolFailure(message.requestId, "job_expired");
    return jobReply(job, { phase: "streaming", criteria: job.previews.slice() });
  }
  function cancel(message, sender) {
    if (!nonceValid(message.requestId)) return protocolFailure(message.requestId, "invalid_request");
    const job = jobs.get(sender.tab.id);
    // Navigation may change sender.url. A matching nonce may still destroy its
    // own tab's job; it cannot retrieve state or initiate another operation.
    if (job?.requestId === message.requestId) {
      const reply = jobReply(job, {}); releaseJob(job); return reply;
    }
    return { status: "ok", requestId: message.requestId, diagnostics: freshProgress() };
  }
  browser.runtime.onMessage.addListener((message, sender) => {
    if (!message || typeof message.type !== "string") return undefined;
    if (["CM_BRIDGE_CONNECT", "CM_BRIDGE_FORGET", "CM_BRIDGE_STATUS"].includes(message.type)) {
      if (!popupSender(sender)) return Promise.resolve(failure("unauthorized"));
      if (message.type === "CM_BRIDGE_CONNECT") return connect(message);
      if (message.type === "CM_BRIDGE_FORGET") {
        connectionEpoch++;
        for (const job of [...jobs.values()]) releaseJob(job);
        return writeConnection(() => browser.storage.local.remove(CONNECTION_KEY))
          .then(() => ({ status: "ok" })).catch(() => failure("storage_unavailable"));
      }
      return connection().then(token => ({ status: "ok", configured: Boolean(token) })).catch(() => failure("storage_unavailable"));
    }
    if (message.type === "CM_GRADING_GET_HOSTS") {
      if (!popupSender(sender)) return Promise.resolve(failure("unauthorized"));
      return getHosts(message);
    }
    if (message.type === "CM_GRADING_SET_HOSTS") {
      if (!contentSender(sender)) return Promise.resolve(failure("unauthorized"));
      return publishHosts(message, sender);
    }
    if (!["CM_GRADING_PREPARE", "CM_GRADING_FETCH_PAGE", "CM_GRADING_RUN", "CM_GRADING_PROGRESS", "CM_GRADING_CANCEL"].includes(message.type)) return undefined;
    if (!contentSender(sender)) return Promise.resolve(failure("unauthorized"));
    if (message.type === "CM_GRADING_PREPARE") return prepare(message, sender);
    if (message.type === "CM_GRADING_FETCH_PAGE") return fetchPage(message, sender);
    if (message.type === "CM_GRADING_RUN") return runAnalysis(message, sender);
    if (message.type === "CM_GRADING_PROGRESS") return Promise.resolve(readProgress(message, sender));
    return Promise.resolve(cancel(message, sender));
  });
  browser.tabs?.onRemoved?.addListener(tabId => {
    const job = jobs.get(tabId); if (job) releaseJob(job);
    writeHosts(tabId, [], 0).catch(() => {});
  });
})();
