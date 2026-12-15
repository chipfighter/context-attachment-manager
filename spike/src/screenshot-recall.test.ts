import assert from "node:assert/strict";
import test from "node:test";
import { replayScreens } from "./screenshot-recall.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";

test("pinned occurrences cannot leak into suggestions across an intervening gap", () => {
  const {pages} = [...screenshotSequences(1)].find(c=>c.kind==="warning")!;
  const pinned = new Set(["IMG-010"]);
  const { en,zh,hints } = replayScreens(pages,pinned);
  assert.equal(hints.hues.some(h=>h.color==="red"),false);
  for (const list of [en,zh]) {
    assert.doesNotMatch(list.candidate,/IMG-010/);
    assert.equal(list.grouped.split("\n").length,3);
    assert.match(list.grouped.split("\n")[2],/^IMG-011 /);
  }
});

test("a grouped compaction can still address each original, including a small change or a false lead", () => {
  const cases = [...screenshotSequences(1)];
  for (const kind of ["tiny","heart","frequent"]) {
    const {pages} = cases.find(c=>c.kind===kind)!;
    const {frames,hints,en,zh} = replayScreens(pages);
    const ids = Array.from({length:20},(_,i)=>"IMG-" + String(i+1).padStart(3,"0"));
    assert.deepEqual(frames.map(f=>f.id),ids);
    assert.deepEqual(frames.map(f=>f.bytes),pages);
    for (const {original,grouped,candidate} of [en,zh]) {
      assert.deepEqual(grouped.match(/IMG-\d+/g),ids);
      assert.ok(candidate.length < original.length && candidate.startsWith(grouped));
    }
    // Seed 1 puts a real tiny alert on step 17, a mere heart on step 4
    // and six alerts on steps 3,6,...,18. Color is not a decision rule.
    const red = hints.hues.find(h => h.color === "red");
    if (kind==="frequent") assert.equal(red,undefined);
    else assert.deepEqual(red?.ids,kind==="tiny"?["IMG-017"]:["IMG-004"]);
  }
});
