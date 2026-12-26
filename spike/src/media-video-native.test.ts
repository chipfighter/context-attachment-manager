import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteIndexedInput } from "../../plugin/src/adapters/codex/engine.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { loadThreadIndex, verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { logSource, logToolFor } from "../../plugin/src/adapters/codex/tool-logs.ts";
import { containsNativeVideo, nativeVideoPositions } from "../../plugin/src/adapters/codex/video-native.ts";
import { needsFullMedia } from "../../plugin/src/adapters/codex/ws-images.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { rememberImageDigest } from "../../plugin/src/core/images.ts";
import type { Selection } from "../../plugin/src/core/selection.ts";
import { nativeSession } from "../../plugin/src/handoff-native.ts";
import { blue, line, red, startThread, THREAD, turn } from "./testfixtures.ts";
import { images, workspace } from "./visual-fixtures.ts";

type Json = Record<string, any>;
const picture = (data = blue) => ({ type: "input_image", image_url: "data:image/png;base64," + data.toString("base64") });
const audio = { type: "input_audio", audio_url: "data:audio/wav;base64,AQID" };
const text = (text: string) => ({ type: "input_text", text });
const user = (...content: Json[]) => ({ type: "message", role: "user", content });
const call = (call_id: string, name = "video_read") => ({ type: "function_call", name, call_id, arguments: "{}" });
const output = (call_id: string, ...output: Json[]) => ({ type: "function_call_output", call_id, output });
const auto = { threadId: THREAD, auto: true, unchecked: {} };
const manual = { ...auto, auto: false };

// Compare immutable parsed inputs, including ordered keys and unknown fields.
// A deferred field can only be vouched for on its original owner. Never read
// or re-serialize it to prove that another object would emit the same bytes.
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false;
  const left = Object.keys(a), right = Object.keys(b);
  return left.length === right.length && left.every((key, i) => {
    if (key !== right[i]) return false;
    const x = Object.getOwnPropertyDescriptor(a, key)!, y = Object.getOwnPropertyDescriptor(b, key)!;
    return "value" in x && "value" in y && same(x.value, y.value);
  });
}

// Offline integrity check only. A manual exclusion must never be rolled back.
function nativeVideoIntact(before: Json[], after: Json[]) {
  const original = nativeVideoPositions(before), sent = nativeVideoPositions(after);
  if (original.size !== sent.size) return false;
  for (const i of original) if (!sent.has(i) || !same(before[i], after[i])) return false;
  return true;
}

function fixture(t: TestContext, first: Json[], compact = false) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "cam-native-video-"));
  t.after(() => scratch.remove());
  const dir = scratch.path;
  const second = user(text("later"));
  const marker = { type: "compaction", id: "marker" };
  const file = startThread(dir, THREAD, {}, 0, turn("first") + first.map(item => line("response_item", item)).join("") +
    (compact ? line("compacted", { replacement_history: [marker] }) : "") +
    turn("later") + line("turn_context", { turn_id: "later", disabled_plugin_ids: [] }) + line("response_item", second));
  const input: Json[] = [...(compact ? [marker] : first), second];
  const index = loadRequestIndex(dir, THREAD, input, "later");
  assert.ok(!index.requestAmbiguous);
  function send(selection: Selection, wire = input, extra = {}, limit?: number) {
    const json = { input: wire, ...extra };
    const { report } = rewriteIndexedInput(json, index, selection, dir, "later", null,
      limit ? { budget: { dir, limit, stage() {} } } : {});
    return { sent: json.input, report };
  }
  return { input, index, send, panel: () => loadThreadIndex(dir, THREAD), file };
}

test("native structures veto projection without treating prose, filenames, or a bare file ID as video", () => {
  for (const part of [
    { type: "input_video", file_id: "provider" }, { type: "input_video_reference", video_id: "server" },
    { type: "input_file", file_id: "provider", mime_type: "video/mp4" }, { type: "future_video_stream" },
    { type: "input_file", file_data: "data:video/mp4;base64,AQID" },
    { type: "unknown", video_url: "opaque" }, { type: "input_image", timestamp_seconds: 1, file_id: "frame" },
  ]) assert.equal(containsNativeVideo([user(part)]), true);
  for (const item of [
    user(text('{"type":"input_video"} video_read film.mp4')), user({ type: "input_file", filename: "film.mp4", file_id: "x" }),
    user({ type: "input_image", file_id: "video" }), output("c", picture(), text("video_read")),
    { type: "custom_tool_call", name: "exec", input: "tools.video_read(...)" },
    { type: "additional_tools", tools: [{ type: "video_read" }] }, call("s", "video_settings"), user(audio),
  ]) assert.equal(containsNativeVideo([item]), false);
  assert.equal(containsNativeVideo([call("s"), output("s", picture())]), true);
  assert.equal(containsNativeVideo([call("s", "mcp__codex_apps__video_understanding_video_view")]), true);
  assert.equal(containsNativeVideo([output("s", picture()), output("a", audio)]), false);
  assert.equal(containsNativeVideo([output("s", picture(), audio)]), true);
  assert.equal(needsFullMedia([{ type: "video_read_call_output", output: { frames: [] } }]), true);
  assert.equal(needsFullMedia([call("s", "exec_command"), output("s", picture())]), false);
});

