// #33 — synthetic rollouts only. The proxy can see a later history than the caller.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { loadThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { notesBy } from "../../plugin/src/core/notes.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { blue, line, red, THREAD, turn } from "./testfixtures.ts";

type Json = Record<string, any>;
const first = { type: "message", role: "user", content: [{ type: "input_text", text: "generate" }] };
const output = (bytes: Buffer) => ({ type: "input_image", image_url: "data:image/png;base64," + bytes.toString("base64") });
const generate = (id: string, bytes: Buffer) => [
  { type: "custom_tool_call", name: "exec", call_id: id, input: "generatedImage(await tools.image_gen__imagegen({}))" },
  { type: "custom_tool_call_output", call_id: id, output: [output(bytes)] },
];
const assistant = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const record = (...items: Json[]) => items.map(item => line("response_item", item)).join("");
const marker = (id: string) => ({ type: "compaction", id, encrypted_content: "opaque-" + id });
const compact = (...items: Json[]) => line("compacted", { replacement_history: items });
const context = (turn_id: string, disabled_plugin_ids: unknown) => line("turn_context", { turn_id, disabled_plugin_ids });
const a = generate("a", red);
const b = generate("b", blue);
const c1 = marker("1"), c2 = marker("2");

function task(t: TestContext, data: string) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "cam-request-index-"));
  t.after(() => scratch.remove());
  const sessions = join(scratch.path, "sessions");
  mkdirSync(sessions);
  const file = join(sessions, "rollout-2026-12-14T00-00-00-" + THREAD + ".jsonl");
  writeFileSync(file, line("session_meta", { id: THREAD, source: "cli" }) + turn("t1") + data);
  writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoSince: "2026-12-14T00:00:00Z" }, scratch.path);
  return {
    full: () => loadThreadIndex(sessions, THREAD),
    request: (input: Json[], id: string | null = "t1") => loadRequestIndex(sessions, THREAD, input, id),
    add: (extra: string) => appendFileSync(file, extra),
    send: (input: Json[], id = "t1") => rewriteBody(Buffer.from(JSON.stringify({ input })), undefined, THREAD,
      sessions, scratch.path, id),
  };
}

test("a pre-compaction retry and a C1 retry keep their own serialized request after C2", t => {
  const start = [first, ...a];
  const s = task(t, record(...start));
  const original = s.send(start);
  assert.equal(original.report.labeled, 1);
  const line1 = assistant("[//]: # (cam IMG-001 left)");
  s.add(record(line1) + compact(first, c1));
  const old = s.send([first, c1]);
  assert.deepEqual(old.report.compacted?.resent, ["IMG-001"]);
  const line2 = assistant("[//]: # (cam IMG-001 corrected: right)");
  s.add(record(...b, line2) + compact(first, c1, c2));
  assert.ok(s.send(start).body.equals(original.body));
  assert.ok(s.send([first, c1]).body.equals(old.body));
  const before = s.request(start);
  assert.equal(before.compaction, undefined);
  assert.equal(before.notes.size, 0);
  const oldIndex = s.request([first, c1]);
  assert.deepEqual(oldIndex.requestTurn?.compactions, [4]);
  assert.equal(oldIndex.compaction?.notes.get("IMG-001")?.line, "left");
  assert.equal(oldIndex.images.length, 1);
  const panel = s.full();
  assert.deepEqual(panel.images.map(image => image.id), ["IMG-001", "IMG-002"]);
  assert.equal(panel.notes.get("IMG-001")?.line, "right");
  const between = s.request([first, c1, ...b]);
  assert.deepEqual(between.images.map(i => !!i.compacted), [true, false]);
  assert.equal(between.notes.get("IMG-001")?.line, "left");
  const current = s.request([first, c1, c2]);
  assert.deepEqual(current.requestTurn?.compactions, [4, 7]);
  assert.equal(current.compaction?.notes.get("IMG-001")?.line, "right");
});

