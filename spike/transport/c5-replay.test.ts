import assert from "node:assert/strict";
import test from "node:test";
import { compare, sharedPrefix, verifyContext } from "./c5-replay.ts";

const takes = Array.from({ length: 24 }, (_, i) => ({ data: Buffer.from([i + 1]) }));
const calls = takes.map((_, i) => "call_" + (i + 1));
function context() {
  const refs = [1, 2, 3, 5, 7, 9];
  const part = (revision: number) => ({ type: "input_audio",
    audio_url: "data:audio/wav;base64," + takes[revision - 1].data.toString("base64") });
  return calls.flatMap((call_id, i) => [
    { type: "custom_tool_call", call_id },
    { type: "custom_tool_call_output", call_id, output: i % 4 === 3
      ? [part(refs[Math.floor(i / 4)]), part(i + 1)] : [part(i + 1)] },
  ]);
}

test("repeated audio after a changed position is excluded from the common prefix", () => {
  const rows = context();
  assert.deepEqual(sharedPrefix(rows,rows),{intact:true,clips:30});
  const changed = structuredClone(rows);
  changed[8].call_id = "changed";
  assert.deepEqual(sharedPrefix(rows,changed),{intact:false,clips:5});
  assert.deepEqual(sharedPrefix(rows,[]),{intact:false,clips:0});
});

test("the loopback checks inherited WAV bytes, result ownership and comparison order", () => {
  const rows = context();
  const check = () => verifyContext(rows, calls, takes, true);
  assert.equal(check(), 30);
  rows.at(-1)!.output!.reverse();
  assert.throws(check, /Wrong WAV at result 24, part 1/);
  rows.at(-1)!.output!.reverse();
  rows[1].output = rows[3].output;
  assert.throws(check, /Wrong WAV at result 1/);
  rows[1].call_id = calls[1];
  assert.throws(check, /Wrong call at result 1/);
});

test("C4 may omit only the exited singles, while the linked WS chain must still contain them", () => {
  const rows = context();
  const omitted = [{ type: "input_text", text: "Audio attached here in an earlier completed request. Omitted only from this replay." }];
  const history = rows.map((row, i) => {
    const version = Math.floor(i / 2) + 1;
    return row.output && version <= 16 && version % 4 ? { ...row, output: omitted } : row;
  });
  assert.equal(verifyContext(history, calls, takes, false), 18);
  assert.throws(() => verifyContext(history, calls, takes, true), assert.AssertionError);
  history[7] = { ...history[7], output: omitted };
  assert.throws(() => verifyContext(history, calls, takes, false), assert.AssertionError);
});

test("one full input and 24 deltas retain all six requested pairs without resending previous results",
  { skip: process.env.CAM_TEST_ASTRA_VOICE !== "1" || process.platform !== "win32", timeout: 180000 }, async () => {
    const { httpZstd, wsPmd, reconnect, cachedTokens } = await compare();
    assert.equal(cachedTokens, null);
    for (const arm of [httpZstd, wsPmd, reconnect]) {
      assert.equal(arm.requests, 25);
      assert.equal(arm.first, 30);
      assert.equal(arm.clips, arm.first + arm.repeats);
      assert.equal(arm.wavBytes, arm.clips * 124844);
      assert.equal(arm.peakDecodedBytes, arm.peakContextClips * 187200);
      assert(arm.jsonBytes > arm.wavBytes && arm.wireBytes > 0);
    }
    assert.deepEqual([httpZstd.repeats, httpZstd.peakContextClips, httpZstd.intactPrefixes], [216, 18, 22]);
    assert.deepEqual(httpZstd.changedAt, [11, 19]);
    assert.deepEqual([wsPmd.repeats, wsPmd.peakContextClips, wsPmd.intactPrefixes], [0, 30, 24]);
    assert.deepEqual(wsPmd.changedAt, []);
    assert.deepEqual([httpZstd.linked, wsPmd.linked, reconnect.linked], [0, 24, 22]);
    assert.deepEqual([httpZstd.outsidePrefixClips,wsPmd.outsidePrefixClips,reconnect.outsidePrefixClips],[42,30,36]);
    assert.deepEqual([httpZstd.sharedPrefixClips,wsPmd.sharedPrefixClips,reconnect.sharedPrefixClips],[204,336,246]);
    assert.deepEqual([reconnect.repeats, reconnect.peakContextClips], [13, 24]);
    assert.deepEqual(reconnect.changedAt, [11]);
    assert(wsPmd.wireBytes < reconnect.wireBytes && reconnect.wireBytes < httpZstd.wireBytes);
    assert(wsPmd.wireBytes < httpZstd.wireBytes && wsPmd.jsonBytes < httpZstd.jsonBytes);
  });
