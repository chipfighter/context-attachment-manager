import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nativePlayback, nativeSource } from "../plugin/src/core/media/native-source.ts";
import { nativeReplay } from "../plugin/src/adapters/codex/native-audio.ts";
import { nativeToolFor } from "../plugin/src/adapters/codex/native-reader.ts";
import { loadRequestIndex } from "../plugin/src/adapters/codex/request-index.ts";

function wav(bytes) {
  const raw = Buffer.alloc(bytes, 255);
  raw.write("RIFF");
  raw.writeUInt32LE(bytes - 8, 4);
  raw.write("WAVEfmt ", 8);
  raw.writeUInt32LE(16, 16);
  raw.writeUInt16LE(1, 20);
  raw.writeUInt16LE(1, 22);
  raw.writeUInt32LE(8000, 24);
  raw.writeUInt32LE(8000, 28);
  raw.writeUInt16LE(1, 32);
  raw.writeUInt16LE(8, 34);
  raw.write("data", 36);
  raw.writeUInt32LE(bytes - 44, 40);
  return raw;
}

test("native audio accepts only canonical base64 across block and padding boundaries", () => {
  for (const size of [49150, 49152, 49154, 98308]) {
    const raw = wav(size), data = raw.toString("base64");
    assert.equal(nativeSource("audio/wav", data).digest, createHash("sha256").update(raw).digest("hex"));
    assert.equal(nativePlayback("audio/wav", data).data, data);
    const at = Math.min(65536, data.length - 4);
    assert.equal(data[at], "/");
    for (const c of ["_", "\u012f", " ", "=", "\n"]) {
      assert.equal(nativeSource("audio/wav", data.slice(0, at) + c + data.slice(at + 1)), undefined);
    }
    if (data.endsWith("=")) {
      const other = data.replace(/.(=+)$/, "/$1");
      assert.notEqual(other, data);
      assert.deepEqual(Buffer.from(other, "base64"), raw);
      assert.equal(nativeSource("audio/wav", other), undefined);
    }
  }
});

test("repeated audio replay rechecks the source, scope, reader and surviving positions", t => {
  const root = mkdtempDisposableSync(join(tmpdir(), "cam-audio-"));
  t.after(() => root.remove());
  const sessions = join(root.path, "sessions");
  mkdirSync(sessions);
  const threadId = randomUUID(), turn = randomUUID();
  const file = join(sessions, "rollout-2026-01-01T12-00-00-" + threadId + ".jsonl");
  const sound = { type: "input_audio", audio_url: "data:audio/wav;base64," + wav(49154).toString("base64") };
  const text = { type: "input_text", text: "before" };
  const user = { type: "message", id: "u", role: "user", content: [text, sound] };
  const reply = { type: "message", id: "a", role: "assistant", content: [{ type: "output_text", text: "ok" }] };
  const rows = [
    { type: "session_meta", payload: { id: threadId, source: "cli" } },
    { type: "event_msg", payload: { type: "task_started", turn_id: turn } },
    { type: "turn_context", payload: { turn_id: turn, disabled_plugin_ids: [] } },
    { type: "response_item", payload: user },
    { type: "response_item", payload: reply },
  ].map(row => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(file, rows);
  const tools = [{ type: "function", name: "cam_read_audio", parameters: nativeToolFor("en").inputSchema }];
  const input = [user, reply], index = loadRequestIndex(sessions, threadId, input, turn);
  const selection = { threadId, auto: true, unchecked: {} };
  const replay = (json = { tools, input }, settings = selection) =>
    nativeReplay(json, index, sessions, root.path, settings, turn, "en");
  const first = replay();
  assert.equal(first.report.omitted, 1);
  assert.deepEqual(replay(), first);
  assert.notEqual(replay(undefined, { ...selection, autoAt: "2026-02-02" }).input[0].content[1].text,
    first.input[0].content[1].text);
  assert.deepEqual(replay(), first);
  assert.equal(replay({ input, tools: [], tool_choice: "none" }), undefined);
  assert.equal(replay(undefined, { ...selection, auto: false }), undefined);
  assert.equal(replay({ tools, input: [{ ...user, content: [sound, text] }, reply] }), undefined);
  const changed = { ...sound, audio_url: sound.audio_url.replace("////", "///A") };
  assert.equal(replay({ tools, input: [{ ...user, content: [text, changed] }, reply] }), undefined);
  for (const other of [rows.replace("before", "after!"), rows.replace(sound.audio_url, changed.audio_url)]) {
    writeFileSync(file, other);
    assert.equal(replay(), undefined);
  }
});
