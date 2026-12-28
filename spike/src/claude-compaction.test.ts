// Purpose: v0.10 — Claude Code compactions that keep the last messages (2.1.304+), and sessions Claude Desktop
// resumed after one (claude-index.ts): the chain relinked the way Claude Code reads it, the history followed back into
// the transcript the compaction happened in, ids kept, images from there read back from disk, record lines and fetch
// labels written under a renumbered id translated, and a resumed session's selection (selection.ts).
// Input: synthetic transcripts (claude-fixtures.ts) in a temporary Claude home; output: Node test assertions only.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { buildClaudeIndex, claudeImageData, loadClaudeIndex, readHistoryTranscript } from "../../plugin/src/adapters/claude/claude-index.ts";
import { claudeSelection } from "../../plugin/src/adapters/claude/selection.ts";
import { claudeImageFor } from "../../plugin/src/adapters/claude/panel.ts";
import { claudeImageSizes, prepareClaudeImageSizes, rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { imageBlocks } from "../../plugin/src/adapters/protocols/anthropic-messages/rewrite.ts";
import { claudeToolsFor } from "../../plugin/src/mcp-claude.ts";
import { image, pngA, pngB, pngC, text, transcript } from "./claude-fixtures.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const pngD = png(8, 8, () => [30, 200, 60]).toString("base64");
const ids = { O: "aaaaaaaa-0000-4000-8000-000000000001", R: "aaaaaaaa-0000-4000-8000-000000000002", R2: "aaaaaaaa-0000-4000-8000-000000000003", F: "aaaaaaaa-0000-4000-8000-000000000004" };
const at = (minute: number) => `2026-10-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
const record = (line: string) => `[//]: # (cam ${line})`;
// When this version first ran here, under its current numbering rules from the start (selection.ts).
const times = (since: string) => ({ since, chained: since });

function home(): { home: string; project: string; write: (id: string, records: Json[]) => string } {
  const root = mkdtempSync(join(tmpdir(), "cam-compaction-"));
  const project = join(root, "projects", "P");
  mkdirSync(project, { recursive: true });
  const write = (id: string, records: Json[]) => {
    const file = join(project, `${id}.jsonl`);
    writeFileSync(file, `${records.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    return file;
  };
  return { home: root, project, write };
}

// What Claude Code writes when it resumes a session after a compaction: a new session whose transcript starts at the
// boundary, the summary, the kept messages after it, then what followed, relinked as its reader does.
function resumed(records: Json[], boundary: string, anchor: string, kept: string[], sessionId: string, created: string): Json[] {
  const start = records.findIndex((entry) => entry.uuid === boundary);
  const byUuid = new Map(records.map((entry) => [entry.uuid, entry]));
  const before = new Set(records.slice(0, start).map((entry) => entry.uuid));
  const keep = new Set(kept);
  const tail = kept[kept.length - 1];
  const out: Json[] = [{ type: "custom-title", customTitle: "resumed", sessionId }, { type: "queue-operation", operation: "enqueue", timestamp: created, sessionId }];
  out.push({ ...records[start], sessionId }, { ...byUuid.get(anchor), sessionId });
  let previous = anchor;
  for (const uuid of kept) { out.push({ ...byUuid.get(uuid), parentUuid: previous, sessionId }); previous = uuid; }
  for (const entry of records.slice(start + 1)) {
    if (entry.uuid === anchor || keep.has(entry.uuid)) continue;
    const moved = entry.parentUuid === anchor || (entry.parentUuid && before.has(entry.parentUuid) && !keep.has(entry.parentUuid));
    out.push({ ...entry, parentUuid: moved ? tail : entry.parentUuid, sessionId });
  }
  return out;
}

const summaryNaming = (file: string) => `Summary of the work.\n\nIf you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: ${file}\nContinue the conversation from where it left off.`;

const reader = {
  name: "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image",
  input_schema: claudeToolsFor("en")[0].inputSchema,
};
const action = (id: string, name = "screens", input: Json = {}) => ({ type: "tool_use", id, name, input });
function replay(ctx: TestContext) {
  const { home: root, write } = home();
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const t = transcript();
  const select = (auto: boolean, pinned = {}, unchecked = {}) =>
    writeSelection({ threadId: ids.O, auto, pinned, unchecked, autoAt: at(12), autoSince: at(12) }, root);
  select(true);
  const summary = [{ role: "user", content: "summary" }];
  const send = (messages: Json[] = summary, options: Json = {}) => {
    const body = Buffer.from(JSON.stringify({ messages, tools: [reader], ...options }));
    const out = rewriteClaudeBody(body, undefined, ids.O, root, root, {}, null, [], "en");
    return { ...out, images: imageBlocks(JSON.parse(out.body.toString()).messages).map(ref => ref.block.source.data) };
  };
  const read = (id: string) => claudeImageFor(ids.O, id, Number.MAX_SAFE_INTEGER, { home: root, dataRoot: root }).dataUrl;
  return { t, save: () => write(ids.O, t.records), select, summary, send, read };
}

test("same-turn Claude summary replays list used uploads, Read images and small screenshot batches without reattaching them", ctx => {
  const { t, save, select, send, read } = replay(ctx);
  const key = t.prompt([image(pngA), image(pngB), image(pngC), text("compare")]) + "#0";
  t.assistant(action("read", "Read", { file_path: "/work/version.png" }));
  t.toolResult("read", [image(pngD)]);
  t.assistant(action("group"));
  const screens = Array.from({ length: 7 }, (_, i) => image(png(96, 96, (x, y) => [x, y, i]).toString("base64")));
  t.toolResult("group", screens);
  const first = t.records.map(row => row.message);
  t.assistant(text(record("IMG-001 red square")));
  t.boundary();
  t.summary();
  save();
  assert.equal(send(first).images.length, 11);
  const full = send(undefined, { tools: [] });
  assert.equal(full.images.length, 11);
  for (let i = 0; i < 61; i++) {
    const next = send();
    assert.deepEqual(next.images, []);
    assert.deepEqual(next.report.compacted, { at: 0, listed: 11, resent: [] });
    assert.match(next.body.toString(), /IMG-001.*red square/);
    assert.match(next.body.toString(), /IMG-004 \| version\.png/);
    assert.ok(next.body.length * 10 < full.body.length);
  }
  assert.equal(read("IMG-004"), `data:image/png;base64,${pngD}`);
  assert.equal(read("IMG-011"), `data:image/png;base64,${screens[6].source.data}`);
  select(true, { [key]: { id: "IMG-001", at: at(12) } });
  assert.deepEqual(send().images, [pngA]);
  select(false, {}, { [key]: { id: "IMG-001", at: at(12) } });
  assert.deepEqual(send().images, full.images.slice(1));
});

test("each Claude replay checks the bound reader, tool choice and errors before omitting compacted originals", ctx => {
  const { t, save, send } = replay(ctx);
  t.prompt([image(pngA), text("first")]);
  t.assistant(action("call"));
  t.toolResult("call", [image(pngB)]);
  t.assistant(text("error"), { isApiErrorMessage: true });
  t.assistant(text("synthetic"), { isSynthetic: true });
  t.boundary();
  t.summary();
  save();
  assert.deepEqual(send().images, [pngB]);
  for (const fields of [
    { tools: [] }, { tools: [{ ...reader, name: "mcp__other__cam_view_image" }] },
    { tools: [reader, reader] }, { tools: [{ ...reader, defer_loading: true }] },
    { tools: [{ ...reader, input_schema: {} }] }, { tools: [{ ...reader, allowed_callers: ["code_execution"] }] },
    { tools: [{ ...reader, input_schema: { ...reader.input_schema, required: ["ids", "pages"] } }] },
    { tools: [{ ...reader, input_schema: { ...reader.input_schema, properties: {
      ids: { type: "array", items: { type: "string", enum: ["PDF-001"] } },
    } } }] },
    { tool_choice: { type: "none" } }, { tool_choice: { type: "tool", name: "Read" } },
  ]) assert.deepEqual(send(undefined, fields).images, [pngA, pngB]);
  assert.deepEqual(send(undefined, { tool_choice: { type: "auto" } }).images, [pngB]);
  assert.deepEqual(send(undefined, { tools: [{ ...reader, defer_loading: true }, { name: "ToolSearch" }] }).images, [pngB]);
});

test("parallel Claude calls from one response cannot retire each other's results; later matched actions can", ctx => {
  const { t, save, send, summary } = replay(ctx);
  t.prompt("collect");
  t.assistant(action("a"), { messageId: "parallel" });
  t.toolResult("a", [image(pngA)]);
  t.assistant(action("b"), { messageId: "parallel" });
  t.toolResult("b", [image(pngB)]);
  t.boundary();
  t.summary();
  save();
  const first = send();
  assert.deepEqual(first.images, [pngA, pngB]);
  t.assistant(action("later"));
  t.toolResult("later", [image(pngC)]);
  const next = [...summary, ...t.records.slice(-2).map(row => row.message)];
  save();
  assert.deepEqual(send([...summary, { role: "assistant", content: [action("elsewhere")] }, next.at(-1)!]).images, [pngA, pngB, pngC]);
  assert.deepEqual(send([...summary, { role: "assistant", content: [action("later", "other")] }, next.at(-1)!]).images, [pngA, pngB, pngC]);
  t.assistant(text("done"));
  t.prompt([image(pngA), text("next turn")]);
  save();
  assert.deepEqual(send().body, first.body);
  assert.deepEqual(send(next).images, [pngC]);
  const fresh = send([...next, ...t.records.slice(-2).map(row => row.message)]);
  assert.deepEqual(fresh.images, [pngA]);
  assert.match(fresh.body.toString(), /IMG-004 included/);
});

test("Claude summary retries can include host reminders without treating new input as part of the summary", ctx => {
  const { t, save, send } = replay(ctx);
  t.prompt([image(pngA), text("look")]);
  t.boundary();
  t.summary();
  save();
  const reminder = text("<system-reminder>\nx\n</system-reminder>");
  const request = (...extra: Json[]) => [{ role: "user", content: [text("summary"), reminder, ...extra] }];
  const first = send(request());
  assert.deepEqual(first.images, [pngA]);
  t.assistant(text("done"));
  save();
  assert.deepEqual(send(request()).body, first.body);
  assert.deepEqual(send(request(text("<system-reminder>x</system-reminder>"))).images, [pngA]);
  for (const extra of [text("new"), text("summary"), text("<system-reminder>x</system-reminder>new"),
    text("<system-reminder>x</system-reminder>new<system-reminder>y</system-reminder>")])
    assert.deepEqual(send(request(extra)).images, []);
  assert.deepEqual(send(request(image(pngB))).images, [pngB]);
});

test("a deferred Claude image reader needs one directly callable ToolSearch", ctx => {
  const { t, save, send } = replay(ctx);
  t.prompt([image(pngA), text("look")]);
  t.assistant(text("done"));
  t.boundary();
  t.summary();
  save();
  const deferred = { ...reader, defer_loading: true };
  const search = { name: "ToolSearch" };
  for (const extra of [[{ ...search, allowed_callers: [] }], [{ ...search, allowed_callers: ["code_execution"] }],
    [{ ...search, defer_loading: true }], [search, search], [search, { ...search, defer_loading: true }]])
    assert.deepEqual(send(undefined, { tools: [deferred, ...extra] }).images, [pngA]);
  const tools = [deferred, { ...search, allowed_callers: ["direct"] }];
  assert.deepEqual(send(undefined, { tools }).images, []);
  assert.deepEqual(send(undefined, { tools, tool_choice: { type: "tool", name: reader.name } }).images, [pngA]);
});

test("a just-fetched Claude copy survives compaction until a matched follow-up, then a fresh fetch still works", ctx => {
  const { t, save, send, summary } = replay(ctx);
  t.prompt([image(pngA), image(pngB), text("check")]);
  const fetch = (id: string) => {
    t.assistant(action(id, reader.name, { ids: ["IMG-001"] }));
    t.toolResult(id, [text("[Image IMG-001 fetched original | unnamed]"), image(pngA)]);
  };
  fetch("fetch");
  t.boundary();
  t.summary();
  save();
  assert.deepEqual(send().images, [pngA]);
  fetch("again");
  save();
  const next = send([...summary, ...t.records.slice(-2).map(row => row.message)]);
  assert.deepEqual(next.images, [pngA]);
  assert.deepEqual(next.report.compacted.resent, []);
  assert.equal(next.report.compacted.listed, 2);
});

test("only an authenticated same-turn fetch can restore a dropped copy of an older Claude upload", ctx => {
  for (const [name, requested, error, valid] of [
    [reader.name, "IMG-001", false, true], [reader.name, "IMG-002", false, false],
    [reader.name, "IMG-001", true, false], ["other", "IMG-001", false, false],
  ] as const) {
    const { t, save, send, select, summary } = replay(ctx);
    const key = t.prompt([image(pngA), image(pngB), text("check")]) + "#0";
    t.assistant(text("done"));
    t.prompt("review");
    t.assistant(action("fetch", name, { ids: [requested] }));
    t.toolResult("fetch", [text("[Image IMG-001 fetched original | unnamed]"), image(pngA)]);
    if (error) t.records.at(-1)!.message.content[0].is_error = true;
    t.boundary();
    t.summary();
    save();
    assert.deepEqual(send().images, valid ? [pngA] : []);
    assert.deepEqual(send(undefined, { tools: [] }).images, []);
    if (!valid) continue;
    t.assistant(action("later"));
    t.toolResult("later", [image(pngC)]);
    save();
    assert.deepEqual(send([...summary, ...t.records.slice(-2).map(row => row.message)]).images, [pngC]);
    assert.deepEqual(send().images, [pngA]);
    select(false, {}, { [key]: { id: "IMG-001", at: at(12) } });
    assert.deepEqual(send().images, [pngB]);
  }
});

test("only the dropped part of a Claude compaction changes; a preserved result stays in its tool block", ctx => {
  const { t, save, send, summary } = replay(ctx);
  t.prompt([image(pngA), text("compare")]);
  const call = t.assistant(action("kept"));
  const result = t.toolResult("kept", [image(pngB)]);
  const kept = t.records.slice(-2).map(row => row.message);
  t.compact([call, result]);
  t.assistant(text("done"));
  save();
  const out = send([...summary, ...kept]);
  assert.deepEqual(out.report.compacted, { at: 0, listed: 1, resent: [] });
  assert.deepEqual(out.images, [pngB]);
  assert.equal(imageBlocks(JSON.parse(out.body.toString()).messages)[0].key, "tool:kept#0");
});

test("a later paste after compaction cannot override an earlier omission on retry", ctx => {
  const { home: root, write } = home();
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const t = transcript();
  const key = t.prompt([image(pngA), text("first")]) + "#0";
  t.assistant(text("ok"));
  t.prompt("second");
  const old = t.records.map(r => r.message);
  const resolveSizes = prepareClaudeImageSizes(old);
  const send = (auto: boolean, messages: Json[], deferEncode = false) => {
    writeSelection({ threadId: ids.O, unchecked: auto ? {} : { [key]: { id: "IMG-001", at: at(12) } }, auto, autoAt: at(12) }, root);
    return rewriteClaudeBody(Buffer.from(JSON.stringify({ messages })), undefined, ids.O, root, root, {}, null, [], "en", undefined, undefined, deferEncode);
  };
  write(ids.O, t.records);
  const before = [send(false, old), send(true, old)];
  t.assistant(text("done"));
  t.boundary();
  t.summary();
  t.prompt([image(pngA), text("third")]);
  write(ids.O, t.records);
  for (const [i, auto] of [false, true].entries()) {
    const retry = send(auto, old);
    assert.deepEqual(retry.report.replaced.map((entry: Json) => entry.id), ["IMG-001"]);
    assert.equal(retry.body.toString().includes(pngA), false);
    assert.deepEqual(retry.body, before[i].body);
    const latest = loadClaudeIndex(ids.O, root);
    const deferred = send(auto, old, true);
    assert.equal(deferred.retryThrough, retry.retryThrough);
    assert.deepEqual(resolveSizes(latest, deferred.retryThrough), { [key]: pngA.length });
    assert.deepEqual(claudeImageSizes(old, latest), { [key]: pngA.length });
    const fresh = send(auto, t.records.slice(-2).map(r => r.message));
    assert.match(fresh.body.toString(), /IMG-002 included/);
    assert.ok(fresh.body.toString().includes(pngA));
  }
});

test("statistics resolve a late paste after the response when no retry cutoff is known", () => {
  const t = transcript();
  const upload = [image(pngA), text("first")];
  const resolveSizes = prepareClaudeImageSizes([{ role: "user", content: upload }]);
  assert.deepEqual(resolveSizes(buildClaudeIndex(ids.O, t.records)), {});
  const key = t.prompt(upload) + "#0";
  assert.deepEqual(resolveSizes(buildClaudeIndex(ids.O, t.records)), { [key]: pngA.length });
});

test("a later Read names its twin in the panel but not in an older request or compaction snapshot", ctx => {
  const { home: root, write } = home();
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const t = transcript();
  t.prompt([image(pngA), text("first")]);
  t.assistant(text("ok"));
  t.prompt("second");
  const old = t.records.map(r => r.message);
  const send = (messages: Json[]) => {
    write(ids.O, t.records);
    return rewriteClaudeBody(Buffer.from(JSON.stringify({ messages })), undefined, ids.O, root, root, {}, null, [], "en").body.toString();
  };
  writeSelection({ threadId: ids.O, unchecked: {}, auto: true, autoAt: at(12), autoSince: at(12) }, root);
  const before = send(old);
  assert.match(before, /IMG-001 omitted \| unnamed/);
  t.assistant(text("done"));
  t.boundary();
  t.summary();
  const compacted = [{ role: "user", content: "summary" }];
  const snapshot = send(compacted);
  t.prompt("third");
  t.assistant({ type: "tool_use", id: "read", name: "Read", input: { file_path: "/work/private_LATER_name.png" } });
  t.toolResult("read", [image(pngA)]);
  assert.equal(send(old), before);
  assert.equal(send(compacted), snapshot);
  const index = loadClaudeIndex(ids.O, root);
  assert.equal(index.images[0].name, "private_LATER_name.png");
  const fresh = t.records.slice(-3).map(r => r.message);
  assert.match(send([...compacted, ...fresh]), /IMG-002 included \| private_LATER_name\.png/);
});

test("on retry, an already recorded answer neither advances the turn nor cancels a missing feature resend", ctx => {
  const { home: root, write } = home();
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const t = transcript();
  t.prompt([image(pngA), text("first")]);
  t.assistant(text("No note yet."));
  const key = t.prompt([image(pngB), text("second")]) + "#0";
  writeSelection({ threadId: ids.O, unchecked: {}, auto: true, autoAt: at(12), autoSince: at(12) }, root);
  const missed = new Set([buildClaudeIndex(ids.O, t.records).images[0].contentId]);
  const request = Buffer.from(JSON.stringify({ messages: t.records.map(r => r.message) }));
  const send = () => {
    write(ids.O, t.records);
    return rewriteClaudeBody(request, undefined, ids.O, root, root, {}, null, [], "en", missed);
  };
  const first = send();
  assert.deepEqual(first.report.replaced, []);
  assert.ok(first.body.toString().includes(pngA));
  assert.ok(first.body.toString().includes(pngB));
  t.assistant(text(record("IMG-001 red square")));
  assert.deepEqual(send().body, first.body);
  t.prompt("third");
  assert.deepEqual(send().body, first.body);
  writeSelection({ threadId: ids.O, unchecked: { [key]: { id: "IMG-002", at: at(13) } }, auto: false, autoAt: at(13) }, root);
  const manual = send();
  assert.equal(manual.body.toString().includes(pngB), false);
  assert.deepEqual(manual.report.replaced.map((r: Json) => r.id), ["IMG-002"]);
});

test("a screenshot batch keeps only the notes visible on retirement until a compaction merges the correction", ctx => {
  const { home: root, write } = home();
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const t = transcript();
  t.prompt("collect screenshots");
  const batch = (id: string, count: number) => {
    t.assistant({ type: "tool_use", id, name: "screens", input: {} });
    t.toolResult(id, Array.from({ length: count }, () => image(pngA)));
  };
  batch("first", 10);
  t.assistant(text(record("IMG-001 red square")));
  batch("second", 5);
  writeSelection({ threadId: ids.O, unchecked: {}, auto: true, autoAt: at(12), autoSince: at(12) }, root);
  const send = (messages = t.records.map(r => r.message)) => {
    write(ids.O, t.records);
    const out = rewriteClaudeBody(Buffer.from(JSON.stringify({ messages })), undefined, ids.O, root, root);
    return JSON.parse(out.body.toString()).messages as Json[];
  };
  const first = send();
  const placeholder = (messages: Json[]) => messages.find(m => m.content?.[0]?.tool_use_id === "first")!.content[0].content[0].text;
  assert.match(placeholder(first), /red square/);
  const correction = text(record("IMG-001 corrected: blue square"));
  t.assistant(correction);
  batch("third", 1);
  const next = send();
  assert.deepEqual(next.slice(0, first.length), first);
  assert.deepEqual(next.at(-3)?.content, [correction]);
  t.prompt("later");
  assert.match(placeholder(send()), /red square/);
  t.boundary();
  t.summary();
  const compacted = send([{ role: "user", content: "summary" }]);
  assert.match(JSON.stringify(compacted), /blue square/);
});

test("replaying a summary shared by two boundaries cannot pick up the second snapshot or its originals", ctx => {
  const { home: root, write } = home();
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const t = transcript();
  t.prompt([image(pngA), text("first")]);
  t.assistant(text(record("IMG-001 red square")));
  t.boundary();
  t.summary("same summary");
  const request = Buffer.from(JSON.stringify({ messages: [{ role: "user", content: "same summary" }] }));
  const send = () => {
    write(ids.O, t.records);
    return rewriteClaudeBody(request, undefined, ids.O, root, root);
  };
  assert.deepEqual(send().report.compacted.resent, ["IMG-001"]);
  const quoted = Buffer.from(JSON.stringify({ messages: [
    { role: "user", content: "another request" },
    { role: "assistant", content: "ok" },
    { role: "user", content: "same summary" },
  ] }));
  assert.deepEqual(rewriteClaudeBody(quoted, undefined, ids.O, root, root).body, quoted);
  t.prompt([image(pngB), text("second")]);
  t.assistant(text(record("IMG-001 corrected: blue square")));
  t.boundary();
  t.prompt([text("same summary")], { isCompactSummary: true });
  const manual = send();
  assert.equal(manual.report.compacted, undefined);
  assert.deepEqual(manual.body, request);
  writeSelection({ threadId: ids.O, unchecked: {}, auto: true, autoAt: at(12), autoSince: at(12) }, root);
  const automatic = send();
  assert.equal(automatic.report.compacted, undefined);
  assert.deepEqual(automatic.body, request);
  assert.equal(loadClaudeIndex(ids.O, root).compactedNotes.get("IMG-001")?.line, "blue square");
});

test("a compaction that kept messages, where it happened: they follow the summary, and the images before it are compacted", () => {
  for (const after of ["tail", "summary"] as const) {
    for (const list of [false, true]) {
      const t = transcript();
      const p1 = t.prompt([image(pngA), text("one")]);
      t.assistant(text("A"));
      const p2 = t.prompt([image(pngB), text("two")]);
      const kept = t.assistant(text("B"));
      const { boundary, anchor } = t.compact([kept], after, "summary", {}, list);
      const p3 = t.prompt([image(pngC), text("three")]);
      t.assistant(text("C"));
      const index = buildClaudeIndex("s", t.records);
      assert.deepEqual(index.images.map((entry) => [entry.id, entry.key, entry.compacted]), [["IMG-001", `${p1}#0`, true], ["IMG-002", `${p2}#0`, true], ["IMG-003", `${p3}#0`, false]], `${after} ${list}`);
      assert.equal(index.summary, "summary");
      const order = index.chain.map((entry) => entry.uuid);
      // boundary, summary, the kept message, what came after: as Claude Code sends it.
      assert.deepEqual([order.indexOf(boundary) + 1, order.indexOf(anchor) + 1, order.indexOf(kept) + 1], [order.indexOf(anchor), order.indexOf(kept), order.indexOf(p3)], `${after} ${list}`);
      assert.equal(index.turns, 3);
    }
  }
});

test("a compaction that kept nothing, or a broken kept list, reads as before", () => {
  const t = transcript();
  t.prompt([image(pngA), text("one")]);
  const kept = t.assistant(text("A"));
  t.compact(["00000000-0000-4000-8000-0000000009ff", kept]);
  const p2 = t.prompt([image(pngB), text("two")]);
  const index = buildClaudeIndex("s", t.records);
  // The kept list names a record that is not there: Claude Code then relinks nothing; the chain still crosses the
  // boundary through its logical parent.
  assert.deepEqual(index.images.map((entry) => [entry.id, entry.compacted]), [["IMG-001", true], ["IMG-002", false]]);
  assert.equal(index.images[1].key, `${p2}#0`);
});

// The original session: two images, a compaction keeping the last reply, a third image; the plugin noted each.
function original(write: (id: string, records: Json[]) => string, project: string, named = true) {
  const t = transcript();
  const file = join(project, `${ids.O}.jsonl`);
  const p1 = t.prompt([image(pngA), text("one")], { timestamp: at(0) });
  t.assistant(text(`${record("IMG-001 书房｜红色方块")}\n\nA`), { timestamp: at(1) });
  const p2 = t.prompt([image(pngB), text("two")], { timestamp: at(2) });
  const kept = t.assistant(text(`${record("IMG-002 书房｜蓝色方块")}\n\nB`), { timestamp: at(3) });
  const compaction = t.compact([kept], "summary", named ? summaryNaming(file) : "Summary of the work.", { timestamp: at(5) });
  const p3 = t.prompt([image(pngC), text("three")], { timestamp: at(6) });
  const a3 = t.assistant(text(`${record("IMG-003 书房｜白色长方形")}\n\nC`), { timestamp: at(7) });
  const records = t.records.map((entry) => ({ ...entry, sessionId: ids.O }));
  write(ids.O, records);
  return { records, p1, p2, p3, a3, kept, ...compaction, file };
}

test("a session resumed after a compaction keeps its ids: the history is read from the transcript the summary names", () => {
  const { home: root, project, write } = home();
  const o = original(write, project);
  const fresh = transcript(1000);
  fresh.from(o.a3);
  // Written while the plugin numbered the resumed transcript from its own start: its IMG-002 is the new image, IMG-001
  // the one after the compaction; a fetch then named IMG-001 too.
  const p4 = fresh.prompt([image(pngD), text("four")], { timestamp: at(31) });
  fresh.assistant({ type: "tool_use", id: "toolu_fetch", name: "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image", input: { ids: ["IMG-001"] } }, { timestamp: at(32) });
  fresh.toolResult("toolu_fetch", [text("[图片 IMG-001 取回的原图｜未命名｜用户上传｜第 3 轮]"), image(pngC)], { timestamp: at(32) });
  fresh.assistant(text(`${record("IMG-002 客厅｜绿色方块")}\n${record("IMG-001 评价：太白")}\n\nD`), { timestamp: at(33) });
  // Written once this version ran (since 10:40): its own ids.
  fresh.prompt("nice", { timestamp: at(45) });
  fresh.assistant(text(`${record("IMG-004 评价：好看")}\n\nE`), { timestamp: at(46) });
  write(ids.R, [...resumed(o.records, o.boundary, o.anchor, [o.kept], ids.R, at(30)), ...fresh.records.map((entry) => ({ ...entry, sessionId: ids.R }))]);

  const index = loadClaudeIndex(ids.R, root, times(at(40)));
  assert.deepEqual(index.images.map((entry) => [entry.id, entry.key, entry.compacted]), [
    ["IMG-001", `${o.p1}#0`, true], ["IMG-002", `${o.p2}#0`, true], ["IMG-003", `${o.p3}#0`, false], ["IMG-004", `${p4}#0`, false],
  ]);
  // The fetched copy is known as one (its label translated), not a new image.
  assert.deepEqual([...index.copies.values()].map((copy) => copy.of), ["IMG-003"]);
  assert.deepEqual(Object.fromEntries([...index.notes].map(([id, notes]) => [id, [notes.line, notes.ratings.map((rating) => rating.text)]])), {
    "IMG-001": ["书房｜红色方块", []], "IMG-002": ["书房｜蓝色方块", []], "IMG-003": ["书房｜白色长方形", ["太白"]], "IMG-004": ["客厅｜绿色方块", ["好看"]],
  });
  // Images from the earlier transcript are read back from disk; held without their data.
  assert.equal(claudeImageData(index, index.images[0]), pngA);
  assert.equal(claudeImageData(index, index.images[1]), pngB);
  assert.equal(readHistoryTranscript(o.file).find((entry) => entry.uuid === o.p1)!.message.content[0].source.data, "");
  assert.equal(index.summary?.startsWith("Summary of the work."), true);
  assert.deepEqual(index.previous, [{ sessionId: ids.O, at: at(30) }]);
  // Before this version ran nothing is translated: the lines name the ids they named.
  assert.equal(loadClaudeIndex(ids.R, root, null).notes.get("IMG-001")?.ratings.map((rating) => rating.text).join(), "太白");
});

test("a resumed session whose summary names no transcript: the project's transcript holding the boundary is used", () => {
  const { home: root, project, write } = home();
  const o = original(write, project, false);
  write(ids.R, resumed(o.records, o.boundary, o.anchor, [o.kept], ids.R, at(30)));
  const index = loadClaudeIndex(ids.R, root, times(at(40)));
  assert.deepEqual(index.images.map((entry) => [entry.id, entry.compacted]), [["IMG-001", true], ["IMG-002", true], ["IMG-003", false]]);
  assert.equal(index.notes.get("IMG-003")?.line, "书房｜白色长方形");
});

test("without the transcript the compaction happened in, the resumed one is read on its own", () => {
  const { home: root, project, write } = home();
  const o = original(write, project);
  write(ids.R, resumed(o.records, o.boundary, o.anchor, [o.kept], ids.R, at(30)));
  writeFileSync(o.file, "");
  const index = loadClaudeIndex(ids.R, root, times(at(40)));
  assert.deepEqual(index.images.map((entry) => [entry.id, entry.key]), [["IMG-001", `${o.p3}#0`]]);
});

test("resumed twice across two compactions, and forked: ids and history carry through", () => {
  const { home: root, project, write } = home();
  const o = original(write, project);
  // In the resumed session: a fourth image, then a second compaction keeping its reply, then a fifth image.
  const r = transcript(1000);
  r.from(o.a3);
  const p4 = r.prompt([image(pngD), text("four")], { timestamp: at(41) });
  const kept2 = r.assistant(text(`${record("IMG-004 客厅｜绿色方块")}\n\nD`), { timestamp: at(42) });
  const second = r.compact([kept2], "tail", summaryNaming(join(project, `${ids.R}.jsonl`)), { timestamp: at(43) });
  const p5 = r.prompt([image(pngA), text("five")], { timestamp: at(44) });
  r.assistant(text(`${record("IMG-005 门口｜红色方块又一张")}\n\nE`), { timestamp: at(45) });
  const resumedOnce = [...resumed(o.records, o.boundary, o.anchor, [o.kept], ids.R, at(30)), ...r.records.map((entry) => ({ ...entry, sessionId: ids.R }))];
  write(ids.R, resumedOnce);
  const live = loadClaudeIndex(ids.R, root, times(at(20)));
  assert.deepEqual(live.images.map((entry) => [entry.id, entry.compacted]), [["IMG-001", true], ["IMG-002", true], ["IMG-003", true], ["IMG-004", true], ["IMG-005", false]]);
  // Resumed again after the second compaction.
  const twice = resumed(resumedOnce, second.boundary, second.anchor, [kept2], ids.R2, at(50));
  write(ids.R2, twice);
  const index = loadClaudeIndex(ids.R2, root, times(at(20)));
  assert.deepEqual(index.images.map((entry) => [entry.id, entry.key, entry.compacted]), [
    ["IMG-001", `${o.p1}#0`, true], ["IMG-002", `${o.p2}#0`, true], ["IMG-003", `${o.p3}#0`, true], ["IMG-004", `${p4}#0`, true], ["IMG-005", `${p5}#0`, false],
  ]);
  assert.equal(index.notes.get("IMG-004")?.line, "客厅｜绿色方块");
  assert.deepEqual(index.previous.map((entry) => entry.sessionId), [ids.R, ids.O]);
  assert.equal(claudeImageData(index, index.images[3]), pngD);
  // A fork copies the records with the session's own id in them, from the same compaction.
  write(ids.F, [{ type: "queue-operation", operation: "enqueue", timestamp: at(55), sessionId: ids.F }, ...twice.filter((entry) => entry.uuid).map((entry) => ({ ...entry, sessionId: ids.R2 }))]);
  const fork = loadClaudeIndex(ids.F, root, times(at(20)));
  assert.deepEqual(fork.images.map((entry) => entry.key), index.images.map((entry) => entry.key));
  assert.equal(fork.previous[0].sessionId, ids.R2);
});

test("a resumed or forked Claude session starts with the selection of the session it continues", () => {
  const dir = mkdtempSync(join(tmpdir(), "cam-claude-selection-"));
  writeSelection({ threadId: ids.O, unchecked: { "k#0": { id: "IMG-001", at: at(10) }, "k#1": { id: "IMG-002", at: at(35) } }, auto: true, autoAt: at(5), autoSince: at(5), pinned: { "k#2": { id: "IMG-003", at: at(12) } } }, dir);
  const inherited = claudeSelection(ids.R, dir, at(0), [{ sessionId: ids.R2, at: at(30) }, { sessionId: ids.O, at: at(30) }]);
  assert.deepEqual(Object.keys(inherited.unchecked), ["k#0"]);
  assert.deepEqual(Object.keys(inherited.pinned ?? {}), ["k#2"]);
  assert.equal(inherited.auto, true);
  assert.equal(inherited.inheritedFrom, ids.O);
  // Kept as its own from then on.
  assert.equal(existsSync(join(dir, `${ids.R}.json`)), true);
  assert.equal(JSON.parse(readFileSync(join(dir, `${ids.R}.json`), "utf8")).inheritedFrom, ids.O);
  // Its own selection wins; nothing to inherit leaves the default.
  writeSelection({ threadId: ids.F, unchecked: {} , auto: false }, dir);
  assert.equal(claudeSelection(ids.F, dir, at(0), [{ sessionId: ids.O, at: at(30) }]).auto, false);
  assert.deepEqual(claudeSelection(ids.R2, dir, at(0), []).unchecked, {});
});
