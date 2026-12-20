import assert from "node:assert/strict";
import test from "node:test";
import { wirePolicy } from "./eval-v20-wire-policy.ts";

process.env.CAM_LANG = "zh";
process.env.CAM_MAX_BODY_MIB = "256";

test("budget additional originals, audit every reconnect and count rejected requests separately", async () => {
  const { scene, budget, continuous, interrupted, fullReplay } = await wirePolicy({ full: true, upstream: 640 * 1024 });
  assert.equal(scene.steps, 66);
  assert(scene.logBytes > 500_000);
  assert.equal(fullReplay.probes, scene.steps);
  assert(fullReplay.cam.peakEncoded < 1024 ** 2);
  assert(fullReplay.native.peakEncoded > 1024 ** 2);
  // Even when the actual delta fits, a hypothetical reconnect can fail sooner.
  assert.equal(fullReplay.cam.firstRejected?.call, "s41");
  assert.equal(interrupted.bounded.simulated.firstRejected?.call, "s43");
  assert.equal(interrupted.current.simulated.accepted, interrupted.bounded.simulated.accepted);
  assert.equal(interrupted.bounded.simulated.accepted, interrupted.bounded.simulated.firstRejected!.step - 1);
  assert.equal(continuous.bounded.simulated.accepted, scene.steps);

  for (const { current, bounded } of [continuous, interrupted]) {
    assert.deepEqual(current.rollovers, ["s15", "s25", "s35", "s45"]);
    assert.equal(bounded.rollovers.length, 2);
    assert(bounded.totalEncoded < current.totalEncoded);
    assert(bounded.proxyIngressEncoded! < current.proxyIngressEncoded!);
    assert.equal(bounded.peakEncoded, current.peakEncoded);
    assert(bounded.originalSteps > current.originalSteps);
    assert.equal(current.peakExtra, 0);
    assert.equal(bounded.peakOriginals, budget.maxOriginals);
    assert.equal(bounded.peakExtra, budget.maxExtra);
    assert(bounded.peakExtraUrlBytes <= budget.maxExtraUrlBytes);
    for (const d of bounded.decisions!) {
      const row = bounded.rows!.find(r => r.call === d.call)!;
      assert.equal(row.kind, d.defer ? "delta" : "rollover");
      if (d.defer) {
        assert(d.replayBytes >= budget.minReplayFloor);
        assert.equal(row.active.extra, d.retiring);
        assert.equal(row.active.extraUrlBytes, d.extraUrlBytes);
      } else {
        assert(row.refusedDelta);
        assert.equal(row.active.extra, 0);
      }
    }
  }
  assert(continuous.bounded.totalEncoded > continuous.native.totalEncoded);
  assert.deepEqual(continuous.bounded.rollovers, ["s25", "s45"]);
  // The absolute guard rolls over mid-batch when the viewport grows. Fewer
  // reconnects here actually cost more bytes than ordinary CAM.
  assert.deepEqual(continuous.absolute.rollovers, ["s25", "s38", "s45"]);
  assert(continuous.absolute.totalEncoded > continuous.current.totalEncoded);
  assert(continuous.absolute.peakEncoded > continuous.current.peakEncoded);

  const { bounded } = interrupted;
  assert.deepEqual(bounded.drops, ["layout19", "s43"]);
  for (const id of bounded.drops) {
    const i = bounded.rows!.findIndex(r => r.call === id);
    assert.equal(bounded.rows![i].active.extra, 0);
    assert.equal(bounded.rows![i + 1].kind, "delta");
  }
  assert.equal(bounded.rows!.find(r => r.call === "s19")!.active.extra, 10);
  const large = bounded.decisions!.find(d => d.call === "s45")!;
  assert(large.active <= budget.maxOriginals && large.retiring <= budget.maxExtra);
  assert(large.extraUrlBytes > budget.maxExtraUrlBytes && !large.defer);
});
