import assert from "node:assert/strict";
import test from "node:test";
import { verifyCall, verifyOutput } from "./c1-binding.ts";

type Json = Record<string, any>;
const thread = "2078b01a-1564-4001-9000-000000000001", turn = "current", work = "/fixture/work";
const plugin = "codex-attachment-manager@codex-attachment-manager";
const scope = { thread, turn, work, plugin };
const claims = { thread_id: thread, turn_id: turn, session_id: thread };
const turnKey = "x-codex-turn-metadata";
const itemId = "ctc_one", callId = "call_outer";
const meta = { threadId: thread, sessionId: thread, plugin_id: plugin, [turnKey]: claims, itemId, callId: "nested" };
const session = { type: "session_meta", payload: { id: thread, cwd: work, source: "vscode", thread_source: "user" } };
const event = (type: string, extra: Json = {}) => ({ type: "event_msg", payload: { type, turn_id: turn, ...extra } });
const start = event("task_started");
const context = (disabled_plugin_ids: unknown = []) => ({ type: "turn_context", payload: { turn_id: turn, disabled_plugin_ids } });
const response = (payload: Json) => ({ type: "response_item", payload });
const call = { type: "custom_tool_call", name: "exec", namespace: "functions", id: itemId, call_id: callId,
  input: "text((await tools.mcp__codex_attachment_manager__cam_listen({})).content[0].text)",
  internal_chat_message_metadata_passthrough: { turn_id: turn } };
const prefix = [session, start, context()];
const rows = [...prefix, response(call)];
const accepted = (h: Json[] = rows, m: Json = meta) => verifyCall(m, h, scope).ok;
const marker = "CAM-READY-fixture";
const part = { type: "input_text", text: marker };
const timer = { type: "input_text", text: "Script completed\nWall time 0.04 seconds\nOutput:\n" };
const output = { type: "custom_tool_call_output", call_id: callId, output: [timer, part] };

test("Code Mode metadata without cwd uses session cwd and maps the nested id to the outer exec", () => {
  // Keys observed at the installed plugin's tools/call boundary. All values are synthetic.
  const observed = { ...meta, windowId: "window", progressToken: 1, [turnKey]: {
    ...claims, reasoning_effort: "low", model: "fixture", sandbox: {}, sandbox_mode: "workspace-write",
    auto_review_enabled: true, node_repl_auto_review_required: false, node_repl_disabled: false,
    workspaces: [], turn_started_at_unix_ms: 1, codex_version: "0.179.0" } };
  assert.deepEqual(verifyCall(observed, rows, scope), { ok: true, reason: "verified", itemId, callId });
  assert(!accepted([{ ...session, payload: { ...session.payload, cwd: "/elsewhere" } }, ...rows.slice(1)], observed));
  const prior = [event("task_started", { turn_id: "old" }), event("task_complete", { turn_id: "old" })];
  assert(accepted([session, ...prior, start, { type: "turn_context", payload: {
    turn_id: turn, cwd: work, disabled_plugin_ids: ["unrelated@source"] } }, response(call)],
    { ...meta, cwd: work, [turnKey]: { ...claims, cwd: work } }));
  assert(!verifyCall(meta, rows, { ...scope, plugin: "" }).ok);
  assert(!verifyCall(meta, rows, { ...scope, plugin: "codex-attachment-manager@other" }).ok);
});

test("the host registry, aliases and an outer item cannot replace the plugin and nested call claims", () => {
  const { plugin_id, callId: nested, ...partial } = meta;
  assert(!accepted(rows, { ...partial, callId: nested, pluginId: plugin, [turnKey]: { ...claims, plugin_id } }));
  assert(!accepted(rows, { ...partial, plugin_id, call_id: nested }));
  for (const invalid of ["", " ", "a b", 1, false, null, {}]) {
    assert(!accepted(rows, { ...meta, callId: invalid }));
    assert(!accepted(rows, { ...meta, plugin_id: invalid }));
  }
  assert(!accepted(rows, { ...meta, call_id: "other" }));
  assert(!accepted(rows, { ...meta, [turnKey]: { ...claims, callId: "other" } }));
  assert(!accepted([...rows, response({ ...call, id: "different", call_id: nested })]));
});

test("metadata cannot borrow panel identity, another session, plugin, directory or turn", () => {
  for (const bad of [{}, { threadId: thread }, { ...meta, itemId: " " }, { ...meta, threadId: null },
    { ...meta, [turnKey]: { turn_id: turn } }, { ...meta, [turnKey]: { thread_id: thread } }]) assert(!accepted(rows, bad));
  for (const key of ["thread_id", "threadId", "session_id", "sessionId", "turn_id", "turnId", "item_id", "itemId",
    "plugin_id", "pluginId", "forked_from_thread_id", "parent_thread_id", "subagent_kind", "x-openai-subagent",
    "x-codex-parent-thread-id", "cwd"]) {
    assert(!accepted(rows, { ...meta, [key]: "other" }), key);
    assert(!accepted(rows, { ...meta, [turnKey]: { ...claims, [key]: "other" } }), key);
  }
});

test("rollout must belong to this main session, with an explicit matching cwd", () => {
  for (const changes of [{ id: "other" }, { session_id: "other" }, { cwd: null }, { cwd: "/elsewhere" },
    { source: "exec" }, { source: "mcp" }, { source: { subagent: { thread_spawn: {} } } }, { source: { internal: {} } },
    { thread_source: "review" }, { forked_from_id: "origin" }, { parent_thread_id: thread }, { agent_path: "/root/child" }])
    assert(!accepted([{ ...session, payload: { ...session.payload, ...changes } }, ...rows.slice(1)]));
  assert(!accepted([{ type: "session_meta", payload: { id: thread, source: "cli" } }, ...rows.slice(1)]));
  assert(!accepted([session, ...rows]));
  assert(!accepted(rows.slice(1)));
});

