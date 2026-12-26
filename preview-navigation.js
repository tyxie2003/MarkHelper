(() => {
  "use strict";

  // Scroll only: this helper never creates marks, edits fields, or dispatches input.
  // Coordinates are rendered image fractions, so a formula near the bottom of a
  // very tall page is the target, rather than the top of the page image.
  let generation = 0;
  const finite = Number.isFinite;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const validBox = box => box && ["x", "y", "width", "height"].every(key => finite(box[key])) &&
    box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 &&
    box.x + box.width <= 1.000001 && box.y + box.height <= 1.000001;
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  const positive = box => box && [box.left, box.top, box.right, box.bottom].every(finite) && box.width > 0 && box.height > 0;
  const overlap = (a, b) => rect(Math.max(a.left, b.left), Math.max(a.top, b.top), Math.min(a.right, b.right), Math.min(a.bottom, b.bottom));
  const area = box => Math.max(0, box.width) * Math.max(0, box.height);
  const move = (box, x, y) => rect(box.left + x, box.top + y, box.right + x, box.bottom + y);
  const source = image => image.currentSrc || image.getAttribute?.("src") || image.src || "";
  const href = (doc, view) => String(doc.location?.href || view.location?.href || "");

  function bounds(element) {
    const value = element.getBoundingClientRect();
    return rect(value.left, value.top, value.left + value.width, value.top + value.height);
  }
  function evidence(image, box) {
    const page = bounds(image);
    if (!positive(page)) return null;
    return rect(page.left + page.width * box.x, page.top + page.height * box.y,
      page.left + page.width * (box.x + box.width), page.top + page.height * (box.y + box.height));
  }
  function styleOf(view, element) {
    try { return view.getComputedStyle?.(element) || {}; } catch (_) { return {}; }
  }
  function pixelPadding(value) {
    return typeof value === "string" && /^\d+(\.\d+)?(px)?$/.test(value.trim()) ? Number.parseFloat(value) : 0;
  }
  function inset(box, left, top, right, bottom) {
    // Keep a usable region even in a small scrollport or at a large zoom level.
    return rect(box.left + Math.min(left, box.width / 4), box.top + Math.min(top, box.height / 4),
      box.right - Math.min(right, box.width / 4), box.bottom - Math.min(bottom, box.height / 4));
  }
  function viewport(doc, view) {
    const visual = view.visualViewport;
    const width = visual?.width || view.innerWidth || doc.documentElement?.clientWidth;
    const height = visual?.height || view.innerHeight || doc.documentElement?.clientHeight;
    if (!finite(width) || !finite(height) || width <= 0 || height <= 0) return null;
    const left = finite(visual?.offsetLeft) ? visual.offsetLeft : 0;
    const top = finite(visual?.offsetTop) ? visual.offsetTop : 0;
    // Leave room for common sticky page headers and the blue outline.
    const style = styleOf(view, doc.scrollingElement || doc.documentElement);
    return inset(rect(left, top, left + width, top + height),
      Math.max(24, pixelPadding(style.scrollPaddingLeft)), Math.max(64, pixelPadding(style.scrollPaddingTop)),
      Math.max(24, pixelPadding(style.scrollPaddingRight)), Math.max(24, pixelPadding(style.scrollPaddingBottom)));
  }
  function scrollInfo(element, view) {
    const box = bounds(element), style = styleOf(view, element);
    const width = element.clientWidth, height = element.clientHeight;
    if (!positive(box) || !finite(width) || !finite(height) || width <= 0 || height <= 0) return null;
    const scaleX = element.offsetWidth > 0 ? box.width / element.offsetWidth : 1;
    const scaleY = element.offsetHeight > 0 ? box.height / element.offsetHeight : 1;
    const maxX = Math.max(0, (element.scrollWidth || width) - width);
    const maxY = Math.max(0, (element.scrollHeight || height) - height);
    const overflowX = style.overflowX || style.overflow || (maxX ? "auto" : "visible");
    const overflowY = style.overflowY || style.overflow || (maxY ? "auto" : "visible");
    const scrollable = value => /^(auto|scroll|overlay|hidden)$/.test(value);
    const clips = value => /^(auto|scroll|overlay|hidden|clip)$/.test(value);
    const left = box.left + (element.clientLeft || 0) * scaleX;
    const top = box.top + (element.clientTop || 0) * scaleY;
    const port = rect(left, top, left + width * scaleX, top + height * scaleY);
    const rtl = style.direction === "rtl";
    return {
      element, port, scaleX, scaleY, clipX: clips(overflowX), clipY: clips(overflowY),
      canX: maxX > 0 && scrollable(overflowX), canY: maxY > 0 && scrollable(overflowY),
      minX: rtl ? -maxX : 0, maxX: rtl ? 0 : maxX, maxY,
      x: finite(element.scrollLeft) ? element.scrollLeft : 0,
      y: finite(element.scrollTop) ? element.scrollTop : 0,
      usable: inset(port, Math.max(12, pixelPadding(style.scrollPaddingLeft)), Math.max(12, pixelPadding(style.scrollPaddingTop)),
        Math.max(12, pixelPadding(style.scrollPaddingRight)), Math.max(12, pixelPadding(style.scrollPaddingBottom)))
    };
  }
  function clippedPort(info, ancestors, index, doc, view) {
    let visible = info.usable;
    for (let i = index + 1; i < ancestors.length; i++) {
      const outer = scrollInfo(ancestors[i], view);
      if (!outer) continue;
      visible = rect(outer.clipX ? Math.max(visible.left, outer.port.left) : visible.left,
        outer.clipY ? Math.max(visible.top, outer.port.top) : visible.top,
        outer.clipX ? Math.min(visible.right, outer.port.right) : visible.right,
        outer.clipY ? Math.min(visible.bottom, outer.port.bottom) : visible.bottom);
    }
    visible = overlap(visible, viewport(doc, view));
    // An entirely offscreen scrollport must first place the evidence within
    // itself; its outer scroller or the document can then bring it onscreen.
    return positive(visible) ? visible : info.usable;
  }
  function panelBounds(panel) {
    if (!panel || panel.hidden || panel.isConnected === false || typeof panel.getBoundingClientRect !== "function") return null;
    const box = bounds(panel);
    return positive(box) ? rect(box.left - 8, box.top - 8, box.right + 8, box.bottom + 8) : null;
  }
  function destination(info, box, visible, panel) {
    const regions = [visible];
    if (panel && area(overlap(panel, visible))) {
      regions.push(rect(visible.left, visible.top, Math.min(visible.right, panel.left), visible.bottom),
        rect(Math.max(visible.left, panel.right), visible.top, visible.right, visible.bottom),
        rect(visible.left, visible.top, visible.right, Math.min(visible.bottom, panel.top)),
        rect(visible.left, Math.max(visible.top, panel.bottom), visible.right, visible.bottom));
    }
    // A currently visible box need not move. Also avoids successive correction
    // passes fighting over equally good positions in nested scroll containers.
    const candidates = [{ x: clamp(info.x, info.minX, info.maxX), y: clamp(info.y, 0, info.maxY) }];
    for (const region of regions.filter(positive)) {
      candidates.push({
        x: info.canX ? clamp(info.x + (box.left + box.width / 2 - region.left - region.width / 2) / info.scaleX, info.minX, info.maxX) : info.x,
        y: info.canY ? clamp(info.y + (box.top + box.height / 2 - region.top - region.height / 2) / info.scaleY, 0, info.maxY) : info.y
      });
    }
    let best = null;
    for (const candidate of candidates) {
      const shifted = move(box, -(candidate.x - info.x) * info.scaleX, -(candidate.y - info.y) * info.scaleY);
      const shown = overlap(shifted, visible);
      const exposure = area(shown);
      const score = exposure - (panel && positive(shown) ? area(overlap(shown, panel)) : 0);
      const distance = Math.abs(candidate.x - info.x) + Math.abs(candidate.y - info.y);
      if (!best || score > best.score + 0.01 || Math.abs(score - best.score) <= 0.01 &&
          (exposure > best.exposure + 0.01 || Math.abs(exposure - best.exposure) <= 0.01 && distance < best.distance)) {
        best = { ...candidate, score, exposure, distance };
      }
    }
    return best;
  }
  function consume(result) {
    // Newer implementations may return a promise; scrolling remains best effort.
    if (result && typeof result.catch === "function") result.catch(() => {});
  }
  function scrollElement(info, target) {
    if (Math.abs(target.x - info.x) < 0.5 && Math.abs(target.y - info.y) < 0.5) return;
    try {
      if (typeof info.element.scrollTo === "function") {
        consume(info.element.scrollTo({ left: target.x, top: target.y, behavior: "instant" }));
        return;
      }
    } catch (_) { /* Older implementations can still set scroll offsets. */ }
    try {
      if (info.canX) info.element.scrollLeft = target.x;
      if (info.canY) info.element.scrollTop = target.y;
    } catch (_) { /* A detached or unavailable scroller must not break preview. */ }
  }
  function scrollDocument(box, doc, view, panel) {
    const root = doc.scrollingElement || doc.documentElement;
    const width = view.innerWidth || doc.documentElement?.clientWidth || view.visualViewport?.width;
    const height = view.innerHeight || doc.documentElement?.clientHeight || view.visualViewport?.height;
    const visible = viewport(doc, view);
    if (!root || !positive(visible)) return;
    const nodes = [root, doc.documentElement, doc.body].filter(Boolean);
    const maxX = Math.max(0, ...nodes.map(node => (node.scrollWidth || 0) - width));
    const maxY = Math.max(0, ...nodes.map(node => (node.scrollHeight || 0) - height));
    const rtl = styleOf(view, root).direction === "rtl";
    const info = { element: root, scaleX: 1, scaleY: 1, canX: maxX > 0, canY: maxY > 0,
      minX: rtl ? -maxX : 0, maxX: rtl ? 0 : maxX, maxY,
      x: finite(view.scrollX) ? view.scrollX : root.scrollLeft || 0,
      y: finite(view.scrollY) ? view.scrollY : root.scrollTop || 0 };
    const target = destination(info, box, visible, panel);
    if (Math.abs(target.x - info.x) < 0.5 && Math.abs(target.y - info.y) < 0.5) return;
    try {
      if (typeof view.scrollTo === "function") {
        consume(view.scrollTo({ left: target.x, top: target.y, behavior: "instant" }));
        return;
      }
      if (typeof view.scrollBy === "function") {
        consume(view.scrollBy({ left: target.x - info.x, top: target.y - info.y, behavior: "instant" }));
        return;
      }
    } catch (_) { /* Fall back to the document's own scroll offsets. */ }
    scrollElement(info, target);
  }

  globalThis.__CMRevealPreview = (image, normalizedBox, options = {}) => {
    const request = ++generation;
    if (!image || image.isConnected === false || typeof image.getBoundingClientRect !== "function" || !validBox(normalizedBox)) return false;
    const doc = image.ownerDocument || globalThis.document;
    const view = doc?.defaultView || globalThis.window;
    if (!doc || !view) return false;
    const box = { ...normalizedBox };
    let originalSource, originalURL;
    try {
      originalSource = source(image); originalURL = href(doc, view);
      if (!positive(evidence(image, box)) || !positive(viewport(doc, view))) return false;
    } catch (_) { return false; }
    const current = () => {
      try {
        return request === generation && image.isConnected !== false && source(image) === originalSource && href(doc, view) === originalURL &&
          (typeof options.isCurrent !== "function" || options.isCurrent());
      } catch (_) { return false; }
    };
    const pass = () => {
      if (!current()) return false;
      try {
        const ancestors = [];
        for (let node = image.parentElement; node && ancestors.length < 100; node = node.parentElement) {
          if (node !== doc.scrollingElement && node !== doc.documentElement) ancestors.push(node);
        }
        for (let i = 0; i < ancestors.length; i++) {
          const info = scrollInfo(ancestors[i], view);
          if (!info || !info.canX && !info.canY) continue;
          const targetBox = evidence(image, box);
          if (!positive(targetBox)) return false;
          scrollElement(info, destination(info, targetBox, clippedPort(info, ancestors, i, doc, view), panelBounds(options.panel)));
        }
        const targetBox = evidence(image, box);
        if (!positive(targetBox)) return false;
        scrollDocument(targetBox, doc, view, panelBounds(options.panel));
        if (current() && typeof options.onScroll === "function") {
          try { options.onScroll(); } catch (_) { /* A redraw callback cannot break navigation. */ }
        }
        return true;
      } catch (_) { return false; }
    };
    if (!pass()) return false;
    // Two frames cover layout changes and nested scrolling, without a scroll
    // loop. A newer preview, question change, or pause cancels both corrections.
    let remaining = 2;
    const schedule = () => {
      if (!current() || typeof view.requestAnimationFrame !== "function" || remaining-- <= 0) return;
      try { view.requestAnimationFrame(() => { if (pass()) schedule(); }); } catch (_) { /* Optional correction only. */ }
    };
    schedule();
    return true;
  };
})();
