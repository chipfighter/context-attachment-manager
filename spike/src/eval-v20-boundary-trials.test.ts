import assert from "node:assert/strict";
import test from "node:test";
import { boundaryTrials } from "./eval-v20-boundary-trials.ts";

test("boundary trials have stable, distinct scripts across three workflows", () => {
  const trials = boundaryTrials();
  assert.deepEqual(trials, boundaryTrials());
  assert.equal(trials.length, 6);
  assert.equal(new Set(trials.map(t => t.name)).size, trials.length);
  assert.equal(new Set(trials.map(t => t.family)).size, 3);
  assert.equal(new Set(trials.map(t => t.steps[0].prompt)).size, trials.length);
});

for (const { name, steps } of boundaryTrials()) {
  test(`${name} starts with tool work and revisits earlier images across turns`, () => {
    assert.ok(steps.length >= 40);
    assert.equal(steps[0].kind, "upload");
    assert.ok(steps.slice(1, 4).every(s => s.sameTurn && s.text > 1000));
    let seen = 0;
    let reviews = 0;
    let tools = 0;
    const reviewed = new Set<number>();
    for (const [i, step] of steps.entries()) {
      assert.ok(step.text > 0 && (step.output ?? 0) > 0, `missing budget at ${i}`);
      if (step.sameTurn) {
        assert.equal(step.kind, "text");
        assert.equal(step.prompt, "");
        tools++;
      } else {
        assert.ok(step.prompt?.trim());
      }
      if (step.targets.length > 1) reviews++;
      assert.equal(new Set(step.targets).size, step.targets.length);
      for (const target of step.targets) {
        assert.ok(Number.isInteger(target) && target >= 0 && target < seen, `invalid reference at ${i}`);
        reviewed.add(target);
      }
      seen += step.images;
    }
    assert.ok(tools >= 10 && reviews >= 3);
    assert.ok(steps.some(s => s.kind === "capture"));
    assert.ok([...reviewed].some(id => id < steps[0].images));
    assert.ok([...reviewed].some(id => id >= steps[0].images));
    const last = steps[steps.length - 1];
    assert.ok(last.kind === "text" && !last.sameTurn && last.targets.length === 0);
  });
}
