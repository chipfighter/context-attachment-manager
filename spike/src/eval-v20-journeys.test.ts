import assert from "node:assert/strict";
import test from "node:test";
import { journeys } from "./eval-v20-journeys.ts";

const cases = journeys();

test("journeys provide three independent variants of each long-form project", () => {
  assert.equal(cases.length, 9);
  assert.equal(new Set(cases.map(w => w.name)).size, cases.length);
  const families = new Set(cases.map(w => w.family));
  assert.equal(families.size, 3);
  for (const family of families) {
    const variants = cases.filter(w => w.family === family);
    assert.equal(variants.length, 3);
    assert.equal(new Set(variants.map(w => w.seed)).size, 3);
    assert.equal(new Set(variants.map(w => w.steps.map(step => step.prompt).join("\n"))).size, 3);
  }
  assert.deepEqual(journeys(), cases);
});

for (const { name, family, steps } of cases) {
  test(`${name} has ${steps.length} steps with valid image history and tool turns`, () => {
    assert.ok(steps.length >= 55 && steps.length <= 115);
    let images = 0;
    let captures = 0;
    let longest = 0;
    let followUp = false;
    let interruptedByTool = false;
    let toolAfterCapture = false;
    for (const [index, step] of steps.entries()) {
      assert.ok(step.text > 0 && (step.output ?? 0) > 0);
      assert.equal(new Set(step.targets).size, step.targets.length);
      for (const id of step.targets) {
        assert.ok(Number.isInteger(id) && id >= 0 && id < images, `step ${index}, image ${id}`);
      }
      if (step.images > 0) {
        assert.ok(step.imageBytes > 0 && step.imageTokens > 0);
      } else {
        assert.equal(step.kind, "text");
        assert.equal(step.imageBytes + step.imageTokens, 0);
      }
      if (step.sameTurn) {
        assert.equal(step.kind, "text");
        assert.equal(step.prompt, "");
        assert.equal(step.targets.length, 0);
        if (captures > 0) toolAfterCapture = true;
      } else if (step.kind === "capture") {
        assert.equal(step.images, 1);
        assert.equal(step.targets.length, 0);
        longest = Math.max(longest, ++captures);
        if (toolAfterCapture) interruptedByTool = true;
      } else {
        assert.ok(step.prompt?.trim());
        if (steps[index - 1]?.kind === "capture" && step.kind === "text"
          && step.targets.length === 1 && step.targets[0] === images - 1) followUp = true;
        captures = 0;
        toolAfterCapture = false;
      }
      images += step.images;
    }
    assert.ok(followUp);
    assert.ok(interruptedByTool);
    assert.ok(steps.some(step => step.reset));
    assert.ok(steps.some(step => step.targets.length >= 2));
    if (family === "drawing-review") assert.ok(longest >= 16);
    else assert.ok(longest >= 30 && longest <= 65);
  });
}

test("the suite includes mid-turn reconnects and both compact and photo-heavy captures", () => {
  assert.ok(cases.some(w => w.steps.some(step => step.reset && step.sameTurn)));
  const captures = (family: string) => cases.filter(w => w.family === family)
    .flatMap(w => w.steps.filter(step => step.kind === "capture"));
  const pages = captures("reader-pagination");
  assert.ok(pages.every(p => p.imageBytes >= 20 * 1024 && p.imageBytes <= 50 * 1024));
  assert.ok(new Set(pages.map(p => p.imageBytes)).size > new Set(pages.map(p => p.imageTokens)).size);
  assert.ok(captures("gear-gallery").some(p => p.imageBytes >= 800 * 1024));
});
