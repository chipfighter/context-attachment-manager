import assert from "node:assert/strict";
import test from "node:test";
import { reviewCue } from "./eval-v20-cue.ts";
import { projects } from "./eval-v20-projects.ts";

const runs = projects();

test("each project has three reproducible long branches", () => {
  assert.deepEqual(projects(), runs);
  assert.equal(runs.length, 9);
  assert.equal(new Set(runs.map(r => r.name)).size, runs.length);
  const families = new Set(runs.map(r => r.family));
  assert.equal(families.size, 3);
  for (const family of families) {
    const variants = runs.filter(r => r.family === family);
    assert.deepEqual(variants.map(r => r.seed), [1, 2, 3]);
    const prompts = variants.map(r => r.steps.map(s => s.prompt).join("\n"));
    assert.equal(new Set(prompts).size, variants.length, family);
    for (const { name, steps } of variants) {
      assert.ok(steps.length >= 40 && steps.length <= 100, `${name} has ${steps.length} steps`);
    }
  }
});

test("project steps preserve turn boundaries, costs and references to prior images", () => {
  for (const { name, steps } of runs) {
    let seen = 0;
    for (const [i, step] of steps.entries()) {
      const label = `${name} step ${i}`;
      const { kind, text, prompt, output, images, imageBytes, imageTokens, targets, phase, cue, sameTurn } = step;
      assert.ok(Number.isInteger(text) && text > 0, label);
      assert.ok(output && Number.isInteger(output) && output > 0, label);
      assert.ok(targets.every(t => Number.isInteger(t) && t >= 0 && t < seen), label);
      assert.equal(new Set(targets).size, targets.length, label);
      if (sameTurn) {
        assert.ok(i > 0, label);
        assert.deepEqual([kind, prompt, cue, targets], ["text", "", "neutral", []], label);
      } else {
        assert.ok(prompt && prompt.trim(), label);
        assert.equal(cue, kind === "capture" ? "capture" : reviewCue(prompt), label);
      }
      if (kind === "text") {
        assert.deepEqual([images, imageBytes, imageTokens], [0, 0, 0], label);
        assert.equal(phase, targets.length ? "compare" : "text", label);
      } else {
        assert.ok(Number.isInteger(images) && images > 0, label);
        assert.ok(imageBytes > 0 && imageBytes % 4 === 0 && imageTokens > 0, label);
        assert.equal(phase, kind === "capture" ? "capture" : "compare", label);
        if (kind === "capture") {
          assert.ok(i > 0, label);
          assert.deepEqual([images, targets], [1, []], label);
        }
      }
      seen += images;
    }
  }
});

test("each project alternates visual reviews with writing and tool work", () => {
  for (const { name, steps } of runs) {
    const turns = steps.filter(s => !s.sameTurn && s.kind !== "capture");
    const demand = turns.map(s => s.images || s.targets.length ? "v" : "t").join("");
    assert.match(demand, /vt+v.*t+v.*t+v/, name);
    assert.ok(steps.some((s, i) => s.sameTurn && steps[i - 1].kind === "upload"), name);
    assert.ok(steps.some((s, i) => s.kind === "capture" && steps[i + 1]?.kind === "capture"), name);
    assert.ok(turns.some(s => s.targets.length >= 2), name);
  }
});

test("projects include images used once and uploads reviewed against prior evidence", () => {
  assert.ok(runs.some(({ steps }) => {
    const used = new Set(steps.flatMap(s => s.targets));
    return used.size < steps.reduce((sum, s) => sum + s.images, 0);
  }));
  assert.ok(runs.some(({ steps }) => steps.some(s => s.kind === "upload" && s.targets.length)));
});

test("final review revisits the original batch and the next request uses the written answer", () => {
  for (const { name, family, steps } of runs) {
    const review = steps.findIndex(s => /封面角落|开关上方|first French list screenshot/.test(s.prompt ?? ""));
    assert.ok(review > steps.length / 2, name);
    assert.deepEqual(steps[review].targets, family === "furnishing" ? [2] : [0], name);
    assert.deepEqual(steps[review + 1].targets, [], name);
    assert.equal(steps[review + 1].sameTurn, undefined, name);
  }
});
