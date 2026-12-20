import assert from "node:assert/strict";
import test from "node:test";
import { followups } from "./eval-v20-followups.ts";

test("followups generates distinct, reproducible bilingual tasks in all six families", () => {
  const tasks = followups();
  const replay = followups();
  assert.deepEqual(replay, tasks);
  assert.notStrictEqual(replay[0].steps, tasks[0].steps);
  assert.ok(tasks.length >= 24 && tasks.length <= 36);
  assert.equal(new Set(tasks.map(t => t.name)).size, tasks.length);
  assert.equal(new Set(tasks.map(t => t.steps[0].prompt)).size, tasks.length);
  assert.equal(new Set(tasks.map(t => t.family)).size, 6);
  for (const family of ["direct", "tools", "work", "return", "control", "replace"]) {
    const group = tasks.filter(t => t.family === family);
    assert.ok(group.length >= 4, family);
    assert.equal(new Set(group.map(t => t.seed)).size, group.length, family);
    const languages = group.map(t => /\p{Script=Han}/u.test(t.steps[0].prompt ?? "") ? "zh" : "en");
    assert.deepEqual(new Set(languages), new Set(["zh", "en"]), family);
  }
});

test("only user requests can require earlier originals, with no targets on controls", () => {
  for (const { name, family, steps } of followups()) {
    assert.ok(steps.length >= 3 && steps.length <= 20, name);
    let seen = 0;
    let targets = 0;
    for (const step of steps) {
      assert.ok(step.text > 0 && (step.output ?? 0) > 0, name);
      assert.equal(step.images > 0, step.kind !== "text", name);
      assert.equal(step.imageTokens > 0 && step.imageBytes > 0, step.images > 0, name);
      if (step.sameTurn) assert.equal(step.kind, "text", name);
      else assert.ok(step.prompt?.trim(), name);
      if (step.sameTurn || step.kind === "capture") assert.deepEqual(step.targets, [], name);
      assert.equal(new Set(step.targets).size, step.targets.length, name);
      for (const id of step.targets) {
        assert.ok(Number.isInteger(id) && id >= 0 && id < seen, name);
        targets++;
      }
      seen += step.images;
    }
    assert.equal(targets === 0, family === "control", name);
  }
});

test("followups separates immediate questions, tool activity, detours and intervening images", () => {
  const toolSizes: number[] = [];
  for (const { name, family, steps } of followups()) {
    const first = steps.findIndex(s => s.kind === "capture");
    assert.ok(first >= 0, name);
    const after = steps.slice(first + 1);
    const last = after.findLastIndex(s => s.targets.length > 0);
    const between = after.slice(0, last);
    const asks = between.filter(s => s.kind === "text" && !s.sameTurn);
    if (family === "direct") {
      assert.ok(after.length === 1 || after.length === 2, name);
      assert.ok(after.every(s => s.kind === "text" && s.targets.length === 1), name);
    } else if (family === "tools") {
      const firstQuestion = after.findIndex(s => !s.sameTurn);
      assert.ok(firstQuestion > 0 && after[firstQuestion].targets.length > 0, name);
      toolSizes.push(...after.slice(0, firstQuestion).map(s => s.text));
    } else if (family === "work") {
      assert.ok(asks.length && between.some((s, i) => i > 0 && s.sameTurn), name);
    } else if (family === "return") {
      assert.ok(asks.filter(s => !s.targets.length).length >= 2, name);
    } else if (family === "replace") {
      assert.ok(after.slice(0, last + 1).some(s => s.images > 0), name);
    }
  }
  assert.ok(Math.min(...toolSizes) < 100 && Math.max(...toolSizes) > 8000);
});
