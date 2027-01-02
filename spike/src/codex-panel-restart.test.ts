import assert from "node:assert/strict";
import fs, { appendFileSync, mkdtempDisposableSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { imageFor, loadPanelState } from "../../plugin/src/adapters/codex/panel.ts";
import { setPanelCacheProducer } from "../../plugin/src/adapters/codex/panel-cache.ts";
import { readThreadHistory, readVerifiedThreadHistory } from "../../plugin/src/adapters/codex/thread-index.ts";
import { clearCaches } from "../../plugin/src/core/memory.ts";
import { panelCacheDirOf } from "../../plugin/src/core/paths.ts";
import { pruneDiskCaches } from "../../plugin/src/core/disk-cache.ts";
import { blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

const MiB = 1024 ** 2;

function fixture(t: TestContext) {
  clearCaches();
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-panel-restart-"));
  const options = { sessionsDir: join(tmp.path, "sessions"), dataRoot: join(tmp.path, "data") };
  const read = fs.readSync;
  t.after(() => {
    fs.readSync = read;
    syncBuiltinESMExports();
    setPanelCacheProducer(undefined);
    clearCaches();
    tmp.remove();
  });

  // Same row, size and edges. Only the middle of each base64 string differs.
  const edge = "A".repeat(MiB - 2);
  const frames = ["AAAA", "BBBB"].map(mid => ({ type: "input_image", image_url: "data:image/png;base64," + edge + mid + edge }));
  const pair = { type: "message", role: "user", id: "pair", content: frames };
  const audio = { type: "input_audio", audio_url: "data:audio/wav;base64," + "C".repeat(2 * MiB) };
  const clip = { type: "custom_tool_call_output", call_id: "clip", output: [
    { type: "input_image", image_url: "data:image/png;base64," + red.toString("base64") }, audio,
  ] };
  const file = startThread(options.sessionsDir, THREAD, {}, 0, turn("one") +
    line("response_item", pair) + line("response_item", clip) +
    line("event_msg", { type: "item_completed", item: clip }) +
    line("compacted", { replacement_history: [{ ...pair, content: [frames[0]] }] }));

  // Count reads without keeping the caller's buffers alive.
  let total = 0;
  fs.readSync = ((...args: Parameters<typeof read>) => {
    const n = read(...args);
    total += n;
    return n;
  }) as typeof read;
  syncBuiltinESMExports();
  const bytes = () => { const n = total; total = 0; return n; };
  return { options, file, frames, audio, bytes };
}

test("the panel restores a compacted grid after restart and reads each original on demand", t => {
  const { options, file, frames, bytes } = fixture(t);
  const cold = loadPanelState(THREAD, options);
  assert.ok(bytes() >= statSync(file).size);
  assert.deepEqual(cold.images.map(i => [i.compacted, i.inNextRequest]), [[false, true], [true, true], [false, false]]);
  assert.notEqual(cold.images[0].revision, cold.images[1].revision);
  clearCaches();
  assert.deepEqual(loadPanelState(THREAD, options), cold);
  assert.ok(bytes() < MiB, "restoring the grid should skip large media and duplicate events");
  for (const [i, frame] of frames.entries()) {
    const { id, revision } = cold.images[i];
    const preview = imageFor(THREAD, id, 0, options);
    assert.equal(preview.revision, revision);
    assert.ok(preview.dataUrl === frame.image_url, id + " must return its own full data URL");
  }
  appendFileSync(file, turn("two") + upload("later", "two", [["later.png", blue]]));
  clearCaches();
  bytes();
  const next = loadPanelState(THREAD, options);
  assert.ok(bytes() < MiB, "an append should not force a full rescan after restart");
  assert.equal(next.turns, 2);
  assert.equal(next.images[3].name, "later.png");
});

test("a normal history scan can prepare the panel cache but verification still reads the whole rollout", t => {
  const { options, file, frames, audio, bytes } = fixture(t);
  setPanelCacheProducer(options.dataRoot);
  readThreadHistory(options.sessionsDir, THREAD);
  assert.ok(bytes() >= statSync(file).size);
  clearCaches();
  assert.equal(loadPanelState(THREAD, options).images.length, 3);
  assert.ok(bytes() < MiB, "the first panel read should reuse the normal scan");
  clearCaches();
  const full = readVerifiedThreadHistory(options.sessionsDir, THREAD);
  assert.ok(bytes() >= statSync(file).size, "verification must read all bytes before any lazy media access");
  assert.ok(full[2].payload.content[1].image_url === frames[1].image_url);
  assert.ok(full[3].payload.output[1].audio_url === audio.audio_url);
  assert.ok(full[4].payload.item.output[1].audio_url === audio.audio_url);
  assert.ok(full[5].payload.replacement_history[0].content[0].image_url === frames[0].image_url);
});

test("a damaged cache is ignored, stays content free and can be evicted independently", async t => {
  const { options, file, bytes } = fixture(t);
  const text = "private-fixture-caption";
  appendFileSync(file, upload("later", "one", [[text + ".png", red]]));
  const state = loadPanelState(THREAD, options);
  const dir = panelCacheDirOf(options.dataRoot);
  const [name] = readdirSync(dir);
  const path = join(dir, name);
  const index = readFileSync(path, "utf8");
  for (const part of [text, THREAD, "pair", "data:image", "data:audio", "A".repeat(128), "C".repeat(128)])
    assert.ok(!index.includes(part));
  writeFileSync(path, index.slice(0, -1));
  clearCaches();
  bytes();
  assert.deepEqual(loadPanelState(THREAD, options), state);
  assert.ok(bytes() >= statSync(file).size);
  assert.equal(readFileSync(path, "utf8"), index);
  await pruneDiskCaches(options.dataRoot, MiB, 0);
  assert.deepEqual(readdirSync(dir), []);
});

test("an original mismatch invalidates stale panel offsets even after apparent append", t => {
  const { options, file, frames } = fixture(t);
  const fork = "01a0d301-0000-7000-8000-00000000abcb";
  startThread(options.sessionsDir, fork, { forked_from_id: THREAD, history_base: {
    thread_id: THREAD, end_byte_offset: statSync(file).size, end_ordinal_exclusive: 6,
  } });
  appendFileSync(file, turn("parent-only"));
  const [old] = loadPanelState(THREAD, options).images;
  const [priorFork] = loadPanelState(fork, options).images;
  const changed = frames[0].image_url.slice(0, MiB) + "CCCC" + frames[0].image_url.slice(MiB + 4);
  assert.notEqual(changed, frames[0].image_url);
  const source = readFileSync(file, "utf8");
  writeFileSync(file, source.replace(frames[0].image_url, changed) + turn("two"));
  clearCaches();
  // Either the edit was already visible, or the original read detects it.
  const result = imageFor(fork, old.id, 0, options);
  assert.ok(result.dataUrl === null || result.dataUrl === changed);
  assert.notEqual(loadPanelState(fork, options).images[0].revision, priorFork.revision);
  clearCaches();
  assert.ok(imageFor(fork, old.id, 0, options).dataUrl === changed, "a longer stale parent must not undo a repair");
  clearCaches();
  assert.notEqual(loadPanelState(THREAD, options).images[0].revision, old.revision);
  assert.ok(imageFor(THREAD, old.id, 0, options).dataUrl === changed);
});

test("a short fork and an incremental append keep a longer parent's positions usable", t => {
  const { options, file, frames, bytes } = fixture(t);
  const fork = "01a0d301-0000-7000-8000-00000000abca";
  startThread(options.sessionsDir, fork, { forked_from_id: THREAD, history_base: {
    thread_id: THREAD, end_byte_offset: statSync(file).size, end_ordinal_exclusive: 6,
  } });
  loadPanelState(THREAD, options);
  appendFileSync(file, turn("two") + line("response_item", { type: "message", role: "user", id: "after", content: frames }));
  assert.equal(loadPanelState(THREAD, options).images.length, 5);
  for (const id of [fork, THREAD, fork]) {
    clearCaches();
    bytes();
    assert.equal(loadPanelState(id, options).images.length, id === fork ? 3 : 5);
    assert.ok(bytes() < MiB);
  }
});
