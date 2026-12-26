import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { compactRolloutRecord, readThreadHistory, readVerifiedThreadHistory, verifiedAudioParts } from "../../plugin/src/adapters/codex/thread-index.ts";
import { line, THREAD, turn } from "./testfixtures.ts";

const audio = (data: string) => ({ type: "input_audio", audio_url: "data:audio/wav;base64," + data });
const small = audio("QUJD");
const large = audio("A".repeat(128 * 1024));
const last = audio("B".repeat(128 * 1024));
const output = {
  type: "custom_tool_call_output", id: "out_1", call_id: "call_1",
  output: [large, { type: "input_text", text: "between" }, small, last],
};
const expected = new Map([[0, large.audio_url], [2, small.audio_url], [3, last.audio_url]]);
const meta = line("session_meta", { id: THREAD });
function fixture(t: TestContext, body: string, read = readVerifiedThreadHistory) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "cam-audio-index-"));
  t.after(() => dir.remove());
  const file = join(dir.path, "rollout-2026-12-17T00-00-00-" + THREAD + ".jsonl");
  const text = meta + body;
  writeFileSync(file, text);
  return { file, text, dir: dir.path, rows: read(dir.path, THREAD).slice(1).map(row => row.payload) };
}

test("rollout audio stays lazy across compactions and all original parts verify with one parse", t => {
  const compacted = { message: "压缩", replacement_history: [output, output, output] };
  const { rows: [item, copy] } = fixture(t, line("response_item", output) + line("compacted", compacted));
  for (const row of [item, ...copy.replacement_history]) {
    for (const i of [0, 3]) assert.equal(typeof Object.getOwnPropertyDescriptor(row.output[i], "audio_url")?.get, "function");
  }
  assert.equal(verifiedAudioParts(copy.replacement_history[0]), undefined);
  assert.equal(verifiedAudioParts({ ...item }), undefined);
  const parse = t.mock.method(JSON, "parse");
  assert.deepEqual(verifiedAudioParts(item), expected);
  assert.equal(parse.mock.callCount(), 1);
  parse.mock.restore();
  assert.equal(JSON.stringify(item), JSON.stringify(output));
  assert.equal(JSON.stringify(copy), JSON.stringify(compacted));
  [item.output[0], item.output[3]] = [item.output[3], item.output[0]];
  assert.equal(verifiedAudioParts(item), undefined);
});

test("small user audio verifies directly and altered owners or unrelated content do not qualify", t => {
  const user = { type: "message", role: "user", id: "msg_1", content: [small] };
  const { rows: [item, assistant, malformed] } = fixture(t, line("response_item", user) +
    line("response_item", { ...user, role: "assistant" }) +
    line("response_item", { ...user, content: [small, { type: "input_audio" }] }));
  assert.equal(Object.getOwnPropertyDescriptor(item.content[0], "audio_url")?.value, small.audio_url);
  assert.deepEqual(verifiedAudioParts(item), new Map([[0, small.audio_url]]));
  assert.equal(verifiedAudioParts(assistant), undefined);
  assert.equal(verifiedAudioParts(malformed), undefined);
  item.id = "msg_2";
  assert.equal(verifiedAudioParts(item), undefined);
  item.id = user.id;
  item.content[0].audio_url = audio("QUJE").audio_url;
  assert.equal(verifiedAudioParts(item), undefined);
});

test("the complete original audio row must survive appends, same-size edits and archive changes", t => {
  const { file, text, rows: [item] } = fixture(t, line("response_item", output));
  appendFileSync(file, turn("next"));
  assert.deepEqual(verifiedAudioParts(item), expected);
  for (const edited of [text.replace("call_1", "call_2"), text.replace("between", "changed"),
    text.replace("QUJD", "QUJE"), text.replace("AAAA", "BAAA"), text.slice(0, -1)]) {
    writeFileSync(file, edited);
    assert.equal(verifiedAudioParts(item), undefined);
    assert.throws(() => item.output[0].audio_url);
  }
  renameSync(file, file + ".gone");
  assert.equal(verifiedAudioParts(item), undefined);
  writeFileSync(file + ".zst", zstdCompressSync(Buffer.from(text)));
  assert.deepEqual(verifiedAudioParts(item), expected);
  writeFileSync(file + ".zst", zstdCompressSync(Buffer.from(text.replace("QUJD", "QUJE"))));
  assert.equal(verifiedAudioParts(item), undefined);
});

test("a permissive panel read cannot authorize an audio row following a gap", t => {
  const { dir, rows: [item] } = fixture(t, "{broken}\n" + line("response_item", output), readThreadHistory);
  assert.equal(verifiedAudioParts(item), undefined);
  assert.throws(() => readVerifiedThreadHistory(dir, THREAD));
});

test("compacting a multi-megabyte replacement history excludes audio bytes from retained weight", t => {
  const payload = { replacement_history: Array(12).fill(output) };
  const { file } = fixture(t, "");
  const text = line("compacted", payload);
  appendFileSync(file, text);
  const { row, weight } = compactRolloutRecord(Buffer.from(text.slice(0, -1)), Buffer.byteLength(meta), file, JSON.parse(text));
  assert.ok(weight < 64 * 1024);
  assert.equal(row.payload.replacement_history[11].output[0].audio_url, large.audio_url);
});
