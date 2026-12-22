// An ephemeral Codex fork has no rollout. Exercise both the outgoing body and
// the separate MCP entrypoint as the original task keeps writing.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { loadVerifiedThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { blue, line, red, THREAD, turn, upload } from "./testfixtures.ts";

const side = "01a0d307-0000-7000-8000-0000000000d1";
const a = JSON.parse(upload("a", "t1", [["a.png", red]])).payload;
const b = JSON.parse(upload("b", "t2", [["b.png", blue]])).payload;
const note = (value: string) => ({ type: "message", role: "assistant",
  content: [{ type: "output_text", text: "[//]: # (cam IMG-001 " + value + ")" }] });
const question = { type: "message", role: "user", content: [{ type: "input_text", text: "side question" }] };
const marker = (id: string) => ({ type: "compaction", id, encrypted_content: "opaque-" + id });
const compact = (id: string) => line("compacted", { replacement_history: [marker(id)] });
const record = (...items: object[]) => items.map(item => line("response_item", item)).join("");
const call = { type: "custom_tool_call", name: "exec", call_id: "code",
  input: 'const r=await tools.cam_view_image({ids:["IMG-001"]});for(const p of r.content)if(p.type==="image")image(p);' };
const output = { type: "custom_tool_call_output", call_id: "code", output: [a.content[1]] };

function fixture(t: TestContext, initial = record(a, note("first"))) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "cam-side-"));
  const prev = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = scratch.path;
  t.after(() => {
    if (prev === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = prev;
    scratch.remove();
  });
  const sessions = join(scratch.path, "sessions"), dir = join(scratch.path, "selection");
  mkdirSync(sessions);
  const file = join(sessions, "rollout-2026-12-14T00-00-00-" + THREAD + ".jsonl");
  const reset = (items: string) => writeFileSync(file, line("session_meta", { id: THREAD }) + turn("t1") + items);
  reset(initial);
  const mark = { "a#0": { id: "IMG-001", at: "2026-12-14T00:00:00Z" } };
  const select = (auto: boolean, hidden = false, pinned = false) => writeSelection({ threadId: THREAD, auto,
    unchecked: hidden ? mark : {}, pinned: pinned ? mark : {} }, dir);
  select(true);
  return {
    reset, select,
    source: () => loadVerifiedThreadIndex(sessions, THREAD),
    append: (data: string) => appendFileSync(file, data),
    send: (...items: object[]) => rewriteBody(Buffer.from(JSON.stringify({ input: [...items, question] })),
      undefined, side, sessions, dir, "s1", THREAD),
    fetch: (id: string, thread = side, turnId = "s1", callId = "exec") =>
      callTool("cam_view_image", { id }, { threadId: thread, callId, "x-codex-turn-metadata": {
        thread_id: thread, turn_id: turnId, ...(thread === side ? { forked_from_thread_id: THREAD } : {}),
      } }, sessions),
  };
}

test("a side chat cannot fetch by source id alone or expand past the first inherited prefix", t => {
  const s = fixture(t);
  assert.equal(s.fetch("IMG-001").isError, true);
  const before = s.send(a, note("first"));
  assert.equal(before.report.replaced[0].id, "IMG-001");
  assert.match(before.body.toString(), /first/);
  assert.equal(s.fetch("IMG-001").content[1].data, red.toString("base64"));
  s.append(record(note("corrected: late"), note("rated: too dark")) + turn("t2") + record(b));
  assert.equal(s.source().notes.get("IMG-001")?.line, "late");
  assert.deepEqual(s.send(a, note("first")).body, before.body);
  assert.equal(s.fetch("IMG-002").isError, true);
  assert.equal(s.fetch("IMG-002", THREAD, "t2").content[1].data, blue.toString("base64"));
  s.append(compact("new"));
  assert.deepEqual(s.send(a, note("first")).body, before.body);
  s.send(a, note("first"), note("corrected: late"), note("rated: too dark"), b);
  assert.equal(s.fetch("IMG-002").isError, true);
});