test("a valid context must precede the item and no disable or turn boundary can be undone", () => {
  for (const bad of [null, [false], "none", ["codex-attachment-manager"], [plugin], ["codex-attachment-manager@other"]]) {
    assert(!accepted([session, start, context(bad), context(), response(call)]));
    assert(!accepted([...rows, context(bad)]));
  }
  for (const payload of [{ turn_id: turn }, { disabled_plugin_ids: [] }, { ...context().payload, turn_id: "old" },
    { ...context().payload, cwd: "/other" }]) assert(!accepted([session, start, { type: "turn_context", payload }, response(call)]));
  for (const bad of [start, event("task_started", { turn_id: "next" }), event("task_complete"), event("turn_aborted"),
    event("thread_rolled_back"), event("entered_review_mode"), { type: "compacted", payload: {} }])
    assert(!accepted([...rows, bad]));
  assert(!accepted([session, event("task_started", { turn_attribution: { parent_turn_id: "parent" } }), context(), response(call)]));
  assert(!accepted([session, context([plugin]), start, context(), response(call)]));
  assert(!accepted([session, start, response(call), context()]));
  assert(!accepted([session, context(), response(call)]));
});

test("missing, stale, ambiguous, completed and unrelated calls cannot supply the item", () => {
  assert(!accepted(prefix));
  assert(!accepted([session, event("task_started", { turn_id: "old" }), response(call), start, context()]));
  for (const changes of [{ id: "other", call_id: meta.callId }, { type: "message" }, { name: "wait" },
    { namespace: "other" }, { status: "failed" }, { call_id: "" }, { internal_chat_message_metadata_passthrough: { turn_id: "old" } }])
    assert(!accepted([...prefix, response({ ...call, ...changes })]));
  for (const duplicate of [call, { ...call, id: "other" }, { ...call, call_id: "other" }, { type: "message", id: itemId }, output])
    assert(!accepted([...rows, response(duplicate)]));
  assert(accepted([...rows, response({ ...call, id: "another", call_id: "parallel" })]));
});

test("a native invocation has no independent nested id", () => {
  const direct = { type: "function_call", name: "cam_listen", id: itemId, call_id: callId, arguments: "{}" };
  const m = { ...meta, callId };
  assert(accepted([...prefix, response(direct)], m));
  assert(!accepted([...prefix, response(direct)]));
  assert(!accepted([...prefix, response({ ...direct, name: "cam_view_image" })], m));
  assert(!accepted([...prefix, response({ ...direct, namespace: "mcp__other" })], m));
});

test("a complete input has one ordered exec and receipt, allowing independent parallel calls", () => {
  for (const parts of [marker, [part], [timer, part]]) assert(verifyOutput([call, { ...output, output: parts }], callId, marker));
  const other = { ...call, id: "ctc_other", call_id: "parallel" };
  const otherResult = { ...output, call_id: "parallel", output: "CAM-READY-other" };
  const input = [call, other, otherResult, output];
  assert(verifyOutput(input, callId, marker));
  assert(verifyOutput(input, "parallel", otherResult.output));
  assert(!verifyOutput(input, "parallel", marker));
  assert(!verifyOutput(input, meta.callId, marker));
});

test("FFmpeg status and one receipt printed together preserve a unique output slot", () => {
  const info={chunk_id:"synthetic",wall_time_seconds:2.53,exit_code:0,original_token_count:0,output:""};
  const check=(extra:Json)=>verifyOutput([call,{...output,output:[timer,
    {type:"input_text",text:JSON.stringify({...info,...extra})},part]}],callId,marker);
  assert(check({}));
  for(const x of [{exit_code:1},{session_id:42},{output:"CAM-READY-other"},{error:true},{chunk_id:null}])assert(!check(x));
});

test("wait, quoted text, replay, wrong order, mixed outputs and duplicate markers cannot substitute for exec", () => {
  const user = { type: "message", role: "user", content: [part] };
  const wait = { ...call, id: "ctc_wait", name: "wait", call_id: "later" };
  for (const input of [[user], [call, user], [output], [output, call], [call, call, output], [call, output, output],
    [call, { ...user, content: [] }, output], [call, { type: "compaction" }, output], [call, { ...output, turn_id: "other" }],
    [call, { ...call, call_id: "other" }, output], [call, { ...output, role: "user" }],
    [call, output, user], [call, output, { ...output, call_id: "other" }], [call, output, { ...user, content: ["copy " + marker] }],
    [call, { ...output, output: "Script running" }, wait, { ...output, call_id: "later" }],
    [{ ...call, name: "wait" }, output], [{ ...call, namespace: "other" }, output], [call, { ...output, isError: true }],
    [call, { ...output, type: "function_call_output" }], [call, { ...output, call_id: "wrong" }]])
    assert(!verifyOutput(input, callId, marker));
  for (const parts of [" " + marker, [part, part], [part, timer], [{ ...part, type: "output_text" }],
    [{ ...timer, text: "Script running with cell ID 1" }, part], [part, { type: "input_audio" }]])
    assert(!verifyOutput([call, { ...output, output: parts }], callId, marker));
});
