import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { sharedPrefix } from "./c5-replay.ts";
import { compare, defaultExits, verifyContext } from "./c6-replay.ts";

type Json = Record<string, any>;
const text = (text: string) => ({ type: "input_text", text });
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const calls = Array.from({ length: 24 }, (_, i) => "call_" + (i + 1));
const bank = calls.map((_, i) => ({
  frames: Array.from({ length: 20 }, (_, k) => Buffer.from([i, k])),
  track: Buffer.from([i]),
}));
const refs = bank.map(cut => ({ frames: cut.frames.map(digest), track: digest(cut.track) }));

function clip(revision: number, part: number) {
  const { frames, track } = bank[revision - 1];
  return [
    text("Attached video #" + part + " revision " + revision + ", page [0,2)s, requested range ends here. 20 consecutive frames"),
    ...frames.flatMap((data, i) => [text("PTS " + i + " at " + i / 10 + "s"),
      { type: "input_image", image_url: "data:image/png;base64," + data.toString("base64") }]),
    text("Audio track 1, [0,2)s, samples [0,48000) at 24000 Hz"),
    { type: "input_audio", audio_url: "data:audio/wav;base64," + track.toString("base64") },
  ];
}

function context(wide = false): Json[] {
  const previous = [1, 2, 3, 5, 7, 9];
  return calls.flatMap((call_id, i) => {
    const n = i + 1;
    const parts = wide && n <= 16 && n % 4 ? [text("Video attached here in an earlier completed request.")]
      : n % 4 ? clip(n, 1) : [...clip(previous[n / 4 - 1], 1), ...clip(n, 2)];
    return [{ type: "custom_tool_call", call_id },
      { type: "custom_tool_call_output", call_id, output: [text("Script completed"), ...parts] }];
  });
}

test("the same context can be sent in full or inherited except for the last A/B pair", () => {
  const rows = context();
  assert.deepEqual(verifyContext(rows, calls, refs, "keep"),
    { context: 30, frames: 600, tracks: 30, pngBytes: 1200, wavBytes: 30 });
  assert.deepEqual(verifyContext(rows, calls, refs, "ws"),
    { context: 30, frames: 40, tracks: 2, pngBytes: 80, wavBytes: 2 });
  const check = () => verifyContext(rows, calls, refs, "ws");
  const pair = rows.at(-1)!.output;
  rows.at(-1)!.output = [pair[0], ...clip(24, 1), ...clip(9, 2)];
  assert.throws(check, /result 24, revision 9/);
  rows.at(-1)!.output = pair;
  pair[3] = pair[5];
  assert.throws(check, /result 24, revision 9, frame 0/);
});

test("a damaged inherited frame, audio swap, wrong timestamp or wrong owner is observable", () => {
  const rows = context();
  const check = () => verifyContext(rows, calls, refs, "ws");
  const original = rows[1].output;
  rows[1].output = original.toSpliced(5, 1);
  assert.throws(check, /Incomplete result 1/);
  rows[1].output = original.with(-1, rows[3].output.at(-1));
  assert.throws(check, /result 1, revision 1, track/);
  rows[1].output = original.with(2, text("PTS 1 at 0.1s"));
  assert.throws(check, /timestamp 0/);
  rows[1].call_id = calls[1];
  assert.throws(check, /Wrong call at result 1/);
});

test("the wide window may omit only exited singles, breaking the prefix at the first omission", () => {
  const rows = context(true);
  assert.deepEqual(verifyContext(rows, calls, refs, "wide"),
    { context: 18, frames: 360, tracks: 18, pngBytes: 720, wavBytes: 18 });
  assert.deepEqual(sharedPrefix(context(), rows), { intact: false, clips: 0 });
  assert.throws(() => verifyContext(rows, calls, refs, "ws"), /Incomplete result 1/);
  rows[7].output = rows[1].output;
  assert.throws(() => verifyContext(rows, calls, refs, "wide"), /Incomplete result 4/);
});

test("capacity can retire more confirmed singles but cannot revive them or remove a comparison", () => {
  const before = context(true).slice(0, 40), rows = context(true).slice(0, 42);
  const note = rows[1].output;
  const check = () => defaultExits(rows, before);
  rows[35].output = note;
  assert.throws(check, /more recent single/);
  rows[33].output = note;
  const { exited, fresh } = check();
  assert.deepEqual(fresh, [17, 18]);
  assert.equal(verifyContext(rows, calls.slice(0, 21), refs, "default", exited).context, 12);
  const next = context(true).slice(0, 44);
  assert.throws(() => defaultExits(next, rows), /Reintroduced result 17/);
  rows[41].output = note;
  assert.throws(check, /new result or comparison 21/);
  rows[39].output = note;
  assert.throws(check, /new result or comparison 20/);
});

test("24 MP4 overwrites and six old-first comparisons survive zstd replay and linked PMD",
  { skip: process.env.CAM_TEST_VIDEO !== "1" || !["win32", "linux"].includes(process.platform), timeout: 600000 }, async () => {
    const { sourceMp4Bytes, httpKeep, httpWide, wsPmd, cachedTokens } = await compare();
    assert.equal(cachedTokens, null);
    assert(sourceMp4Bytes > 0);
    for (const arm of [httpKeep, httpWide, wsPmd]) {
      assert.equal(arm.requests, 25);
      assert.equal(arm.first, 30);
      assert.equal(arm.tracks, arm.first + arm.repeatedTracks);
      assert.equal(arm.frames, 600 + arm.repeatedFrames);
      assert.equal(arm.frames, arm.tracks * 20);
      assert.equal(arm.wavBytes, arm.tracks * 96044);
      assert(arm.pngBytes > 0 && arm.wireBytes > 0 && arm.jsonBytes > arm.pngBytes + arm.wavBytes);
      assert.equal(arm.cumulativeContextClips, arm.sharedPrefixClips + arm.outsidePrefixClips);
    }
    assert.deepEqual([httpKeep.linked, httpWide.linked, wsPmd.linked], [0, 0, 24]);
    assert.deepEqual([httpKeep.repeatedTracks, httpWide.repeatedTracks, wsPmd.repeatedTracks], [336, 216, 0]);
    for (const arm of [httpKeep, wsPmd]) {
      assert.deepEqual(arm.changedAt, []);
      assert.deepEqual([arm.peakContextClips, arm.intactPrefixes, arm.sharedPrefixClips], [30, 24, 336]);
    }
    assert.deepEqual(httpWide.changedAt, [11, 19]);
    assert.deepEqual([httpWide.peakContextClips, httpWide.intactPrefixes, httpWide.sharedPrefixClips], [18, 22, 204]);
    assert(wsPmd.wireBytes < httpWide.wireBytes && httpWide.wireBytes < httpKeep.wireBytes);
    assert(wsPmd.jsonBytes < httpWide.jsonBytes && httpWide.jsonBytes < httpKeep.jsonBytes);
  });
