(() => {
  "use strict";
  const allowedStatuses = new Set(["correct", "independent_error", "propagated", "uncertain"]);
  const smallText = (value, max = 2400) => typeof value === "string" && value.length <= max;
  const pointValue = (value, maximum) => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) <= maximum ? Number(value) : null;
  const validBox = box => box && typeof box === "object" && ["x", "y", "width", "height"].every(key => Number.isFinite(box[key])) &&
    box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 && box.x + box.width <= 1.000001 && box.y + box.height <= 1.000001;
  const copyBox = box => ({ x: box.x, y: box.y, width: box.width, height: box.height });

  // Model output supplies evidence and distinct errors, never an authoritative score.
  // This validator also serves the independent scoring tests; it has no DOM effects.
  function validateAnalysis(raw, pages, rubric) {
    const invalid = () => { throw new Error("invalid_analysis"); };
    if (!raw || !Array.isArray(raw.criteria) || !Array.isArray(raw.errors) || !Array.isArray(raw.review_notes) ||
        raw.criteria.length !== rubric.criteria.length || raw.errors.length > 32 || raw.review_notes.length > 20 ||
        !raw.review_notes.every(value => smallText(value, 2000))) invalid();
    const definitions = new Map(rubric.criteria.map(item => [item.id, item]));
    const pageIds = new Set(pages.map(page => page.id)), errors = new Map(), criteria = new Map(), fingerprints = new Set();
    for (const error of raw.errors) {
      if (!error || typeof error.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(error.id) || errors.has(error.id) ||
          !definitions.has(error.criterion_id) || !pageIds.has(error.page_id) || !validBox(error.box) ||
          !smallText(error.comment, 2000) || !error.comment.trim()) invalid();
      const fingerprint = JSON.stringify([error.criterion_id, error.page_id, error.box.x, error.box.y, error.box.width, error.box.height, error.comment]);
      if (fingerprints.has(fingerprint)) invalid(); fingerprints.add(fingerprint);
      errors.set(error.id, { id: error.id, criterion_id: error.criterion_id, page_id: error.page_id, box: copyBox(error.box), comment: error.comment.trim() });
    }
    for (const item of raw.criteria) {
      if (!item || !definitions.has(item.id) || criteria.has(item.id) || !allowedStatuses.has(item.status) ||
          !smallText(item.transcription, 3000) || !smallText(item.explanation, 2000) || !Array.isArray(item.error_ids) ||
          item.error_ids.length > 32 || new Set(item.error_ids).size !== item.error_ids.length ||
          !item.error_ids.every(id => typeof id === "string" && errors.has(id))) invalid();
      if (definitions.get(item.id).review_note && item.status !== "uncertain") invalid();
      const hasLocation = pageIds.has(item.page_id) && validBox(item.box);
      if (!hasLocation && !(item.status === "uncertain" && item.page_id === null && item.box === null)) invalid();
      const owned = [...errors.values()].filter(error => error.criterion_id === item.id);
      const references = item.error_ids.map(id => errors.get(id));
      if (owned.some(error => !item.error_ids.includes(error.id))) invalid();
      if (item.status === "correct" && (references.length || owned.length || !item.transcription.trim())) invalid();
      if (item.status === "independent_error" && !owned.length) invalid();
      if (item.status === "propagated" && (!references.length || owned.length || references.some(error => error.criterion_id === item.id))) invalid();
      // An uncertain item may refer to an earlier error, but cannot be the origin of a proven deduction.
      if (item.status === "uncertain" && owned.length) invalid();
      criteria.set(item.id, { ...item, box: hasLocation ? copyBox(item.box) : null, error_ids: [...item.error_ids], owned });
    }
    // A propagated consequence cannot in turn be an ancestor of its own originating mistake.
    const visiting = new Set(), visited = new Set();
    function visit(id) {
      if (visiting.has(id)) invalid();
      if (visited.has(id)) return;
      visiting.add(id);
      for (const errorId of criteria.get(id).error_ids) {
        const origin = errors.get(errorId).criterion_id;
        if (origin !== id) visit(origin);
      }
      visiting.delete(id); visited.add(id);
    }
    for (const id of definitions.keys()) visit(id);
    const drafts = rubric.criteria.map(definition => {
      const item = criteria.get(definition.id), uncertain = item.status === "uncertain" || item.owned.length > definition.max_points;
      const firstError = item.owned[0];
      let comment;
      if (item.status === "correct") comment = definition.correct_comment || `${definition.label}: correct.`;
      else if (item.owned.length) comment = `${definition.label}: ${item.owned.map(error => error.comment).join(" ")}`;
      else if (item.status === "propagated") comment = `${definition.label}: the working follows the earlier error; no additional deduction for its consequences.`;
      else comment = `${definition.label}: ${definition.review_note || item.explanation || "Review the working and enter suggested points."}`;
      return { id: definition.id, label: definition.label, maximum: definition.max_points,
        points: uncertain ? "" : String(definition.max_points - item.owned.length),
        comment: comment.slice(0, 4000), evidence: item.transcription, explanation: item.explanation,
        status: item.status, needsReview: uncertain || item.owned.length > 0, originErrorCount: item.owned.length,
        pageId: firstError?.page_id || item.page_id, box: firstError ? copyBox(firstError.box) : item.box };
    });
    return { drafts, errorCount: errors.size, reviewNotes: [...raw.review_notes] };
  }
  function proposedScore(drafts, maximum = drafts.reduce((sum, draft) => sum + draft.maximum, 0)) {
    let total = 0, unresolved = 0;
    for (const draft of drafts) {
      const value = pointValue(draft.points, draft.maximum);
      if (value === null) unresolved++;
      else total += value;
    }
    return { total: unresolved ? null : total, knownPoints: total, unresolved, maximum };
  }
  function formatStatistics(raw, elapsedMs) {
    const parts = [`Total ${(elapsedMs / 1000).toFixed(1)} s`];
    const count = key => Number.isSafeInteger(raw?.[key]) && raw[key] >= 0 && raw[key] <= 100000000 ? raw[key] : null;
    if (typeof raw?.model === "string" && /^[a-zA-Z0-9._:-]{1,100}$/.test(raw.model) && ["low", "high"].includes(raw.effort)) parts.push(`${raw.model} · ${raw.effort}`);
    if (count("api_ms") !== null) parts.push(`API ${(raw.api_ms / 1000).toFixed(1)} s`);
    if (count("first_judgement_ms") !== null) parts.push(`First judgement ${(raw.first_judgement_ms / 1000).toFixed(1)} s`);
    const tokens = [["input_tokens", "input"], ["cached_tokens", "cached input"], ["output_tokens", "output"], ["reasoning_tokens", "reasoning"], ["non_reasoning_output_tokens", "other output"], ["total_tokens", "total"]];
    const available = tokens.filter(([key]) => count(key) !== null).map(([key, label]) => `${count(key).toLocaleString()} ${label}`);
    return parts.join(" · ") + "\nTokens: " + (available.length ? available.join(" · ") : "not reported by API");
  }
  globalThis.__CMGradingTools = { validateAnalysis, proposedScore, formatStatistics };

  globalThis.__CMCreateGradingUI = ({ shadow, mount, getPages, analyze, note = () => {}, onSelectionChange = () => {} }) => {
    const rubric = globalThis.__CMGradingRubric;
    const errorContract = globalThis.__CMGradingErrors;
    if (!rubric || !Number.isSafeInteger(rubric.base_points) || rubric.base_points < 0 ||
        !Array.isArray(rubric.criteria) || !rubric.criteria.length ||
        new Set(rubric.criteria.map(item => item.id)).size !== rubric.criteria.length ||
        rubric.criteria.some(item => item.id === "base" || !Number.isSafeInteger(item.max_points) || item.max_points <= 0) ||
        rubric.criteria.reduce((sum, item) => sum + item.max_points, rubric.base_points) !== rubric.total_points) throw new Error("invalid_rubric");
    let pageChoices = [], snapshot = [], drafts = [], preview = null, snapshotIdentity = "";
    let activeJudgment = -1, stamping = false, provisional = [], provisionalIndex = 0;
    let approvalSpaceHeld = false, analysisQHeld = false;
    const navigationKeysHeld = new Set();
    // Session-only guard against a second placement after navigating back or reanalyzing.
    const stampHistory = new Map();
    let disposed = false, paused = false, analyzing = false, epoch = 0;
    let pageListDirty = true, pageListInitialized = false, scanningPages = false;
    let selectionIdentity = null, manualOverride = false, resetPageChoices = false;
    let selection = { present: false, available: false, reason: "unavailable", key: "", selected_count: 0, dimmed_count: 0 };
    const selectionReasons = new Set(["opacity_groups", "single_page", "no_contrast", "no_pages", "unreadable_style", "ambiguous"]);
    let phase = "ready", lastError = null, lastAnalysisError = null, analysisRequests = 0, analysisCompleted = 0, distinctErrors = 0;
    const cards = new Map(), listeners = [], errors = [];
    const trusted = event => event?.isTrusted === true && (event.button === undefined || event.button === 0);
    const currentSource = page => page.element.currentSrc || page.element.getAttribute?.("src") || "";
    const pageIsCurrent = page => Boolean(page && page.element?.isConnected && page.element.tagName === "IMG" && page.pageURL === location.href && currentSource(page) === page.source);
    const contextCurrent = () => snapshot.length > 0 && snapshotIdentity === selectionIdentity && snapshot.every(pageIsCurrent);
    const operationLockReason = () => disposed ? "disposed" : paused ? "paused" : analyzing ? "analysis" : stamping ? "checkmark" : "none";
    const operationLocked = () => operationLockReason() !== "none";
    const listen = (element, type, callback, options) => {
      element.addEventListener(type, callback, options); listeners.push(() => element.removeEventListener(type, callback, options));
    };
    const setText = (element, value) => { if (element.textContent !== value) element.textContent = value; };
    const create = (tag, text, className) => {
      const element = document.createElement(tag);
      if (text !== undefined) element.textContent = text;
      if (className) element.className = className;
      return element;
    };
    mount.innerHTML = `
      <style>
        #cm-grade-pages{max-height:150px;overflow:auto;padding:6px;border:1px solid #ced8df;border-radius:6px}
        #cm-grade-pages .cm-grade-page-row{display:flex;align-items:center;gap:6px;margin:4px 0}
        #cm-grade-pages label{display:flex;align-items:center;gap:7px;flex:1;margin:0}
        #cm-grade-pages button{font-size:11px;white-space:nowrap;padding:4px 6px}
        #cm-grade-pages input{width:auto}.cm-grade-card{border:1px solid #cbd6df;border-radius:8px;padding:9px;margin:9px 0}
        .cm-grade-card[hidden],#cm-grade-navigation[hidden]{display:none!important}
        #cm-grade-navigation{align-items:center}#cm-grade-progress{flex:1;text-align:center;font-size:12px}
        /* The dock is outside the scrollable panel body. Reserve the same button rectangle for every approval state. */
        #panel-action-dock #cm-grade-navigation{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);grid-template-rows:36px 40px;gap:5px;margin:0;align-items:stretch}
        #panel-action-dock #cm-grade-navigation button{min-width:0;max-width:100%;padding:4px 5px;font-size:12px;line-height:1.15}
        #panel-action-dock #cm-grade-progress{align-self:center}
        #panel-action-dock #cm-grade-approve{grid-column:1/-1;grid-row:2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        
        .cm-grade-card h4{font-size:13px;margin:0 0 5px}.cm-grade-card p{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
        .cm-grade-score-input{width:64px;font:inherit;padding:4px}.cm-grade-actions{display:flex;gap:5px;flex-wrap:wrap;margin-top:7px}
        .cm-grade-help{font-size:11px;color:#53616c}.cm-grade-review{color:#865500}.cm-grade-success{color:#176135}
        #cm-grade-status{padding:8px;background:#edf3f7;border-radius:6px;white-space:pre-wrap;font-size:12px}
        #cm-grade-summary{font-weight:600}#cm-grade-notes{font-size:12px;white-space:pre-wrap}
      </style>
      <h3 style="font-size:14px;margin:8px 0">Select answer pages</h3>
      <p id="cm-grade-selection-status" class="cm-grade-help" role="status"></p>
      <div id="cm-grade-pages"></div>
      <label class="cm-grade-help" for="cm-grade-mode">Analysis mode</label> <select id="cm-grade-mode"><option value="fast" selected>Fast (Sol · low)</option><option value="standard">Standard (Astra · low)</option><option value="thorough">Thorough (Astra · high)</option></select>
      <div class="cm-grade-actions"><button id="cm-grade-auto">Auto-select question pages</button><button id="cm-grade-rescan">Refresh page list</button><button id="cm-grade-analyze" aria-keyshortcuts="Q" title="Q: analyze the selected answer pages">Analyze selected pages</button></div>
      <p class="cm-grade-help">Press Q to analyze the selected pages (except while editing fields). Analyze sends only the checked answer images to OpenAI through your local service. It does not place comments or change marks. Connect the service in the extension's toolbar popup first.</p>
      <p id="cm-grade-status" role="status" aria-live="polite">Select the answer pages, then analyze.</p>
      <p id="cm-grade-summary"></p><p id="cm-grade-statistics" class="cm-grade-help" style="white-space:pre-wrap;overflow-wrap:anywhere"></p><p id="cm-grade-notes"></p>
      <p class="cm-grade-help">Review one judgment at a time. Previous/Next judgement automatically previews its evidence when located. Use Preview location to re-center the blue box. Approve &amp; Next adds a native checkmark for full credit or a native comment with negative points for reduced credit (including zero). Checkmark approval advances after a completed placement attempt; any unverified stamps are listed in the summary. Comments retain their confirmation workflow. Negative comment points affect Crowdmark’s automatic score; the helper never enters a final score. Keyboard: Q analyzes, N/P navigate next/previous, and Space activates the green approval button (except while editing fields).</p>
      <section id="cm-grade-provisional" class="cm-grade-card" hidden><h4 id="cm-grade-provisional-title">Judgement available — analysis continues</h4><p id="cm-grade-provisional-text"></p><p id="cm-grade-provisional-points" class="cm-grade-help"></p><p id="cm-grade-provisional-progress" class="cm-grade-help" role="status"></p><div class="cm-grade-actions"><button id="cm-grade-provisional-preview">Preview location</button></div><p class="cm-grade-help">Provisional result. Approval and point editing unlock after all error references are validated.</p></section>
      <div id="cm-grade-cards"></div>
      <div id="cm-grade-navigation" class="cm-grade-actions" hidden><button type="button" id="cm-grade-previous" aria-keyshortcuts="P" title="P: previous judgement">Previous judgement</button><span id="cm-grade-progress" role="status" aria-live="polite"></span><button type="button" id="cm-grade-next" aria-keyshortcuts="N" title="N: next judgement">Next judgement</button><button type="button" id="cm-grade-approve" aria-keyshortcuts="Space" title="Space: perform the current approval action" style="background:#176135;color:white">✓ Approve &amp; Next</button></div>
      <p class="cm-grade-help">Only approved comments apply deductions in Crowdmark. Check the automatic score against the suggested total; a manual score overrides comment points.</p>`;
    const $ = id => shadow.getElementById(`cm-grade-${id}`);
    const actionDock = shadow.getElementById("panel-action-dock");
    const actionStatus = shadow.getElementById("panel-action-status");
    const panelBody = shadow.getElementById("panel-body");
    if (actionDock) actionDock.append($("navigation"));
    // Scroll only the review content, never the dock or the Crowdmark page.
    function revealCard(card) {
      if (!panelBody || !card || card.hidden || !Number.isFinite(panelBody.scrollTop)) return;
      const bounds = panelBody.getBoundingClientRect(), rect = card.getBoundingClientRect();
      if (bounds.height <= 0 || rect.height <= 0) return;
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
        // Align a tall card at its top; otherwise bring the whole card into view.
        const shift = rect.top < bounds.top || rect.height > bounds.height ? rect.top - bounds.top : rect.bottom - bounds.bottom;
        panelBody.scrollTop += shift;
      }
    }
    const boxOverlay = create("div");
    boxOverlay.setAttribute("data-cm-grade-preview", "");
    boxOverlay.style.cssText = "position:fixed;z-index:2;pointer-events:none;border:3px solid #1767bb;background:#1767bb18;box-sizing:border-box";
    boxOverlay.hidden = true;
    shadow.append(boxOverlay);
    function say(message) {
      if (disposed) return;
      setText($("status"), message);
      if (actionStatus) { setText(actionStatus, message); actionStatus.scrollTop = 0; }
    }
    function fail(code, message) {
      phase = "blocked"; lastError = code;
      if (!errors.includes(code)) { errors.push(code); if (errors.length > 12) errors.shift(); }
      note(`grading-${code}`); say(message);
    }
    function analysisFailure(code, diagnostics) {
      const failure = errorContract.failure(code, diagnostics, "analysis_failed");
      lastAnalysisError = { code: failure.code, diagnostics: failure.diagnostics || null };
      fail(failure.code, errorContract.describe(failure.code, failure.diagnostics));
    }
    function safePages() {
      let values;
      try { values = getPages(); } catch { values = []; }
      if (!Array.isArray(values)) values = [];
      const seen = new Set();
      const pages = values.filter(page => {
        if (!page || !/^[A-Za-z0-9_-]{1,40}$/.test(page.id) || seen.has(page.id) || !pageIsCurrent(page)) return false;
        seen.add(page.id); return true;
      }).slice(0, 40).map(page => ({ id: page.id, element: page.element, source: page.source, pageURL: page.pageURL, selected: page.selected === true,
        autoSelected: page.autoSelected === true, contextKey: typeof page.contextKey === "string" && page.contextKey.length <= 2048 ? page.contextKey : "" }));
      const raw = values.selection, present = raw !== undefined;
      const key = typeof raw?.key === "string" && raw.key.length > 0 && raw.key.length <= 2048 ? raw.key : "";
      const reason = selectionReasons.has(raw?.reason) ? raw.reason : present ? "ambiguous" : "unavailable";
      const validCounts = Number.isInteger(raw?.selected_count) && raw.selected_count >= 0 && raw.selected_count <= 40 &&
        Number.isInteger(raw?.dimmed_count) && raw.dimmed_count >= 0 && raw.dimmed_count <= 40;
      const selectedCount = pages.filter(page => page.autoSelected).length;
      const available = raw?.available === true && ["opacity_groups", "single_page"].includes(reason) && Boolean(key) && validCounts && selectedCount > 0 &&
        selectedCount === raw.selected_count && raw.dimmed_count === pages.length - selectedCount && pages.every(page => page.contextKey === key);
      const metadata = { present, available, key, reason: raw?.available === true && !available ? "ambiguous" : reason,
        selected_count: validCounts ? raw.selected_count : 0, dimmed_count: validCounts ? raw.dimmed_count : 0 };
      // Keys and image sources stay in memory. Reports contain only finite categories and counts.
      // A dim candidate can reload without changing the active question. Only
      // the detected group belongs in its identity; chosen answers are checked separately.
      const activePages = available ? pages.filter(page => page.autoSelected) : [];
      const identity = JSON.stringify([present, available, key, location.href,
        activePages.map(page => [page.id, page.source, page.pageURL, page.contextKey]).sort((a, b) => a[0].localeCompare(b[0]))]);
      return { pages, selection: metadata, identity };
    }
    function samePage(page, current) {
      return Boolean(current && page.id === current.id && page.element === current.element && page.source === current.source &&
        page.pageURL === current.pageURL && page.contextKey === current.contextKey);
    }
    function snapshotMatches(data) {
      return snapshot.length > 0 && snapshotIdentity === data.identity && snapshot.every(page =>
        pageIsCurrent(page) && data.pages.some(current => samePage(page, current)));
    }
    function observePages(data) {
      const changed = selectionIdentity !== null && selectionIdentity !== data.identity;
      if (changed) {
        pageListDirty = true;
        if (selection.present || data.selection.present) { manualOverride = false; resetPageChoices = true; }
        if (snapshot.length || drafts.length || analyzing) clearReview("The question pages changed. Review the selection and analyze again.");
      }
      if (snapshot.length && !snapshotMatches(data)) {
        clearReview("A selected answer image changed. Review the selection and analyze again."); lastError = "stale_pages";
      }
      if (pageChoices.length !== data.pages.length || pageChoices.some((choice, index) => !samePage(choice.page, data.pages[index]) || choice.page.autoSelected !== data.pages[index]?.autoSelected)) pageListDirty = true;
      selectionIdentity = data.identity; selection = data.selection;
      return data;
    }
    function liveContextCurrent() { return contextCurrent() && snapshotMatches(safePages()); }
    function selectedPages() {
      if (resetPageChoices) return [];
      return pageChoices.filter(choice => choice.checked && pageIsCurrent(choice.page)).map(choice => ({ ...choice.page }));
    }
    function notifySelection() { try { onSelectionChange(selectedPages()); } catch {} }
    function scanPages(refreshAfter = true, data = null) {
      pageListDirty = true;
      if (operationLocked() || scanningPages) { if (refreshAfter && !scanningPages) refresh(); return; }
      data = data || observePages(safePages());
      scanningPages = true;
      const initial = !pageListInitialized;
      const old = new Map(pageChoices.map(choice => [choice.page.id, { source: choice.page.source, pageURL: choice.page.pageURL, checked: choice.checked }]));
      const values = data.pages; pageChoices = []; $("pages").replaceChildren();
      for (const page of values) {
        const row = create("div", undefined, "cm-grade-page-row"), label = create("label"), checkbox = create("input"), text = create("span"), viewButton = create("button", "View page");
        checkbox.type = "checkbox"; checkbox.id = `cm-grade-page-${page.id}`;
        const previous = old.get(page.id);
        checkbox.checked = selection.available && !manualOverride ? page.autoSelected
          : !resetPageChoices && previous && previous.source === page.source && previous.pageURL === page.pageURL ? previous.checked
          : !selection.present && initial && (page.selected || values.length === 1);
        const width = page.element.naturalWidth || Math.round(page.element.getBoundingClientRect().width);
        const height = page.element.naturalHeight || Math.round(page.element.getBoundingClientRect().height);
        text.textContent = `Page ${page.id.replace(/^p/, "")} · ${width} × ${height}${selection.available ? page.autoSelected ? " · current question" : " · dimmed" : ""}`;
        viewButton.id = `cm-grade-view-${page.id}`; viewButton.type = "button";
        viewButton.setAttribute("aria-label", `View page ${page.id.replace(/^p/, "")}`);
        label.append(checkbox, text); row.append(label, viewButton); $("pages").append(row);
        const choice = { page, checkbox, viewButton, checked: checkbox.checked }; pageChoices.push(choice);
        checkbox.onchange = event => {
          if (!trusted(event) || operationLocked() || !pageIsCurrent(page)) { checkbox.checked = choice.checked; return; }
          refresh();
          if (!pageChoices.includes(choice)) { checkbox.checked = choice.checked; return; }
          manualOverride = true;
          choice.checked = checkbox.checked;
          notifySelection();
          if (drafts.length || snapshot.length) clearReview("Page selection changed. Analyze the selected pages again.");
          refresh();
        };
        viewButton.onclick = event => {
          if (!trusted(event) || operationLocked() || !pageIsCurrent(page)) return;
          refresh(); if (!pageChoices.includes(choice)) return;
          page.element.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
          say(`Showing page ${page.id.replace(/^p/, "")}. Its analysis checkbox is unchanged.`);
        };
      }
      if (!values.length) $("pages").append(create("p", "No loaded answer images found. Scroll to the answer and refresh the list."));
      pageListInitialized = true; pageListDirty = false; scanningPages = false; resetPageChoices = false;
      notifySelection(); if (refreshAfter) refresh();
    }
    function showProvisionalLocation() {
      const row = provisional[provisionalIndex];
      if (!row || !analyzing || !liveContextCurrent() || !validBox(row.box)) return;
      const page = snapshot.find(item => item.id === row.page_id);
      if (!pageIsCurrent(page)) return;
      const currentPreview = { pageId: row.page_id, box: copyBox(row.box) }; preview = currentPreview;
      const isCurrent = () => analyzing && !disposed && !paused && preview === currentPreview && liveContextCurrent();
      try {
        if (globalThis.__CMRevealPreview?.(page.element, currentPreview.box, {panel: shadow.getElementById("panel"), onScroll: () => { if (isCurrent()) drawPreview(); }, isCurrent}) && isCurrent()) { drawPreview(); return; }
      } catch {}
      if (preview === currentPreview) { preview = null; boxOverlay.hidden = true; }
    }
    function renderProvisional(reveal = false) {
      const row = provisional[provisionalIndex];
      $("provisional").hidden = !analyzing || !row;
      if (!row || !analyzing) return;
      const definition = rubric.criteria.find(item => item.id === row.id);
      const labels = {correct: "Correct or equivalent result", independent_error: "Potential originating mistake", propagated: "Potential propagated error", uncertain: "Needs review"};
      setText($("provisional-title"), `${definition.label} · analysis continues`);
      setText($("provisional-text"), `${labels[row.status]}\n${row.transcription || "No reliable transcription."}\n${row.explanation || ""}`);
      const points = ["correct", "propagated"].includes(row.status) ? `${definition.max_points} / ${definition.max_points} (provisional)` : `Pending error validation / ${definition.max_points}`;
      setText($("provisional-points"), `Suggested points: ${points}`);
      const remaining = rubric.criteria.length - provisional.length;
      setText($("provisional-progress"), `${provisionalIndex + 1} / ${provisional.length} available (${rubric.criteria.length} total) · ${remaining} pending`);
      $("provisional-preview").disabled = !validBox(row.box);
      renderProvisionalDock();
      if (reveal) { revealCard($("provisional")); preview = null; boxOverlay.hidden = true; showProvisionalLocation(); }
    }
    function renderProvisionalDock() {
      if (!analyzing || !provisional[provisionalIndex] || !contextCurrent()) return false;
      $("navigation").hidden = false;
      if (actionDock) actionDock.hidden = false;
      $("previous").disabled = provisionalIndex === 0;
      $("next").disabled = provisionalIndex >= provisional.length - 1;
      $("approve").disabled = true;
      setText($("progress"), `${provisionalIndex + 1} / ${rubric.criteria.length} · ${provisional.length} ready`);
      setText($("approve"), "Analyzing… approval pending");
      return true;
    }
    function clearProvisional() {
      provisional = []; provisionalIndex = 0; $("provisional").hidden = true;
    }
    function clearReview(message) {
      epoch++; stamping = false; preview = null; boxOverlay.hidden = true; clearProvisional();
      snapshot = []; snapshotIdentity = ""; drafts = []; activeJudgment = -1; distinctErrors = 0; cards.clear();
      $("cards").replaceChildren(); $("notes").textContent = ""; $("statistics").textContent = "";
      phase = paused ? "paused" : "ready"; if (message) say(message);
    }
    async function runAnalysis(event) {
      if (!trusted(event) || operationLocked()) return;
      refresh();
      const pages = selectedPages();
      if (!pages.length || pages.length > 8 || new Set(pages.map(page => page.source)).size !== pages.length) {
        analysisFailure("invalid_pages"); refresh(); return;
      }
      clearReview(); snapshot = pages; snapshotIdentity = selectionIdentity; analyzing = true; phase = "analyzing"; lastError = null; lastAnalysisError = null;
      let validationStarted = false;
      const version = epoch; refresh();
      say(`Analyzing ${pages.length} selected page${pages.length === 1 ? "" : "s"}… No marks are being applied.`);
      try {
        if (disposed || paused || version !== epoch || !contextCurrent()) throw new Error("stale_pages");
        analysisRequests++; note("grading-analysis-requested");
        const mode = ["fast", "standard", "thorough"].includes($("mode").value) ? $("mode").value : "standard";
        const started = Date.now();
        let firstMs = null;
        const response = await analyze(pages.map(page => ({ ...page })), mode, rows => {
          if (disposed || paused || version !== epoch || !analyzing || !liveContextCurrent() || !Array.isArray(rows)) return;
          const previous = provisional[provisionalIndex]?.id, seen = new Set();
          const incoming = rows.filter(row => {
            if (!row || !rubric.criteria.some(c => c.id === row.id) || seen.has(row.id) || !allowedStatuses.has(row.status) || !smallText(row.transcription, 3000) || !smallText(row.explanation, 2000)) return false;
            if (!(pages.some(page => page.id === row.page_id) && validBox(row.box)) && !(row.status === "uncertain" && row.page_id === null && row.box === null)) return false;
            seen.add(row.id); return true;
          });
          if (!incoming.length) return;
          // Preserve rubric order and the visible row even if the provider emits out of order.
          const ordered = new Map(rubric.criteria.map((c, i) => [c.id, i]));
          incoming.sort((a, b) => ordered.get(a.id) - ordered.get(b.id));
          provisional = incoming;
          provisionalIndex = Math.max(0, incoming.findIndex(row => row.id === previous));
          if (firstMs === null) firstMs = Math.max(0, Date.now() - started);
          renderProvisional(!previous);
        });
        if (disposed || paused || version !== epoch) return;
        const lastProvisionalId = provisional[provisionalIndex]?.id;
        clearProvisional(); preview = null; boxOverlay.hidden = true;
        if (!liveContextCurrent()) throw new Error("stale_pages");
        if (response?.status !== "ok") {
          const code = response?.status === "error" ? response.code : response?.status;
          analysisFailure(code, response?.diagnostics); return;
        }
        validationStarted = true;
        const validated = validateAnalysis(response.analysis, pages, rubric);
        $("statistics").textContent = formatStatistics({...response.statistics, ...(firstMs === null ? {} : {first_judgement_ms: firstMs})}, Math.max(0, Date.now() - started));
        distinctErrors = validated.errorCount;
        drafts = [...(rubric.base_points ? [{ id: "base", label: "Base point", maximum: rubric.base_points, points: String(rubric.base_points), comment: `Base credit: ${rubric.base_points} point(s).`, evidence: `Included in your ${rubric.total_points}-point rubric.`, explanation: "", status: "correct", needsReview: false, originErrorCount: 0, pageId: null, box: null }] : []), ...validated.drafts];
        $("notes").textContent = validated.reviewNotes.length ? "Review notes\n" + validated.reviewNotes.join("\n") : "";
        analysisCompleted++; phase = "review"; lastError = null; note("grading-analysis-completed");
        renderCards(); activeJudgment = drafts.findIndex(draft => draft.id === lastProvisionalId);
        if (activeJudgment < 0) activeJudgment = drafts.findIndex(draft => draft.id !== "base");
      } catch (error) {
        if (disposed || paused || version !== epoch) return;
        const stale = error?.message === "stale_pages";
        analysisFailure(stale ? "stale_pages" : validationStarted ? "invalid_analysis" : "analysis_failed", validationStarted ? { stage: "analysis_validation" } : null);
      } finally {
        analyzing = false;
        if (!disposed) {
          clearProvisional();
          if (phase !== "review") { preview = null; boxOverlay.hidden = true; }
          refresh();
          if (version === epoch && phase === "review" && activeJudgment >= 0) previewActiveJudgment();
        }
      }
    }
    function drawPreview() {
      if (!preview || disposed || paused || !liveContextCurrent()) { boxOverlay.hidden = true; return; }
      const page = snapshot.find(item => item.id === preview.pageId);
      if (!pageIsCurrent(page) || !validBox(preview.box)) { boxOverlay.hidden = true; return; }
      const rect = page.element.getBoundingClientRect(), box = preview.box;
      Object.assign(boxOverlay.style, { left: `${rect.left + rect.width * box.x}px`, top: `${rect.top + rect.height * box.y}px`, width: `${rect.width * box.width}px`, height: `${rect.height * box.height}px` });
      boxOverlay.hidden = false;
    }
    function showPreview(draft, event) {
      if (!trusted(event)) return;
      previewJudgment(draft);
    }
    function previewJudgment(draft) {
      if (operationLocked()) return;
      refresh();
      if (!contextCurrent() || drafts[activeJudgment] !== draft || !validBox(draft.box)) return;
      const page = snapshot.find(item => item.id === draft.pageId);
      if (!pageIsCurrent(page)) return;
      const currentPreview = { pageId: draft.pageId, box: copyBox(draft.box) };
      preview = currentPreview;
      const isCurrent = () => {
        if (preview !== currentPreview) return false;
        const current = !disposed && !paused && liveContextCurrent();
        if (!current && preview === currentPreview) boxOverlay.hidden = true;
        return current;
      };
      let revealed = false;
      try {
        revealed = typeof globalThis.__CMRevealPreview === "function" && globalThis.__CMRevealPreview(page.element, currentPreview.box, {
          panel: shadow.getElementById("panel"), onScroll: () => { if (isCurrent()) drawPreview(); }, isCurrent
        }) === true;
      } catch {}
      if (!revealed || !isCurrent()) {
        if (preview === currentPreview) { preview = null; boxOverlay.hidden = true; }
        say("The formula location could not be brought into view. Check the current answer page and try Preview location again."); return;
      }
      drawPreview();
      say(`The blue box highlights the evidence for ${draft.label} on page ${draft.pageId.replace(/^p/, "")}.`);
    }
    function previewActiveJudgment() {
      preview = null; boxOverlay.hidden = true;
      const draft = drafts[activeJudgment];
      if (!draft || operationLocked() || !contextCurrent()) return;
      revealCard(cards.get(draft.id)?.card);
      if (validBox(draft.box) && snapshot.some(page => page.id === draft.pageId)) previewJudgment(draft);
      else say(`No reliable location for ${draft.label}. Review the answer manually.`);
      const page = approvalPage(draft);
      const record = page && stampHistory.get(stampKey(draft, page));
      if (record?.state === "pending") say(manualMessage(record, "manual"));
      if (record?.state === "sent") say("Checkmark gesture sent previously; native stamp not independently verified. Inspect the answer if needed. No second stamp will be sent.");
      if (record?.state === "tool_required") say(toolMessage(record.kind));
    }
    function navigateJudgment(event, direction) {
      if (!trusted(event)) return;
      if (analyzing) {
        if (disposed || paused || stamping || !liveContextCurrent()) return;
        const next = provisionalIndex + direction;
        if (next < 0 || next >= provisional.length) return;
        provisionalIndex = next; renderProvisional(true); return;
      }
      if (operationLocked()) return;
      refresh();
      const next = activeJudgment + direction;
      if (!contextCurrent() || activeJudgment < 0 || !drafts[next] || drafts[next].id === "base") return;
      activeJudgment = next;
      preview = null; boxOverlay.hidden = true;
      refresh();
      previewActiveJudgment();
    }
    function stampKey(draft, page) {
      return JSON.stringify([page.pageURL, page.source, draft.id]);
    }
    function approvalPage(draft) {
      if (!draft || draft.id === "base") return null;
      const page = snapshot.find(item => item.id === draft.pageId) || (!validBox(draft.box) ? snapshot[0] : null);
      return pageIsCurrent(page) ? page : null;
    }
    function approvalKind(draft) {
      const value = draft && pointValue(draft.points, draft.maximum);
      return value == null ? null : value === draft.maximum ? "checkmark" : "comment";
    }
    function toolMessage(kind) { return `Select Crowdmark’s native ${kind === "checkmark" ? "checkmark (C)" : "speech-bubble Comment"} tool yourself, then click Place with selected tool. Do not place the annotation manually yet.`; }
    function manualMessage(record, status) {
      const prefix = status === "unverified" ? "Placement was attempted but could not be verified. Do not duplicate it. " : status === "existing" ? "A nearby annotation already exists. Verify it belongs to this result. " : "Automatic placement is unavailable here. ";
      return record.kind === "checkmark"
        ? prefix + "Verify that a native checkmark is present; if missing, use Crowdmark’s C tool to place it. Then click Confirm ✓ & Next."
        : prefix + `Verify the native comment text and its ${record.deduction} points. If missing, use Crowdmark’s Comment tool at the relevant working, paste the comment shown in this card and enter ${record.deduction} in its points field before saving. Then click Confirm comment & Next.`;
    }
    function finishApproval(key, record, state = "confirmed") {
      record.state = state; stampHistory.set(key, record);
      if (activeJudgment < drafts.length - 1) {
        activeJudgment++; preview = null; boxOverlay.hidden = true;
        refresh(); previewActiveJudgment();
      } else { refresh(); say(state === "sent" ? "Checkmark gesture sent; verify unconfirmed stamps if needed. All judgment cards have been reached." : "Annotation confirmed. All judgment cards have been reached; verify Crowdmark’s automatic score against the suggested total."); }
    }
    async function approveJudgment(event) {
      if (!trusted(event) || operationLocked()) return;
      refresh();
      const draft = drafts[activeJudgment], page = approvalPage(draft);
      if (!page || !contextCurrent() || !liveContextCurrent()) return;
      const key = stampKey(draft, page), previous = stampHistory.get(key);
      if (previous && previous.state !== "tool_required") { finishApproval(key, previous, previous.state === "sent" ? "sent" : "confirmed"); return; }
      const kind = approvalKind(draft);
      if (!kind || (kind === "comment" && !draft.annotationComment?.trim())) return;
      const manualTool = previous?.state === "tool_required";
      const approvedPoints = pointValue(draft.points, draft.maximum);
      const record = { state: "pending", kind, approvedPoints, deduction: kind === "comment" ? approvedPoints - draft.maximum : 0, text: kind === "comment" ? draft.annotationComment.trim() : "" };
      const located = validBox(draft.box) && draft.pageId === page.id;
      if (located) previewJudgment(draft);
      if (!contextCurrent() || !liveContextCurrent()) return;
      stampHistory.set(key, record);
      if (!located || !preview || boxOverlay.hidden) { refresh(); say(manualMessage(record, "manual")); return; }
      const version = epoch;
      const isCurrent = () => !disposed && !paused && version === epoch && stamping && drafts[activeJudgment] === draft && liveContextCurrent() && pageIsCurrent(page);
      stamping = true; refresh();
      say(`Attempting one native ${kind}. Do not navigate until the attempt finishes.`);
      const savedBodyScroll = panelBody?.scrollTop;
      let result;
      try {
        const options = { panel: shadow.getElementById("panel"), isCurrent, manualTool, deduction: record.deduction };
        result = kind === "checkmark" ? await globalThis.__CMPlaceCheckmark?.(page.element, copyBox(draft.box), options)
          : await globalThis.__CMPlaceComment?.(page.element, copyBox(draft.box), record.text, options);
      } catch { result = { status: "unverified" }; }
      // The native adapters briefly hide the panel to expose the annotation layer.
      // Safari can reset its scroll position when it is shown again.
      if (!disposed && version === epoch && panelBody && Number.isFinite(savedBodyScroll)) panelBody.scrollTop = savedBodyScroll;
      if (!isCurrent()) { if (version === epoch) { stamping = false; refresh(); } return; }
      stamping = false;
      if (result?.status === "visible") { finishApproval(key, record); return; }
      if (kind === "checkmark" && result?.status === "sent") { finishApproval(key, record, "sent"); return; }
      if (result?.status === "tool_required") { record.state = "tool_required"; refresh(); say(toolMessage(kind)); return; }
      refresh(); say(manualMessage(record, result?.status));
    }
    function renderCards() {
      cards.clear(); $("cards").replaceChildren();
      for (const draft of drafts) {
        const page = approvalPage(draft);
        const existing = page && stampHistory.get(stampKey(draft, page));
        if (existing) draft.points = String(existing.approvedPoints);
        const card = create("section", undefined, "cm-grade-card"); card.id = `cm-grade-card-${draft.id}`; card.hidden = true;
        const title = create("h4", `${draft.label} · ${draft.maximum} point${draft.maximum === 1 ? "" : "s"}`);
        const state = create("p"), evidence = create("p", draft.id === "base" ? draft.evidence : draft.evidence ? `Read from the answer: ${draft.evidence}` : "No reliable formula transcription.");
        const judgment = create("p", `Judgment: ${draft.comment}`), explanation = create("p", draft.explanation ? `Explanation: ${draft.explanation}` : "");
        judgment.id = `cm-grade-judgment-${draft.id}`;
        const pointsLabel = create("label", "Suggested points "), points = create("input", undefined, "cm-grade-score-input");
        points.id = `cm-grade-points-${draft.id}`; points.type = "number"; points.min = "0"; points.max = String(draft.maximum); points.step = "1"; points.value = draft.points;
        points.setAttribute("aria-label", `${draft.label}: suggested points out of ${draft.maximum}; approval applies any deduction`);
        pointsLabel.append(points, create("span", ` / ${draft.maximum}`));
        card.append(title, state, judgment, evidence); if (draft.explanation) card.append(explanation);
        card.append(pointsLabel);
        // The default is the student-facing judgement, not the full reasoning transcript.
        // If a grader reduces an AI full-credit result, require a new explanation.
        draft.annotationComment = existing?.kind === "comment" ? existing.text : ["correct", "propagated"].includes(draft.status) ? "" : draft.comment;
        const commentLabel = create("label", "Comment to place (editable) ");
        const commentInput = create("textarea"); commentInput.id = `cm-grade-feedback-${draft.id}`;
        commentInput.value = draft.annotationComment; commentInput.maxLength = 4000; commentInput.rows = 3;
        commentInput.style.cssText = "display:block;width:100%;box-sizing:border-box;resize:vertical";
        const deductionLabel = create("span"); deductionLabel.id = `cm-grade-deduction-${draft.id}`;
        commentLabel.append(deductionLabel, commentInput); card.append(commentLabel);
        commentInput.oninput = event => {
          if (!trusted(event) || operationLocked() || !contextCurrent() || drafts[activeJudgment] !== draft || commentInput.disabled) { commentInput.value = draft.annotationComment; return; }
          draft.annotationComment = commentInput.value.slice(0, 4000); refresh();
        };
        let previewButton = null;
        if (draft.id !== "base" && validBox(draft.box) && snapshot.some(page => page.id === draft.pageId)) {
          const actions = create("div", undefined, "cm-grade-actions");
          previewButton = create("button", "Preview location"); previewButton.type = "button"; previewButton.id = `cm-grade-preview-${draft.id}`;
          previewButton.setAttribute("aria-label", `${draft.label}: preview evidence on page ${draft.pageId.replace(/^p/, "")}`);
          previewButton.onclick = event => showPreview(draft, event);
          actions.append(previewButton); card.append(actions);
        } else if (draft.id !== "base") card.append(create("p", "Location not identified. Review the answer manually.", "cm-grade-review"));
        $("cards").append(card); cards.set(draft.id, { card, state, points, previewButton, commentLabel, commentInput, deductionLabel });
        points.oninput = event => {
          if (!trusted(event) || operationLocked() || points.disabled || draft.id === "base") { points.value = draft.points; return; }
          refresh();
          if (!contextCurrent() || drafts[activeJudgment] !== draft) { points.value = draft.points; return; }
          draft.points = points.value; refresh();
        };
      }
    }
    function refresh() {
      if (disposed) return;
      const data = observePages(safePages());
      if (snapshot.length && !contextCurrent()) { clearReview("The answer image or page changed. Select and analyze the current question again."); lastError = "stale_pages"; pageListDirty = true; }
      if (pageChoices.some(choice => !pageIsCurrent(choice.page))) pageListDirty = true;
      if (pageListDirty && !operationLocked() && !scanningPages) scanPages(false, data);
      const selectionDisabled = operationLocked(), selectedCount = selectedPages().length;
      $("mode").disabled = selectionDisabled;
      $("rescan").disabled = selectionDisabled; $("analyze").disabled = selectionDisabled || !selectedCount || selectedCount > 8;
      $("auto").disabled = selectionDisabled || !selection.available || !manualOverride;
      setText($("selection-status"), selection.available && !manualOverride
        ? `Automatic selection: ${selection.selected_count} question page${selection.selected_count === 1 ? "" : "s"}${selection.dimmed_count ? `; ${selection.dimmed_count} dimmed page${selection.dimmed_count === 1 ? "" : "s"} excluded` : ""}. Check the selection before analyzing.`
        : selection.available ? "Manual selection. Use Auto-select question pages to restore Crowdmark's highlighted group."
        : "Manual selection: a distinct question group was not detected. Check the pages belonging to this answer.");
      setText($("analyze"), analyzing ? "Analyzing…" : `Analyze ${selectedCount || "selected"} page${selectedCount === 1 ? "" : "s"}`);
      for (const choice of pageChoices) { choice.checkbox.disabled = selectionDisabled; choice.viewButton.disabled = selectionDisabled; }
      if (!drafts.length) setText($("summary"), "");
      else {
        const score = proposedScore(drafts, rubric.total_points);
        const unverified = drafts.filter(draft => {
          const page = approvalPage(draft);
          return page && stampHistory.get(stampKey(draft, page))?.state === "sent";
        }).map(draft => draft.label);
        const warning = unverified.length ? ` · Checkmarks sent but not verified: ${unverified.join(", ")}` : "";
        setText($("summary"), (score.total === null
          ? `Suggested total: pending ${score.unresolved} review${score.unresolved === 1 ? "" : "s"} · ${score.knownPoints} points suggested so far · verify Crowdmark score`
          : `Suggested total: ${score.total}/${score.maximum} · verify Crowdmark score`) + warning);
      }
      const first = drafts.findIndex(draft => draft.id !== "base");
      const hasJudgments = first >= 0 && activeJudgment >= first && activeJudgment < drafts.length;
      $("navigation").hidden = !hasJudgments;
      if (actionDock) actionDock.hidden = !hasJudgments;
      $("previous").disabled = selectionDisabled || !hasJudgments || !contextCurrent() || activeJudgment <= first;
      $("next").disabled = selectionDisabled || !hasJudgments || !contextCurrent() || activeJudgment >= drafts.length - 1;
      const activeDraft = drafts[activeJudgment], stampPage = approvalPage(activeDraft);
      const record = stampPage && stampHistory.get(stampKey(activeDraft, stampPage));
      const kind = record?.kind || approvalKind(activeDraft);
      $("approve").disabled = selectionDisabled || !hasJudgments || !contextCurrent() || !stampPage || (!record && (!kind || (kind === "comment" && !activeDraft.annotationComment?.trim())));
      setText($("approve"), stamping ? `Placing ${kind}…` : record?.state === "tool_required" ? "Place with selected tool" : record?.state === "pending" ? (kind === "checkmark" ? "Confirm ✓ & Next" : "Confirm comment & Next") : record?.state === "sent" ? "Checkmark sent · Next" : record?.state === "confirmed" ? "Already confirmed · Next" : kind === "comment" ? "Comment & Next" : "✓ Approve & Next");
      setText($("progress"), hasJudgments ? `${activeJudgment - first + 1} / ${drafts.length - first}` : "");
      for (const draft of drafts) {
        const card = cards.get(draft.id); if (!card) continue;
        const value = pointValue(draft.points, draft.maximum);
        const active = drafts[activeJudgment] === draft;
        card.card.hidden = !active;
        card.points.disabled = selectionDisabled || !active || draft.id === "base" || !contextCurrent() || Boolean(record);
        const showComment = active && kind === "comment";
        card.commentLabel.hidden = !showComment;
        setText(card.deductionLabel, showComment ? ` · Crowdmark points: ${record?.deduction ?? (value - draft.maximum)}` : "");
        card.commentInput.disabled = selectionDisabled || !showComment || !contextCurrent() || Boolean(record);
        if (showComment && record?.text) card.commentInput.value = record.text;
        if (card.previewButton) card.previewButton.disabled = selectionDisabled || !active || !contextCurrent();
        card.state.className = draft.needsReview || value === null ? "cm-grade-review" : "cm-grade-success";
        setText(card.state, draft.id === "base" ? "Fixed base point."
          : value === null ? `Needs your review and suggested points${draft.status === "uncertain" ? "; the evidence is uncertain" : ""}.`
          : draft.status === "uncertain" ? "Uncertain judgment: proofread the evidence and your suggested points."
          : draft.status === "propagated" ? "Earlier error carried forward; no new deduction."
          : draft.needsReview ? `${draft.originErrorCount} independent mistake${draft.originErrorCount === 1 ? "" : "s"} identified: proofread the evidence and suggested points.`
          : "Correct or equivalent result identified.");
      }
      renderProvisionalDock();
      drawPreview();
    }
    function invalidate(reason) {
      if (disposed) return;
      pageListDirty = true;
      clearReview(reason === "pause" ? "Review paused. Select and analyze the answer again after resuming." : "The question context changed. Select its pages and analyze again."); refresh();
    }
    function pause(value) { paused = Boolean(value); invalidate("pause"); if (!paused) say("Select the answer pages to continue."); }
    function destroy() {
      if (disposed) return;
      disposed = true; epoch++; listeners.forEach(remove => remove()); boxOverlay.remove();
      if (actionDock) { $("navigation")?.remove(); actionDock.hidden = true; }
      mount.replaceChildren();
      snapshot = []; drafts = []; pageChoices = []; cards.clear(); stampHistory.clear(); phase = "destroyed";
    }
    function report() {
      return { available: true, mode: "review_with_annotations", native_writes_enabled: typeof globalThis.__CMPlaceCheckmark === "function" || typeof globalThis.__CMPlaceComment === "function", checkmarks_confirmed: [...stampHistory.values()].filter(value => value.state === "confirmed" && value.kind === "checkmark").length, checkmarks_sent_unverified: [...stampHistory.values()].filter(value => value.state === "sent" && value.kind === "checkmark").length, comments_confirmed: [...stampHistory.values()].filter(value => value.state === "confirmed" && value.kind === "comment").length, phase, rubric_total: rubric.total_points, base_points: rubric.base_points,
        page_list_initialized: pageListInitialized, page_list_refresh_pending: pageListDirty,
        selection_lock_reason: operationLockReason(),
        selection_mode: selection.available && !manualOverride ? "automatic" : "manual", automatic_selection_available: selection.available,
        automatic_selection_reason: selection.reason, automatic_page_count: selection.selected_count, dimmed_page_count: selection.dimmed_count,
        selected_page_count: selectedPages().length, analysis_requests: analysisRequests, analysis_completed: analysisCompleted,
        proposal_count: drafts.length, independent_error_count: distinctErrors,
        review_count: drafts.filter(draft => draft.needsReview || pointValue(draft.points, draft.maximum) === null).length,
        context_current: contextCurrent(), analyzing, paused, last_error: lastError, errors: [...errors],
        last_analysis_error: lastAnalysisError ? { code: lastAnalysisError.code, diagnostics: errorContract.safeDiagnostics(lastAnalysisError.diagnostics) } : null,
        ai_output_included_in_report: false };
    }
    $("rescan").onclick = event => { if (trusted(event)) scanPages(); };
    $("auto").onclick = event => {
      if (!trusted(event) || operationLocked()) return;
      refresh(); if (!selection.available || !manualOverride) return;
      manualOverride = false; resetPageChoices = true;
      clearReview("Automatic question-page selection restored. Review the selected pages, then analyze."); scanPages();
    };
    $("provisional-preview").onclick = event => { if (trusted(event)) showProvisionalLocation(); };
    $("analyze").onclick = runAnalysis;
    $("previous").onclick = event => navigateJudgment(event, -1);
    $("next").onclick = event => navigateJudgment(event, 1);
    $("approve").onclick = approveJudgment;
    // Use the real trusted key event, not button.click() (which is untrusted).
    // Capture before the panel's shadow-root bubbling guard and page shortcuts.
    const isSpace = event => event.key === " " || event.key === "Spacebar" || event.code === "Space";
    const isQ = event => event.key === "q" || event.key === "Q";
    const navigationKey = event => /^[np]$/i.test(event.key || "") ? event.key.toLowerCase() : null;
    const consumeShortcut = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    function editingTarget(event) {
      const path = event.composedPath?.() || [event.target];
      return [...path, shadow.activeElement, document.activeElement].some(el => el && (
        el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || "") ||
        el.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"],[role="spinbutton"],[role="dialog"],[aria-modal="true"]')
      ));
    }
    function analysisKeyDown(event) {
      if (!event.isTrusted || !isQ(event)) return;
      if (analysisQHeld) { consumeShortcut(event); return; }
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || editingTarget(event)) return;
      const panel = shadow.getElementById("panel"), button = $("analyze");
      if (operationLocked() || !panel || panel.hidden || !button || button.disabled) return;
      analysisQHeld = true;
      consumeShortcut(event);
      return runAnalysis(event);
    }
    function approvalKeyDown(event) {
      if (!event.isTrusted || !isSpace(event)) return;
      if (approvalSpaceHeld) { consumeShortcut(event); return; }
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || editingTarget(event)) return;
      const panel = shadow.getElementById("panel"), button = $("approve");
      if (operationLocked() || !panel || panel.hidden || !button || button.disabled || $("navigation").hidden || actionDock?.hidden || !contextCurrent()) return;
      approvalSpaceHeld = true;
      consumeShortcut(event);
      return approveJudgment(event);
    }
    function approvalKeyUp(event) {
      if (event.isTrusted && isSpace(event) && approvalSpaceHeld) {
        approvalSpaceHeld = false; consumeShortcut(event);
      }
    }
    function navigationKeyDown(event) {
      const key = navigationKey(event);
      if (!event.isTrusted || !key) return;
      if (navigationKeysHeld.has(key)) { consumeShortcut(event); return; }
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || editingTarget(event)) return;
      const panel = shadow.getElementById("panel");
      if (!panel || panel.hidden || disposed || paused || stamping) return;
      const direction = key === "n" ? 1 : -1;
      if (analyzing) {
        const button = $(direction > 0 ? "next" : "previous");
        if ($("provisional").hidden || !button || button.disabled || !liveContextCurrent()) return;
        navigationKeysHeld.add(key); consumeShortcut(event);
        return navigateJudgment(event, direction);
      }
      const button = $(direction > 0 ? "next" : "previous");
      if (operationLocked() || $("navigation").hidden || actionDock?.hidden || !button || button.disabled || !contextCurrent()) return;
      navigationKeysHeld.add(key); consumeShortcut(event);
      return navigateJudgment(event, direction);
    }
    listen(window, "keydown", event => navigationKey(event) ? navigationKeyDown(event) : isQ(event) ? analysisKeyDown(event) : approvalKeyDown(event), true);
    listen(window, "keyup", event => {
      if (event.isTrusted && navigationKeysHeld.has(navigationKey(event))) {
        navigationKeysHeld.delete(navigationKey(event)); consumeShortcut(event);
      } else if (event.isTrusted && isQ(event) && analysisQHeld) {
        analysisQHeld = false; consumeShortcut(event);
      } else approvalKeyUp(event);
    }, true);
    listen(window, "keypress", event => {
      if (event.isTrusted && ((isSpace(event) && approvalSpaceHeld) || (isQ(event) && analysisQHeld) || navigationKeysHeld.has(navigationKey(event)))) consumeShortcut(event);
    }, true);
    listen(window, "blur", () => { approvalSpaceHeld = false; analysisQHeld = false; navigationKeysHeld.clear(); });
    listen(window, "scroll", drawPreview, true); listen(window, "resize", drawPreview);
    refresh();
    return { invalidate, pause, destroy, refresh, report, selectedPages };
  };
})();
