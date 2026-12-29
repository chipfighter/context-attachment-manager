// Synthetic Codex homes only. No host, credentials, panel binding or engine.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempDisposableSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { audioEvidence, audioHistory, codexMediaScope, codexProject, codexProjectCall, videoPanelScope, type CodexMediaEvidence } from "../../plugin/src/adapters/codex/media-scope.ts";
import { PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";

type Json = Record<string, any>;
const thread = randomUUID(), turn = randomUUID(), account = randomUUID(), user = randomUUID();
const itemId = "ctc_outer", callId = "call_outer";
const key = "x-codex-turn-metadata";
const meta = { threadId: thread, plugin_id: PLUGIN_ID, itemId, callId: "nested",
  [key]: { thread_id: thread, session_id: thread, turn_id: turn } };
const proof: CodexMediaEvidence = {
  official: true, automatic: true, thread, session: thread, account, turn, itemId, callId, cutoff: 1, meta,
};
const denied = /^Error: unverified Codex media scope$/;
const lines = (...rows: Json[]) => rows.map(row => JSON.stringify(row) + "\n").join("");
const event = (type: string, extra: Json = {}) => ({ type: "event_msg", payload: { type, turn_id: turn, ...extra } });
const item = (payload: Json) => ({ type: "response_item", payload });
const start = event("task_started");
const context = (extra: Json = {}) => ({ type: "turn_context", payload: { turn_id: turn, disabled_plugin_ids: [], ...extra } });
const prompt = item({ type: "message", role: "user", content: [] });
const call = { type: "custom_tool_call", id: itemId, call_id: callId, namespace: "functions", name: "exec" };
const body = [start, context(), prompt, item(call)];
const info = "internal_chat_message_metadata_passthrough";
const output = { type: "custom_tool_call_output", call_id: callId, id: "result", output: [
  { type: "input_text", text: "Script completed" }, { type: "input_text", text: "reference" },
], [info]: { turn_id: turn } };

function listing(action = "Deferred", id = turn, server = SERVER_NAME) {
  return { type: "message", role: "developer", content: [
    { type: "input_text", text: "other" },
    { type: "input_text", text: "<tools>\r\n" + action + " tool namespaces:\r\n- mcp__" + server + "\r\n</tools>" },
  ], [info]: { turn_id: id, content_item_kinds: ["permissions.instructions", "tools.deferred_namespaces"],
    content_item_metadata: [{}, { provenance: { type: "tool", namespace: "tool_search" } }] } };
}

function fixture(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-media-scope-"));
  t.after(() => temp.remove());
  const home = realpathSync.native(temp.path);
  const folder = join(home, "sessions", "2026", "12", "22"), cwd = join(home, "project");
  mkdirSync(folder, { recursive: true });
  mkdirSync(cwd);
  const file = join(folder, "rollout-2026-12-22T10-00-00-" + thread + ".jsonl");
  const header = (extra: Json = {}) => ({ type: "session_meta", payload: {
    cwd, id: thread, source: "vscode", thread_source: "user", creator_user_id: user, creator_account_id: account, ...extra,
  } });
  const write = (rows: Json[] = body, props: Json = {}) => writeFileSync(file, lines(header(props), ...rows));
  const read = (extra: Partial<CodexMediaEvidence> = {}) => codexMediaScope(home, { ...proof, ...extra });
  write();
  const history = () => audioHistory(home, thread, turn, account);
  const evidence = (m: Json = meta) => audioEvidence(home, thread, turn, account, m);
  return { home, cwd, file, header, write, read, history, evidence, project: () => codexProject(home, thread) };
}

test("one main conversation spans page boundaries without inheriting the abandoned tail", t => {
  const { home, header, file, project, history, read, evidence } = fixture(t);
  const before = project(), window = read().window;
  const id = randomUUID(), next = file.replace(".jsonl", "_" + id + ".jsonl");
  const last = file.replace(".jsonl", "_" + randomUUID() + ".jsonl");
  const page = (parent: string, text: string, ordinal: number) =>
    ({ ...header({ session_id: thread, history_base: { thread_id: parent,
      end_byte_offset: Buffer.byteLength(text), end_ordinal_exclusive: ordinal } }), ordinal });
  const root = lines(header(), event("task_started", { turn_attribution: { turn_id: turn,
    turn_trigger: "composer", initiating_agent_path: "/root" } }), item(listing()), context());
  const continuation = page(thread, root, 4);
  const middlePage = (change: Json) => lines({ ...continuation, payload: { ...continuation.payload, ...change } },
    { type: "inter_agent_communication_metadata", ordinal: 5, payload: { trigger_turn: true } }, prompt);
  const second = middlePage({});
  const third = lines(page(id, second, 7), item(call));
  writeFileSync(file, root + lines(event("turn_aborted")));
  writeFileSync(next, second + lines(item(call)));
  writeFileSync(last, third);
  assert.deepEqual(project(), before);
  const active = evidence({ ...meta, agent_path: "/root", [key]: { ...meta[key], turn_trigger: "composer" } });
  assert.equal(active.cutoff, 2);
  const now = read(active);
  assert.notEqual(now.window, window);
  assert.equal(history().namespace, true);
  assert.equal(videoPanelScope(home, thread).cutoff, 2);
  assert.equal(videoPanelScope(home, thread).window, now.window);
  const signed = audioHistory(home, thread, turn, account, -1);
  appendFileSync(last, lines(item(output)));
  const later = audioHistory(home, thread, turn, account, signed.scope.cutoff);
  assert.equal(later.prior, signed.digest);
  assert.equal(later.scope.window, now.window);
  assert.equal(later.calls.get(callId)?.output?.id, output.id);
  assert.throws(() => read(active), denied);
  for (const change of [
    { creator_account_id: "other" }, { creator_user_id: "other" }, { cwd: home },
    { parent_thread_id: thread }, { agent_path: "/root/child" }, { source: "exec" },
    { session_id: id }, { history_base: { thread_id: thread, end_byte_offset: Buffer.byteLength(root) - 1 } },
  ]) {
    // Keep the next byte boundary valid even when the changed identity is shorter.
    const changed = middlePage(change);
    writeFileSync(next, changed);
    writeFileSync(last, lines(page(id, changed, 7), item(call)));
    assert.throws(project, denied);
    assert.throws(() => read(active), denied);
  }
});

test("only a validated agent bookkeeping row is inert on a main session", t => {
  const { home, file, write, history, read } = fixture(t);
  const type = "inter_agent_communication_metadata";
  const valid = { type, payload: { trigger_turn: false } };
  write([valid, ...body], { agent_path: "/root" });
  assert.equal(history().scope.cutoff, 1);
  assert.equal(read().cutoff, 1);
  for (const row of [{ type, payload: {} }, { type, payload: { trigger_turn: 1 } },
    { ...valid, parent_thread_id: thread }, { type, payload: { trigger_turn: true, call_id: callId } },
    { type: "unknown_event", payload: {} }, { ...valid, ordinal: 123 }]) {
    write([row, ...body]);
    assert.throws(read, denied);
  }
  write();
  appendFileSync(file, lines(valid).replace('"trigger_turn":false', '"trigger_turn":true,"trigger_turn":false'));
  assert.throws(read, denied);
  assert.throws(() => videoPanelScope(home, thread), denied);
  write([...body, { type: "", payload: {} }]);
  assert.throws(() => videoPanelScope(home, thread), denied);
});

test("cached large results still count for ID collisions and changes of equal length", t => {
  const { write, evidence, history } = fixture(t);
  const old = (id: string) => item({ type: "function_call_output", id, call_id: "earlier", output: "a".repeat(300_000) });
  write([old("x".repeat(itemId.length)), ...body]);
  for (let n = 0; n < 2; n++) assert.equal(evidence().cutoff, 2);
  write([old(itemId), ...body]);
  for (let n = 0; n < 2; n++) assert.throws(() => evidence(), denied);
  assert.throws(history, denied);
});

test("a project call can verify more than 256 MiB in a single active file",
  { skip: process.env.CAM_TEST_LARGE_ROLLOUT !== "1" }, t => {
    const { home, file, write } = fixture(t);
    write([]);
    const chunk = lines(item({ type: "message", role: "user", content: "a".repeat(4 * 1024 ** 2) }));
    for (let i = 0; i < 64; i++) appendFileSync(file, chunk);
    appendFileSync(file, lines(...body));
    const verify = () => codexProjectCall(home, "cam_project_list", {}, meta, account);
    assert.equal(verify().turn, turn);
    appendFileSync(file, lines(event("turn_aborted")));
    assert.throws(verify, denied);
  });

test("one physical project grant spans main threads, never owners, accounts or profile homes", t => {
  const { home, file, cwd, header, write, project } = fixture(t);
  const grant = project();
  assert.match(grant.actor, /^[0-9a-f]{64}$/);
  assert.deepEqual(grant, { host: "codex", actor: grant.actor, project: cwd });
  const next = randomUUID();
  writeFileSync(file.replace(thread, next), lines(header({ id: next, source: { custom: "desktop" } })));
  assert.deepEqual(codexProject(home, next), grant);
  for (const change of [{ creator_user_id: randomUUID() }, { creator_account_id: randomUUID() }]) {
    write([], change);
    assert.notEqual(project().actor, grant.actor);
  }
  const other = fixture(t);
  other.write([], { cwd });
  assert.notEqual(other.project().actor, grant.actor);
});

test("project selection accepts only the original main session and an explicit physical cwd", t => {
  const { write, project, home, file, header, cwd } = fixture(t);
  for (const change of [{ source: "exec" }, { source: "mcp" }, { source: { subagent: {} } }, { source: "unknown" },
    { source: { internal: true, custom: "desktop" } }, { thread_source: "review" }, { thread_source: "automation" },
    { id: randomUUID() }, { session_id: randomUUID() }, { history_base: {} }, { forked_from_id: thread },
    { forked_from_thread_id: thread }, { parent_thread_id: thread }, { agent_path: "/root/child" }, { agent_id: "a" },
    { creator_user_id: null }, { creator_account_id: "" }, { cwd: "." }, { cwd: file }, { cwd: join(cwd, "missing") }]) {
    write([], change);
    assert.throws(project, denied);
  }
  for (const id of ["", "../" + thread, randomUUID()]) assert.throws(() => codexProject(home, id), denied);
  for (const bad of [lines(prompt, header()), JSON.stringify(header()), "private invalid JSON\n", lines(header()) + "partial"]) {
    writeFileSync(file, bad);
    if (bad.endsWith("partial")) assert.equal(project().project, cwd); // Setup reads only the complete first record.
    else assert.throws(project, denied);
  }
});

test("archived duplicates and alternate history segments cannot supply permission", t => {
  const { home, file, project } = fixture(t);
  const archive = join(home, "archived_sessions");
  mkdirSync(archive);
  copyFileSync(file, join(archive, basename(file)));
  assert.throws(project, denied);
  const other = fixture(t);
  copyFileSync(other.file, other.file.replace(".jsonl", "_" + randomUUID() + ".jsonl"));
  assert.throws(other.project, denied);
});

test("Code Mode checks both IDs and counts only native response items across turns and earlier compaction", t => {
  const { project, read, file } = fixture(t);
  const scope = read();
  assert.deepEqual(scope, { ...project(), thread, turn, cutoff: 1, window: scope.window });
  assert.match(scope.window, /^[0-9a-f]{64}$/);
  const next = randomUUID(), itemId = "ctc_two", callId = "call_two";
  appendFileSync(file, lines(item({ type: "custom_tool_call_output", call_id: call.call_id }), event("task_complete"),
    { type: "compacted", payload: {} }, event("task_started", { turn_id: next }), context({ turn_id: next }),
    prompt, item({ ...call, id: itemId, call_id: callId })));
  assert.throws(read, denied);
  const later = read({ turn: next, itemId, callId, cutoff: 4, meta: {
    ...meta, itemId, callId: "nested2", [key]: { ...meta[key], turn_id: next },
  } });
  assert.deepEqual(later, { ...scope, turn: next, cutoff: 4 });
});

test("multi-block records, a changed rollout and late duplicates are checked on each call", t => {
  const { file, read, write, project } = fixture(t);
  const long = item({ type: "message", role: "user", content: [{ type: "input_text", text: "字".repeat(200_000) }] });
  const props = { base_instructions: { text: "x".repeat(100_000) } };
  const history = [start, context(), long, item(call)];
  write(history, props);
  const grant = project(), old = read();
  renameSync(file, file + ".old");
  write(history, props);
  assert.deepEqual(project(), grant);
  assert.notEqual(read().window, old.window);
  appendFileSync(file, lines(long, item(call)));
  assert.throws(read, denied);
  write(history, { ...props, creator_account_id: "other" });
  assert.throws(read, denied);
});

test("no caller identity, conflicting MCP claim or wrong outer position can substitute for the verified request", t => {
  const { read } = fixture(t);
  for (const extra of [{ official: false }, { automatic: false }, { account: "other" }, { session: "other" },
    { thread: randomUUID() }, { turn: randomUUID() }, { callId: "nested" }, { itemId: "other" },
    { cutoff: 0 }, { cutoff: 2 }, { cutoff: NaN }, { meta: {} }, { meta: { threadId: thread } }]) {
    assert.throws(() => read(extra as Partial<CodexMediaEvidence>), denied);
  }
  for (const name of ["thread_id", "threadId", "session_id", "sessionId", "turnId", "turn_id", "plugin_id", "itemId",
    "callId", "forked_from_thread_id", "parent_turn_id", "subagent_kind", "x-codex-parent-thread-id", "cwd"]) {
    assert.throws(() => read({ meta: { ...meta, call_id: meta.callId, [name]: "other" } }), denied, name);
    assert.throws(() => read({ meta: { ...meta, [key]: { ...meta[key], [name]: "other" } } }), denied, name);
  }
});

test("disabled, inactive, ambiguous, stale or incomplete history cannot authorize a read", t => {
  const { write, read, file, header } = fixture(t);
  for (const disabled_plugin_ids of [null, [1], [PLUGIN_ID], ["codex-attachment-manager@other"]]) {
    write([start, context({ disabled_plugin_ids }), ...body.slice(1)]);
    assert.throws(read, denied);
  }
  for (const rows of [body.slice(1), body.slice(0, -1), [start, prompt, item(call), context()],
    [event("task_started", { turn_attribution: { parent_turn_id: thread } }), ...body.slice(1)],
    [start, context({ turn_id: "other" }), ...body.slice(2)], [start, context({ cwd: "other" }), ...body.slice(2)]]) {
    write(rows);
    assert.throws(read, denied);
  }
  for (const extra of [header(), start, event("task_started", { turn_id: "next" }), event("task_complete"),
    event("turn_aborted"), event("thread_rolled_back"), event("entered_review_mode"), { type: "compacted", payload: {} },
    item(call), item({ ...call, id: "other" }), item({ ...call, call_id: "other" }),
    item({ type: "custom_tool_call_output", call_id: callId }), item({ ...call, id: "other", call_id: meta.callId })]) {
    write([...body, extra]);
    assert.throws(read, denied);
  }
  write(body.slice(0, -1));
  appendFileSync(file, JSON.stringify(item(call)));
  assert.throws(read, denied);
  appendFileSync(file, "\n");
  assert.equal(read().cutoff, 1);
  appendFileSync(file, "private incomplete tail");
  assert.throws(read, denied);
});

test("native calls require their own exact MCP ID, namespace and tool", t => {
  const { write, read } = fixture(t);
  const native = { type: "function_call", name: "cam_listen", id: itemId, call_id: callId };
  const direct = () => read({ meta: { ...meta, callId } });
  write([start, context(), prompt, item(native)]);
  assert.equal(direct().cutoff, 1);
  assert.throws(read, denied);
  for (const bad of [{ name: "cam_view_image" }, { namespace: "other" }, { status: "failed" }, { error: true },
    { internal_chat_message_metadata_passthrough: { turn_id: "other" } }]) {
    write([start, context(), prompt, item({ ...native, ...bad })]);
    assert.throws(direct, denied);
  }
});

test("Code Mode finds the pending item and then pairs its original host output on a fresh read", t => {
  const { file, cwd, write, history, evidence, read } = fixture(t);
  const prefix = [
    { type: "event_msg", payload: { type: "thread_settings_applied", thread_id: thread } },
    event("task_started", { root_turn_id: turn, turn_attribution: {
      turn_id: turn, root_turn_id: turn, turn_trigger: null, parent_turn_id: null, initiating_agent_path: null,
    } }),
    item({ type: "additional_tools", role: "developer", tools: [] }), item(listing()),
    { type: "world_state", payload: {} }, context({ cwd, root_turn_id: turn }), prompt,
    event("item_completed"), item({ type: "configuration_update" }),
  ];
  write(prefix, { session_id: thread, account_scoped: true, source: "cli" });
  const first = history();
  assert.equal(first.namespace, true);
  assert.equal(first.calls.size, 0);
  assert.equal(first.scope.cutoff, 3);
  assert.throws(evidence, denied);
  const exec = { type: "custom_tool_call", name: "exec", status: "completed", id: itemId, call_id: callId,
    input: "text('synthetic')", [info]: { turn_id: turn, create_time: 1 } };
  appendFileSync(file, lines(item(exec), { type: "token_usage_record", payload: {
    thread_id: thread, session_id: thread, turn_id: turn,
  } }, event("item_completed")));
  const m = { ...meta, sessionId: thread, windowId: "local", progressToken: 5 };
  const found = evidence(m);
  assert.deepEqual(found, { ...proof, meta: m, cutoff: 4 });
  assert.deepEqual(history().scope, read(found));
  assert.deepEqual(history().calls.get(callId), { item: exec, cutoff: 4 });
  appendFileSync(file, lines(item(output), event("token_count")));
  assert.throws(() => evidence(m), denied);
  assert.throws(() => read(found), denied);
  const done = history();
  assert.deepEqual(done.calls.get(callId), { item: exec, output, cutoff: 4 });
  assert.deepEqual(done.scope, { ...first.scope, cutoff: 5 });
  const native = { type: "function_call", name: "mcp__" + SERVER_NAME + "__cam_listen",
    call_id: "direct", id: "second", arguments: "{}" };
  const result = { type: "function_call_output", call_id: "direct", output: "reference" };
  appendFileSync(file, lines(item(native)));
  const direct = { ...meta, itemId: native.id, callId: native.call_id };
  assert.throws(() => evidence({ ...direct, callId: "nested" }), denied);
  assert.equal(evidence(direct).cutoff, 6);
  appendFileSync(file, lines(item(result)));
  assert.deepEqual(Array.from(history().calls.values()), [
    { item: exec, output, cutoff: 4 }, { item: native, output: result, cutoff: 6 },
  ]);
});

test("only the host tool_search listing can establish a namespace, including deltas after resume", t => {
  const { write, history } = fixture(t);
  const valid = listing(), prior = randomUUID();
  const old = [event("task_started", { turn_id: prior }), item(listing("Deferred", prior)),
    context({ turn_id: prior }), item({ ...call, id: "old", call_id: "old" }), event("task_complete", { turn_id: prior })];
  for (const p of [
    { ...valid, role: "user" }, { ...valid, [info]: undefined }, listing("Deferred", prior),
    { ...valid, [info]: { ...valid[info], content_item_kinds: ["tools.deferred_namespaces", "user.text"] } },
    { ...valid, [info]: { ...valid[info], content_item_metadata: [{}, { provenance: { type: "user" } }] } },
    listing("Deferred", turn, SERVER_NAME + "_other"),
  ]) {
    write([start, item(p), context(), prompt]);
    assert.equal(history().namespace, false);
  }
  write([...old, start, context(), prompt]);
  assert.equal(history().namespace, true);
  assert.equal(history().calls.size, 0);
  for (const remove of [listing("Removed deferred"), listing("Deferred", turn, "other")]) {
    write([...old, start, item(remove), context(), prompt]);
    assert.equal(history().namespace, false);
    write([...old, start, item(remove), item(listing("Added deferred")), context(), prompt]);
    assert.equal(history().namespace, true);
  }
  write([...old, { type: "compacted", payload: {} }, start, context(), prompt]);
  assert.equal(history().namespace, false);
  write([start, item({ ...valid, [info]: { ...valid[info], thread_id: randomUUID() } }), context(), prompt]);
  assert.throws(history, denied);
});

test("ambiguous, stale or failed outer results cannot supply a delivery position", t => {
  const { home, history, evidence, write } = fixture(t);
  assert.deepEqual(evidence(), proof);
  assert.equal(history().namespace, false);
  for (const bad of [
    { id: itemId }, { role: "user" }, { status: "failed" }, { isError: true }, { output: null },
    { [info]: { turn_id: "other" } }, { thread_id: "other" }, { type: "function_call_output" },
  ]) {
    write([...body, item({ ...output, ...bad })]);
    assert.throws(history, denied);
  }
  for (const extra of [item(output), item(call), item({ type: "message", id: output.id }),
    event("task_complete"), event("turn_aborted"), context({ disabled_plugin_ids: [PLUGIN_ID] }),
    { type: "token_usage_record", payload: { thread_id: thread, turn_id: randomUUID() } }]) {
    write([...body, item(output), extra]);
    assert.throws(history, denied);
  }
  for (const collision of [item(output), item({ type: "message", id: itemId }), item({ ...call, id: "other" })]) {
    write([collision, ...body]);
    assert.throws(history, denied);
    assert.throws(evidence, denied);
  }
  write();
  for (const [id, now, actor] of [[thread, turn, "other"], [thread, "other", account], ["../" + thread, turn, account]]) {
    assert.throws(() => audioHistory(home, id, now, actor), denied);
    assert.throws(() => audioEvidence(home, id, now, actor, meta), denied);
  }
  for (const bad of [{ itemId: "other" }, { threadId: randomUUID() }, { cwd: "." }, { plugin_id: "other" },
    { [key]: { ...meta[key], parent_thread_id: thread } }]) assert.throws(() => evidence({ ...meta, ...bad }), denied);
});
