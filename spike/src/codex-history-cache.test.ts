import assert from "node:assert/strict";
import { appendFileSync, closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readThreadHistory, readVerifiedThreadHistory, verifiedToolText, withHistoryCache } from "../../plugin/src/adapters/codex/thread-index.ts";
import { CACHE_BUDGET_BYTES, cacheMemory, clearCaches } from "../../plugin/src/core/memory.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

function fixture(t: TestContext, body = "") {
  clearCaches();
  const root = mkdtempSync(join(tmpdir(), "cam-history-cache-"));
  t.after(() => { clearCaches(); rmSync(root, { recursive: true, force: true }); });
  const dir = join(root, "sessions");
  return { dir, file: startThread(dir, THREAD, {}, 0, body), load: () => readVerifiedThreadHistory(dir, THREAD) };
}

test("large event copies and opaque reasoning retain verified readers, tool logs and markers remain available", t => {
  const data = "x".repeat(128 * 1024);
  const text = "文件".repeat(32 * 1024);
  const body = line("event_msg", { type: "item_completed", item: { result: data, aggregated_output: text } }) +
    line("response_item", { type: "reasoning", encrypted_content: data }) +
    line("response_item", { type: "function_call_output", call_id: "c", output: text }) +
    line("compacted", { replacement_history: [{ type: "compaction", encrypted_content: data }] });
  const { file, load } = fixture(t, body);
  const [, event, reasoning, tool, marker] = load();
  assert.ok(cacheMemory().bytes < 384 * 1024);
  assert.deepEqual(event.payload.item, { result: data, aggregated_output: text });
  assert.equal(reasoning.payload.encrypted_content, data);
  assert.equal(verifiedToolText(tool.payload), text);
  writeFileSync(file, readFileSync(file, "utf8").replaceAll(data, "y".repeat(data.length)));
  assert.throws(() => event.payload.item.aggregated_output, /rollout record changed/);
  assert.throws(() => reasoning.payload.encrypted_content, /rollout record changed/);
  assert.equal(marker.payload.replacement_history[0].encrypted_content, data);
});

test("a request reuses parsed pages after eviction without reusing permissive results or ignoring changes", async t => {
  const { dir, file, load } = fixture(t, turn("before"));
  const initial = readFileSync(file, "utf8");
  const last = await withHistoryCache(async () => {
    const first = readThreadHistory(dir, THREAD);
    clearCaches();
    await withHistoryCache(async () => {
      await Promise.resolve();
      assert.notEqual(load()[1], first[1]);
    });
    assert.equal(load()[1], first[1]);
    appendFileSync(file, turn("after").slice(0, -1));
    assert.equal(load().length, 2);
    appendFileSync(file, "\n");
    assert.equal(load()[2].payload.turn_id, "after");
    appendFileSync(file, "bad\n");
    assert.equal(readThreadHistory(dir, THREAD).length, 3);
    assert.throws(load, /invalid rollout record/);
    writeFileSync(file, initial);
    assert.equal(load().length, 2);
    writeFileSync(file, initial.replace("before", "edited") + turn("more"));
    assert.equal(load()[1].payload.turn_id, "edited");
    writeFileSync(file, readFileSync(file, "utf8").replace(THREAD, THREAD.slice(0, -1) + "e") + turn("other"));
    assert.throws(load, /unverified rollout owner/);
    writeFileSync(file, initial);
    const row = load()[0];
    clearCaches();
    return row;
  });
  assert.notEqual(load()[0], last);
  withHistoryCache(() => {
    load();
    rmSync(file);
    assert.throws(load);
  });
});

test("an oversized page keeps its prefix between requests and its full tail within one request", t => {
  const { dir, file, load } = fixture(t);
  const prefix = readFileSync(file);
  const child = "01a0d301-0000-7000-8000-00000000abce";
  startThread(dir, child, { forked_from_id: THREAD,
    history_base: { thread_id: THREAD, end_byte_offset: prefix.length, end_ordinal_exclusive: 1 } });
  // Exceed the metadata estimate using whitespace, without a large in-memory fixture.
  const padded = Buffer.from(" ".repeat(256 * 1024) + turn("padding"));
  const fd = openSync(file, "a");
  try {
    let bytes = 0;
    while (bytes < 49 * 1024 ** 2) bytes += writeSync(fd, padded);
    // The complete page still fits, even though it crossed the prefix
    // threshold. Changing endpoint identity here would lose 413 feedback.
    const last = withHistoryCache(load).at(-1);
    assert.equal(withHistoryCache(load).at(-1), last);
    while (bytes <= CACHE_BUDGET_BYTES / 4) bytes += writeSync(fd, padded);
  } finally { closeSync(fd); }
  const first = withHistoryCache(() => {
    const rows = readThreadHistory(dir, THREAD);
    appendFileSync(file, turn("appended"));
    const extended = load();
    assert.equal(extended.at(-2), rows.at(-1));
    assert.equal(extended.at(-1)?.payload.turn_id, "appended");
    return rows;
  });
  assert.ok(cacheMemory().bytes <= CACHE_BUDGET_BYTES);
  const reloaded = load();
  assert.equal(reloaded[1], first[1]);
  assert.notEqual(reloaded.at(-2), first.at(-1));
  appendFileSync(file, "bad\n");
  assert.throws(load, /invalid rollout record/);
  assert.deepEqual(readVerifiedThreadHistory(dir, child).map(r => r.payload.id), [THREAD, child]);
});
