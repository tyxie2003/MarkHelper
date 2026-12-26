(() => {
  "use strict";
  const MARGIN = 16, MIN_WIDTH = 280, MIN_HEIGHT = 220;
  const KEY_STEP = 10, LARGE_KEY_STEP = 40;

  globalThis.__CMCreatePanelResize = ({ panel, handle, window: view = globalThis.window }) => {
    let disposed = false, drag = null, size = null;
    const listeners = [];
    const listen = (target, type, callback, options) => {
      target.addEventListener(type, callback, options);
      listeners.push(() => target.removeEventListener(type, callback, options));
    };
    const usable = () => !disposed && !panel.hidden && !handle.hidden && !handle.disabled &&
      panel.isConnected !== false && handle.isConnected !== false;
    const consume = event => { event.preventDefault(); event.stopPropagation(); };
    function measuredSize() {
      const rect = panel.getBoundingClientRect();
      return Number.isFinite(rect.width) && rect.width > 0 && Number.isFinite(rect.height) && rect.height > 0
        ? { width: rect.width, height: rect.height } : null;
    }
    function clampedSize(width, height) {
      if (!Number.isFinite(width) || !Number.isFinite(height) ||
          !Number.isFinite(view.innerWidth) || view.innerWidth <= 0 ||
          !Number.isFinite(view.innerHeight) || view.innerHeight <= 0) return null;
      const maxWidth = Math.max(1, Math.floor(view.innerWidth) - MARGIN * 2);
      const maxHeight = Math.max(1, Math.floor(view.innerHeight) - MARGIN * 2);
      return {
        width: Math.round(Math.max(Math.min(MIN_WIDTH, maxWidth), Math.min(maxWidth, width))),
        height: Math.round(Math.max(Math.min(MIN_HEIGHT, maxHeight), Math.min(maxHeight, height)))
      };
    }
    function setSize(width, height) {
      const next = clampedSize(width, height);
      if (disposed || !next) return;
      size = next;
      // The panel's existing left/bottom anchors stay untouched.
      panel.style.width = `${next.width}px`;
      panel.style.height = `${next.height}px`;
    }
    function stopDrag() {
      const previous = drag; drag = null;
      if (!previous?.captured) return;
      try {
        if (!handle.hasPointerCapture || handle.hasPointerCapture(previous.id))
          handle.releasePointerCapture?.(previous.id);
      } catch {}
    }
    function fitViewport() {
      if (disposed) return;
      if (!usable()) stopDrag();
      const current = size || measuredSize();
      if (!current) return;
      const next = clampedSize(current.width, current.height);
      if (!next) return;
      // Keep the initial height automatic until the user resizes or fitting is needed.
      if (size || next.width !== Math.round(current.width) || next.height !== Math.round(current.height))
        setSize(next.width, next.height);
    }
    function startDrag(event) {
      if (!usable() || drag || event.isTrusted !== true || event.isPrimary !== true || event.button !== 0 ||
          !Number.isInteger(event.pointerId) || event.pointerId < 0 ||
          !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
      const current = measuredSize();
      if (!current) return;
      consume(event);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, ...current, captured: false };
      try {
        if (typeof handle.setPointerCapture === "function") {
          handle.setPointerCapture(event.pointerId); drag.captured = true;
        }
      } catch {}
    }
    function moveDrag(event) {
      if (!drag || event.isTrusted !== true || event.pointerId !== drag.id) return;
      if (!usable() || event.buttons === 0) { stopDrag(); return; }
      if (event.isPrimary !== true || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
      consume(event);
      setSize(drag.width + event.clientX - drag.x, drag.height + drag.y - event.clientY);
    }
    function endDrag(event) {
      if (!drag || event.isTrusted !== true || event.pointerId !== drag.id) return;
      stopDrag();
    }
    function resizeWithKeys(event) {
      if (!usable() || event.isTrusted !== true || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "Escape" && drag) { consume(event); stopDrag(); return; }
      if (drag || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      const current = measuredSize();
      if (!current) return;
      consume(event);
      const step = event.shiftKey ? LARGE_KEY_STEP : KEY_STEP;
      setSize(current.width + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0),
        current.height + (event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0));
    }
    function destroy() {
      if (disposed) return;
      disposed = true; stopDrag(); listeners.forEach(remove => remove()); listeners.length = 0;
    }
    listen(handle, "pointerdown", startDrag, { passive: false });
    listen(handle, "keydown", resizeWithKeys);
    listen(handle, "lostpointercapture", endDrag);
    // Capture also works when pointer capture is absent or the shadow root stops bubbling.
    listen(view, "pointermove", moveDrag, { capture: true, passive: false });
    listen(view, "pointerup", endDrag, true);
    listen(view, "pointercancel", endDrag, true);
    listen(view, "blur", stopDrag);
    listen(view, "resize", () => { stopDrag(); fitViewport(); });
    fitViewport();
    return { fitViewport, refresh: fitViewport, destroy };
  };
})();
