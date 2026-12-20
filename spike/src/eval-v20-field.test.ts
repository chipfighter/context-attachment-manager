import assert from "node:assert/strict";
import test from "node:test";
import { reviewCue } from "./eval-v20-cue.ts";
import { fieldTrials } from "./eval-v20-field.ts";

const trials = fieldTrials();

test("field scripts reproduce distinct branches and unique names", () => {
  assert.deepEqual(fieldTrials(), trials);
  assert.equal(new Set(trials.map(w => w.name)).size, trials.length);
  const families = new Set(trials.map(w => w.family));
  assert.ok(families.size >= 6);
  for (const family of families) {
    const runs = trials.filter(w => w.family === family);
    assert.ok(runs.length >= 3, family);
    assert.equal(new Set(runs.map(w => w.seed)).size, runs.length);
    assert.equal(new Set(runs.map(w => w.steps.length)).size, runs.length, family);
  }
});

test("field requests have costs, visible cues and only strictly prior targets", () => {
  for (const { name, steps } of trials) {
    let seen = 0;
    for (const [index, step] of steps.entries()) {
      const label = `${name} step ${index}`;
      const { kind, images, prompt, text, output, sameTurn, targets, cue, phase } = step;
      assert.ok(Number.isInteger(text) && text > 0, label);
      assert.ok(output && Number.isInteger(output) && output > 0, label);
      assert.ok(targets.every(t => Number.isInteger(t) && t >= 0 && t < seen), label);
      assert.equal(new Set(targets).size, targets.length, label);
      if (sameTurn) {
        assert.ok(index > 0, label);
        assert.deepEqual([kind, prompt, cue, targets], ["text", "", "neutral", []], label);
      } else {
        assert.ok(prompt && prompt.trim(), label);
        assert.equal(cue, kind === "capture" ? "capture" : reviewCue(prompt), label);
      }
      if (kind === "text") {
        assert.deepEqual([images, step.imageTokens, step.imageBytes], [0, 0, 0], label);
        assert.equal(phase, targets.length ? "compare" : "text", label);
      } else {
        assert.ok(Number.isInteger(images) && images > 0, label);
        assert.ok(step.imageTokens > 0 && step.imageBytes > 0 && step.imageBytes % 4 === 0, label);
        assert.equal(phase, kind === "capture" ? "capture" : "compare", label);
        if (kind === "capture") assert.ok(index > 0 && images === 1, label);
      }
      seen += images;
    }
  }
});

test("field scripts include interruptions, long sessions, tools and varied visual demand", () => {
  const steps = trials.flatMap(w => w.steps);
  assert.ok(trials.some(w => w.steps.length === 1));
  assert.ok(trials.some(w => w.steps.length >= 40 && w.steps.length < 100));
  assert.ok(trials.some(w => w.steps.length >= 100));
  assert.ok(trials.some(w => /c{40}/.test(w.steps.map(s => s.kind[0]).join(""))));
  assert.ok(steps.some(s => s.sameTurn && s.text >= 5000));
  assert.ok(steps.some(s => s.kind === "upload" && s.images >= 5));
  assert.ok(steps.some(s => s.kind === "upload" && s.images === 1 && s.targets.length));
  assert.ok(steps.some(s => s.targets.length >= 3));
  assert.ok(steps.some(s => s.targets.length && s.cue === "neutral"));
  assert.ok(trials.some(w => w.steps.slice(40).some(s => s.targets.includes(0))));
});

test("clarification and written conclusions do not re-read the order images", () => {
  const orders = trials.filter(w => w.family === "orders");
  assert.ok(orders.length);
  for (const { steps, name } of orders) {
    const batches = steps.filter(s => s.kind === "upload");
    const lastStart = batches.slice(0, -1).reduce((n, s) => n + s.images, 0);
    const questions = steps.filter(s => s.kind === "text");
    assert.deepEqual(questions[0].targets, [], name);
    assert.deepEqual(questions[1].targets, [lastStart + 2], name);
    if (questions.length > 2) {
      assert.deepEqual(questions.slice(2, 6).map(s => s.targets), [[], [], [1], []], name);
    }
  }
});

test("checkout reviews point to the form, warning and dismissal of one run", () => {
  const reviews = trials.filter(w => w.family === "checkout" && w.steps.some(s => s.targets.length));
  assert.ok(reviews.length);
  for (const { steps, name } of reviews) {
    const frames = steps.filter(s => s.kind === "capture");
    const after = frames.findIndex(s => s.prompt === "关掉提示。");
    assert.ok(after >= 2, name);
    assert.deepEqual(steps.filter(s => s.targets.length).slice(0, 3).map(s => s.targets),
      [[after - 2], [after - 1], [after - 2, after]], name);
  }
});
