"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const root = path.join(__dirname, "..");
test("generated browser rubric matches the canonical JSON and manifest loads it in both contexts", () => {
  const canonical = JSON.parse(fs.readFileSync(path.join(root, "rubric.json"), "utf8"));
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(root, "rubric.js"), "utf8"), context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.__CMGradingRubric)), canonical);
  assert.match(context.__CMGradingRubricFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(canonical.total_points, canonical.base_points + canonical.criteria.reduce((sum, c) => sum + c.max_points, 0));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  assert.ok(manifest.background.scripts.indexOf("rubric.js") >= 0 && manifest.background.scripts.indexOf("rubric.js") < manifest.background.scripts.indexOf("grading-background.js"));
  const content = manifest.content_scripts[0].js;
  assert.ok(content.indexOf("rubric.js") >= 0 && content.indexOf("rubric.js") < content.indexOf("grading-ui.js"));
});