test("independent audio and picture helpers retain ordinary selection only with exact ordered evidence", () => {
  const action = { type:"custom_tool_call", name:"exec", call_id:"separate", input:"image(still); audio(voice);" };
  const result = { type:"custom_tool_call_output", call_id:"separate", output:[text("one"),picture(),audio] };
  assert.equal(nativeVideoPositions([action,result]).size,0);
  for (const input of ["unknown()", "audio(voice); image(still)", "image(frame());audio(voice)",
    'text("image(still); audio(voice);")']) {
    assert.equal(nativeVideoPositions([{...action,input},result]).size,2);
  }
  const timed = {...result,output:[{...picture(),timestamp_seconds:1},audio]};
  assert.equal(nativeVideoPositions([action,timed]).size,2);
  assert.equal(nativeVideoPositions([result]).size,1);
  assert.equal(containsNativeVideo([action,result]),true);
});

test("client video_read, desktop uploads and server references preserve bytes, track order and page boundaries", t => {
  const page = { type: "video_read_call_output", call_id: "page", output: {
    frames: [0, 0.41, 0.5].map(timestamp_seconds => ({ timestamp_seconds, image_url: picture().image_url })),
    audio: [{ start_seconds: 0, audio_url: audio.audio_url }, { start_seconds: 0.02, file_id: "second" }],
    has_more: true, next_page_token: "next", extension: { value: 1 },
  } };
  const rows: Json[] = [
    user(text("first"), { type: "input_video", video_url: "data:video/mp4;base64,AQID" },
      { type: "input_video_reference", video_id: "server", file_id: "provider" }),
    { type: "video_read_call", call_id: "page", video_id: "server", start_seconds: 0, end_seconds: 2 },
    page, { type: "unknown_page", call_id: "page", cursor: "next", has_more: false },
  ];
  const { input, send, panel } = fixture(t, rows);
  assert.deepEqual(findImages(input), []);
  assert.deepEqual(panel().images, []);
  const { sent } = send(auto);
  assert.equal(JSON.stringify(sent), JSON.stringify(input));
  assert.equal(nativeVideoIntact(input, structuredClone(sent)), true);
  assert.deepEqual(nativeVideoPositions(input), new Set([0, 1, 2, 3]));
  for (const change of [
    (r: Json[]) => r[0].content[2].file_id = "other",
    (r: Json[]) => r[2].output.frames[1].timestamp_seconds = 0.42,
    (r: Json[]) => r[2].output.frames[1].image_url = picture(red).image_url,
    (r: Json[]) => r[2].output.audio.reverse(),
    (r: Json[]) => r[2].output.audio[0].audio_url += "AA",
    (r: Json[]) => delete r[2].output.next_page_token,
    (r: Json[]) => r[2].output.extension.value++,
    (r: Json[]) => r.splice(3, 1),
    (r: Json[]) => r.unshift(user(text("move"))),
  ]) {
    const changed = structuredClone(input);
    change(changed);
    assert.equal(nativeVideoIntact(input, changed), false);
  }
});

