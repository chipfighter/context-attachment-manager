import assert from "node:assert/strict";
import test from "node:test";
import { idleScenes } from "./eval-v20-idle-scenes.ts";
import { idleCost, idleWire } from "./eval-v20-idle-wire.ts";

const scene = (name: string) => idleScenes.find(s => s.name === name)!;

test("inactivity and reconnect change only the next opening request, even for full HTTP replays", () => {
  const row = { decoded: 500, encoded: 210, full: true, images: [], firstChange: "append", output: 10 };
  const rows = [
    { ...row, turn: "work", label: "start", input: 100, cached: 0 },
    { ...row, turn: "follow1", label: "follow1", input: 200, cached: 110, pauseMs: 3 * 60_000 },
    { ...row, turn: "follow1", label: "recall", input: 400, cached: 210 },
    { ...row, turn: "follow2", label: "follow2", input: 500, cached: 410, pauseMs: 1000, reconnect: true },
  ];
  const hot = idleCost(rows, null, false);
  assert.equal(hot.cost, 1200 * 20 - 730 * 19 + 40 * 100);
  assert.equal(hot.peak, 600 * 20 - 320 * 19 + 20 * 100);
  assert.equal(hot.peakRequest, 400 * 20 - 210 * 19 + 10 * 100);
  assert.equal(idleCost(rows, 5, false).cost, hot.cost);
  assert.equal(idleCost(rows, 2, false).cost, hot.cost! + 110 * 19);
  assert.equal(idleCost(rows, null, true).cost, hot.cost! + 410 * 19);
  const cold = idleCost(rows, 2, true);
  assert.equal(cold.misses, 2);
  assert.equal(cold.cached, 210);
  assert.equal(cold.peakFollowup, 500 * 20 + 10 * 100);
});

test("prompt header changes invalidate reuse exactly once and late edits keep their common prefix", async () => {
  const script = scene("stamp-font");
  const changes = ["instructions", "metadata", "model", "after", "tools", undefined] as const;
  const followups = changes.map((change, i) => ({
    prompt: "Draft revision " + (i + 1), answer: "Keep the font.", change, pauseMs: 19_000,
  }));
  const result = await idleWire({ ...script, followups });
  for (const arm of [result.native, result.cam]) {
    const rows = arm.rows.slice(arm.stop.requests);
    assert.deepEqual(rows.map(r => r.change), changes);
    assert.deepEqual(rows.map(r => r.firstChange), ["header", "append", "header", "append", "header", "append"]);
    assert.deepEqual(rows.map(r => r.cached > 0), [false, true, false, true, false, true]);
    assert(arm.windows.every(w => w.cost === arm.total.cost));
  }
});

test("reconnect is a pricing assumption and never forces a different production request", async () => {
  const job = scene("retouch-queue");
  const run = await idleWire(job);
  const warm = await idleWire({ ...job, followups: job.followups.map(f => ({ ...f, reconnect: false })) });
  assert.deepEqual(run.cam.rows.map(r => ({ ...r, reconnect: false })), warm.cam.rows.map(r => ({ ...r, reconnect: false })));
  assert.equal(run.cam.total.cost, warm.cam.total.cost);
  assert(run.cam.windows.find(w => w.coldReconnect && w.minutes === null)!.cost! > warm.cam.total.cost!);
  assert.deepEqual(run.cam.rows.at(-1)!.images, []);
});

test("a later lookup reuses the activation request even after a long pause", async () => {
  const clock = Date.now;
  for (const http of [false, true]) {
    const { cam } = await idleWire(scene("talkback"), { http });
    assert.equal(Date.now, clock);
    assert.equal(cam.checked, 1);
    const opening = cam.rows.find(r => r.label === "follow2")!;
    const recall = cam.rows.find(r => r.label === "recall")!;
    assert.equal(opening.pauseMs, 37 * 60_000);
    assert(opening.full && opening.reconnect);
    assert.equal(recall.pauseMs, undefined);
    assert.equal(recall.full, http);
    assert(recall.cached > 0);
    assert.equal(cam.windows.length, 12);
    for (const w of cam.windows) {
      const miss = w.coldReconnect || (w.minutes !== null && w.minutes < 37);
      assert.equal(w.cost, cam.total.cost! + (miss ? opening.cached * 19 : 0));
    }
  }
});

test("the simulated clock and environment are restored after an invalid visual answer", async () => {
  const clock = Date.now, root = process.env.CAM_DATA_DIR;
  const job = scene("badge-printer");
  const followups = job.followups.map(f => ({ ...f, answer: "unverified" }));
  await assert.rejects(idleWire({ ...job, followups }), assert.AssertionError);
  assert.equal(Date.now, clock);
  assert.equal(process.env.CAM_DATA_DIR, root);
});
