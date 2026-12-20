import assert from "node:assert/strict";
import test from "node:test";
import { automation } from "./eval-v20-automation.ts";

const workloads = automation();
const projects = workloads.filter(w => w.steps.length >= 40);
const daily = workloads.filter(w => w.steps.length < 40);

test("automation scripts have reproducible, distinct branches", () => {
  assert.deepEqual(automation(), workloads);
  assert.equal(new Set(workloads.map(w => w.name)).size, workloads.length);
  assert.equal(new Set(workloads.map(w => JSON.stringify(w.steps))).size, workloads.length);
  const families = new Set(projects.map(w => w.family));
  assert.ok(families.size >= 4);
  for (const family of families) {
    const variants = projects.filter(w => w.family === family);
    assert.deepEqual(variants.map(w => w.seed), [1, 2, 3], family);
  }
});

test("automation steps have costs, visible instructions and strictly prior targets", () => {
  for (const { name, steps } of workloads) {
    let seen = 0;
    for (const [i, step] of steps.entries()) {
      const label = `${name} step ${i + 1}`;
      const { kind, prompt, sameTurn, images, imageTokens, imageBytes, targets, text, output } = step;
      assert.ok(Number.isInteger(text) && text > 0, label);
      assert.ok(output && Number.isInteger(output) && output > 0, label);
      assert.ok(targets.every(t => Number.isInteger(t) && t >= 0 && t < seen), label);
      assert.equal(new Set(targets).size, targets.length, label);
      if (sameTurn) {
        assert.ok(i > 0, label);
        assert.deepEqual([kind, prompt, targets], ["text", "", []], label);
      } else {
        assert.ok(prompt?.trim(), label);
      }
      if (kind === "text") {
        assert.deepEqual([images, imageTokens, imageBytes], [0, 0, 0], label);
      } else {
        assert.ok(Number.isInteger(images) && images > 0 && imageTokens > 0 && imageBytes > 0, label);
        if (kind === "capture") assert.ok(i > 0 && images === 1, label);
      }
      seen += images;
    }
  }
});

test("long tasks mix tools, screenshots, fresh evidence and written findings", () => {
  for (const { name, steps } of projects) {
    assert.ok(steps.length >= 55 && steps.length <= 125, name);
    assert.ok(steps.some(s => s.kind === "upload"), name);
    assert.ok(steps.some(s => s.sameTurn && s.text >= 5000), name);
    assert.match(steps.map(s => s.kind[0]).join(""), /ccc/, name);
    assert.ok(steps.some(s => s.targets.length >= 2), name);
    assert.ok(new Set(steps.flatMap(s => s.targets)).size >= 4, name);
    assert.ok(steps.some(s => !s.sameTurn && s.kind === "text" && !s.targets.length), name);
  }
});

test("everyday conversations include brief answers, revisits and text-only follow-ups", () => {
  assert.equal(daily.length, 12);
  assert.ok(daily.every(w => w.steps.length >= 1 && w.steps.length <= 6));
  assert.ok(daily.some(w => w.steps.every(s => s.kind === "text")));
  assert.ok(daily.some(w => w.steps.length === 1 && w.steps[0].kind === "upload"));
  assert.ok(daily.some(w => w.steps[0].images && w.steps.length > 1 && w.steps.every(s => !s.targets.length)));
  assert.ok(daily.some(w => w.steps.length === 3 && w.steps.slice(1).every(s => s.targets.length)));
});