test("a text-only fork cannot later adopt an identical upload from the source", t => {
  const s = fixture(t, record(question));
  s.send(question);
  s.append(record(a));
  const result = s.send(question, a);
  assert.ok(result.body.toString().includes(red.toString("base64")));
  assert.equal(s.fetch("IMG-001").isError, true);
  assert.equal(s.fetch("IMG-001", THREAD, "t1").content[1].data, red.toString("base64"));
});

test("a delayed first request stops before same-turn corrections and additional images", t => {
  // A short word such as "late" can occur in localized instructions.
  const correction = "side-chat-revision-8723";
  const s = fixture(t, record(a, note("first"), note("corrected: " + correction), b));
  const result = s.send(a, note("first"));
  const sent = result.body.toString();
  assert.ok(!sent.includes(correction));
  assert.doesNotMatch(sent, /IMG-002/);
  assert.ok(!sent.includes(blue.toString("base64")));
  assert.equal(s.fetch("IMG-002").isError, true);
  s.reset(record(b, note("first")));
  assert.equal(s.fetch("IMG-001").isError, true, "an edited prefix cannot retarget the same number");
});

test("only a unique inherited compaction authorizes the images before it", t => {
  const s = fixture(t, record(a) + compact("old") + turn("t2") + record(b) + compact("new"));
  const before = s.send(marker("old"));
  assert.doesNotMatch(before.body.toString(), /IMG-002|b\.png/);
  assert.equal(s.fetch("IMG-001").content[1].data, red.toString("base64"));
  assert.equal(s.fetch("IMG-002").isError, true);
});

test("a conflicting compaction preserves incoming originals without granting access", t => {
  const s = fixture(t, record(a) + compact("old"));
  const result = s.send(a, { ...marker("old"), encrypted_content: "different" });
  assert.ok(result.body.toString().includes(red.toString("base64")));
  assert.equal(s.fetch("IMG-001").isError, true);
  s.send(marker("old"));
  assert.equal(s.fetch("IMG-001").isError, true, "new evidence cannot expand a previously empty prefix");
  s.select(false, true);
  assert.ok(!s.send(a, marker("unknown")).body.toString().includes(red.toString("base64")));
});

test("a repeated compaction marker cannot select either cutoff", t => {
  const s = fixture(t, record(a) + compact("old") + record(b) + compact("old"));
  assert.ok(s.send(a, marker("old")).body.toString().includes(red.toString("base64")));
  assert.equal(s.fetch("IMG-001").isError, true);
  assert.equal(s.fetch("IMG-002").isError, true);
});

test("same bytes and message id in a different turn do not prove inheritance", t => {
  const s = fixture(t);
  const copy = { ...a, internal_chat_message_metadata_passthrough: { turn_id: "s1" } };
  assert.ok(s.send(copy).body.toString().includes(red.toString("base64")));
  assert.equal(s.fetch("IMG-001").isError, true);
});

test("manual exclusions revoke side access, dormant manual marks do not apply in auto", t => {
  const s = fixture(t);
  s.select(true, false, true);
  assert.ok(s.send(a).body.toString().includes(red.toString("base64")));
  s.select(true);
  assert.ok(!s.send(a).body.toString().includes(red.toString("base64")));
  const reply = s.fetch("IMG-001");
  assert.equal(reply.content[1].data, red.toString("base64"));
  const copy = { type: "function_call_output", call_id: "fetch", output: [
    { type: "input_text", text: reply.content[0].text }, a.content[1],
  ] };
  assert.ok(s.send(a, copy).body.toString().includes(red.toString("base64")));
  s.select(false, true);
  assert.equal(s.fetch("IMG-001").isError, true);
  assert.ok(!s.send(a, copy).body.toString().includes(red.toString("base64")));
  assert.ok(!s.send(a, call, output).body.toString().includes(red.toString("base64")));
  assert.ok(s.send(a, { ...call, input: "view_image()" }, output).body.toString().includes(red.toString("base64")));
  s.select(true, true);
  assert.equal(s.fetch("IMG-001").content[1].data, red.toString("base64"));
});

