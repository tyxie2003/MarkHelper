(() => {
  "use strict";
  if (location.hostname !== "app.crowdmark.com") return;
  const KEY = "__crowdmarkSafariProbe__";
  if (globalThis[KEY]) { globalThis[KEY].focus(); return; }
  const extensionAPI = globalThis.browser;

  const host = document.createElement("div");
  host.id = "crowdmark-compatibility-probe";
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      :host{all:initial} *{box-sizing:border-box} [hidden]{display:none!important}
      #panel{position:fixed;left:16px;bottom:16px;width:370px;max-width:calc(100vw - 32px);
        height:min(820px,calc(100vh - 32px));max-height:calc(100vh - 32px);display:flex;flex-direction:column;container-type:size;overflow:hidden;padding:16px;background:#fff;color:#18232d;
        border:1px solid #b8c6cf;border-radius:12px;box-shadow:0 6px 30px #0003;
        font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;pointer-events:auto;z-index:3}
      h2{font-size:16px;line-height:1.3;margin:0 0 6px} p{margin:7px 0} small{font-size:11px}
      #panel-header{flex:none;position:relative;z-index:5;background:#fff;padding:10px 0 8px;margin-top:-8px;border-bottom:1px solid #e1e8ed}
      #panel-body{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overflow-anchor:none;overscroll-behavior:contain;scrollbar-gutter:stable;padding-right:4px}
      #panel-action-dock{flex:none;border-top:1px solid #e1e8ed;padding-top:6px;background:#fff}
      #panel-action-status{font-size:11px;line-height:1.35;white-space:pre-wrap;overflow-wrap:anywhere;max-height:min(88px,12vh);overflow:auto;margin:0 0 5px}
      @container (max-height: 255px){#panel-action-status{max-height:15px;margin-bottom:3px}#panel-header{padding-top:5px;padding-bottom:4px}#panel-header h2{font-size:13px}}
      #panel-header h2{padding-right:62px}#resize-panel{position:absolute;right:0;top:6px;padding:4px 6px;font-size:11px;cursor:nesw-resize;touch-action:none;user-select:none}
      .muted{color:#53616c}.row{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}
      button,select{font:inherit;color:inherit;background:#f5f8fa;border:1px solid #aabac5;
        border-radius:6px;padding:6px 9px} button{cursor:pointer} button:disabled{opacity:.45;cursor:default}
      button:focus-visible,select:focus-visible{outline:3px solid #648fff;outline-offset:2px}
      select{width:100%} #status{padding:9px;background:#eef4f8;border-radius:6px;overflow-wrap:anywhere}
      #outline{position:fixed;z-index:2;border:2px solid #1767bb;background:#1767bb08;pointer-events:none}
      #show-panel{position:fixed;left:16px;bottom:16px;z-index:4;pointer-events:auto;background:#fff;box-shadow:0 3px 15px #0003}
    </style>
    <div id="outline" hidden aria-hidden="true"></div>
    <button id="show-panel" hidden>Show review panel</button>
    <section id="panel" aria-label="Crowdmark formula review" tabindex="-1">
      <header id="panel-header">
        <h2>Crowdmark formula review · v0.8.6</h2>
        <button id="resize-panel" type="button" aria-label="Resize review panel" title="Drag to resize; arrow keys resize; Shift uses larger steps">Resize ↗</button>
        <button id="minimize" type="button">Minimize panel</button>
      </header>
      <div id="panel-body">
      <div id="grading-section"></div>
      <details><summary>Image diagnostics</summary>
      <div class="row"><button id="scan">Scan surfaces</button></div>
      <label for="surfaces">Large rendered images / canvases</label>
      <select id="surfaces" aria-label="Answer surface candidates"></select>
      <div class="row"><button id="use">Use selected surface</button></div>
      </details>
      <div class="row"><button id="report">Download report</button></div>
      <p class="muted"><small>The report contains diagnostic counts and status only, without answer text or images.</small></p>
      <details>
        <summary>Previous image-access tests</summary>
        <div class="row"><button id="pixel">Retest local access</button></div>
        <p id="status" role="status" aria-live="polite">Scanning page…</p>
        <p class="muted"><small>For the separate image-fetch test, open this extension in Safari's toolbar and choose <b>Allow image host and test</b>.</small></p>
      </details>
      <div class="row"><button id="pause">Pause</button><button id="close">Close</button></div>
      <p class="muted"><small>Only Analyze sends the checked answer images to OpenAI through your local service. This helper highlights evidence and suggests points. Approve &amp; Next attempts a native checkmark or feedback comment only when requested; approved comments include negative deduction points, but the helper never enters a final numeric score.</small></p>
      <details id="rubric-details">
        <summary id="rubric-summary">Your rubric</summary>
        <p id="rubric-policy"></p>
        <p class="muted" id="rubric-breakdown"></p>
      </details>
      </div>
      <footer id="panel-action-dock" hidden><p id="panel-action-status"></p></footer>
    </section>`;
  document.documentElement.append(host);
  const $ = id => shadow.getElementById(id);
  const panel = $("panel"), outline = $("outline");
  const rubric = globalThis.__CMGradingRubric;
  if (rubric) {
    $("rubric-summary").textContent = `Your rubric · ${rubric.total_points} points · ${rubric.title}`;
    $("rubric-policy").textContent = rubric.policy.join("\n");
    $("rubric-policy").style.whiteSpace = "pre-line";
    $("rubric-breakdown").textContent = [ ...(rubric.base_points ? [`Base credit: ${rubric.base_points}`] : []), ...rubric.criteria.map(item => `${item.label}: ${item.max_points}${item.review_note ? " (human review)" : ""}`)].join("; ");
  }
  // Keep interactions with this panel out of page-level bubbling shortcuts.
  for (const type of ["click", "pointerdown", "pointerup", "mousedown", "mouseup", "keydown", "keyup", "keypress"])
    shadow.addEventListener(type, event => event.stopPropagation());
  const menu = $("surfaces"), events = [], numbers = new WeakMap();
  let surfaces = [], selected = null, nextNumber = 1, sourceAtSelection = "";
  let pixelStatus = "not-tested", pixelErrorName = null, pixelErrorStage = null;
  let selectionToken = "", extensionAccess = null, paused = false, closed = false;
  let gradingUI = null, gradingStartup = "unavailable", activeGradingRequest = null, panelResize = null;
  let pageSelectionEvidence = { available: false, reason: "no_pages", selected_count: 0, dimmed_count: 0, opacity_min: null, opacity_max: null };
  const gradingMessages = { transport: "content_requests", commands_sent: 0, responses_received: 0, last_command: "none", host_metadata_status: "not_sent", received: 0, replied: 0, rejected_sender: 0, unavailable: 0, last_reply: "none", last_checkpoint: null };
  let hostPublicationKey = "", hostPublicationTime = 0, hostPublicationVersion = 0, hostPublications = Promise.resolve();
  const gradingCheckpoints = new Set(["initial", "before_image", "before_upload", "after_analysis"]);
  let lastURL = location.href, frame = 0, scanTimer = 0, navigationTimer = 0;
  let cleanup = [];
  const note = category => { events.push(category); if (events.length > 25) events.shift(); };
  const status = text => { $("status").textContent = text; };
  const number = el => { if (!numbers.has(el)) numbers.set(el, nextNumber++); return numbers.get(el); };
  const sourceKey = el => el.tagName === "IMG" ? (el.currentSrc || el.getAttribute("src") || "") : "canvas";
  const rounded = value => Math.max(0, Math.round(value));
  const on = (target, type, fn, options) => {
    target.addEventListener(type, fn, options);
    cleanup.push(() => target.removeEventListener(type, fn, options));
  };

  function sourceClass(el) {
    if (el.tagName !== "IMG") return "not-applicable";
    if (!sourceKey(el)) return "unavailable";
    try { return new URL(sourceKey(el), location.href).origin === location.origin ? "same-origin" : "cross-origin"; }
    catch { return "unavailable"; }
  }
  function info(el) {
    const r = el.getBoundingClientRect();
    const visible = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    return { surface_number: number(el), type: el.tagName.toLowerCase(),
      rendered_width: rounded(r.width), rendered_height: rounded(r.height),
      intrinsic_width: rounded(el.tagName === "IMG" ? el.naturalWidth : el.width),
      intrinsic_height: rounded(el.tagName === "IMG" ? el.naturalHeight : el.height),
      visibility: visible ? "in-viewport" : "outside-viewport", source_origin: sourceClass(el) };
  }
  function eligible(el) {
    if (el === host || host.contains(el)) return false;
    const r = el.getBoundingClientRect(), css = getComputedStyle(el);
    if (r.width < 180 || r.height < 120 || r.width * r.height < 40000) return false;
    if (css.display === "none" || css.visibility !== "visible" || Number(css.opacity) === 0) return false;
    if (el.closest('[hidden], [aria-hidden="true"]')) return false;
    return !/\b(?:logo|avatar|icon|badge)\b/i.test(`${el.getAttribute("alt") || ""} ${el.getAttribute("class") || ""}`);
  }
  function scan(announce = false) {
    if (closed || paused) return;
    const previous = menu.value;
    surfaces = Array.from(document.querySelectorAll("img,canvas")).filter(eligible);
    menu.replaceChildren();
    for (const el of surfaces) {
      const item = info(el), option = document.createElement("option");
      option.value = String(item.surface_number);
      option.textContent = `#${item.surface_number} · ${item.type} · ${item.rendered_width} × ${item.rendered_height} · ${item.visibility === "in-viewport" ? "visible" : "off-screen"}`;
      menu.append(option);
    }
    if (!surfaces.length) {
      const option = document.createElement("option");
      option.textContent = "No large image/canvas found";
      menu.append(option);
    } else if (selected && surfaces.includes(selected)) menu.value = String(number(selected));
    else if ([...menu.options].some(option => option.value === previous)) menu.value = previous;
    else {
      const visible = surfaces.find(el => info(el).visibility === "in-viewport");
      if (visible) menu.value = String(number(visible));
    }
    $("use").disabled = !surfaces.length;
    if (announce) {
      note("scan");
      status(`${surfaces.length} candidate surface(s). Select the answer image. Embedded frames may need separate inspection.`);
    }
    schedule();
  }
  function clearSelection(category) {
    cancelGradingRequest();
    gradingUI?.invalidate(category);
    if (!selected) return;
    resizeObserver.unobserve(selected);
    selected = null; sourceAtSelection = ""; pixelStatus = "not-tested";
    pixelErrorName = pixelErrorStage = extensionAccess = null; selectionToken = "";
    outline.hidden = true; $("pixel").disabled = true;
    note(category);
    status("Selection cleared because the page or image changed. Select the current answer again.");
  }
  function choose(el) {
    if (!el || !el.isConnected || paused) return;
    if (selected) resizeObserver.unobserve(selected);
    selected = el; sourceAtSelection = sourceKey(el); pixelStatus = "not-tested";
    pixelErrorName = pixelErrorStage = extensionAccess = null; selectionToken = crypto.randomUUID();
    resizeObserver.observe(el);
    $("pixel").disabled = false; menu.value = String(number(el));
    note("surface-selected"); schedule();
    testPixel();
  }
  function checkNavigation() {
    if (location.href !== lastURL) {
      lastURL = location.href; note("navigation-change"); clearSelection("selection-invalidated-navigation");
      scheduleScan();
    }
  }
  function update() {
    frame = 0;
    if (closed || paused) return;
    checkNavigation();
    if (activeGradingRequest && !validGradingPages(activeGradingRequest.pages)) {
      cancelGradingRequest(); gradingUI?.invalidate("answer-image-changed");
    }
    gradingUI?.refresh();
    publishGradingHosts();
    if (!selected) return;
    if (!selected.isConnected) { clearSelection("selection-invalidated-removal"); return; }
    if (sourceKey(selected) !== sourceAtSelection) { clearSelection("selection-invalidated-source"); return; }
    const r = selected.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(selected).visibility !== "visible") {
      outline.hidden = true; return;
    }
    outline.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
    outline.hidden = r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth;
  }
  function schedule() { if (!frame && !closed && !paused) frame = requestAnimationFrame(update); }
  function scheduleScan() {
    if (scanTimer || closed || paused) return;
    scanTimer = setTimeout(() => { scanTimer = 0; scan(); }, 250);
  }
  function testPixel() {
    if (!selected || paused) return;
    update();
    if (!selected) return;
    const el = selected, w = el.tagName === "IMG" ? el.naturalWidth : el.width;
    const h = el.tagName === "IMG" ? el.naturalHeight : el.height;
    pixelErrorName = pixelErrorStage = null;
    if (!w || !h || (el.tagName === "IMG" && !el.complete)) pixelStatus = "pending";
    else {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      let stage = "context";
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("unavailable");
        stage = "draw";
        ctx.drawImage(el, Math.floor(w / 2), Math.floor(h / 2), 1, 1, 0, 0, 1, 1);
        stage = "read";
        ctx.getImageData(0, 0, 1, 1); // One local pixel; values are never retained or exported.
        pixelStatus = "readable";
      } catch (error) {
        pixelErrorName = ["SecurityError", "InvalidStateError", "IndexSizeError", "TypeError", "NotSupportedError"].includes(error?.name) ? error.name : "Error";
        pixelErrorStage = stage;
        pixelStatus = pixelErrorName === "SecurityError" ? "blocked" : "failed";
      }
      canvas.width = canvas.height = 0;
    }
    note(`image-access-${pixelStatus}`);
    status(`Surface #${number(el)} selected. Local pixel access: ${pixelStatus}${pixelErrorName ? ` (${pixelErrorName})` : ""}. The toolbar can separately test permitted image access.`);
  }
  function getImageSelection() {
    if (closed || paused) return { available: false, reason: "inactive" };
    update();
    if (!selected || !selectionToken) return { available: false, reason: "no_selection" };
    if (selected.tagName !== "IMG") return { available: false, reason: "canvas_unsupported" };
    try {
      const url = new URL(sourceAtSelection, location.href);
      if (url.protocol !== "https:" || url.username || url.password) return { available: false, reason: "unsupported_source" };
      // Image URLs stay inside this extension and are never added to the report.
      return { available: true, token: selectionToken, url: url.href, source_origin: url.origin };
    } catch { return { available: false, reason: "unsupported_source" }; }
  }
  const resultStatuses = new Set(["readable", "permission_denied", "stale_selection", "unavailable", "permission_required", "http_error", "too_large", "unsupported_mime", "timeout", "network_error"]);
  function receiveMessage(message, sender, sendResponse) {
    const gradingCheck = message?.type === "CM_GET_GRADING_REQUEST";
    if (gradingCheck) {
      gradingMessages.received = Math.min(gradingMessages.received + 1, 1000000);
      gradingMessages.last_checkpoint = gradingCheckpoints.has(message.checkpoint) ? message.checkpoint : null;
    }
    if (!extensionAPI || sender?.id !== extensionAPI.runtime.id) {
      if (gradingCheck) { gradingMessages.rejected_sender = Math.min(gradingMessages.rejected_sender + 1, 1000000); gradingMessages.last_reply = "rejected_sender"; }
      return undefined;
    }
    if (gradingCheck) {
      const reply = gradingRequest(message.requestId);
      gradingMessages.last_reply = reply.available ? "available" : reply.reason;
      if (!reply.available) gradingMessages.unavailable = Math.min(gradingMessages.unavailable + 1, 1000000);
      // These snapshots are synchronous. Reply directly on the message channel.
      sendResponse(reply);
      gradingMessages.replied = Math.min(gradingMessages.replied + 1, 1000000);
      return false;
    }
    if (message?.type === "CM_GET_GRADING_PAGES") {
      const selection = gradingUI?.selectedPages?.() || [];
      const pages = validGradingPages(selection) ? selection : [];
      sendResponse({ available: !closed && !paused && pages.length > 0,
        pages: pages.map(page => ({ id: page.id, url: page.source, source_origin: new URL(page.source).origin })) });
      return false;
    }
    if (message?.type === "CM_GET_IMAGE_SELECTION") return Promise.resolve(getImageSelection());
    if (message?.type !== "CM_IMAGE_ACCESS_RESULT") return undefined;
    const current = getImageSelection();
    if (!current.available || message.token !== current.token || !resultStatuses.has(message.status))
      return Promise.resolve({ accepted: false });
    extensionAccess = { status: message.status };
    if (Number.isSafeInteger(message.byte_count) && message.byte_count >= 0 && message.byte_count <= 20 * 1024 * 1024)
      extensionAccess.byte_count = message.byte_count;
    if (typeof message.mime_type === "string" && message.mime_type.length <= 100 && /^image\/[a-z0-9.+-]+$/.test(message.mime_type))
      extensionAccess.mime_type = message.mime_type;
    if (["AbortError", "TypeError", "NetworkError", "SecurityError", "Error"].includes(message.error_name))
      extensionAccess.error_name = message.error_name;
    if (Number.isInteger(message.http_status) && message.http_status >= 100 && message.http_status <= 599)
      extensionAccess.http_status = message.http_status;
    note(`extension-access-${message.status}`);
    status(message.status === "readable"
      ? "Image bytes are readable through the extension. Nothing was uploaded or retained. Download the report before changing answers."
      : `Extension image access: ${message.status.replace(/_/g, " ")}. Download the report before changing answers.`);
    return Promise.resolve({ accepted: true });
  }
  function counts() {
    const result = {};
    for (const tag of ["img", "canvas", "iframe", "embed", "object", "button", "input", "textarea", "select"])
      result[tag] = document.querySelectorAll(tag).length;
    return result;
  }
  function answerImages() {
    return [...document.querySelectorAll("img")].filter(el => eligible(el) && el.complete && el.naturalWidth > 0);
  }
  function questionSelection(images) {
    let found;
    try { found = globalThis.__CMDetectQuestionPages?.(images); } catch {}
    const reasons = new Set(["opacity_groups", "single_page", "no_contrast", "no_pages", "unreadable_style", "ambiguous"]);
    if (!found || !reasons.has(found.reason) || !Array.isArray(found.selected) || found.selected.some(image => !images.includes(image))) {
      found = { available: false, reason: "unreadable_style", selected: [], selected_count: 0, dimmed_count: 0, opacity_min: null, opacity_max: null };
    }
    const chosen = new Set(found.available ? found.selected : []);
    const key = found.available ? `auto:${images.filter(image => chosen.has(image)).map(number).join(",")}` : `manual:${found.reason}`;
    pageSelectionEvidence = { available: found.available === true, reason: found.reason,
      selected_count: chosen.size, dimmed_count: Number.isInteger(found.dimmed_count) ? Math.min(40, Math.max(0, found.dimmed_count)) : 0,
      opacity_min: typeof found.opacity_min === "number" ? found.opacity_min : null,
      opacity_max: typeof found.opacity_max === "number" ? found.opacity_max : null };
    return { chosen, metadata: { ...pageSelectionEvidence, key } };
  }
  function gradingPages() {
    if (closed || paused) return [];
    const images = answerImages(), selection = questionSelection(images);
    const pages = images.map(element => ({ id: `p${number(element)}`, element, source: sourceKey(element), pageURL: location.href,
      selected: selection.chosen.has(element), autoSelected: selection.chosen.has(element), contextKey: selection.metadata.key }));
    pages.selection = selection.metadata;
    return pages;
  }
  function validGradingPage(page) {
    if (closed || paused || !page?.element?.isConnected || page.element.tagName !== "IMG" || !page.element.complete || !(page.element.naturalWidth > 0) || page.pageURL !== location.href || sourceKey(page.element) !== page.source || !eligible(page.element)) return false;
    try { const url = new URL(page.source); return url.protocol === "https:" && !url.username && !url.password; }
    catch { return false; }
  }
  function validGradingPages(pages) {
    if (!Array.isArray(pages) || !pages.every(validGradingPage)) return false;
    if (!pages.length) return true;
    const current = questionSelection(answerImages()).metadata.key;
    return pages.every(page => page.contextKey === current);
  }
  function cancelGradingRequest() {
    const pending = activeGradingRequest; activeGradingRequest = null;
    pending?.cancelWait?.();
    if (pending && extensionAPI?.runtime?.sendMessage) extensionAPI.runtime.sendMessage({ type: "CM_GRADING_CANCEL", requestId: pending.requestId }).catch(() => {});
  }
  function gradingRequest(requestId) {
    const pending = activeGradingRequest;
    if (!pending) return { available: false, reason: "no_active_request" };
    if (pending.requestId !== requestId) return { available: false, reason: "nonce_mismatch" };
    if (!validGradingPages(pending.pages)) return { available: false, reason: "stale_page" };
    return { available: true, requestId, pages: pending.pages.map(page => ({ id: page.id, url: page.source, source_origin: new URL(page.source).origin })) };
  }
  function waitForGradingReply(message, timeout, request = null) {
    return new Promise((resolve, reject) => {
      let settled = false, timer;
      const finish = (error, reply) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (request?.cancelWait === cancel) request.cancelWait = null;
        if (error) reject(error); else resolve(reply);
      };
      const cancel = () => finish(new Error("cancelled"));
      if (request) request.cancelWait = cancel;
      timer = setTimeout(() => finish(new Error("no_reply")), timeout);
      try { Promise.resolve(extensionAPI.runtime.sendMessage(message)).then(reply => finish(null, reply), () => finish(new Error("no_reply"))); }
      catch { finish(new Error("no_reply")); }
    });
  }
  function publishGradingHosts(pages = gradingUI?.selectedPages?.() || []) {
    if (!extensionAPI?.runtime?.sendMessage) return;
    const current = !closed && !paused && validGradingPages(pages) ? pages : [];
    const selectedPages = current.length <= 8 ? current : [];
    const origins = [...new Set(selectedPages.map(page => new URL(page.source).origin))];
    const payload = { type: "CM_GRADING_SET_HOSTS", origins, page_count: selectedPages.length };
    const pageURL = location.href, key = JSON.stringify([pageURL, origins, selectedPages.length]), now = Date.now();
    if (key === hostPublicationKey && now - hostPublicationTime < 10000) return;
    hostPublicationKey = key; hostPublicationTime = now;
    const version = ++hostPublicationVersion; gradingMessages.host_metadata_status = "pending";
    hostPublications = hostPublications.catch(() => {}).then(async () => {
      if (version !== hostPublicationVersion) return;
      if (pageURL !== location.href || !validGradingPages(selectedPages)) { publishGradingHosts([]); return; }
      const result = await waitForGradingReply(payload, 5000);
      if (version === hostPublicationVersion) gradingMessages.host_metadata_status = result?.status === "ok" ? "ok" : "error";
    }).catch(() => { if (version === hostPublicationVersion) gradingMessages.host_metadata_status = "error"; });
  }
  async function analyzePages(pages, mode, onCriteria) {
    if (!extensionAPI?.runtime?.sendMessage) return { status: "error", code: "extension_unavailable" };
    if (activeGradingRequest || !Array.isArray(pages) || !pages.length || pages.length > 8 || !validGradingPages(pages)) return { status: "error", code: "stale_selection" };
    const contract = globalThis.__CMGradingErrors;
    const request = { requestId: crypto.randomUUID(), pages: pages.map(page => ({ ...page })) };
    const progress = { local_service_checked: false, images_fetched: 0, analysis_command_sent: false, analysis_request_sent: false, analysis_response_received: false };
    let completed = false, polling = false, pollTimer = null;
    activeGradingRequest = request; note("grading-analysis-requested");
    const problem = (code, reason, checkpoint) => {
      const error = new Error(code);
      error.diagnostics = { stage: "selection_validation", selection_reason: reason, selection_checkpoint: checkpoint };
      return error;
    };
    const current = checkpoint => {
      if (activeGradingRequest !== request || !validGradingPages(request.pages)) throw problem("stale_selection", "stale_page", checkpoint);
    };
    async function step(type, checkpoint, extra, expectedPhase, expectedIndex) {
      current(checkpoint);
      gradingMessages.commands_sent = Math.min(gradingMessages.commands_sent + 1, 1000000);
      gradingMessages.last_command = type === "CM_GRADING_PREPARE" ? "prepare" : type === "CM_GRADING_FETCH_PAGE" ? "fetch_page" : "run";
      gradingMessages.last_checkpoint = checkpoint;
      if (type === "CM_GRADING_RUN") {
        progress.analysis_command_sent = true;
        // Until a reply arrives, local-service/API receipt is unknown.
        delete progress.analysis_request_sent; delete progress.analysis_response_received;
      }
      let reply;
      // A lost reply never retries a command. RUN may already have reached the
      // local service, so its receipt flags stay unknown until an actual reply.
      const timeout = type === "CM_GRADING_PREPARE" ? 15000 : type === "CM_GRADING_FETCH_PAGE" ? 30000 : 225000;
      try { reply = await waitForGradingReply({ type, requestId: request.requestId, ...extra }, timeout, request); }
      catch (error) {
        if (error?.message === "cancelled") throw problem("stale_selection", "cancelled", checkpoint);
        current(checkpoint); throw problem("selection_check_failed", "no_reply", checkpoint);
      }
      if (reply !== undefined && reply !== null) gradingMessages.responses_received = Math.min(gradingMessages.responses_received + 1, 1000000);
      if (!reply || typeof reply !== "object" || Array.isArray(reply)) throw problem("selection_check_failed", "no_reply", checkpoint);
      if (reply.requestId !== request.requestId) throw problem("selection_check_failed", "nonce_mismatch", checkpoint);
      const diagnostic = contract.safeDiagnostics(reply.diagnostics);
      for (const key of ["local_service_checked", "images_fetched", "analysis_request_sent", "analysis_response_received"]) {
        if (diagnostic && Object.hasOwn(diagnostic, key)) progress[key] = diagnostic[key];
      }
      current(checkpoint);
      if (reply.status !== "ok") {
        const error = new Error(contract.knownCode(reply.code) ? reply.code : "bridge_invalid_response");
        error.diagnostics = diagnostic; throw error;
      }
      if (reply.phase !== expectedPhase ||
          (expectedPhase === "prepared" && reply.next_index !== 0) ||
          (expectedPhase === "page_fetched" && (reply.page_index !== expectedIndex || reply.next_index !== expectedIndex + 1)) ||
          (expectedPhase === "complete" && (!reply.analysis || typeof reply.analysis !== "object" || Array.isArray(reply.analysis)))) {
        throw problem("selection_check_failed", "invalid_reply", checkpoint);
      }
      return reply;
    }
    try {
      await step("CM_GRADING_PREPARE", "initial", { pages: request.pages.map(page => ({ id: page.id, url: page.source, source_origin: new URL(page.source).origin })) }, "prepared");
      for (let index = 0; index < request.pages.length; index++) {
        await step("CM_GRADING_FETCH_PAGE", "before_image", { page_index: index }, "page_fetched", index);
      }
      // Poll a read-only in-memory snapshot. Never retry RUN or send pages again.
      const poll = async () => {
        if (!polling || activeGradingRequest !== request || !validGradingPages(request.pages)) return;
        try {
          const reply = await waitForGradingReply({ type: "CM_GRADING_PROGRESS", requestId: request.requestId }, 2000);
          if (polling && activeGradingRequest === request && validGradingPages(request.pages) && reply?.requestId === request.requestId && reply?.status === "ok" && reply.phase === "streaming" && Array.isArray(reply.criteria)) onCriteria(reply.criteria);
        } catch {} // Preview transport is optional; final response remains authoritative.
        if (polling && activeGradingRequest === request) pollTimer = setTimeout(poll, 250);
      };
      const running = step("CM_GRADING_RUN", "before_upload", mode === undefined ? {} : { mode }, "complete");
      if (typeof onCriteria === "function") { polling = true; pollTimer = setTimeout(poll, 250); }
      const result = await running;
      current("after_analysis"); gradingMessages.last_checkpoint = "after_analysis";
      completed = true; note("grading-analysis-returned");
      return { status: "ok", analysis: result.analysis, ...(result.statistics ? { statistics: result.statistics } : {}) };
    } catch (error) {
      note("grading-analysis-stopped");
      return contract.failure(error?.message, { ...(contract.safeDiagnostics(error?.diagnostics) || {}), ...progress }, "bridge_unavailable");
    } finally {
      polling = false; clearTimeout(pollTimer);
      if (!completed) extensionAPI.runtime.sendMessage({ type: "CM_GRADING_CANCEL", requestId: request.requestId }).catch(() => {});
      if (activeGradingRequest === request) activeGradingRequest = null;
    }
  }
  function report() {
    if (!paused) { update(); scan(); }
    const safari = /Version\/(\d+).*Safari\//.exec(navigator.userAgent);
    const browserMajor = safari && !/(?:Chrome|Chromium|CriOS|Edg|OPR)\//.test(navigator.userAgent) ? Number(safari[1]) : null;
    return { probe_version: 7, extension_version: "0.8.6", mode: "review_with_annotations", native_writes_enabled: (typeof globalThis.__CMPlaceCheckmark === "function" || typeof globalThis.__CMPlaceComment === "function"), safari_major: browserMajor,
      extension_messaging_available: Boolean(extensionAPI?.runtime?.onMessage),
      viewport: { width: rounded(innerWidth), height: rounded(innerHeight) },
      tag_counts: counts(), candidate_surfaces: surfaces.filter(el => el.isConnected).map(info),
      selected_surface: selected && selected.isConnected ? { ...info(selected), pixel_access: pixelStatus,
        pixel_error_name: pixelErrorName, pixel_error_stage: pixelErrorStage,
        extension_fetch: extensionAccess || { status: "not-tested" } } : null,
      grading_pilot: gradingUI ? gradingUI.report() : { startup: gradingStartup },
      grading_messaging: { ...gradingMessages },
      question_page_detection: { ...pageSelectionEvidence },
      recent_event_categories: [...events],
      limitations: { real_submission_identity_established: false, ai_judgments_verified_automatically: false,
        canvas_redraw_detection_verified: false, embedded_frame_contents_inspected: false,
        image_host_requests_only: false, ai_analysis_is_opt_in: true,
        no_ai_uploads: !(gradingUI?.report?.().analysis_requests > 0), image_decoding_verified: false,
        no_page_text_urls_ids_or_pixel_values_in_report: true } };
  }
  function download() {
    note("report-downloaded");
    const url = URL.createObjectURL(new Blob([JSON.stringify(report(), null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "crowdmark-compatibility-report.json";
    shadow.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    status("Report downloaded. It contains structural measurements only, with no answer images or student text.");
  }
  const observer = new MutationObserver(records => {
    if (records.every(record => record.target === host || host.contains(record.target))) return;
    schedule(); scheduleScan();
  });
  const resizeObserver = new ResizeObserver(schedule);
  function monitor() {
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["src", "srcset", "style", "class", "width", "height", "hidden"] });
    resizeObserver.observe(document.documentElement);
    on(window, "scroll", schedule, true); on(window, "resize", schedule);
    on(window, "popstate", checkNavigation); on(window, "hashchange", checkNavigation);
    if (window.visualViewport) { on(visualViewport, "resize", schedule); on(visualViewport, "scroll", schedule); }
    on(document, "load", event => {
      if (event.target === selected) clearSelection("selection-invalidated-image-load");
      else if (activeGradingRequest?.pages.some(page => page.element === event.target) || gradingUI?.selectedPages?.().some(page => page.element === event.target)) {
        cancelGradingRequest(); gradingUI?.invalidate("answer-image-loaded");
      }
      scheduleScan();
    }, true);
    navigationTimer = setInterval(() => { checkNavigation(); schedule(); }, 600);
  }
  function stop() {
    observer.disconnect(); resizeObserver.disconnect(); cleanup.forEach(fn => fn()); cleanup = [];
    clearInterval(navigationTimer); clearTimeout(scanTimer); cancelAnimationFrame(frame);
    navigationTimer = scanTimer = frame = 0;
  }
  $("scan").onclick = () => scan(true);
  $("use").onclick = () => choose(surfaces.find(el => String(number(el)) === menu.value));
  $("pixel").onclick = testPixel; $("report").onclick = download;
  $("minimize").onclick = () => { panel.hidden = true; $("show-panel").hidden = false; };
  $("show-panel").onclick = () => { panel.hidden = false; $("show-panel").hidden = true; panelResize?.fitViewport(); panel.focus({ preventScroll: true }); };
  $("pause").onclick = () => {
    paused = !paused;
    if (paused) cancelGradingRequest();
    gradingUI?.pause(paused);
    publishGradingHosts();
    if (paused) { stop(); clearSelection("paused"); status("Paused. Page monitoring and selection are stopped."); }
    else { lastURL = location.href; note("resumed"); monitor(); scan(true); }
    $("pause").textContent = paused ? "Resume" : "Pause";
    for (const id of ["scan", "use", "surfaces"]) $(id).disabled = paused || (id === "use" && !surfaces.length);
  };
  $("close").onclick = () => {
    publishGradingHosts([]);
    cancelGradingRequest();
    gradingUI?.destroy();
    panelResize?.destroy();
    closed = true; stop(); selected = null; sourceAtSelection = selectionToken = ""; extensionAccess = null;
    extensionAPI?.runtime?.onMessage.removeListener(receiveMessage);
    host.remove(); delete globalThis[KEY];
  };
  if (typeof globalThis.__CMCreateGradingUI === "function") {
    try {
      gradingUI = globalThis.__CMCreateGradingUI({ host, shadow, mount: $("grading-section"),
        getPages: gradingPages, analyze: analyzePages, note, onSelectionChange: publishGradingHosts });
      gradingStartup = "ready";
    } catch { gradingStartup = "failed"; $("grading-section").textContent = "Formula review could not start. Download the report for diagnosis."; }
  } else $("grading-section").textContent = "The review module is missing. Install the complete v0.8.6 folder and reload.";
  if (typeof globalThis.__CMCreatePanelResize === "function") {
    try { panelResize = globalThis.__CMCreatePanelResize({ panel, handle: $("resize-panel") }); }
    catch { $("resize-panel").disabled = true; }
  } else $("resize-panel").disabled = true;
  extensionAPI?.runtime?.onMessage.addListener(receiveMessage);
  globalThis[KEY] = { focus: () => panel.focus({ preventScroll: true }) };
  $("pixel").disabled = true;
  note("probe-opened"); monitor(); scan(true); panel.focus({ preventScroll: true });
})();
