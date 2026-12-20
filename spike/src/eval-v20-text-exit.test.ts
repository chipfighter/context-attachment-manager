import assert from "node:assert/strict";
import test from "node:test";
import { exitGroups, replayExit, toolScenes } from "./eval-v20-text-exit.ts";

test("release at the first large log is causal and stays stable through later visual requests", () => {
  const scene = toolScenes()[1];
  const current = replayExit("current", scene), early = replayExit("early", scene);
  const stop = replayExit("early", { ...scene, questions: [], tail: 0 });
  assert.deepEqual(early.frames.slice(0, stop.frames.length), stop.frames);
  assert.deepEqual(early.frames.slice(0, 2), current.frames.slice(0, 2));
  const log = early.frames[2];
  assert.equal(log.label, "log0");
  assert.equal(log.kind, "replay");
  assert(log.extra > 0);
  assert.equal(early.ws - current.ws, log.extra);
  assert.equal(early.replays, 1);
  assert.equal(early.recalls, 2);
  assert.equal(current.recalls, early.recalls);
  assert.equal(early.output, current.output);
  assert.deepEqual(early.frames.map(f => f.images), [0, 1, 0, 0, 0, 1, 0, 1, 0]);
  assert(early.uncached < current.uncached - 9000);
  assert(early.cost < current.cost);
  assert(replayExit("native", scene).cost < early.cost);
});

test("a short result, pin, or missing feature leaves the current full request path intact", () => {
  const scene = { ...toolScenes()[1], questions: [] };
  for (const variant of [{ logs: [32, 91] }, { pinned: true }, { noNote: true }]) {
    const input = { ...scene, ...variant };
    assert.deepEqual(replayExit("early", input), replayExit("current", input));
  }
});

test("several smaller logs can jointly justify an earlier change, but it costs more at a stop", () => {
  const scene = exitGroups().chain[2];
  const current = replayExit("current", scene), early = replayExit("early", scene);
  assert.deepEqual(replayExit("single", scene), current);
  assert.equal(early.frames.find(f => f.kind === "replay")?.label, "log2");
  assert(early.cost < current.cost);
  const stop = { ...scene, tail: 0 };
  assert(replayExit("early", stop).cost > replayExit("current", stop).cost);
});

test("an additional in-turn detail requires a real fetch and can reverse the saving", () => {
  const scene = exitGroups().mixed[2];
  const current = replayExit("current", scene), early = replayExit("early", scene);
  assert.equal(current.recalls, 0);
  assert.equal(early.recalls, 1);
  assert.equal(early.frames.at(-2)!.images, 1);
  assert.equal(early.frames.at(-1)!.images, 0);
  assert(early.output > current.output);
  assert(early.cost > current.cost);
  assert(early.ws > current.ws);
});

test("losing the shared background on an extra WS replay can reverse the decision", () => {
  const scene = toolScenes()[4];
  const current = replayExit("current", scene), early = replayExit("early", scene);
  assert(early.warm < current.warm);
  assert(early.cold > current.cold);
});

test("new log size protects against stale accumulated evidence, not an abrupt stop", () => {
  for (const scene of exitGroups().mixed)
    assert.deepEqual(replayExit("guarded", scene), replayExit("current", scene));
  const [receipts, , , stopped] = exitGroups().handoffs;
  assert(replayExit("guarded", receipts).cost < replayExit("current", receipts).cost);
  assert(replayExit("guarded", stopped).cost > replayExit("current", stopped).cost);
});