test("unmatched, conflicting or repeated opaque boundaries cannot select another manifest", t => {
  const s = task(t, record(first, ...a) + compact(first, c1));
  assert.equal(s.request([first, { type: "compaction", encrypted_content: c1.encrypted_content }]).compaction?.before, 3);
  assert.equal(s.request([first, { type: "compaction", id: c1.id }]).compaction?.before, 3);
  for (const bad of [c2, { ...c1, encrypted_content: "other" }, { ...c1, id: "bad" }, { type: "compaction" }]) {
    const index = s.request([first, bad]);
    assert.equal(index.requestAmbiguous, true);
    assert.equal(index.compaction, undefined);
  }
  s.add(record(...b) + compact(first, c1));
  assert.equal(s.request([first, c1]).requestAmbiguous, true);
  assert.equal(s.send([first, c1]).report.compacted, undefined);
});

test("an unnamed occurrence cannot borrow a later filename on retry or normal append", t => {
  const start = [first, ...a];
  const s = task(t, record(...start));
  const old = s.send(start);
  const view = [
    { ...b[0], input: 'image(await tools.view_image({path:"later.png"}))' },
    { ...b[1], output: [output(red)] },
  ];
  s.add(record(...view));
  assert.ok(s.send(start).body.equals(old.body));
  assert.deepEqual(s.request([...start, ...view]).images.map(i => i.name), [null, "later.png"]);
  assert.deepEqual(s.full().images.map(i => i.name), ["later.png", "later.png"]);
  const more = generate("c", red);
  s.add(record(...more));
  assert.deepEqual(s.request([...start, ...view, ...more]).images.map(i => i.name), [null, "later.png", "later.png"]);
});

test("feature lines, runs and ratings can be replayed at the exact same-turn cutoff", t => {
  const old = assistant("[//]: # (cam IMG-001~IMG-002 first)\n[//]: # (cam IMG-001 rated: good)");
  const edited = assistant("[//]: # (cam IMG-001 更正：second)\n[//]: # (cam IMG-001 评价：later)");
  const late = assistant("[//]: # (cam IMG-001 corrected: final)");
  const trace = [first, ...a, ...b, old, edited];
  const s = task(t, record(...trace) + turn("t2") + record(first, late));
  const index = s.request([...trace, first, late], "t2");
  const notes = index.notes.get("IMG-001");
  assert.equal(notes?.line, "final");
  assert.equal(notesBy(notes, 1, 5), undefined);
  assert.deepEqual(notesBy(notes, 1, 6), { line: "first", run: "IMG-001~IMG-002", ratings: [{ turn: 1, text: "good" }] });
  assert.deepEqual(notesBy(notes, 1), { line: "second", ratings: [{ turn: 1, text: "good" }, { turn: 1, text: "later" }] });
  assert.equal(s.request(trace.slice(0, 6)).notes.get("IMG-001")?.line, "first");
});

test("an old turn can never use the later turn's disabled list, images or identical reply", t => {
  const reply = assistant("ok");
  const start = [first, ...a, reply];
  const s = task(t, context("t1", ["off"]) + record(...start) + turn("t2") + context("t2", []) +
    record(first, ...b, reply) + context("t1", []));
  const old = s.request(start);
  assert.deepEqual(old.requestTurn, { start: 0, disabled: ["off"] });
  assert.equal(old.items?.length, 4);
  assert.equal(old.requestAmbiguous, undefined);
  const next = s.request([...start, first, ...b, reply], "t2");
  assert.deepEqual(next.requestTurn, { start: 4, disabled: [] });
  assert.equal(next.items?.length, 8);
  assert.equal(next.requestAmbiguous, undefined);
  const future = s.request([...start, ...b]);
  assert.equal(future.requestAmbiguous, true);
  assert.equal(future.images.length, 1);
  assert.equal(s.request(start, null).requestTurn, undefined);
  assert.equal(s.request(start, "missing").requestAmbiguous, true);
});

