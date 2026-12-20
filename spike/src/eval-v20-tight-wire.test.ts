import assert from "node:assert/strict";
import test from "node:test";
import { scenes } from "./eval-v20-tight-scenes.ts";
import { auditReplay, tightWire } from "./eval-v20-tight-wire.ts";

process.env.CAM_LANG = "zh";

test("a full replay may keep nonadjacent groups but cannot split, resurrect or lose the latest one", () => {
  const shot = (n: number) => ({ call_id: "s" + n, output: [{ type: "input_image" }, { type: "input_image" }] });
  const omit = (n: number) => ({ call_id: "s" + n, output: [{ type: "input_text" }] });
  const log = { call_id: "log", output: "layout" };
  const input = [shot(1), shot(2), shot(3), log], retired = new Set<string>();
  assert.deepEqual(auditReplay(input, [shot(1), omit(2), shot(3), log], retired).visible, ["s1", "s3"]);
  assert.throws(() => auditReplay(input, input, retired), /reappeared/);
  assert.throws(() => auditReplay(input, [shot(1), omit(2), omit(3), log], new Set()), /latest/);
  const partial = shot(3);
  partial.output.pop();
  assert.throws(() => auditReplay(input, [shot(1), shot(2), partial, log], new Set()), /partial/);
  assert.throws(() => auditReplay([shot(1)], [omit(1)], new Set()), /first delivery/);
});

test("tight WS delivery counts refused uploads separately and preserves paired outputs through a log replay", async () => {
  const { steps, images, logFloors: [floor], trials: [blocked, tight, loose] } = await tightWire({
    ...scenes[0], count: 5, views: [[96, 60, 20]], pairs: [4], logs: { 4: 8 },
    drops: ["s3", "s4", "log4", "s5"], limitsKiB: [8, 16, 128],
  }, true);
  assert.equal(steps, 6);
  assert.equal(images, 6);
  assert.equal(blocked.cam.stop?.reason, "local");
  assert.equal(blocked.cam.accepted, blocked.cam.rows!.length);
  assert.equal(blocked.cam.totalEncoded, blocked.cam.rows!.reduce((sum, r) => sum + r.encoded, 0));
  assert.equal(tight.native.stop?.reason, "upstream");
  assert.equal(tight.native.accepted + 1, tight.native.rows!.length);
  assert.equal(tight.native.totalEncoded, tight.native.rows!.reduce((sum, r) => sum + r.encoded, 0));
  assert.equal(tight.cam.complete, true);
  assert.equal(tight.cam.images, images);
  assert(tight.cam.replays.find(r => r.call === "log4")!.visible.includes("s4"));
  assert.equal(floor.latest, "s4");
  assert(floor.encodedLogs > floor.rawLogs);
  assert(floor.encodedLogs + floor.latestOutputBytes < floor.decodedFloor);
  assert(floor.decodedFloor < tight.cam.rows!.find(r => r.call === "log4")!.decoded);
  assert(tight.cam.peakDecoded <= tight.limit);
  assert(loose.native.complete && loose.cam.complete);
  assert.equal(loose.cam.rows!.at(-1)!.originals, images);
});