test("flat video groups stay intact while an identical ordinary screenshot retains its old panel ID and policy", t => {
  const first = [
    user(text("first")), call("flat"), output("flat", picture(), picture(red)),
    { type: "custom_tool_call", call_id: "mixed", name: "exec", input: "unknown()" },
    { type: "custom_tool_call_output", call_id: "mixed", output: [picture(), audio, text("x".repeat(5000))] },
    call("shot", "exec_command"), output("shot", picture(), text("film.mp4")),
  ];
  const { send, input, panel, index, file } = fixture(t, first);
  const raw = readFileSync(file);
  const ids = ["IMG-001", "IMG-002", "IMG-003", "IMG-004"];
  assert.deepEqual(panel().images.map(i => i.id), ids);
  assert.deepEqual(index.images.map(verifiedImages(index).available), [false, false, false, true]);
  const { sent, report } = send(auto);
  assert.deepEqual(report.replaced.map((r: Json) => r.id), ["IMG-004"]);
  assert.equal(report.images, 1);
  assert.ok(nativeVideoIntact(input, sent));
  for (const i of [2, 4]) assert.equal(sent[i], first[i]);
  assert.equal(logSource(first[3], first[4]), undefined);
  const excluded = { ...manual, unchecked: { "function_call_output:flat#1": { id: "IMG-002", at: "now" } } };
  const saved = structuredClone(excluded);
  const edited = send(excluded);
  const flat = edited.sent.find(i => i.type === "function_call_output" && i.call_id === "flat")!;
  assert.deepEqual(flat.output.map((p: Json) => p.type), ["input_image", "input_text"]);
  assert.deepEqual(edited.report.replaced.map((r: Json) => r.id), ["IMG-002"]);
  assert.ok(!JSON.stringify(edited.sent).includes(picture(red).image_url));
  assert.deepEqual(index.images.map(i => i.id), ids);
  assert.deepEqual(excluded, saved);
  assert.deepEqual(readFileSync(file), raw);
  assert.equal(input[2].output[1].image_url, picture(red).image_url);
});

test("a video result cannot reintroduce a manually excluded image via a verified copy", t => {
  const first = [{ ...user(text("first"), picture()), id: "upload" }, call("v"),
    output("v", text("[Image IMG-001 fetched original | upload]"), picture(), audio, picture(red))];
  const { send, index } = fixture(t, first);
  assert.equal(index.copies.get("function_call_output:v#0")?.of, "IMG-001");
  const { sent } = send({ ...manual, unchecked: { "upload#0": { id: "IMG-001", at: "now" } } });
  assert.ok(!JSON.stringify(sent).includes(picture().image_url));
  assert.deepEqual(sent.find(i => i.type === "function_call_output")?.output.slice(-2), [audio, picture(red)]);
});

test("rollout-only and wire-only evidence each protect a silent page without touching streaming getters", t => {
  const first = [user(text("first")), call("v"), output("v", picture())];
  const { input, send, index } = fixture(t, first);
  const lazy = { type: "input_image", get image_url() { throw Error("read deferred frame"); } };
  rememberImageDigest(lazy, index.images[0]);
  const altered = [input[0], call("v", "other"), output("v", lazy), input[3]];
  assert.equal(send(auto, altered).sent, altered);
  const unknown = fixture(t, first.with(1, call("v", "other")));
  const wire = [input[0], call("v"), output("v", lazy), input[3]];
  assert.equal(unknown.send(auto, wire).sent, wire);
  const nested = { type: "future", output: { frames: [lazy], audio: { get audio_url() { throw Error(); } } } };
  assert.ok(containsNativeVideo([nested]));
  assert.ok(nativeVideoIntact([nested], [nested]));
  assert.equal(nativeVideoIntact([nested], [{ ...nested, output: {} }]), false);
});

test("compaction never restores a frame as a pinned or checked standalone image", t => {
  const first = [user(text("first")), call("v"), output("v", picture(), audio)];
  const { send, input } = fixture(t, first, true);
  const pinned = { "function_call_output:v#0": { id: "IMG-001", at: "now" } };
  for (const selection of [manual, { ...auto, pinned }]) assert.deepEqual(send(selection).sent, input);
});

test("under measured capacity pressure only a standalone log is replaced, including on a text-only video page", t => {
  const raw = "progress=100\n".repeat(1100);
  const first = [user(text("first")), call("page", "run_tests"),
    { ...output("page", text(raw)), video_id: "v", next_page_token: "later" },
    call("log", "run_tests"), output("log", text(raw))];
  const { input, send } = fixture(t, first);
  const tool = logToolFor("en");
  const tools = [{ type: "function", name: tool.name, parameters: tool.inputSchema }];
  const { sent, report } = send(auto, input, { tools }, 22000);
  assert.equal(report.omittedLogs, 1);
  assert.equal(sent[2], first[2]);
  assert.match(sent[4].output[0].text, /LOG-[a-f0-9]{32}/);
  assert.ok(nativeVideoIntact(input, sent));
});

test("the visual handoff grant cannot export a picture embedded in a desktop video upload", t => {
  const w = workspace(t), c = w.client("codex");
  c.ask("first", [images[0]]);
  c.finish();
  assert.equal(nativeSession("codex", c.session, w.homes.codex)?.turns[0].uploads.length, 1);
  const raw = readFileSync(c.file, "utf8");
  writeFileSync(c.file, raw.replace('{"type":"input_image"', '{"type":"input_video","file_id":"v"},{"type":"input_image"'));
  assert.equal(nativeSession("codex", c.session, w.homes.codex), null);
});