test("foreign, malformed and late context records never grant a tool capability", t => {
  const s = task(t, context("foreign", []) + context("t1", [null]) + record(first, ...a) +
    record(...b) + context("t1", []));
  assert.deepEqual(s.request([first, ...a]).requestTurn, { start: 0, disabled: null });
});

test("optional message ids align by content while conflicting ids and reordered calls are ambiguous", t => {
  const item = { ...first, id: "msg_1" };
  const s = task(t, record(item, ...a, ...b));
  const old = s.request([first, ...a]);
  assert.deepEqual(old.requestTurn, { start: 0, disabled: null });
  assert.equal(old.requestAmbiguous, undefined);
  assert.equal(old.images.length, 1);
  assert.equal(s.request([{ ...first, id: "other" }, ...a]).requestAmbiguous, true);
  assert.equal(s.request([first, ...b, ...a]).requestAmbiguous, true);
  assert.equal(s.request([first, ...a, ...b]).requestAmbiguous, undefined);
});

test("a conflicting occurrence beyond the request prefix invalidates only the new request", t => {
  const start = [first, ...a];
  const s = task(t, record(...start));
  const body = s.send(start).body;
  const conflict = generate("a", blue);
  s.add(record(...conflict));
  assert.ok(s.send(start).body.equals(body));
  assert.throws(() => s.request([...start, ...conflict]), /conflicting rollout image occurrence/);
  assert.equal(s.send([...start, ...conflict]).report.historyUnavailable, true);
});

test("an unmatched client message repeated after an old result cannot extend the retry backwards in request order", t => {
  const client = { type: "message", role: "user", content: [{ type: "input_text", text: "retry" }] };
  const s = task(t, record(first, ...a));
  const old = [client, first, ...a];
  const sent = s.send(old).body;
  s.add(record(...b, assistant("[//]: # (cam IMG-001 corrected: future)"), client));
  const retried = s.request(old);
  assert.equal(retried.requestAmbiguous, true);
  assert.equal(retried.images.length, 1);
  assert.equal(retried.notes.size, 0);
  assert.ok(s.send(old).body.equals(sent));
});

test("a marker-free retry cannot absorb a matching client suffix from after the next compaction", t => {
  const client = { type: "message", role: "user", content: [{ type: "input_text", text: "summary" }] };
  const s = task(t, record(first, ...a));
  const old = [first, ...a, client];
  s.add(compact(first, c1) + record(...b, assistant("[//]: # (cam IMG-001 corrected: future)"), client));
  const retried = s.request(old);
  assert.equal(retried.requestAmbiguous, true);
  assert.equal(retried.images.length, 1);
  assert.equal(retried.notes.size, 0);
  assert.equal(retried.compaction, undefined);
  assert.equal(s.request([first, c1, ...b]).images.length, 2);
});

test("a text-only client suffix cannot skip over an unseen tool result in the same turn", t => {
  const client = assistant("ack");
  const s = task(t, record(first, ...a));
  const old = [first, ...a, client];
  s.add(record(...b, assistant("[//]: # (cam IMG-001 corrected: future)"), client));
  const retried = s.request(old);
  assert.equal(retried.requestAmbiguous, true);
  assert.equal(retried.images.length, 1);
  assert.equal(retried.notes.size, 0);
  assert.equal(s.request([first, ...a, ...b]).images.length, 2);
});

test("a hosted generation at the end of the request still has its own occurrence and remains nonreplaceable", t => {
  const hosted = { type: "image_generation_call", id: "hosted", result: red.toString("base64") };
  const s = task(t, record(first, hosted, ...b));
  const index = s.request([first, hosted]);
  assert.equal(index.images.length, 1);
  assert.equal(index.images[0].replaceable, false);
  assert.deepEqual(s.send([first, hosted]).report.replaced, []);
});

