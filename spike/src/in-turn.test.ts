// core/session.ts inTurnOut: count-based cases cover the ungrouped fallback. The Codex and Claude
// request tests also check whole tool groups, late records, pins and same-turn compaction.
// Input: synthetic transcripts and requests in temporary folders; output: Node test assertions only.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildClaudeIndex } from "../../plugin/src/adapters/claude/claude-index.ts";
import { rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { autoChoice, BATCH_IN_TURN, inTurnOut, KEEP_IN_TURN } from "../../plugin/src/core/session.ts";
import { image, pngA, text, transcript } from "./claude-fixtures.ts";
import { png } from "./testkit.ts";

process.env.CAM_LANG = "zh";
type Json = Record<string, any>;

// Feed each engine the same interaction in its own wire and transcript formats.
function batchSession(platform: "codex" | "claude") {
  const home = mkdtempSync(join(tmpdir(), "cam-batches-"));
  const id = "11111111-2222-4333-8444-5555555555d2";
  const sessions = join(home, "sessions");
  const project = join(home, "projects", "fixture");
  mkdirSync(sessions);
  mkdirSync(project, { recursive: true });
  const file = platform === "codex" ? join(sessions, `rollout-2026-12-13T00-00-00-${id}.jsonl`) : join(project, id + ".jsonl");
  const input: Json[] = [{ type: "message", role: "user", content: [{ type: "input_text", text: "inspect" }] }];
  const t = transcript();
  t.prompt("inspect");
  const at = "2026-12-13T00:00:00Z";
  let auto = true;
  function select(mode: "auto" | "pin" | "uncheck") {
    auto = mode !== "uncheck";
    const key = platform === "codex" ? "custom_tool_call_output:c1_0#0" : "tool:c1_0#0";
    const mark = { [key]: { id: "IMG-001", at } };
    writeSelection({ threadId: id, auto, autoAt: at, autoSince: at,
      unchecked: auto ? {} : mark, pinned: mode === "pin" ? mark : {} }, home);
  }
  select("auto");
  let next = 0;
  function batch(...counts: number[]) {
    const calls = counts.map((count, i) => ({ call_id: "c" + input.length + "_" + i, count }));
    for (const { call_id } of calls) {
      input.push({ type: "custom_tool_call", name: "exec", call_id, input: "await tools.extract()" });
      t.assistant({ type: "tool_use", name: "extract", id: call_id, input: {} });
    }
    return calls.flatMap(({ call_id, count }) => {
      const frames = Array.from({ length: count }, () => {
        const color = ++next;
        return png(4, 4, () => [color, 100, 80]).toString("base64");
      });
      input.push({ type: "custom_tool_call_output", call_id, output: frames.map(data => ({ type: "input_image", image_url: "data:image/png;base64," + data })) });
      t.toolResult(call_id, frames.map(data => image(data)));
      return frames;
    });
  }
  function send({ compact = false, omitLastRecord = false, repeatSummary = false } = {}) {
    const summary = "The earlier results have been inspected.";
    const kept = [input[0], { type: "compaction", id: "cmp", encrypted_content: "opaque" }];
    if (compact) {
      t.boundary();
      t.summary(summary);
      if (repeatSummary) {
        t.assistant(text("Continuing."));
        t.summary(summary);
      }
    }
    const records = platform === "codex" ? [
      { type: "session_meta", payload: { id } },
      { type: "event_msg", payload: { type: "task_started", turn_id: "turn" } },
      ...input.map(payload => ({ type: "response_item", payload })),
      ...(compact ? [{ type: "compacted", payload: { message: "", replacement_history: kept } }] : []),
    ] : t.records;
    writeFileSync(file, (omitLastRecord ? records.slice(0, -1) : records).map(record => JSON.stringify(record)).join("\n") + "\n");
    const messages = compact ? [{ role: "user", content: summary }] : t.records.map(r => r.message);
    const body = platform === "codex"
      ? rewriteBody(Buffer.from(JSON.stringify({ input: compact ? kept : input })), undefined, id, sessions, home, "turn")
      : rewriteClaudeBody(Buffer.from(JSON.stringify({ messages })), undefined, id, home, home);
    assert.equal(!!body.report.auto, auto);
    const sent: string[] = [];
    JSON.parse(body.body.toString(), (key, value) => {
      if (key === "image_url") sent.push(value.split(",")[1]);
      if (key === "data") sent.push(value);
      return value;
    });
    return { sent, body: body.body, report: body.report };
  }
  const nextClaudeTurn = () => { t.assistant(text("Done")); t.prompt("Continue"); };
  return { batch, send, select, nextClaudeTurn, close: () => rmSync(home, { recursive: true, force: true }) };
}

test("Claude: numbered screenshot batches stay at their first positions on rollover and a new turn", ctx => {
  const s = batchSession("claude");
  ctx.after(s.close);
  let prefix: Json[] = [];
  for (let n = 1; n <= 35; n++) {
    s.batch(1);
    if (n < 15 || n % 10 !== 5) continue;
    const { sent, body } = s.send();
    assert.equal(sent.length, 5);
    const messages = JSON.parse(body.toString()).messages;
    assert.deepEqual(messages.slice(0, prefix.length), prefix);
    const cut = messages.findIndex((m: Json) => JSON.stringify(m).includes(sent[0]));
    assert(cut > 2 * (n - 5));
    prefix = messages.slice(0, cut);
  }
  s.nextClaudeTurn();
  const next = s.send();
  assert.equal(next.sent.length, 0);
  assert.deepEqual(JSON.parse(next.body.toString()).messages.slice(0, prefix.length), prefix);
});

for (const platform of ["codex", "claude"] as const) {
  test(`${platform}: all 16 frames and both audio plots reach the model on first send and retry`, ctx => {
    const s = batchSession(platform);
    ctx.after(s.close);
    const frames = s.batch(18);
    const first = s.send();
    assert.equal(first.sent.length, 18);
    assert.deepEqual(first.sent, frames);
    assert.ok(s.send().body.equals(first.body));
  });
  test(`${platform}: parallel results stay together across metadata, then yield to another batch`, ctx => {
    const s = batchSession(platform);
    ctx.after(s.close);
    const first = s.batch(10, 8);
    assert.deepEqual(s.send().sent, first);
    s.batch(0);
    const plots = s.batch(2);
    assert.deepEqual(s.send().sent, [...first, ...plots]);
    const second = s.batch(16);
    assert.deepEqual(s.send().sent, [...plots, ...second]);
  });
  test(`${platform}: an exact ten-image cutoff leaves the next parallel results for comparison`, ctx => {
    const s = batchSession(platform);
    ctx.after(s.close);
    s.batch(10);
    const pair = s.batch(3, 4);
    const next = s.batch(5);
    assert.deepEqual(s.send().sent, [...pair, ...next]);
    // The second cutoff lands inside the five-image result. Retire all twelve together.
    const latest = s.batch(5);
    assert.deepEqual(s.send().sent, latest);
  });
  test(`${platform}: same-turn compaction cannot bring back screenshots already left out`, ctx => {
    const s = batchSession(platform);
    ctx.after(s.close);
    const frames = Array.from({ length: 15 }, () => s.batch(1)[0]);
    assert.deepEqual(s.send().sent, frames.slice(10));
    const compacted = s.send({ compact: true });
    assert.equal(compacted.report.compacted?.listed, 15);
    assert.deepEqual(compacted.sent, frames.slice(10));
  });
  test(`${platform}: the last parallel result may reach the index late`, ctx => {
    const s = batchSession(platform);
    ctx.after(s.close);
    const frames = s.batch(16, 2);
    assert.deepEqual(s.send({ omitLastRecord: true }).sent, frames);
    assert.deepEqual(s.send().sent, frames);
  });
  test(`${platform}: manual selection wins, a pin survives automatic retirement and compaction`, ctx => {
    const s = batchSession(platform);
    ctx.after(s.close);
    const frames = s.batch(18);
    s.select("uncheck");
    assert.deepEqual(s.send().sent, frames.slice(1));
    s.select("pin");
    assert.deepEqual(s.send().sent, frames);
    s.batch(0);
    const compacted = s.send({ compact: true });
    assert.deepEqual(compacted.report.compacted?.resent, ["IMG-001"]);
    assert.deepEqual(compacted.sent, [frames[0]]);
  });
  test(`${platform}: compaction with no subsequent model action still protects an unseen batch`, ctx => {
    const s = batchSession(platform);
    ctx.after(s.close);
    const frames = s.batch(18);
    assert.deepEqual(s.send({ compact: true }).sent, frames);
  });
}

test("claude: a summary without a compaction boundary leaves the chain intact", () => {
  const { t } = screenshots(18);
  t.summary();
  const index = buildClaudeIndex("s", t.records);
  assert.equal(index.lastBoundary, -1);
  assert.equal(index.summary, null);
  assert.ok(index.images.every(image => !image.compacted));
});

test("claude: a repeated summary cannot move a later action before the compaction boundary", ctx => {
  const s = batchSession("claude");
  ctx.after(s.close);
  const frames = s.batch(18);
  const compacted = s.send({ compact: true, repeatSummary: true });
  assert.equal(compacted.report.compacted?.listed, frames.length);
  assert.deepEqual(compacted.sent, frames);
});

// A turn of computer use: the user's message (with an upload), then `count` screenshots from an MCP tool, each a
// different image; the model also reads one file with Read.
function screenshots(count: number) {
  const shots = Array.from({ length: count }, (_, at) => png(6, 4, () => [8 * at, 120, 200 - 4 * at]).toString("base64"));
  const t = transcript();
  t.prompt([image(pngA), text("book the flight")]);
  t.assistant({ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "C:\\w\\ticket.png" } });
  t.toolResult("toolu_read", [image(png(4, 4, () => [0, 0, 0]).toString("base64"))]);
  shots.forEach((shot, at) => {
    t.assistant({ type: "tool_use", id: `toolu_${at}`, name: "mcp__computer-use__screenshot", input: {} });
    t.toolResult(`toolu_${at}`, [image(shot)]);
  });
  return { t, shots };
}