for (const before of [true, false]) test(`a revoked side-chat Code Mode copy follows an upload ${before ? "before" : "after"} compaction`, t => {
  const initial = record(question, question, question, question);
  const s = fixture(t, initial + (before ? record(a) + compact("c") : compact("c") + record(a)));
  const prefix = before ? [marker("c")] : [marker("c"), a];
  s.send(...prefix);
  assert.equal(s.fetch("IMG-001").content[1].data, red.toString("base64"));
  assert.ok(s.send(...prefix, question, call, output).body.toString().includes(red.toString("base64")));
  s.select(false, true);
  const replay = s.send(...prefix, question, call, output);
  assert.deepEqual(replay.report.copies, ["IMG-001"]);
  assert.ok(!replay.body.toString().includes(red.toString("base64")));
  for (const other of [b.content[1], { ...a.content[1], image_url: a.content[1].image_url.replace("image/png", "image/jpeg") }]) {
    assert.ok(s.send(...prefix, question, call, { ...output, output: [other] }).body.toString().includes(other.image_url));
  }
});

test("a side chat retains an inline image when the source cannot return it", t => {
  const bad = structuredClone(a);
  bad.content[1].image_url = "data:image/png;base64,corrupt!";
  const s = fixture(t, record(bad));
  assert.ok(s.send(bad).body.toString().includes(bad.content[1].image_url));
  assert.equal(s.fetch("IMG-001").isError, true);
});

test("a tool result with the same call id and different pixels cannot grant a source image", t => {
  const call = { type: "function_call", call_id: "view", name: "view_image", arguments: "{}" };
  const output = (item: typeof a) => ({ type: "function_call_output", call_id: "view", output: [item.content[1]] });
  const s = fixture(t, record(a, call, output(b)));
  const sent = s.send(a, call, output(a));
  assert.ok(sent.body.toString().includes(red.toString("base64")));
  assert.equal(s.fetch("IMG-002").isError, true);
});

test("a per-turn CAM disable blocks ordinary fetches only in that turn", t => {
  const s = fixture(t, record(a) + turn("t2") +
    line("turn_context", { turn_id: "t2", disabled_plugin_ids: ["codex-attachment-manager@local"] }) + record(b));
  assert.equal(s.fetch("IMG-001", THREAD, "t2").isError, true);
  assert.equal(s.fetch("IMG-001", THREAD, "t1").content[1].data, red.toString("base64"));
});

test("an old main-task tool invocation cannot read later calls or later turns", t => {
  const call = { type: "custom_tool_call", name: "exec", call_id: "exec", input: "fetch" };
  const s = fixture(t, record(a, call, b));
  assert.equal(s.fetch("IMG-002", THREAD, "t1").isError, true);
  s.reset(record(a) + turn("t2") + record(b));
  assert.equal(s.fetch("IMG-002", THREAD, "t1").isError, true);
  assert.equal(s.fetch("IMG-002", THREAD, "t2").content[1].data, blue.toString("base64"));
});

test("a side chat inherits a unique local compaction without exposing later source images", t => {
  const summaryText = "Local summary of turn 1";
  const summary = { type: "message", role: "user", content: [{ type: "input_text", text: summaryText }] };
  const s = fixture(t, record(a) + line("compacted", { message: summaryText, replacement_history: [summary] }) + turn("t2") + record(b));
  const firstReply = s.send(summary);
  assert.doesNotMatch(firstReply.body.toString(), /IMG-002|b\.png/);
  assert.equal(s.fetch("IMG-001").content[1].data, red.toString("base64"));
  assert.equal(s.fetch("IMG-002").isError, true);
  s.select(false, true);
  const replay = s.send(summary, call, output);
  assert.deepEqual(replay.report.copies, ["IMG-001"]);
  assert.ok(!replay.body.toString().includes(red.toString("base64")));
});
