import assert from "node:assert/strict";
import test from "node:test";
import { digest, project, sample, type Receipt } from "./astra-clips.ts";

const { data } = sample();
const receipt: Receipt = { thread: "t", turn: "1", tool: "cam_listen", ref: "CAM-CLIP-test", hash: digest(data) };
const call = { type: "custom_tool_call", name: "exec", call_id: "c" };
const part = { type: "input_text", text: receipt.ref };
const result = { type: "custom_tool_call_output", call_id: "c", output: [part] };
const audio = { type: "input_audio", audio_url: "data:audio/wav;base64," + data };

test("the same verified retry receives the same WAV without changing the host input", () => {
  const items = [call, result];
  const one = project(items, [receipt], "t", "1", data);
  assert.deepEqual(one.input[1].output, [part, audio]);
  assert.deepEqual(project(items, [receipt], "t", "1", data), one);
  assert.deepEqual(items[1], { type: "custom_tool_call_output", call_id: "c", output: [part] });
});

test("no release from a copied prompt, wrong call, unrelated turn or another thread", () => {
  const items = [call, result];
  const user = { type: "message", role: "user", content: [part] };
  for (const q of [[user], [result], [result, call], [{ ...call, name: "other" }, result],
    [call, { ...result, call_id: "unrelated" }]]) {
    assert.equal(project(q, [receipt], "t", "1", data).injected, 0);
  }
  assert.equal(project(items, [receipt], "x", "1", data).injected, 0);
  assert.equal(project(items, [receipt], "t", "2", data).injected, 0);
  assert.equal(project(items, [], "t", "1", data).injected, 0);
  assert.throws(() => project(items, [receipt, receipt], "t", "1", data), /ambiguous/);
  assert.throws(() => project([call, { ...result, output: [part, part] }], [receipt], "t", "1", data), /ambiguous/);
});

test("an unavailable or overwritten source never substitutes a different recording", () => {
  for (const out of [project([call, result], [receipt], "t", "1", data, true),
    project([call, result], [receipt], "t", "1", Buffer.from("new content").toString("base64"))]) {
    assert.equal(out.absent, 1);
    assert.equal(out.injected, 0);
    assert.match(out.input[1].output[0].text, /unavailable/);
  }
});

test("an exact pilot is replaced in place, unrelated native audio is preserved", () => {
  const r = { ...receipt, tool: "read_audio", ref: Buffer.from("test pilot").toString("base64") };
  const pilot = { ...audio, audio_url: "data:audio/wav;base64," + r.ref };
  const items = [call, { ...result, output: [part, pilot, audio] }];
  const out = project(items, [r], "t", "1", data);
  assert.equal(out.native, 1);
  assert.equal(out.carrier, 1);
  assert.deepEqual(out.input[1].output, [part, audio, audio]);
  assert.throws(() => project(items, [r], "t", "2", data), /unresolved pilot/);
});