test("without action groups: the newest five stay, the older tool images go in batches of ten", () => {
  assert.deepEqual([KEEP_IN_TURN, BATCH_IN_TURN], [5, 10]);
  const out = (count: number) => {
    const { t } = screenshots(count);
    const index = buildClaudeIndex("s", t.records);
    return inTurnOut(index, index.turns, {}).length;
  };
  assert.deepEqual([out(5), out(14), out(15), out(24), out(25), out(40)], [0, 0, 10, 10, 20, 30]);
  // The upload and the file read with Read keep their turn; the batches are the oldest screenshots.
  const { t } = screenshots(16);
  const index = buildClaudeIndex("s", t.records);
  const keys = new Set(inTurnOut(index, index.turns, {}));
  const kinds = index.images.map((entry) => `${entry.kind}${keys.has(entry.key) ? "-out" : ""}`);
  assert.deepEqual(kinds, ["upload", "view", ...Array(10).fill("tool-out"), ...Array(6).fill("tool")]);
  // A pinned screenshot neither goes nor counts.
  const pinned = { [index.images[2].key]: { id: index.images[2].id, at: "x" } };
  assert.equal(inTurnOut(index, index.turns, pinned).includes(index.images[2].key), false);
  assert.equal(inTurnOut(index, index.turns, pinned).length, 10);
  // Automatic selection leaves them out with the earlier turns' images; an earlier turn's are not counted.
  assert.deepEqual([...autoChoice(index, index.turns, {}, true).leaveOut].sort(), [...keys].sort());
  t.prompt("next");
  const later = buildClaudeIndex("s", t.records);
  assert.equal(inTurnOut(later, later.turns, {}).length, 0);
  assert.equal(autoChoice(later, later.turns, {}, true).leaveOut.size, 18);
});

