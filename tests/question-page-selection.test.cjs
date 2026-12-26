"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../question-page-selection.js"), "utf8");
function setup() {
  const c = vm.createContext({ getComputedStyle(element) {
    if (element.throwStyle) throw new Error("PRIVATE_STUDENT_URL_AND_TEXT");
    return { display: "block", visibility: "visible", opacity: "1", filter: "none", ...element.css };
  } });
  vm.runInContext(source, c);
  const element = (css = {}, parentElement = null) => ({ css, parentElement });
  return { detect: c.__CMDetectQuestionPages, element };
}
test("undimmed pages are selected even when they are offscreen", () => {
  const { detect, element } = setup();
  const images = [1, .25, 1, .25, 1].map(opacity => element({}, element({ opacity: String(opacity) })));
  images[4].offscreen = true;
  const result = detect(images);
  assert.equal(result.available, true); assert.equal(result.reason, "opacity_groups");
  assert.deepEqual(Array.from(result.selected), [images[0], images[2], images[4]]);
  assert.equal(result.selected_count, 3); assert.equal(result.dimmed_count, 2);
});
test("wrapper opacity and common ancestor opacity are included", () => {
  const { detect, element } = setup(), common = element({ opacity: ".6" });
  const active = element({}, element({ opacity: "1" }, common));
  const inactive = element({ opacity: ".5" }, element({ opacity: ".5" }, common));
  const result = detect([inactive, active]);
  assert.deepEqual(Array.from(result.selected), [active]);
  assert.equal(result.opacity_max, .6); assert.equal(result.opacity_min, .15);
});
test("opacity filters support fractions, percentages and multiple ancestors", () => {
  const { detect, element } = setup();
  const active = element({ filter: "grayscale(0) opacity(100%)" });
  const inactive = element({ filter: "opacity(.8)" }, element({ filter: "blur(0px) opacity(40%)" }));
  const result = detect([active, inactive]);
  assert.deepEqual(Array.from(result.selected), [active]); assert.equal(result.opacity_min, .32);
});
test("equally opaque pages require manual selection instead of selecting everything", () => {
  const { detect, element } = setup();
  for (const alpha of ["1", ".5"]) {
    const result = detect([element({ opacity: alpha }), element({ opacity: alpha }), element({ opacity: alpha })]);
    assert.equal(result.available, false); assert.equal(result.reason, "no_contrast");
    assert.equal(result.selected.length, 0);
  }
});
test("an unambiguous single opaque page is automatic but a lone dim page is not", () => {
  const { detect, element } = setup(), page = element();
  assert.equal(detect([page]).reason, "single_page");
  assert.equal(detect([element({ opacity: ".3" })]).available, false);
  assert.equal(detect([]).reason, "no_pages");
});
test("uncertain transition levels and nearly invisible pages fall back to manual", () => {
  const { detect, element } = setup();
  for (const values of [[1, .82, .3], [.02, .005], [0, 0]]) {
    const result = detect(values.map(opacity => element({ opacity })));
    assert.equal(result.available, false); assert.equal(result.reason, "ambiguous");
    assert.equal(result.selected.length, 0);
  }
});
test("malformed or unreadable styles cannot select other pages as a false current group", () => {
  const { detect, element } = setup();
  for (const css of [{ opacity: "PRIVATE_VALUE" }, { opacity: "-1" }, { filter: "opacity(invalid)" }]) {
    const result = detect([element(), element(css)]);
    assert.equal(result.available, false); assert.equal(result.reason, "unreadable_style");
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  const bad = element(); bad.throwStyle = true;
  assert.equal(detect([element(), bad]).reason, "unreadable_style");
});
test("ancestor traversal and candidate counts are bounded", () => {
  const { detect, element } = setup();
  const cycle = element(); cycle.parentElement = cycle;
  assert.equal(detect([cycle]).reason, "unreadable_style");
  let deep = element(); for (let i = 0; i < 65; i++) deep = element({}, deep);
  assert.equal(detect([deep]).reason, "unreadable_style");
  assert.equal(detect(Array.from({ length: 41 }, () => element())).reason, "ambiguous");
  const duplicate = element(); assert.equal(detect([duplicate, duplicate]).reason, "ambiguous");
});
