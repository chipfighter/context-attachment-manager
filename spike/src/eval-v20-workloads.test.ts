import assert from "node:assert/strict";
import test from "node:test";
import { workloads, type Workload, type WorkStep } from "./eval-v20-workloads.ts";

const dev = workloads("dev"), holdout = workloads("holdout");

test("holdout changes the phase sequence in every family as well as the seed", () => {
  const sequence = ({ steps }: Workload) => steps.map(s => s.phase)
    .filter((p, i, all) => p !== all[i - 1]).join("/");
  assert.equal(new Set([...dev, ...holdout].map(w => w.name)).size, dev.length + holdout.length);
  assert.deepEqual(new Set(dev.map(w => w.family)), new Set(holdout.map(w => w.family)));
  for (const w of holdout) {
    assert.ok(!dev.some(d => d.seed === w.seed));
    assert.ok(!dev.some(d => d.family === w.family && sequence(d) === sequence(w)), w.name);
  }
});

for (const [split, cases] of [["dev", dev], ["holdout", holdout]] as const) {
  test(`${split} has four reproducible runs per family and only refers to existing images`, () => {
    assert.deepEqual(workloads(split), cases);
    const families = new Set(cases.map(w => w.family));
    assert.equal(families.size, 8);
    for (const family of families) {
      const runs = cases.filter(w => w.family === family);
      assert.equal(runs.length, 4);
      assert.equal(new Set(runs.map(w => w.seed)).size, 4);
    }
    for (const { family, name, steps } of cases) {
      assert.ok(family === "short" ? steps.length <= 12 : steps.length >= 60 && steps.length <= 140, name);
      let seen = 0;
      for (const s of steps) {
        assert.ok(Number.isInteger(s.text) && s.text > 0);
        if (s.kind === "text") {
          assert.deepEqual([s.images, s.imageTokens, s.imageBytes], [0, 0, 0]);
          assert.equal(s.phase, s.targets.length ? "compare" : "text");
        } else {
          assert.ok(s.kind === "capture" ? s.images === 1 : s.images > 0);
          assert.ok(s.imageTokens > 0 && s.imageBytes > 0 && s.imageBytes % 4 === 0);
        }
        assert.ok(s.targets.every(t => Number.isInteger(t) && t >= 0 && t < seen), name);
        assert.equal(new Set(s.targets).size, s.targets.length);
        seen += s.images;
      }
    }
  });

  test(`${split} forks share the same history and visible request at the first different target`, () => {
    const visible = ({ phase, targets, ...request }: WorkStep) => request;
    for (const { seed, steps } of cases.filter(w => w.family === "fork-compare")) {
      const other = cases.find(w => w.family === "fork-text" && w.seed === seed)!.steps;
      assert.ok(other.every(s => !s.targets.length));
      const fork = steps.findIndex(s => s.targets.length);
      assert.ok(fork >= 20);
      assert.deepEqual(steps.slice(0, fork), other.slice(0, fork));
      assert.deepEqual(visible(steps[fork]), visible(other[fork]));
      assert.ok(steps.filter(s => s.targets.length).length >= 12);
      assert.equal(steps.length, other.length);
    }
  });

  test(`${split} includes noisy cues, long capture runs, old groups and transport disruptions`, () => {
    const words = cases.flatMap(w => w.steps).filter(s => s.kind === "text");
    assert.ok(words.some(s => s.targets.length && s.cue === "neutral"));
    assert.ok(words.some(s => !s.targets.length && s.cue === "compare"));
    assert.ok(words.some(s => s.targets.length && s.cue === "edit"));
    for (const { family, steps } of cases) {
      if (family === "long-run") assert.match(steps.map(s => s.kind[0]).join(""), /c{60}/);
      if (family === "retry-reset") assert.ok(steps.some(s => s.retry) && steps.some(s => s.reset));
      if (family === "old-groups") assert.ok(steps.slice(50).some(s =>
        s.targets.includes(0) && s.targets.some(t => t >= 20)));
    }
  });
}
