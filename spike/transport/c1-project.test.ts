import assert from "node:assert/strict";
import test from "node:test";
import { excerpt, sample } from "./astra-clips.ts";
import { verifyOutput } from "./c1-binding.ts";
import { projectAudio, type AudioSlot } from "./c1-project.ts";

const wav = Buffer.from(sample().data, "base64");
const a = { callId: "call_a", marker: "CAM-READY-a", wav };
const b = { callId: "call_b", marker: "CAM-READY-b", wav: Buffer.from(excerpt(wav), "base64") };
const text = (text: string) => ({ type: "input_text", text });
const sound = (s: AudioSlot) => ({ type: "input_audio", audio_url: "data:audio/wav;base64," + s.wav.toString("base64") });
const call = (s: AudioSlot) => ({ type: "custom_tool_call", name: "exec", namespace: "functions", call_id: s.callId });
const banner = text("Script completed\nWall time 0.1 seconds\nOutput:\n");
const result = (s: AudioSlot) => ({ type: "custom_tool_call_output", call_id: s.callId, output: [banner, text(s.marker)] });

test("without an authenticated slot, text and native audio pass through untouched", () => {
  const input = [call(a), result(a), { type: "function_call_output", call_id: "other", output: [sound(b)] }];
  const out = projectAudio(input, []);
  assert.equal(out.count, 0);
  assert.equal(out.input, input);
  assert.throws(() => projectAudio([{ type: "message", role: "user", content: [text(a.marker)] }], [a]), /missing audio output/);
});

test("parallel outputs retain host order and receive only their own WAV on every full retry", () => {
  const other = { type: "function_call_output", call_id: "other", output: [sound(a)] };
  const input = [other, call(a), call(b), result(b), result(a)];
  const original = structuredClone(input);
  for (const s of [a, b]) assert(verifyOutput(input, s.callId, s.marker));
  const projected = projectAudio(input, [a, b]);
  assert.equal(projected.count, 2);
  assert.deepEqual(projected.input, [other, call(a), call(b),
    { ...result(b), output: [banner, text(b.marker), sound(b)] },
    { ...result(a), output: [banner, text(a.marker), sound(a)] }]);
  assert.deepEqual(projectAudio(input, [b, a]), projected);
  assert.deepEqual(input, original);
  assert.throws(() => projectAudio(projected.input, [a, b]), /unexpected original/);
});

test("an independently bound function output can arrive alone in a WS delta", () => {
  const output = { type: "function_call_output", call_id: a.callId, output: a.marker };
  assert(!verifyOutput([output], a.callId, a.marker));
  assert.deepEqual(projectAudio([output], [a]), {
    count: 1, input: [{ ...output, output: [text(a.marker), sound(a)] }],
  });
  assert.equal(output.output, a.marker);
});

test("missing, copied, swapped or repeated receipts fail the entire projection without mutating input", () => {
  for (const input of [[result(a)], [result(a), result(a), result(b)],
    [result(a), { ...result(b), call_id: "wait" }], [result(a), result(b), { ...result(a), call_id: "copy" }],
    [{ ...result(a), call_id: b.callId }, { ...result(b), call_id: a.callId }],
    [result(a), { ...result(b), output: [text(b.marker), text(b.marker)] }],
    [result(a), { ...result(b), output: [text("quoted " + b.marker)] }],
    [result(a), { ...result(b), output: [text(b.marker), sound(a)] }]]) {
    const original = structuredClone(input);
    assert.throws(() => projectAudio(input, [a, b]), /missing audio output|receipt position mismatch|unexpected original/);
    assert.deepEqual(input, original);
  }
});

test("ambiguous slot assignments and invalid WAV headers fail before projection", () => {
  const input = [result(a), result(b)];
  for (const invalid of [{ ...b, callId: "" }, { ...b, marker: "" }, { ...b, callId: a.callId }, { ...b, marker: a.marker }])
    assert.throws(() => projectAudio(input, [a, invalid]), /ambiguous receipt/);
  for (const bytes of [wav.subarray(0, 43), Buffer.alloc(44), Buffer.concat([wav.subarray(0, 8), Buffer.alloc(36)])])
    assert.throws(() => projectAudio(input, [a, { ...b, wav: bytes }]), /invalid fixture WAV/);
});
