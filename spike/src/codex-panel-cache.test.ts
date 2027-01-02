import assert from "node:assert/strict";
import fs, { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { imageFor, loadPanelState } from "../../plugin/src/adapters/codex/panel.ts";
import { buildIndex, readThreadHistory, readVerifiedThreadHistory } from "../../plugin/src/adapters/codex/thread-index.ts";
import { recordChild } from "../../plugin/src/adapters/codex/children.ts";
import { cacheMemory, clearCaches } from "../../plugin/src/core/memory.ts";
import { childrenDirOf, requestStatsDirOf } from "../../plugin/src/core/paths.ts";
import { recordRequest } from "../../plugin/src/core/request-stats.ts";
import { blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

function fixture(t: TestContext) {
  clearCaches();
  const root = mkdtempSync(join(tmpdir(), "cam-panel-cache-"));
  t.after(() => { clearCaches(); rmSync(root, { recursive: true, force: true }); });
  return { sessionsDir: join(root, "sessions"), dataRoot: join(root, "data") };
}

// Count bytes, not wall time. Do not retain each read's buffer in a mock.
function meter(t: TestContext) {
  const read = fs.readSync;
  let bytes = 0;
  fs.readSync = ((...args: Parameters<typeof read>) => {
    const count = read(...args);
    bytes += count;
    return count;
  }) as typeof read;
  syncBuiltinESMExports();
  t.after(() => { fs.readSync = read; syncBuiltinESMExports(); });
  return () => { const total = bytes; bytes = 0; return total; };
}

test("a multi-page grid and a growing tail stay warm when the complete history exceeds the cache budget", t => {
  const options = fixture(t);
  const log = line("response_item", { type: "function_call_output", call_id: "log", output: "done" });
  // The general reader budgets four bytes per input byte for structural data.
  // Padding exercises that limit without storing a huge in-memory string.
  const block = " ".repeat(256 * 1024) + log;
  const page1 = startThread(options.sessionsDir, THREAD, {}, 0, turn("t1") + upload("one", "t1", [["red.png", red]]));
  for (let i = 0; i < 132; i++) appendFileSync(page1, block);
  const page2 = page1.replace(".jsonl", "_01a0d301-0000-7000-8000-00000000abce.jsonl");
  writeFileSync(page2, line("session_meta", { id: THREAD, history_base: {
    thread_id: THREAD, end_byte_offset: statSync(page1).size, end_ordinal_exclusive: 135,
  } }));
  for (let i = 0; i < 132; i++) appendFileSync(page2, block);
  appendFileSync(page2, turn("t2") + upload("two", "t2", [["blue.png", blue]]));
  const bytes = meter(t);
  assert.equal(loadPanelState(THREAD, options).images.length, 2);
  assert.ok(bytes() >= 66 * 1024 ** 2);
  assert.equal(imageFor(THREAD, "IMG-001", 240, options).dataUrl, "data:image/png;base64," + red.toString("base64"));
  assert.ok(bytes() < 1024 ** 2, "a thumbnail must not evict and reread both pages");
  assert.equal(loadPanelState(THREAD, options).turns, 2);
  assert.ok(bytes() < 1024 ** 2, "polling only needs the heads and live state");
  appendFileSync(page2, upload("three", "t2", [["new.png", red]]).trimEnd());
  assert.equal(loadPanelState(THREAD, options).images.length, 2);
  appendFileSync(page2, "\n");
  assert.equal(imageFor(THREAD, "IMG-003", 240, options).dataUrl, "data:image/png;base64," + red.toString("base64"));
  assert.ok(bytes() < 1024 ** 2, "read the appended complete line without rescanning either page");
  assert.ok(cacheMemory().bytes < 2 * 1024 ** 2);
});

test("panel records never replace full history or grant access past a damaged line", t => {
  const options = fixture(t);
  const data = "log ".repeat(64 * 1024);
  const body = turn("t1") + line("event_msg", { type: "item_completed", item: { result: data } }) +
    line("response_item", { type: "function_call_output", call_id: "a", output: data }) +
    line("response_item", { type: "reasoning", encrypted_content: data }) +
    upload("a", "t1", [["old.png", red]]);
  const file = startThread(options.sessionsDir, THREAD, {}, 0, body);
  const header = readFileSync(file, "utf8").split("\n", 1)[0] + "\n";
  assert.equal(loadPanelState(THREAD, options).images.length, 1);
  assert.ok(cacheMemory().bytes < data.length);
  const full = readVerifiedThreadHistory(options.sessionsDir, THREAD);
  assert.equal(full[2].payload.item.result, data);
  assert.equal(full[3].payload.output, data);
  assert.equal(full[4].payload.encrypted_content, data);
  appendFileSync(file, "bad\n" + upload("b", "t1", [["new.png", blue]]));
  assert.equal(loadPanelState(THREAD, options).images.length, 2);
  assert.throws(() => readVerifiedThreadHistory(options.sessionsDir, THREAD), /invalid rollout record/);
  writeFileSync(file, header + turn("t2") + upload("c", "t2", [["only.png", blue]]));
  assert.deepEqual(loadPanelState(THREAD, options).images.map(i => i.name), ["only.png"]);
  assert.throws(() => imageFor(THREAD, "IMG-002", 240, options), /not an image/);
});

test("compaction keys follow each fork cut, ordered unnamed copies and mixed file references", t => {
  const options = fixture(t);
  const large = Buffer.alloc(80 * 1024, 42).toString("base64");
  const frame = { type: "input_image", image_url: "data:image/jpeg;base64," + large };
  const unnamed = { type: "message", role: "user", content: [frame] };
  const result = { type: "function_call_output", call_id: "c", output: [
    { type: "input_text", text: "description" }, { type: "input_image", image_url: "not-inline" },
    frame, { type: "output_image", file_id: "ref" },
  ] };
  const generated = { type: "image_generation_call", result: large };
  const named = { ...generated, id: "named" };
  const rows = [unnamed, result, unnamed, named, generated];
  const body = turn("a") + rows.map(row => line("response_item", row)).join("") +
    line("compacted", { replacement_history: [result, unnamed, generated] });
  const page = startThread(options.sessionsDir, THREAD, {}, 0, body);
  const fork = "01a0d301-0000-7000-8000-00000000abcf";
  startThread(options.sessionsDir, fork, { forked_from_id: THREAD, history_base: {
    thread_id: THREAD, end_byte_offset: statSync(page).size, end_ordinal_exclusive: 8,
  } });
  appendFileSync(page, line("compacted", { replacement_history: [unnamed, named, unnamed] }));
  for (const id of [THREAD, fork, THREAD]) {
    const actual = loadPanelState(id, options).images;
    const expected = buildIndex(id, readThreadHistory(options.sessionsDir, id));
    assert.equal(actual.length, 6);
    assert.deepEqual(actual.map(i => [i.id, i.compacted]), expected.images.map(i => [i.id, !!i.compacted]));
    assert.equal(imageFor(id, "IMG-001", 240, options).dataUrl, frame.image_url);
  }
});

test("unchanged child headers stay warm and renamed children and new stats remain live", t => {
  const options = fixture(t);
  startThread(options.sessionsDir, THREAD, {}, 0, turn("t1"));
  const child = "01a0d301-0000-7000-8000-00000000abd0";
  const header = (name: string) => ({ id: child, source: { subagent: { thread_spawn: { agent_nickname: name } } },
    instructions: "x".repeat(100_000) });
  const file = startThread(options.sessionsDir, child, header("first"));
  recordChild(THREAD, child, { kind: "subagent", from: THREAD, at: "now" }, childrenDirOf(options.dataRoot));
  const dir = requestStatsDirOf(options.dataRoot);
  const update = (images: number) => recordRequest(child, { transport: "http", at: "now", images, decodedBytes: 99 }, dir);
  update(2);
  const bytes = meter(t);
  const view = () => loadPanelState(THREAD, options).children.map(c => [c.name, c.images]);
  assert.deepEqual(view(), [["first", 2]]);
  assert.ok(bytes() >= 100_000);
  assert.deepEqual(view(), [["first", 2]]);
  assert.ok(bytes() < 32 * 1024);
  writeFileSync(file, line("session_meta", header("renamed")));
  update(23);
  assert.deepEqual(view(), [["renamed", 23]]);
  rmSync(join(dir, child + ".json"));
  assert.deepEqual(view(), [["renamed", null]]);
});

test("one inaccessible child header does not hide the parent panel or sibling names", t => {
  const options = fixture(t);
  startThread(options.sessionsDir, THREAD, {}, 0, turn("t1") + upload("one", "t1", [["a.png", red]]));
  const children = ["01a0d301-0000-7000-8000-00000000abd1", "01a0d301-0000-7000-8000-00000000abd2"];
  const paths = children.map((id, i) => {
    recordChild(THREAD, id, { kind: "subagent", from: THREAD, at: String(i) }, childrenDirOf(options.dataRoot));
    return startThread(options.sessionsDir, id, { source: { subagent: { thread_spawn: { agent_nickname: "child" + i } } } });
  });
  const stat = fs.statSync;
  const hook = t.mock.method(fs, "statSync", (...args: unknown[]) => {
    if (args[0] === paths[0]) throw Object.assign(new Error("access denied"), { code: "EACCES" });
    return Reflect.apply(stat, fs, args);
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
  const state = loadPanelState(THREAD, options);
  assert.equal(state.images.length, 1);
  assert.deepEqual(state.children.map(c => c.name), [null, "child1"]);
});
