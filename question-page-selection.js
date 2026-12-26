(() => {
  "use strict";
  const LIMIT = 40, MAX_ANCESTORS = 64;
  const unit = value => {
    if (value === undefined || value === null || value === "") return 1;
    const text = String(value).trim(), number = Number(text.endsWith("%") ? text.slice(0, -1) : text);
    if (!Number.isFinite(number)) return null;
    const result = text.endsWith("%") ? number / 100 : number;
    return result >= 0 && result <= 1 ? result : null;
  };
  function effectiveOpacity(element) {
    let value = 1, node = element, depth = 0;
    const seen = new Set();
    try {
      while (node) {
        if (++depth > MAX_ANCESTORS || seen.has(node)) return null;
        seen.add(node);
        const css = getComputedStyle(node);
        if (!css) return null;
        if (css.display === "none" || css.visibility === "hidden" || css.visibility === "collapse") return 0;
        const alpha = unit(css.opacity);
        if (alpha === null) return null;
        value *= alpha;
        const filter = String(css.filter || "none");
        for (const match of filter.matchAll(/\bopacity\(\s*([^()]*)\s*\)/gi)) {
          const opacity = unit(match[1]);
          if (opacity === null) return null;
          value *= opacity;
        }
        node = node.parentElement;
      }
      return value;
    } catch { return null; }
  }
  // Use rendered CSS transparency, including page wrappers. No image pixels,
  // document text, site-specific class names, or viewport position are needed.
  globalThis.__CMDetectQuestionPages = images => {
    const empty = reason => ({ available: false, reason, selected: [], selected_count: 0, dimmed_count: 0, opacity_min: null, opacity_max: null });
    if (!Array.isArray(images) || !images.length) return empty("no_pages");
    if (images.length > LIMIT || new Set(images).size !== images.length) return empty("ambiguous");
    const values = images.map(effectiveOpacity);
    if (values.some(value => value === null)) return empty("unreadable_style");
    const maximum = Math.max(...values), minimum = Math.min(...values);
    const metric = value => Math.round(value * 1000) / 1000;
    const result = { ...empty("no_contrast"), opacity_min: metric(minimum), opacity_max: metric(maximum) };
    if (images.length === 1) {
      if (maximum < .9) return result;
      return { ...result, available: true, reason: "single_page", selected: [images[0]], selected_count: 1 };
    }
    if (maximum < .1) return { ...result, reason: "ambiguous" };
    const bright = [], dim = [];
    let between = false;
    for (let index = 0; index < values.length; index++) {
      const ratio = values[index] / maximum;
      if (ratio >= .9) bright.push(images[index]);
      else if (ratio <= .75) dim.push(images[index]);
      else between = true;
    }
    result.dimmed_count = dim.length;
    if (!dim.length) return result;
    if (between || !bright.length) return { ...result, reason: "ambiguous" };
    return { ...result, available: true, reason: "opacity_groups", selected: bright, selected_count: bright.length };
  };
})();
