import assert from "node:assert/strict";
import test from "node:test";
import { auditSuffix, replayWire } from "./eval-v20-replay-wire.ts";

process.env.CAM_LANG = "zh";

test("decoded replay ceilings distinguish failed uploads from local refusal and still allow the next delta", async () => {
  const { trials: [blocked, tight, recover, loose] } = await replayWire({
    name: "tiny", sides: Array(9).fill(32), logs: { 7: 5 }, drops: ["s7", "layout7", "s8"],
  }, [8, 20, 28, 64].map(n => n * 1024), true);
  assert.equal(blocked.candidate.stop?.reason, "local");
  assert.equal(blocked.candidate.accepted, 7);
  assert.equal(blocked.candidate.rows!.length, 7);
  assert.equal(tight.candidate.complete,true);
  assert.deepEqual(tight.candidate.rows!.slice(-4).map(r => [r.call, r.originals]),
    [["s7", 3], ["layout7", 3], ["s8", 3], ["s9", 1]]);
  for (const run of [recover.native, recover.current]) {
    assert.equal(run.accepted, 6);
    assert.equal(run.stop?.reason, "upstream");
    assert.equal(run.rows!.at(-1)!.call, "s7");
    assert(run.rows!.at(-1)!.encoded < recover.limit);
    assert(run.peakDecoded > recover.limit);
  }
  assert(recover.candidate.complete);
  assert(recover.candidate.peakDecoded <= recover.limit);
  assert.deepEqual(recover.candidate.rows!.slice(-4).map(r => [r.call, r.originals]),
    [["s7", 5], ["layout7", 5], ["s8", 5], ["s9", 1]]);
  assert.equal(recover.candidate.drops, 3);
  assert.equal(loose.native.complete, true);
  assert.deepEqual(loose.current, loose.candidate);
});

test("full replay audit detects resurrection, a gap in recent screenshots or a missing fifth original", () => {
  const sent = (...ids: number[]) => ids.map(id => ({ call_id: "s" + id, output: [{ type: "input_image" }] }));
  assert.equal(auditSuffix(sent(3, 4, 5, 6, 7), 7, 2), 2);
  assert.throws(() => auditSuffix(sent(2, 3, 4, 5, 6, 7), 7, 2), /reappeared/);
  assert.throws(() => auditSuffix(sent(2, 3, 4, 6, 7), 7, 1));
  assert.throws(() => auditSuffix(sent(4, 5, 6, 7), 7, 2), /recent/);
});
