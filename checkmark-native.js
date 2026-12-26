(() => {
  "use strict";
  // Deliberately conservative DOM adapter. No private endpoints, shortcuts or
  // grade controls. A missing/ambiguous tool requires explicit user selection.
  const toolSelector = 'button,[role="button"],[role="radio"],[role="menuitemradio"],input[type="radio"]';
  const stampSelector = '[aria-label],[title],[data-annotation-type],[data-stamp-type]';
  const exactTool = /^(?:check[\s-]?mark(?:\s+(?:mode|stamp|tool))?|(?:stamp|add|place)\s+(?:a\s+)?check[\s-]?mark)(?:\s*(?:\(c\)|\[c\]|[-–:]\s*c))?$/i;
  const exactStamp = /^(?:check\s?mark(?:\s+(?:stamp|annotation))?|stamp\s+check\s?mark)$/i;
  const attr = (el, key) => el?.getAttribute?.(key) || "";
  const labels = el => [attr(el, "aria-label"), attr(el, "title"), attr(el, "data-tooltip"), el?.textContent?.trim() || ""];
  const visible = el => {
    if (!el?.isConnected || el.closest?.('[hidden],[aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0;
  };
  const selected = el => ["aria-pressed", "aria-checked", "aria-selected"].some(key => attr(el, key) === "true") ||
    ["active", "checked", "on", "selected"].includes(attr(el, "data-state")) || el.checked === true;
  // Crowdmark toolbars can expose the name on a nested SVG or use a CSS
  // active class instead of aria-pressed. Only accept checkmark-specific labels.
  const checkLabels = el => [...labels(el), attr(el, "data-title"), attr(el, "data-original-title"), attr(el, "data-tool"),
    ...Array.from(el.querySelectorAll?.('svg[aria-label],svg title,[data-icon],[title]') || []).flatMap(child => [...labels(child), attr(child, 'data-icon')])];
  const checkSelected = el => selected(el) || ["true", "1"].includes(attr(el, "data-active")) ||
    /(?:^|\s)(?:active|selected|is-active|is-selected)(?:\s|$)/.test(attr(el, "class"));
  const checkTools = doc => [...doc.querySelectorAll(toolSelector)].filter(el => visible(el) && !el.disabled && attr(el, 'aria-disabled') !== 'true' &&
    (checkLabels(el).some(s => exactTool.test(s.trim())) || /^(?:c|keyc)$/i.test(attr(el, 'aria-keyshortcuts').trim())));
  async function selectCheckmark(doc, view, current, manualTool) {
    const tools = checkTools(doc);
    if (tools.length === 1) {
      if (checkSelected(tools[0])) return 'ready';
      tools[0].click();
      // Tool selection can rerender the toolbar asynchronously in Safari.
      for (let i = 0; i < 5; i++) {
        if (!current()) return 'required';
        const updated = checkTools(doc);
        if (updated.length === 1 && checkSelected(updated[0])) return 'ready';
        if (i < 4) await new Promise(resolve => view.setTimeout(resolve, 100));
      }
    }
    if (manualTool) return globalThis.__CMSelectAnnotationTool('checkmark', doc, true);
    return 'required';
  }
  const inside = (r, x, y) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  const interactive = el => el?.closest?.('button,a,input,textarea,select,[contenteditable="true"],[role="button"],[role="link"],[role="menuitem"],[role="radio"]');
  function targetFor(image, box, panel, doc, view) {
    const r = image.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    const left = r.left + r.width * box.x, right = left + r.width * box.width;
    const top = r.top + r.height * box.y, bottom = top + r.height * box.height;
    const middleX = (left + right) / 2, middleY = (top + bottom) / 2;
    const candidates = [[right + 18, middleY], [left - 18, middleY], [middleX, bottom + 18], [middleX, top - 18]];
    for (const [x, y] of candidates) {
      if (!inside(r, x, y) || x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight ||
          (panel && !panel.hidden && inside(panel.getBoundingClientRect(), x, y))) continue;
      const hit = doc.elementsFromPoint?.(x, y)?.find(el => el !== panel?.getRootNode?.()?.host) || doc.elementFromPoint(x, y);
      if (!hit || interactive(hit)) continue;
      // The image or a geometrically aligned annotation layer in a wrapper
      // containing exactly this answer image, as in the supplied probe.
      if (hit !== image) {
        const aligned = el => { const a = el.getBoundingClientRect(); const t = Math.max(6, Math.min(16, Math.min(r.width,r.height)*.02)); return ["left","top","right","bottom"].every(k => Math.abs(a[k]-r[k])<=t); };
        if (!["DIV","SVG","CANVAS"].includes(hit.tagName) || !aligned(hit)) continue;
        let wrapper = hit;
        while (wrapper && wrapper !== doc.body && wrapper !== doc.documentElement && !wrapper.contains?.(image)) wrapper = wrapper.parentElement;
        if (!wrapper || wrapper === doc.body || wrapper === doc.documentElement || !aligned(wrapper) || wrapper.querySelectorAll('img').length !== 1 || wrapper.querySelectorAll('img')[0] !== image) continue;
      }
      return { hit, x, y };
    }
    return null;
  }
  function markers(doc, image, point) {
    let parent = image.parentElement;
    if (!parent) return new Set();
    const r0 = image.getBoundingClientRect();
    for (let candidate = parent.parentElement; candidate && candidate !== doc.body && candidate !== doc.documentElement; candidate = candidate.parentElement) {
      const r = candidate.getBoundingClientRect();
      const images = candidate.querySelectorAll('img');
      if (images.length !== 1 || images[0] !== image || !['left','top','right','bottom'].every(k => Math.abs(r[k]-r0[k]) <= 16)) break;
      parent = candidate;
    }
    return new Set([...parent.querySelectorAll(stampSelector)].filter(el => {
      if (el === image || interactive(el) || !visible(el)) return false;
      if (![attr(el, 'aria-label'), attr(el, 'title'), attr(el, 'data-annotation-type'), attr(el, 'data-stamp-type')].some(s => exactStamp.test(s.trim()))) return false;
      const r = el.getBoundingClientRect();
      return r.width <= 100 && r.height <= 100 && point.x >= r.left - 28 && point.x <= r.right + 28 && point.y >= r.top - 28 && point.y <= r.bottom + 28;
    }));
  }
  globalThis.__CMPlaceCheckmark = async (image, box, { panel, isCurrent, manualTool = false } = {}) => {
    let attempted = false, restorePanel = false;
    const current = () => image?.isConnected && typeof isCurrent === 'function' && isCurrent();
    try {
      const doc = image.ownerDocument, view = doc?.defaultView;
      if (!doc || !view || !current() || typeof doc.elementFromPoint !== 'function') return { status: 'manual' };
      if (panel?.isConnected && !panel.hidden) { panel.hidden = true; restorePanel = true; }
      // Do not change tools unless we can already identify a safe page hit.
      if (!targetFor(image, box, panel, doc, view)) return { status: 'manual' };
      const toolStatus = await selectCheckmark(doc, view, current, manualTool);
      if (toolStatus !== 'ready') return { status: 'tool_required' };
      if (!current()) return { status: 'manual' };
      const point = targetFor(image, box, panel, doc, view);
      if (!point || !current()) return { status: 'manual' };
      const before = markers(doc, image, point);
      if (before.size) return { status: 'existing' }; // do not place on an existing nearby mark
      // One native press/release gesture, not a decorative overlay. No retry
      // or additional click after pointer events, because that could double stamp.
      attempted = true;
      const init = { bubbles: true, cancelable: true, composed: true, view, button: 0, clientX: point.x, clientY: point.y, detail: 1 };
      if (typeof view.PointerEvent === "function") {
        const pointer = { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true };
        point.hit.dispatchEvent(new view.PointerEvent("pointerdown", {...pointer, buttons:1, pressure:.5}));
        if (!current() || !point.hit.isConnected) return {status:"unverified"};
        point.hit.dispatchEvent(new view.PointerEvent("pointerup", {...pointer, buttons:0, pressure:0}));
      } else point.hit.dispatchEvent(new view.MouseEvent("click", init));
      for (let i = 0; i < 3; i++) {
        if (!current()) return { status: 'unverified' };
        if ([...markers(doc, image, point)].some(mark => !before.has(mark))) return { status: 'visible' };
        if (i < 2) await new Promise(resolve => view.setTimeout(resolve, 150));
      }
      // Both gesture events completed on the current native answer layer.
      // Crowdmark may render an unlabeled stamp, so absence of a detectable
      // marker does not prove failure. Do not claim it was saved or retry.
      return { status: 'sent' };
    } catch (_) { return { status: attempted ? 'unverified' : 'manual' }; } finally { if (restorePanel) panel.hidden = false; }
  };
  globalThis.__CMSelectAnnotationTool = (kind, doc, manuallySelected = false) => {
    const pattern = kind === "comment" ? /^(?:comment(?:\s+(?:mode|tool))?|add\s+comment)(?:\s*\([a-z]\))?$/i : exactTool;
    const controls = [...doc.querySelectorAll(toolSelector)].filter(el => visible(el) && !el.disabled && attr(el, "aria-disabled") !== "true");
    const tools = controls.filter(el => labels(el).some(s => pattern.test(s.trim())));
    if (tools.length === 1) {
      if (!selected(tools[0])) tools[0].click();
      if (tools[0].isConnected && selected(tools[0])) return "ready";
    }
    // The supplied probe assumes the user explicitly activates the speech bubble.
    // Only allow that path after the separate UI instruction and second approval.
    // Never override an explicitly selected, recognizable opposite tool.
    const opposite = kind === "comment" ? exactTool : /^(?:comment(?:\s+(?:mode|tool))?|add\s+comment)(?:\s*\([a-z]\))?$/i;
    if (manuallySelected && !controls.some(el => selected(el) && labels(el).some(s => opposite.test(s.trim())))) return "ready";
    return "required";
  };
})();
