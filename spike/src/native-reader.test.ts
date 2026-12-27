import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { nativeReplay } from "../../plugin/src/adapters/codex/native-audio.ts";
import { hasNativeReader, nativeToolFor } from "../../plugin/src/adapters/codex/native-reader.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { buildIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { hasLogReader } from "../../plugin/src/adapters/codex/tool-logs.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Json = Record<string, any>;
const namespace = "mcp__codex_attachment_manager";
const { name, inputSchema } = nativeToolFor("en");
const fn = { type: "function", name, parameters: inputSchema };
const exec = { type: "custom", name: "exec", description: "audio(item) forwards audio. Discover tools via ALL_TOOLS." };
const additional = (tool: Json = exec) => ({ type: "additional_tools", role: "developer",
  tools: [{ type: "namespace", name: "functions", tools: [tool] }] });
const notice = (kind: string, entry: string, turn_id = "now") => ({
  type: "message", role: "developer", internal_chat_message_metadata_passthrough: { turn_id },
  content: [{ type: "input_text", text: "<tools>\n" + kind + " tool namespaces:\n- " + entry + "\n</tools>" }],
});
const full = notice("Deferred", namespace, "first");
const deltas = [notice("Added deferred", "other"), notice("Removed deferred", "extra")];
const removed = notice("Removed deferred", namespace);
const current = "cam_read_log/1\ncam_read_audio/1";
function indexOf(stored: Json[] = []) {
  const row = (type: string, payload: Json) => ({ type, payload, offset: 0, timestamp: null });
  const task = (turn_id: string) => row("event_msg", { type: "task_started", turn_id });
  return buildIndex("synthetic", [task("first"), task("now"), ...stored.map(item =>
    item.type === "compaction" ? row("compacted", { replacement_history: [item] }) : row("response_item", item))]);
}

test("conversation audio is read-only, bilingual and takes an ID with optional millisecond bounds", () => {
  assert.deepEqual(inputSchema, { type: "object", additionalProperties: false, required: ["id"], properties: {
    id: { type: "string" }, startMs: { type: "integer", minimum: 0 }, endMs: { type: "integer", minimum: 1 },
  } });
  for (const lang of ["zh", "en"] as const) {
    const tool = nativeToolFor(lang);
    assert.equal(tool.name, "cam_read_audio");
    assert.deepEqual(tool.annotations, { readOnlyHint: true });
    assert.match(tool.description, lang === "zh" ? /毫秒/ : /milliseconds/);
    assert.match(tool.description, /const c = result\.content\[0\]; c\.type === "audio" \? audio\(c\) : text\(c\.text\)/);
  }
});

test("only compatible explicit function or Code Mode declarations permit native replay", () => {
  const check = (tools: Json[], extra = {}) => hasNativeReader({ tools, input: [], ...extra }, indexOf(), "now", "");
  const qualified = namespace + "__" + name;
  const signature = "### `" + qualified + "`\ndeclare const tools: { " + qualified +
    "(args: { id: string, startMs?: number, endMs?: number }): Promise<CallToolResult> };";
  const inline = { ...exec, description: "audio(item)\n" + signature };
  assert(check([fn]));
  assert(check([{ ...fn, name: qualified }], { model: "unrelated" }));
  assert(check([], { input: [additional(inline)] }));
  const typed = inline.description.replace("id: string, startMs?: number, endMs?: number",
    "endMs?: number /* minimum: 1 */; id: string; startMs?: number /* minimum: 0 */;");
  assert(check([{ ...inline, description: typed }]));
  assert(!check([{ ...inline, description: typed.replace("minimum: 1", "minimum: 3") }]));
  assert(!check([fn], { tool_choice: "none" }));
  assert(!check([{ ...fn, namespace: "unrelated" }]));
  assert(!check([{ ...fn, parameters: { ...inputSchema, required: ["id", "startMs"] } }]));
  assert(!check([{ ...fn, parameters: { ...inputSchema, properties: { id: { type: "string" } } } }]));
  assert(!check([{ ...fn, parameters: { ...inputSchema, properties: {
    ...inputSchema.properties, id: { type: "string", maxLength: 1 },
  } } }]));
  assert(!check([{ ...inline, description: signature }]));
  assert(!check([{ ...inline, description: inline.description.replace("endMs?", "endMs") }]));
  assert(!check([], { input: [{ ...additional(inline), role: "user" }] }));
  assert(!check([], { input: [additional(inline), { ...additional(), tools: [] }] }));
});

test("a deferred audio tool needs an active listing from the audio-capable server", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-readers-"));
  const input = [additional(), full, ...deltas];
  const index = indexOf(input);
  const check = () => hasNativeReader({ input }, index, "now", dir.path);
  const file = join(dir.path, "readers", String(process.pid));
  mkdirSync(join(dir.path, "readers"));
  assert(!check());
  writeFileSync(file, "cam_read_log/1");
  assert(!check());
  assert(hasLogReader({ input }, index, "now", dir.path));
  writeFileSync(file, current);
  assert(check());
  assert(hasLogReader({ input }, index, "now", dir.path));
  const stale = new Date(Date.now() - 120_000);
  utimesSync(file, stale, stale);
  assert(!check());
});