test("Claude: earlier screenshots show their stable turn number, the newest stay inline", () => {
  const { t, shots } = screenshots(15);
  const home = mkdtempSync(join(tmpdir(), "cam-in-turn-"));
  const dir = mkdtempSync(join(tmpdir(), "cam-in-turn-sel-"));
  const session = "11111111-2222-4333-8444-5555555555d0";
  mkdirSync(join(home, "projects", "D--work"), { recursive: true });
  writeFileSync(join(home, "projects", "D--work", `${session}.jsonl`), t.records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  writeSelection({ threadId: session, unchecked: {}, auto: true, autoAt: "2026-11-22T00:00:00Z", autoSince: "2026-11-22T00:00:00Z" }, dir);
  const messages: Json[] = [
    { role: "user", content: [image(pngA), text("book the flight")] },
    { role: "assistant", content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "C:\\w\\ticket.png" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_read", content: [image(png(4, 4, () => [0, 0, 0]).toString("base64"))] }] },
  ];
  shots.forEach((shot, at) => {
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_${at}`, name: "mcp__computer-use__screenshot", input: {} }] });
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${at}`, content: [image(shot)] }] });
  });
  const body = Buffer.from(JSON.stringify({ model: "claude-sonnet-5-5", tools: [{ name: "Read", input_schema: { type: "object" } }], messages }));
  const out = rewriteClaudeBody(body, undefined, session, dir, home, {}, null, [], "zh");
  const sent = JSON.parse(out.body.toString("utf8")).messages as Json[];
  const blocks = sent.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).flatMap((block: Json) => (block.type === "tool_result" ? block.content : [block]));
  const placeholders = blocks.filter((block: Json) => block.type === "text" && /^\[图片 IMG-\d+ 已省略/.test(block.text));
  assert.equal(placeholders.length, 10);
  assert.match(placeholders[0].text, /^\[图片 IMG-003 已省略｜未命名｜工具结果里的图片｜第 1 轮｜6×4\]/);
  assert.equal(blocks.filter((block: Json) => block.type === "image").length, 7, "the upload, the file read and five screenshots");
  assert.deepEqual(out.report.replaced.map((entry: Json) => entry.id), Array.from({ length: 10 }, (_, at) => `IMG-${String(at + 3).padStart(3, "0")}`));
  // One note for the batch, after the last tool result holding one of them, naming all ten.
  const notes = sent.filter((message) => message.role === "system");
  const batch = notes.filter((message) => JSON.stringify(message.content).includes("上面几条消息里的"));
  assert.equal(batch.length, 1);
  assert.equal(notes.filter((message) => /上面这条消息里的/.test(JSON.stringify(message.content))).length, 0);
  assert.match(JSON.stringify(batch[0].content), /IMG-003（工具结果里的图片）.*IMG-012（工具结果里的图片）/);
  const after = sent.indexOf(batch[0]);
  assert.equal(JSON.stringify(sent[after - 1].content).includes("toolu_9"), true, "right after the tenth screenshot's result");
});

