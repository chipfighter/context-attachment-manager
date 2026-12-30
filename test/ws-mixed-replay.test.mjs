// Only generated rollouts and in-process adapter calls. No socket, CLI or provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "cam-mixed-"));
after(() => rmSync(home, { recursive: true, force: true }));
Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
  CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex") });
const { rewriteBody } = await import("../plugin/src/adapters/codex/engine.ts");
const { WsTurn } = await import("../plugin/src/adapters/codex/ws.ts");
const { selectionDirOf } = await import("../plugin/src/core/paths.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");
const { encodePngRgba } = await import("../plugin/src/core/thumbnail.ts");
const { callTool } = await import("../plugin/src/mcp-codex.ts");

const pack = value => Buffer.from(JSON.stringify(value));
const text = text => ({ type: "input_text", text });
const image = (data, mime = "image/png") => ({ type: "input_image", image_url: `data:${mime};base64,${data}` });
const still = red => image(encodePngRgba(32, 32, Buffer.alloc(32 * 32 * 4, Buffer.from([red, 30, 80, 255]))).toString("base64"));
const originals = { "IMG-001": still(199), "IMG-002": still(200) };
const [a, b] = Object.values(originals);
const disabled = ["codex-attachment-manager@local"];

function fixture() {
  const threadId = randomUUID(), sessionsDir = join(home, "sessions"), dir = selectionDirOf();
  const day = new Date().toISOString().slice(0, 10);
  const folder = join(sessionsDir, ...day.split("-"));
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `rollout-${day}T00-00-00-${threadId}.jsonl`);
  const record = (type, payload) => appendFileSync(file, JSON.stringify({ type, payload }) + "\n");
  record("session_meta", { id: threadId, source: "cli" });
  const select = (auto = true, unchecked = {}) =>
    writeSelection({ threadId, auto, autoSince: "2026-01-01T00:00:00Z", unchecked }, dir);
  select();
  let turn_id, input = [];
  function add(row) {
    record("response_item", row);
    input.push(row);
    return row;
  }
  function permissions(disabled_plugin_ids) {
    record("turn_context", { turn_id, disabled_plugin_ids });
  }
  function ask(id, ...content) {
    turn_id = id;
    record("event_msg", { type: "task_started", turn_id });
    permissions([]);
    return add({ type: "message", role: "user", id, content });
  }
  function end(answer) {
    add({ type: "message", role: "assistant", content: [{ type: "output_text", text: answer }] });
    record("event_msg", { type: "task_complete", turn_id });
  }
  function compact(id) {
    input = [{ type: "compaction", id, encrypted_content: "opaque-" + id }];
    record("compacted", { replacement_history: input });
  }
  function read(call_id, ids) {
    const call = add({ type: "function_call", name: "mcp__codex_attachment_manager__cam_view_image",
      id: "item-" + call_id, call_id, arguments: JSON.stringify({ ids }) });
    return callTool("cam_view_image", { ids }, { threadId, itemId: call.id, callId: call_id,
      "x-codex-turn-metadata": { thread_id: threadId, turn_id } }, sessionsDir);
  }
  function fetch(call_id, ids) {
    const result = read(call_id, ids);
    assert.equal(result.isError, false);
    const output = result.content.map(p => p.type === "text" ? text(p.text) : image(p.data, p.mimeType));
    checkPairs(output, ids);
    return add({ type: "function_call_output", call_id, output });
  }
  function http() {
    const result = rewriteBody(pack({ input }), undefined, threadId, sessionsDir, dir, turn_id);
    assert.equal(result.report.skipped, undefined);
    return JSON.parse(result.body).input;
  }
  function frame(extra = {}) {
    return pack({ type: "response.create", input, ...extra, client_metadata: { thread_id: threadId, turn_id } });
  }
  return { ask, end, add, compact, permissions, read, fetch, http, frame, select,
    socket: () => new WsTurn({ threadId, sessionsDir, dir }) };
}

function checkPairs(parts, ids) {
  assert.equal(parts.length, ids.length * 2);
  ids.forEach((id, i) => {
    assert.equal(parts[i * 2].type, "input_text");
    assert.deepEqual(parts[i * 2].text.match(/IMG-\d+/g), [id]);
    assert.deepEqual(parts[i * 2 + 1], originals[id]);
  });
}

async function refused(f, reason) {
  const ws = f.socket();
  try {
    await assert.rejects(ws.prepare(f.frame()), reason);
    assert.equal(ws.busy, false);
  } finally { ws.close(); }
}

function uploaded() {
  const f = fixture();
  f.ask("first", text("Compare."), a, b);
  f.end("[//]: # (cam IMG-001 dark red)\n[//]: # (cam IMG-002 light red)\n\nSecond.");
  f.ask("edit", text("Recheck the second."));
  return f;
}

test("repeated retrieval preserves actual CAM labels, bytes and positions across two compactions", async () => {
  const f = uploaded();
  assert.notEqual(a.image_url, b.image_url);
  const first = f.fetch("again", ["IMG-002"]);
  assert.deepEqual(f.http().find(row => row.type === first.type), first);
  f.compact("c1");
  const one = f.http();
  assert.equal(one[0].id, "c1");
  checkPairs(one[2].content, ["IMG-002"]);

  const second = f.fetch("compare", ["IMG-002", "IMG-001"]);
  const full = f.http();
  assert.deepEqual(full.find(row => row.type === second.type), second);
  // The new fetch cannot retroactively change the prefix rebuilt at c1.
  assert.deepEqual(full.slice(0, one.length), one);
  assert.deepEqual(full.flatMap(row => row.output ?? row.content ?? []).filter(p => p.type === "input_image"), [b, b, a]);
  await refused(f, /same-size images require HTTP/);
  f.compact("c2");
  const two = f.http();
  assert.equal(two.length, 3);
  assert.equal(two[0].id, "c2");
  assert.equal(two[1].role, "developer");
  assert.equal(two[2].role, "user");
  checkPairs(two[2].content, ["IMG-001", "IMG-002"]);
  await refused(f, /same-size images require HTTP/);
});

