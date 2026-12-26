(() => {
  "use strict";
  // Native comment interaction ported from Crowdmark Safari Probe v0.6.5,
  // grading-native.js. Approved negative points are entered through the native editor.
  const EDITABLE = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const EDITORS = `textarea,${EDITABLE}`;
  const INTERACTIVE = 'a,button,input,select,textarea,[role="button"],[role="link"],[contenteditable]';
  const SAVE_CONTROLS = 'button,input[type="submit"],[role="button"]';
  globalThis.__CMPlaceComment = async (image, box, text, options = {}) => {
    const { panel, isCurrent, manualTool = false, deduction } = options;
    const doc = image?.ownerDocument, view = doc?.defaultView;
    if (!doc || !view || typeof isCurrent !== "function" || !isCurrent() ||
        typeof text !== "string" || !text.trim() || text.length > 4000 ||
        !Number.isSafeInteger(deduction) || deduction >= 0 ||
        location.hostname !== "app.crowdmark.com") return {status: "manual"};
    const shadow = panel?.getRootNode?.(), host = shadow?.host;
    const owned = node => node === host || (shadow && node?.getRootNode?.() === shadow);
    const source = image.currentSrc || image.getAttribute("src") || "";
    const pageURL = location.href, token = {};
    const getContext = () => isCurrent() ? {element: image, source, pageURL, token} : null;
    const fail = value => { throw new Error(value); };
    const signal = () => {};
    const otherBusy = () => !isCurrent();
    const timers = new Map();
    let disposed = false, paused = false, epoch = 0;
    let stages = emptyStages(), restorePanel = false;
    function emptyStages() { return { placement_started: false, editor_observed: false, text_entered: false, points_entered: false, values_verified: false, save_activated: false, editor_closed: false }; }
    function delay(ms) {
      return new Promise(resolve => {
        const timer = setTimeout(() => { timers.delete(timer); resolve(); }, ms);
        timers.set(timer, resolve);
      });
    }
    function cancelTimers() { for (const [timer, resolve] of timers) { clearTimeout(timer); resolve(); } timers.clear(); }
    function current() {
      try {
        const c = getContext(), image = c?.element;
        if (location.hostname !== "app.crowdmark.com" || !image?.isConnected || image.ownerDocument !== document || image.tagName !== "IMG" || !c.token || c.pageURL !== location.href ||
            (image.currentSrc || image.getAttribute("src") || "") !== c.source) return null;
        return { element: image, source: c.source, token: c.token, pageURL: c.pageURL };
      } catch { return null; }
    }
    function same(c) {
      const now = current();
      return Boolean(c && now && c.element === now.element && c.source === now.source && c.token === now.token && c.pageURL === now.pageURL);
    }
    function check(c, version) {
      if (disposed || paused || epoch !== version) fail("cancelled");
      if (!same(c) || otherBusy()) fail("context_changed");
    }
    function visible(el) {
      if (!el?.isConnected || el.ownerDocument !== document || owned(el)) return false;
      const r = el.getBoundingClientRect(), css = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight &&
        css.display !== "none" && css.visibility !== "hidden" && Number(css.opacity) !== 0 && !el.closest?.('[hidden],[aria-hidden="true"]');
    }
    function editorClosed(el) {
      if (!el?.isConnected || el.ownerDocument !== document) return true;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || el.closest?.('[hidden],[aria-hidden="true"]')) return true;
      for (let node = el; node && node !== document; node = node.parentElement) {
        const css = getComputedStyle(node);
        if (css.display === "none" || css.visibility === "hidden" || Number(css.opacity) === 0) return true;
      }
      return false;
    }
    function ordinaryTransforms(el) {
      for (let node = el; node && node !== document; node = node.parentElement) {
        const css = getComputedStyle(node), transform = css.transform || "none";
        if (css.perspective && css.perspective !== "none" || css.rotate && !["none", "0deg", "0rad", "0turn"].includes(css.rotate)) return false;
        if (css.scale && css.scale !== "none" && css.scale.trim().split(/\s+/).some(n => !Number.isFinite(Number(n)) || Number(n) <= 0)) return false;
        if (transform === "none") continue;
        const m = /^matrix\(([^)]+)\)$/.exec(transform), a = m?.[1].split(",").map(Number);
        if (!a || a.length !== 6 || !a.every(Number.isFinite) || a[0] <= 0 || a[3] <= 0 || Math.abs(a[1]) > 1e-8 || Math.abs(a[2]) > 1e-8) return false;
      }
      return true;
    }
    function imageReady(c) {
      if (!same(c) || !c.element.complete || !c.element.naturalWidth || !c.element.naturalHeight) fail("image_not_ready");
      if (!ordinaryTransforms(c.element)) fail("unsupported_transform");
      const r = c.element.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) fail("image_not_ready");
      return r;
    }
    function position(c, anchor) {
      const r = imageReady(c);
      return { r, x: r.left + anchor.x * r.width, y: r.top + anchor.y * r.height };
    }
    function aligned(a, b) {
      const tolerance = Math.max(6, Math.min(16, Math.min(b.width, b.height) * 0.02));
      return ["left", "top", "right", "bottom"].every(k => Math.abs(a[k] - b[k]) <= tolerance);
    }
    function rectMatches(a, b) { return ["left", "top", "width", "height"].every(k => Math.abs(a[k] - b[k]) <= 0.5); }
    function targetAt(c, p) {
      if (p.x < 8 || p.y < 8 || p.x > innerWidth - 8 || p.y > innerHeight - 8) return null;
      const panel = shadow?.getElementById?.("panel");
      if (panel && !panel.hidden) {
        const r = panel.getBoundingClientRect();
        if (p.x >= r.left - 4 && p.x <= r.right + 4 && p.y >= r.top - 4 && p.y <= r.bottom + 4) return null;
      }
      const target = document.elementsFromPoint(p.x, p.y).find(el => !owned(el));
      if (!visible(target) || target.closest?.(INTERACTIVE)) return null;
      if (target === c.element) return target;
      if (!["DIV", "SVG", "CANVAS"].includes(target.tagName) || !aligned(target.getBoundingClientRect(), p.r) || !ordinaryTransforms(target)) return null;
      for (let parent = target; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
        if (!parent.contains(c.element)) continue;
        const images = [...parent.querySelectorAll("img")];
        return aligned(parent.getBoundingClientRect(), p.r) && images.length === 1 && images[0] === c.element ? target : null;
      }
      return null;
    }
    async function bringIntoView(c, anchor, version) {
      check(c, version);
      let p = position(c, anchor);
      if (p.x >= 12 && p.x <= innerWidth - 12 && p.y >= 12 && p.y <= innerHeight - 12) return p;
      // Scroll the approved point, rather than assuming the centre of a tall image
      // is the part containing the formula. No click is used for scrolling.
      for (let parent = c.element.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
        check(c, version);
        const css = getComputedStyle(parent), r = parent.getBoundingClientRect();
        const scrollY = /(auto|scroll)/.test(css.overflowY || "") && parent.scrollHeight > parent.clientHeight;
        const scrollX = /(auto|scroll)/.test(css.overflowX || "") && parent.scrollWidth > parent.clientWidth;
        if (!scrollY && !scrollX) continue;
        p = position(c, anchor);
        const minX = Math.max(12, r.left + 8), maxX = Math.min(innerWidth - 12, r.right - 8);
        const minY = Math.max(12, r.top + 8), maxY = Math.min(innerHeight - 12, r.bottom - 8);
        const dx = scrollX && (p.x < minX || p.x > maxX) ? p.x - (minX + maxX) / 2 : 0;
        const dy = scrollY && (p.y < minY || p.y > maxY) ? p.y - (minY + maxY) / 2 : 0;
        if (dx || dy) parent.scrollBy({ left: dx, top: dy, behavior: "instant" });
      }
      p = position(c, anchor);
      const dx = p.x < 12 || p.x > innerWidth - 12 ? p.x - innerWidth * 0.6 : 0;
      const dy = p.y < 12 || p.y > innerHeight - 12 ? p.y - innerHeight * 0.45 : 0;
      if (dx || dy) window.scrollBy({ left: dx, top: dy, behavior: "instant" });
      await delay(70); check(c, version);
      return position(c, anchor);
    }
    function editors() { return [...document.querySelectorAll(EDITORS)].filter(el => visible(el) && !el.parentElement?.closest?.(EDITABLE)); }
    function editorText(el) { return el.tagName === "TEXTAREA" ? el.value : el.textContent; }
    function blankEditor(el) {
      return typeof editorText(el) === "string" && editorText(el).trim() === "" && (el.tagName === "TEXTAREA" || !el.querySelector('img,svg,math,canvas,video,audio,iframe,object,embed,table,hr,[contenteditable="false"]'));
    }
    function disabled(el) { return Boolean(el.disabled || el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true"); }
    function supportedPoints(el) { return el.tagName === "INPUT" && ["text", "number", "tel"].includes(el.type) && visible(el); }
    function pointsMatch(el, expected) {
      const value = typeof el?.value === "string" ? el.value.trim() : "";
      if (expected === null) return value === "" || (/^0(?:\.0+)?$/.test(value) && el.validity?.valid !== false);
      return /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && el.validity?.valid !== false && Number(value) === expected;
    }
    function controlLabel(el) {
      return [el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("name"), el.textContent, el.tagName === "INPUT" ? el.value : ""].filter(Boolean).join(" ");
    }
    function unsafeSave(el) { return /\b(delete|remove|cancel|discard|close|dismiss|previous|next|publish|release|supprimer|annuler|fermer)\b/i.test(controlLabel(el)); }
    function compact(el) {
      const r = el.getBoundingClientRect();
      return visible(el) && r.width <= 1000 && r.height <= 900 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }
    function bindingsFor(editor) {
      for (let container = editor.parentElement; container && container !== document.body && container !== document.documentElement; container = container.parentElement) {
        if (!compact(container)) continue;
        const foundEditors = [...container.querySelectorAll(EDITORS)].filter(el => visible(el) && !el.parentElement?.closest?.(EDITABLE));
        const inputs = [...container.querySelectorAll("input")].filter(supportedPoints);
        const buttons = [...container.querySelectorAll(SAVE_CONTROLS)].filter(el => visible(el) && !unsafeSave(el));
        if (!inputs.length || !buttons.length) continue;
        if (foundEditors.length !== 1 || foundEditors[0] !== editor || inputs.length !== 1) fail("ambiguous_controls");
        const semantic = buttons.filter(el => el.type === "submit" || /\b(save|submit|post|apply|up[ -]?arrow|arrow[ -]?up|enregistrer)\b/i.test(controlLabel(el)));
        const possible = semantic.length ? semantic : buttons;
        if (possible.length !== 1) fail("ambiguous_controls");
        return { editor, points: inputs[0], save: possible[0], container };
      }
      fail("controls_not_found");
    }
    function discover(baseline) {
      const fresh = editors().filter(el => !baseline.has(el));
      if (!fresh.length) return null;
      if (fresh.length !== 1) fail("ambiguous_editor");
      if (!blankEditor(fresh[0])) fail("nonempty_editor");
      stages.editor_observed = true;
      return bindingsFor(fresh[0]);
    }
    function verifyBindings(refs, expectedText, expectedPoints, ready = false) {
      if (!visible(refs.editor) || !visible(refs.points) || !visible(refs.save) || !compact(refs.container)) fail("controls_not_found");
      const now = bindingsFor(refs.editor);
      if (now.editor !== refs.editor || now.points !== refs.points || now.save !== refs.save || now.container !== refs.container) fail("ambiguous_controls");
      if (disabled(refs.editor) || refs.editor.readOnly || refs.editor.tagName !== "TEXTAREA" && !refs.editor.isContentEditable) fail("unsupported_editor");
      if (disabled(refs.points) || refs.points.readOnly) fail("unsupported_points");
      if (expectedText === null ? !blankEditor(refs.editor) : editorText(refs.editor) !== expectedText) fail(expectedText === null ? "nonempty_editor" : "text_readback_mismatch");
      if (!pointsMatch(refs.points, expectedPoints)) fail(expectedPoints === null ? "points_not_blank" : "points_readback_mismatch");
      if (ready && disabled(refs.save)) fail("save_not_ready");
    }
    function dispatchPress(target, type, p, c, version, expectedRect) {
      check(c, version);
      const now = imageReady(c);
      if (!target.isConnected || !rectMatches(now, expectedRect)) fail("geometry_changed");
      const down = type.endsWith("down"), pointer = type.startsWith("pointer");
      const options = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: down ? 1 : 0, detail: 1, clientX: p.x, clientY: p.y };
      if (pointer) Object.assign(options, { pointerId: 1, pointerType: "mouse", isPrimary: true, pressure: down ? 0.5 : 0 });
      const ev = new (pointer ? PointerEvent : MouseEvent)(type, options);
      target.dispatchEvent(ev); signal(type);
      return ev;
    }
    async function place(c, anchor, version) {
      if (editors().length) fail("open_editor");
      const p = await bringIntoView(c, anchor, version);
      check(c, version);
      const target = targetAt(c, p); if (!target) fail("obstructed_position");
      const baseline = new Set(editors());
      if (baseline.size) fail("open_editor");
      // Reuse existing native pins rather than silently create duplicates. Only
      // inspect explicit pin semantics inside the page wrapper, never the toolbar.
      const wrapper = c.element.parentElement;
      if (wrapper && [...wrapper.querySelectorAll('[aria-label],[title],[data-annotation-type]')].some(el => {
        if (!visible(el) || el === c.element) return false;
        if (![el.getAttribute('aria-label'),el.getAttribute('title'),el.getAttribute('data-annotation-type')].some(v => /^(?:comment(?: pin| annotation)?|annotation comment)$/i.test((v || '').trim()))) return false;
        const r=el.getBoundingClientRect(); return r.width <= 100 && r.height <= 100 && p.x >= r.left-28 && p.x <= r.right+28 && p.y >= r.top-28 && p.y <= r.bottom+28;
      })) fail("existing_comment");
      stages.placement_started = true;
      const pointerDown = dispatchPress(target, "pointerdown", p, c, version, p.r);
      await delay(50); check(c, version);
      // An editor may appear before release. Always release the original approved
      // layer; clicking the newly opened box would risk a second activation.
      let seen = editors().some(el => !baseline.has(el)), mouseDown = false;
      if (!seen && !pointerDown.defaultPrevented) {
        dispatchPress(target, "mousedown", p, c, version, p.r); mouseDown = true;
        await delay(50); check(c, version);
      }
      dispatchPress(target, "pointerup", p, c, version, p.r);
      if (mouseDown) dispatchPress(target, "mouseup", p, c, version, p.r);
      for (let i = 0; i < 6; i++) {
        await delay(75); check(c, version);
        try {
          const refs = discover(baseline);
          if (refs) return refs;
        } catch (error) {
          if (error?.message !== "controls_not_found" || i === 5) throw error;
        }
      }
      fail("no_new_editor");
    }
    function fillText(refs, text, guard) {
      const editor = refs.editor;
      const checkValue = () => { guard(); verifyBindings(refs, text, null); };
      guard();
      if (editor.tagName === "TEXTAREA") {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        if (!setter) fail("unsupported_editor");
        setter.call(editor, text); stages.text_entered = true;
        checkValue(); editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
        checkValue(); editor.dispatchEvent(new Event("change", { bubbles: true })); checkValue();
      } else {
        if (typeof document.execCommand !== "function" || document.queryCommandSupported && !document.queryCommandSupported("insertText")) fail("unsupported_editor");
        editor.focus({ preventScroll: true }); guard();
        if (document.activeElement !== editor && !editor.contains(document.activeElement)) fail("unsupported_editor");
        const selection = document.getSelection?.();
        if (!selection || typeof document.createRange !== "function") fail("unsupported_editor");
        const range = document.createRange(); range.selectNodeContents(editor); range.collapse(true);
        selection.removeAllRanges(); selection.addRange(range); guard();
        if (selection.anchorNode !== editor && !editor.contains(selection.anchorNode)) fail("unsupported_editor");
        if (!document.execCommand("insertText", false, text)) fail("unsupported_editor");
        stages.text_entered = true; checkValue();
      }
    }
    const c = current(), version = epoch;
    try {
      check(c, version); imageReady(c);
      if (editors().length) fail("open_editor");
      const tool = globalThis.__CMSelectAnnotationTool?.("comment", doc, manualTool);
      if (tool !== "ready") return {status: tool === "required" ? "tool_required" : "manual"};
      check(c, version);
      if (panel?.isConnected && !panel.hidden) { panel.hidden = true; restorePanel = true; }
      // Start at the approved evidence, prefer just outside it to avoid obscuring the writing.
      const r = imageReady(c);
      const x = box.x + box.width + 18 / r.width;
      const anchor = {x: x < 0.98 ? x : Math.max(0.02, box.x - 18 / r.width), y: box.y + box.height / 2};
      if (![anchor.x, anchor.y].every(n => Number.isFinite(n) && n > 0 && n < 1)) fail("invalid_location");
      const refs = await place(c, anchor, version);
      check(c, version); verifyBindings(refs, null, null);
      const guard = () => {
        check(c, version);
        if (!visible(refs.editor) || !visible(refs.points) || !visible(refs.save)) fail("controls_not_found");
        const now = bindingsFor(refs.editor);
        if (now.points !== refs.points || now.save !== refs.save || now.container !== refs.container) fail("ambiguous_controls");
      };
      fillText(refs, text, guard);
      guard(); verifyBindings(refs, text, null);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!setter) fail("unsupported_points");
      setter.call(refs.points, String(deduction)); stages.points_entered = true;
      const checkValues = () => { guard(); verifyBindings(refs, text, deduction); };
      checkValues();
      refs.points.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(deduction) })); checkValues();
      refs.points.dispatchEvent(new Event("change", { bubbles: true })); checkValues();
      await delay(150); checkValues(); verifyBindings(refs, text, deduction, true);
      stages.values_verified = true;
      stages.save_activated = true; refs.save.click();
      check(c, version);
      for (let i = 0; i < 8; i++) {
        if (editorClosed(refs.editor)) return {status: "visible"};
        await delay(100); check(c, version);
      }
      fail("editor_remains_open");
    } catch (error) {
      return {status: error?.message === "existing_comment" ? "existing" : stages.placement_started ? "unverified" : "manual", code: error?.message || "operation_failed"};
    } finally { cancelTimers(); if (restorePanel) panel.hidden = false; }
  };
})();