test("a compacted deferred listing survives unrelated changes only with matching host evidence", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-readers-"));
  mkdirSync(join(dir.path, "readers"));
  writeFileSync(join(dir.path, "readers", String(process.pid)), current);
  const marker = { type: "compaction", id: "marker" };
  const history = [full, marker, ...deltas];
  const check = (wire: Json[], stored = wire, tool: Json = exec, turn = "now") =>
    hasNativeReader({ input: [additional(tool), ...wire] }, indexOf(stored), turn, dir.path);
  assert(check(history));
  assert(check(history, history, { ...exec, namespace: "functions" }));
  assert(!check(history, history, { ...exec, namespace: "other" }));
  assert(check([notice("Deferred", "other"), notice("Added deferred", namespace), ...deltas]));
  assert(!check([notice("Added deferred", namespace)]));
  assert(!check([{ ...full, role: "user" }]));
  assert(!check([...history, removed]));
  assert(!check(history, [...history, removed]));
  assert(!check([...history, notice("Deferred", "other")]));
  assert(!check(history, [full, marker]));
  assert(!check(history, history, exec, "first"));
  for (const description of ["ALL_TOOLS", "audio(item)", ""]) {
    assert(!check(history, history, { ...exec, description }));
  }
});

test("main-thread audio returns a native MCP block without a grant and refuses identity overrides", t => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-native-mcp-"));
  const previous = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = root.path;
  t.after(() => {
    if (previous === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = previous;
  });
  const sessions = join(root.path, "sessions"), dir = join(root.path, "selection");
  const selection = { threadId: THREAD, unchecked: {}, auto: true, autoSince: "2026-01-01T00:00:00Z" };
  writeSelection(selection, dir);
  // 20 ms of mono 16 kHz PCM16 silence.
  const data = Buffer.concat([Buffer.from(
    "52494646a402000057415645666d74201000000001000100803e0000007d0000020010006461746180020000", "hex"),
    Buffer.alloc(640)]).toString("base64");
  const input = [
    { type: "message", role: "user", id: "question", content: [
      { type: "input_text", text: "Listen." }, { type: "input_audio", audio_url: "data:audio/wav;base64," + data },
    ] },
    { type: "custom_tool_call", namespace: "functions", name: "exec", id: "ctc_a", call_id: "a", input: "text(1)" },
    { type: "custom_tool_call_output", call_id: "a", output: "1" },
  ];
  const record = (item: Json) => line("response_item", item);
  const call = { type: "custom_tool_call", namespace: "functions", name: "exec", id: "ctc_b", call_id: "b",
    input: "audio((await tools.mcp__codex_attachment_manager__cam_read_audio({id})).content[0])" };
  startThread(sessions, THREAD, { session_id: THREAD }, 0, turn("now") +
    line("turn_context", { turn_id: "now", disabled_plugin_ids: [] }) + input.map(record).join("") + record(call));
  const index = loadRequestIndex(sessions, THREAD, input, "now");
  const replay = nativeReplay({ input, tools: [fn] }, index, sessions, dir, selection, "now", "en");
  const id = replay?.input[0].content[1].text?.match(/AUD-[\da-f-]+/)?.[0];
  assert(id);
  const turnKey = "x-codex-turn-metadata";
  const context = { thread_id: THREAD, turn_id: "now", session_id: THREAD, turn_trigger: "composer" };
  const meta = { threadId: THREAD, itemId: call.id, callId: "nested", plugin_id: PLUGIN_ID, [turnKey]: context };
  const read = (args = {}, claims: Json = meta) => callTool(name, { id, ...args }, claims, sessions);
  assert.deepEqual(read(), { isError: false, content: [{ type: "audio", data, mimeType: "audio/wav" }] });
  const resumed = { ...context, turn_trigger: "resume_interrupted_task" };
  assert.deepEqual(read({}, { ...meta, [turnKey]: resumed }), read());
  const edited = { ...context, turn_trigger: "edit_user_message" };
  assert.deepEqual(read({}, { ...meta, [turnKey]: edited }), read());
  assert(read({}, { ...meta, [turnKey]: { ...edited, agent_path: "/root/worker" } }).isError);
  assert(read({}, { ...meta, [turnKey]: { ...resumed, root_turn_id: "other" } }).isError);
  assert(read({}, { ...meta, [turnKey]: { ...resumed, parent_thread_id: THREAD } }).isError);
  assert.equal(Buffer.from(read({ startMs: 1, endMs: 11 }).content[0].data, "base64").length, 44 + 320);
  for (const claims of [{}, { threadId: THREAD }, { ...meta, sessionId: "other" }, { ...meta, plugin_id: "other" },
    { ...meta, call_id: "other" }, { ...meta, itemId: "missing" }, { ...meta, parent_thread_id: THREAD },
    ...[{ turn_id: "other" }, { agent_path: "/root/worker" }, { subagent_kind: "thread_spawn" },
      { forked_from_thread_id: THREAD }, { turn_trigger: "composer_predictions" }]
      .map(extra => ({ ...meta, [turnKey]: { ...context, ...extra } }))]) {
    assert(read({}, claims).isError);
  }
  for (const args of [{ threadId: THREAD }, { file: "x.wav" }, { startMs: 3 }, { startMs: 0, endMs: 99 }])
    assert(read(args).isError);
  writeSelection({ ...selection, auto: false }, dir);
  assert(read().isError);
});