test("a compaction invalidates a tool delta, a full rebuild can resume with the original", async t => {
  const f = uploaded();
  f.fetch("copy", ["IMG-002"]);
  f.compact("c1");
  const prev = f.socket(), fresh = f.socket();
  t.after(() => { prev.close(); fresh.close(); });
  const before = await prev.prepare(f.frame());
  assert.deepEqual(JSON.parse(before.data).input, f.http());
  prev.checkSelection();
  f.compact("c2");
  const call = f.add({ type: "function_call", name: "tool", call_id: "notes", arguments: "{}" });
  prev.observe(pack({ type: "response.completed", response: { id: "r1", status: "completed", output: [call] } }));
  const out = f.add({ type: "function_call_output", call_id: "notes", output: "ok" });
  await assert.rejects(prev.prepare(f.frame({ input: [out], previous_response_id: "r1" })), /unverified tool group/);
  const rebuilt = await fresh.prepare(f.frame());
  fresh.checkSelection();
  assert.equal(rebuilt.stats.delta, false);
  const visible = JSON.parse(rebuilt.data).input;
  assert.deepEqual(visible, f.http());
  checkPairs(visible[2].content, ["IMG-002"]);

  const next = f.add({ type: "function_call", name: "tool", call_id: "more", arguments: "{}" });
  fresh.observe(pack({ type: "response.completed", response: { id: "r2", status: "completed", output: [next] } }));
  const more = f.add({ type: "function_call_output", call_id: "more", output: "done" });
  const delta = f.frame({ input: [more], previous_response_id: "r2" });
  const resumed = await fresh.prepare(delta);
  fresh.checkSelection();
  assert.equal(resumed.stats.delta, true);
  assert.deepEqual(resumed.data, delta);
  assert.deepEqual([...visible, next, more], f.http());
});

test("a video result stays intact next to rebuilt originals and never becomes a still-image fetch", async () => {
  const f = uploaded();
  f.fetch("copy", ["IMG-002"]);
  f.compact("c1");
  f.add({ type: "message", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Checking clip." }] });
  f.compact("c2");
  const call = f.add({ type: "function_call", name: "video_read", call_id: "clip", arguments: "{}" });
  // A tiny mono PCM WAV with two nonzero samples.
  const audio = Buffer.from("524946462800000057415645666d74201000000001000100803e0000007d0000020010006461746104000000800080ff", "hex");
  const clip = f.add({ type: "function_call_output", call_id: "clip", output: [
    text("00:00.125"), { ...a, timestamp_seconds: 0.125 }, text("00:00.875"), { ...b, timestamp_seconds: 0.875 },
    { type: "input_audio", audio_url: "data:audio/wav;base64," + audio.toString("base64") },
  ] });
  await refused(f, /media requires HTTP/);
  const full = f.http();
  checkPairs(full[2].content, ["IMG-002"]);
  assert.deepEqual(full.slice(3), [call, clip]);
  const result = f.read("frame", ["IMG-003", "IMG-004"]);
  assert.equal(result.isError, true);
  assert.ok(result.content.every(p => p.type === "text"));
});

test("a turn opt-out survives a later empty permissions list and blocks retrieval", () => {
  const f = uploaded();
  f.permissions(disabled);
  f.permissions([]);
  const result = f.read("revoked", ["IMG-002"]);
  assert.equal(result.isError, true);
  assert.ok(result.content.every(p => p.type === "text"));
  assert.deepEqual(f.http(), JSON.parse(f.frame()).input);
});

test("an opt-out does not release an explicit manual exclusion or its earlier fetch", () => {
  const f = uploaded();
  f.fetch("copy", ["IMG-002"]);
  f.end("Checked.");
  f.ask("next", text("Continue."));
  f.select(false, { "first#1": { id: "IMG-002", at: "2026-01-02T00:00:00Z" } });
  f.permissions(disabled);
  const full = f.http();
  assert.deepEqual(full.flatMap(row => row.output ?? row.content ?? []).filter(p => p.type === "input_image"), [a]);
});

for (const timing of ["before", "after"]) {
  function revoked() {
    const f = uploaded();
    f.fetch("copy", ["IMG-002"]);
    if (timing === "before") f.permissions(disabled);
    f.compact("c1");
    if (timing === "after") f.permissions(disabled);
    return f;
  }

  test(`HTTP never restores a fetch revoked ${timing} the last compaction`, () => {
    const f = revoked();
    assert.deepEqual(f.http(), JSON.parse(f.frame()).input);
  });

  test(`WS never forwards a fetch revoked ${timing} the last compaction`, async () => {
    await refused(revoked(), /disabled|full rewrite failed/);
  });
}

test("an opt-out during encoding retires the restored WS original before sending", async () => {
  const f = uploaded(), ws = f.socket();
  try {
    f.fetch("copy", ["IMG-002"]);
    f.compact("c1");
    const frame = await ws.prepare(f.frame());
    checkPairs(JSON.parse(frame.data).input[2].content, ["IMG-002"]);
    ws.checkSelection();
    f.permissions(disabled);
    assert.throws(() => ws.checkSelection(), /changed/);
  } finally { ws.close(); }
});