test("local compaction without an opaque compaction item keeps indexing and omitting post-compaction screenshots", t => {
  const shot = (id: string, bytes: Buffer) => [
    { type: "function_call", name: "screenshot", call_id: id, arguments: "{}" },
    { type: "function_call_output", call_id: id, output: [output(bytes)] },
  ];
  const dev = { type: "message", role: "developer", content: [{ type: "input_text", text: "system" }] };
  const upload = {
    type: "message", id: "msg_u1", role: "user",
    content: [{ type: "input_text", text: "refs" }, output(red), output(blue)],
    internal_chat_message_metadata_passthrough: { turn_id: "t1" },
  };
  const pre = Array.from({ length: 16 }, (_, i) => shot("pre_" + i, i % 2 ? blue : red)).flat();
  const s = task(t, record(upload, ...pre));
  const before = s.send([dev, upload, ...pre]);
  assert.equal(before.report.unknown, undefined);
  assert.equal(before.report.replaced.length, 10);

  const summaryText = "Another language model started to solve this problem and produced a summary.\nDone so far.";
  const summary = {
    type: "message", role: "user",
    content: [{ type: "input_text", text: summaryText }],
    internal_chat_message_metadata_passthrough: { turn_id: "t1" },
  };
  const replacement = [dev, upload, summary];
  const post = Array.from({ length: 18 }, (_, i) => shot("post_" + i, i % 2 ? red : blue)).flat();
  s.add(line("compacted", { message: summaryText, replacement_history: replacement }) + record(...post));

  const wire = [...replacement, ...post];
  const index = s.request(wire);
  assert.equal(index.requestAmbiguous, undefined);
  assert.equal(index.images.length, 2 + 16 + 18);
  assert.equal(index.compaction?.marker, summary);

  const after = s.send(wire);
  assert.equal(after.report.unknown, undefined);
  assert.equal(after.report.images, 20);
  // 16 compacted + 18 live = 34 tool images -> retire 20 (all 16 compacted + first 4 live).
  assert.equal(after.report.replaced.length, 4);
  const sent = JSON.parse(after.body.toString("utf8")).input as Json[];
  const summaryAt = sent.findIndex(item => item.role === "user" && item.content?.[0]?.text === summaryText);
  assert.ok(summaryAt >= 0);
  assert.equal(after.report.compacted?.at, summaryAt);
  assert.equal(after.report.compacted?.listed, 16);
  assert.equal(sent[summaryAt + 1]?.role, "developer");
  assert.match(sent[summaryAt + 1]?.content?.[0]?.text ?? "", /IMG-003/);

  // Adding 3 more live screenshots reaches 37 total -> retire 30 (all 16 compacted + 14 live).
  const more = Array.from({ length: 3 }, (_, i) => shot("post_" + (18 + i), i % 2 ? red : blue)).flat();
  s.add(record(...more));
  const later = s.send([...wire, ...more]);
  assert.equal(later.report.unknown, undefined);
  assert.equal(later.report.images, 23);
  assert.equal(later.report.replaced.length, 14);

  // A pre-compaction retry without the local summary still stops before the compaction.
  const preRetry = s.request([dev, upload, ...pre]);
  assert.equal(preRetry.compaction, undefined);
  assert.equal(preRetry.images.length, 18);
});