// v0.13: Claude Code sent a turn's first request a moment before its prompt reached the transcript (2026-11-23, a
// headless run): the records still ended with the model's reply, and the turn before's images went out whole once more.
test("Claude: a turn's first request leaves out the turn before's images even before its prompt is recorded", () => {
  const t = transcript();
  t.prompt("看一下 a.png");
  t.assistant({ type: "tool_use", id: "toolu_a", name: "Read", input: { file_path: "C:\w\a.png" } });
  t.toolResult("toolu_a", [image(pngA)]);
  t.assistant(text("一张红色的图。"));
  t.prompt("它是什么颜色？");
  const messages: Json[] = [
    { role: "user", content: [text("看一下 a.png")] },
    { role: "assistant", content: [{ type: "tool_use", id: "toolu_a", name: "Read", input: { file_path: "C:\w\a.png" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: [image(pngA)] }] },
    { role: "assistant", content: [text("一张红色的图。")] },
    { role: "user", content: [text("它是什么颜色？")] },
    // Claude Code may put a system message after the prompt.
    { role: "system", content: "<total_tokens>1000 tokens left</total_tokens>" },
  ];
  const session = "11111111-2222-4333-8444-5555555555d1";
  const run = (records: Json[]) => {
    const home = mkdtempSync(join(tmpdir(), "cam-turn-lag-"));
    const dir = mkdtempSync(join(tmpdir(), "cam-turn-lag-sel-"));
    mkdirSync(join(home, "projects", "D--work"), { recursive: true });
    writeFileSync(join(home, "projects", "D--work", `${session}.jsonl`), records.map((record) => JSON.stringify(record)).join("\n") + "\n");
    writeSelection({ threadId: session, unchecked: {}, auto: true, autoAt: "2026-11-23T00:00:00Z", autoSince: "2026-11-23T00:00:00Z" }, dir);
    const body = Buffer.from(JSON.stringify({ model: "claude-sonnet-5-5", tools: [{ name: "Read", input_schema: { type: "object" } }], messages }));
    return rewriteClaudeBody(body, undefined, session, dir, home, {}, null, [], "zh").report;
  };
  // Recorded or not yet, the same request.
  for (const records of [t.records, t.records.slice(0, -1)]) assert.deepEqual(run(records).replaced.map((entry: Json) => entry.id), ["IMG-001"]);
  // Within the turn that read it (its tool result last), it stays.
  const home = mkdtempSync(join(tmpdir(), "cam-turn-lag-own-"));
  const dir = mkdtempSync(join(tmpdir(), "cam-turn-lag-own-sel-"));
  mkdirSync(join(home, "projects", "D--work"), { recursive: true });
  writeFileSync(join(home, "projects", "D--work", `${session}.jsonl`), t.records.slice(0, 3).map((record) => JSON.stringify(record)).join("\n") + "\n");
  writeSelection({ threadId: session, unchecked: {}, auto: true, autoAt: "2026-11-23T00:00:00Z", autoSince: "2026-11-23T00:00:00Z" }, dir);
  const own = rewriteClaudeBody(Buffer.from(JSON.stringify({ model: "claude-sonnet-5-5", tools: [{ name: "Read", input_schema: { type: "object" } }], messages: messages.slice(0, 3) })), undefined, session, dir, home, {}, null, [], "zh").report;
  assert.deepEqual(own.replaced, []);
});
