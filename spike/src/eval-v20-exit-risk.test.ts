import assert from "node:assert/strict";
import test from "node:test";
import { boundedExit } from "./eval-v20-exit-risk.ts";
import { forks } from "./eval-v20-exit-forks.ts";
import { replayExit } from "./eval-v20-text-exit.ts";

test("stop risk depends on paid history, possible reconnection and one-turn payback", () => {
  const q = { spent: 30000, now: 170000, warm: 182000, cold: 190000, deferred: 24000 };
  assert(boundedExit(q));
  assert(!boundedExit(q, true));
  assert(!boundedExit({ ...q, spent: q.spent - 1 }));
  assert(!boundedExit({ ...q, deferred: q.deferred - 1 }));
  assert(!boundedExit({ ...q, spent: 200000, warm: 182001, deferred: 40000 }));
});

test("one accepted quote does not see the fork, and equals the premium if stopped immediately", () => {
  const { stop, write, revisit, detail } = forks("development")[0];
  const budget = replayExit(boundedExit, stop);
  assert.equal(budget.replays, 1);
  for (const choice of [write, revisit]) {
    const branch = replayExit(boundedExit, choice);
    assert.deepEqual(branch.frames.slice(0, budget.frames.length), budget.frames);
    assert(branch.cost < replayExit("current", choice).cost);
  }
  const first = { ...stop, logs: stop.logs.slice(0, 1),
    fixture: { ...stop.fixture!, files: stop.fixture!.files.slice(0, 1) } };
  let quote = 0;
  const cut = replayExit(q => {
    quote = q.warm - q.now;
    return boundedExit(q);
  }, first);
  const usual = replayExit("current", first);
  assert(quote > 0 && quote <= 12000 && quote <= 0.06 * usual.cost);
  assert.equal(cut.cost - usual.cost, quote);
  const lookup = replayExit(boundedExit, detail);
  assert.equal(lookup.recalls, 1);
  assert(lookup.cost > budget.cost + 12000);
});

test("old cached suffix, inability to assume a warm replay and pins can each veto early retirement", () => {
  const [archive, tile] = forks("development");
  assert(replayExit("guarded", tile.stop).replays > 0);
  assert.deepEqual(replayExit(boundedExit, tile.stop), replayExit("current", tile.stop));
  assert.deepEqual(replayExit(q => boundedExit(q, true), archive.stop), replayExit("current", archive.stop));
  for (const flags of [{ pinned: true }, { noNote: true }]) {
    const scene = { ...archive.write, ...flags };
    assert.deepEqual(replayExit(boundedExit, scene), replayExit("current", scene));
  }
});