test("local compaction with additional_tools, developer messages and a zero-image first post-compaction request", t => {
  const shot = (id: string, bytes: Buffer) => [
    { type: "function_call", name: "screenshot", call_id: id, arguments: "{}" },
    { type: "function_call_output", call_id: id, output: [output(bytes)] },
  ];
  const pre = Array.from({ length: 16 }, (_, i) => shot("s_" + i, i % 2 ? blue : red)).flat();
  const s = task(t, record(first, ...pre));
  const summaryText = "SUMMARY";
  const summary = { type: "message", role: "user", content: [{ type: "input_text", text: summaryText }] };
  const replacement = [
    { type: "additional_tools", role: "developer" },
    { type: "message", role: "developer", content: [{ type: "input_text", text: "dev 1" }] },
    { type: "message", role: "developer", content: [{ type: "input_text", text: "dev 2" }] },
    { type: "message", role: "developer", content: [{ type: "input_text", text: "dev 3" }] },
    { type: "message", role: "developer", content: [{ type: "input_text", text: "dev 4" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "context" }] },
    first,
    summary,
  ];
  s.add(line("compacted", { message: summaryText, replacement_history: replacement }));

  // First post-compaction request: inputItems=8, images=0, same turn_id.
  const initialIndex = s.request(replacement);
  assert.equal(initialIndex.requestAmbiguous, undefined);
  assert.equal(initialIndex.compaction?.marker, summary);
  const initialSent = s.send(replacement);
  assert.equal(initialSent.report.images, 0);
  assert.equal(initialSent.report.unknown, undefined);
  assert.equal(initialSent.report.compacted?.at, 7);
  assert.equal(initialSent.report.compacted?.listed, 16);

  // Subsequent same-turn tool screenshots remain known and automatically omitted.
  const post = Array.from({ length: 21 }, (_, i) => shot("p_" + i, i % 2 ? red : blue)).flat();
  s.add(record(...post));
  const later = s.send([...replacement, ...post]);
  assert.equal(later.report.images, 21);
  assert.equal(later.report.unknown, undefined);
  assert.equal(later.report.replaced.length, 14);
});

test("sequential local compactions isolate retries and reject repeated or pre-existing summary anchors", t => {
  const summary = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
  const localCompact = (text: string, ...items: Json[]) =>
    line("compacted", { message: text, replacement_history: [...items, summary(text)] });
  const s1 = "Summary one";
  const s2 = "Summary two";
  const start = [first, ...a];
  const s = task(t, record(...start));
  const original = s.send(start);

  s.add(record(assistant("[//]: # (cam IMG-001 left)")) + localCompact(s1, first));
  const afterFirst = s.send([first, summary(s1)]);
  assert.deepEqual(afterFirst.report.compacted?.resent, ["IMG-001"]);

  s.add(record(...b, assistant("[//]: # (cam IMG-001 corrected: right)")) + localCompact(s2, first));
  assert.ok(s.send(start).body.equals(original.body));
  assert.ok(s.send([first, summary(s1)]).body.equals(afterFirst.body));
  assert.equal(s.request([first, summary(s1)]).compaction?.notes.get("IMG-001")?.line, "left");
  assert.equal(s.request([first, summary(s2)]).compaction?.notes.get("IMG-001")?.line, "right");

  // Duplicate local compaction summary is ambiguous and cannot select a boundary.
  s.add(localCompact(s2, first));
  const dup = s.request([first, summary(s2)]);
  assert.equal(dup.requestAmbiguous, true);
  assert.equal(dup.compaction, undefined);

  // A summary whose text already appeared as a pre-compaction message cannot trigger local matching.
  const reused = task(t, record(first, ...a) + line("compacted", { message: "generate", replacement_history: [first] }) + record(...b));
  const retry = reused.request([first, ...a]);
  assert.equal(retry.compaction, undefined);
  assert.equal(retry.images.length, 1);
});

test("context_compaction opaque items align and require the same compaction item type", t => {
  const ctx = { type: "context_compaction", id: "cmp_ctx", encrypted_content: "opaque-ctx" };
  const s = task(t, record(first, ...a) + compact(first, ctx) + record(...b));
  const ok = s.request([first, ctx, ...b]);
  assert.equal(ok.requestAmbiguous, undefined);
  assert.equal(ok.images.length, 2);
  assert.equal(ok.compaction?.before, 3);
  const wrongType = s.request([first, { ...ctx, type: "compaction" }, ...b]);
  assert.equal(wrongType.requestAmbiguous, true);
  assert.equal(wrongType.compaction, undefined);
});
