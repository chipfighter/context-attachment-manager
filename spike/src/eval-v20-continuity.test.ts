import assert from "node:assert/strict";
import test from "node:test";
import { continuity } from "./eval-v20-continuity.ts";
import { reviewCue } from "./eval-v20-cue.ts";

const runs = continuity();
const long = runs.filter(w => w.family !== "quick-look");
const brief = runs.filter(w => w.family === "quick-look");

test("continuity scripts have reproducible, distinct branches and bounded lengths", () => {
  assert.deepEqual(continuity(), runs);
  assert.equal(new Set(runs.map(w => w.name)).size, runs.length);
  assert.equal(new Set(runs.map(w => JSON.stringify(w.steps.map(s => s.prompt)))).size, runs.length);
  const families = new Set(long.map(w => w.family));
  assert.ok(families.size >= 3 && families.size <= 4);
  for (const family of families) {
    const group = long.filter(w => w.family === family);
    assert.ok(group.length >= 2 && group.length <= 3, family);
    assert.equal(new Set(group.map(w => w.seed)).size, group.length, family);
  }
  assert.ok(brief.length >= 12 && brief.length <= 16);
  for (const { name, steps } of brief) assert.ok(steps.length >= 1 && steps.length <= 6, name);
  for (const { name, steps } of long) assert.ok(steps.length >= 50 && steps.length <= 100, name);
});

test("costs are positive, cues follow visible actions and targets are strictly historical", () => {
  for (const { name, steps } of runs) {
    let seen = 0;
    for (const [i, s] of steps.entries()) {
      const label = `${name} step ${i}`;
      assert.ok(Number.isInteger(s.text) && s.text > 0, label);
      assert.ok(s.output && Number.isInteger(s.output) && s.output > 0, label);
      assert.equal(s.cue, s.kind === "capture" ? "capture" : s.sameTurn ? "neutral" : reviewCue(s.prompt!), label);
      assert.equal(s.phase, s.kind === "capture" ? "capture" : s.targets.length || s.images ? "compare" : "text", label);
      assert.equal(new Set(s.targets).size, s.targets.length, label);
      assert.ok(s.targets.every(t => Number.isInteger(t) && t >= 0 && t < seen), label);
      if (s.sameTurn || s.kind === "capture") {
        assert.ok(i > 0, label);
        assert.deepEqual(s.targets, [], label);
      }
      if (s.sameTurn) assert.deepEqual([s.kind, s.prompt], ["text", ""], label);
      else assert.ok(s.prompt?.trim(), label);
      if (s.kind === "text") {
        assert.deepEqual([s.images, s.imageTokens, s.imageBytes], [0, 0, 0], label);
      } else {
        assert.ok(Number.isInteger(s.images) && s.images > 0 && s.imageBytes > 0 && s.imageTokens > 0, label);
        if (s.kind === "capture") assert.equal(s.images, 1, label);
      }
      seen += s.images;
    }
  }
});

test("reconnects occur during tool work both mid-sequence and at the last capture before a question", () => {
  const resets = new Set<string>();
  for (const { name, steps } of long) {
    assert.ok(steps.some(s => s.sameTurn && s.text >= 5000), name);
    assert.ok(steps.some((s, i) => s.targets.length >= 2 && steps[i + 1]?.phase === "text"
      && !steps[i + 1].sameTurn), name);
    for (const [i, s] of steps.entries()) {
      if (!s.reset) continue;
      for (const t of [steps[i - 1], s]) {
        assert.ok(t && (t.kind === "capture" || t.sameTurn), name);
      }
      const next = steps[i + 1];
      assert.ok(next, name);
      if (next.kind === "capture" || next.sameTurn) resets.add(s.kind);
      else if (s.kind === "capture" && next.targets.length) resets.add("follow-up");
    }
  }
  assert.deepEqual(resets, new Set(["capture", "text", "follow-up"]));
});

test("ordered questions address the intended views, including across reconnects", () => {
  for (const { family, name, steps } of long) {
    const triples = steps.filter(s => s.targets.length === 3);
    if (family === "dome") {
      // Each stop has seven frames. The settled wide view is the second.
      assert.deepEqual(triples[0].targets, [1, 8, 15], name);
      assert.deepEqual(steps.filter(s => s.targets.length === 1).map(s => s.targets), [[9], [11]], name);
    } else if (family === "knitting") {
      assert.deepEqual(triples.map(s => s.targets), [[0, 4, 8], [3, 4, 5]], name);
    } else if (family === "booths") {
      // One plan, then each booth's board, detail, front, entry and revision.
      assert.deepEqual(triples[0].targets, [2, 7, 12], name);
      assert.deepEqual(steps.filter(s => s.targets.length).slice(0, 2).map(s => s.targets), [[3, 1], [5, 4]], name);
    }
  }
});

test("identical short openings branch into visual follow-ups, changes of mind and record-only answers", () => {
  const bySeed = (seed: number) => brief.find(w => w.seed === seed)!.steps;
  for (const seed of [1, 5]) {
    const opening = bySeed(seed).slice(0, 2);
    assert.equal(opening[1].kind, "capture");
    for (const offset of [1, 2, 3]) assert.deepEqual(bySeed(seed + offset).slice(0, 2), opening);
    assert.deepEqual(bySeed(seed)[2].targets, [0]);
    assert.deepEqual(bySeed(seed + 1)[2].targets, []);
    assert.deepEqual(bySeed(seed + 2).slice(2, 4).map(s => s.targets), [[0], [0]]);
  }
  assert.deepEqual(bySeed(4)[2].targets, []);
  assert.deepEqual(bySeed(8).slice(2).map(s => s.targets), [[], [0]]);
  assert.ok(brief.some(w => w.steps.every(s => !s.images)));
});
