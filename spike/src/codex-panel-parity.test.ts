// Compare panel and preview reads with a full index of the same synthetic rollout.
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { imageFor, loadPanelState, panelState } from "../../plugin/src/adapters/codex/panel.ts";
import { buildIndex, imageData, readThreadHistory } from "../../plugin/src/adapters/codex/thread-index.ts";
import { threadTitle } from "../../plugin/src/adapters/codex/thread-names.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection, type Selection } from "../../plugin/src/core/selection.ts";
import { imageRevision, imageUrl, offKeys } from "../../plugin/src/panel/panel-state.ts";
import { assistant, blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

const item = (payload: object) => line("response_item", payload);
const frame = (bytes: Buffer) => ({ type: "input_image", image_url: "data:image/png;base64," + bytes.toString("base64") });

function fixture(t: TestContext, body: string) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-panel-parity-"));
  t.after(() => tmp.remove());
  const options = { sessionsDir: join(tmp.path, "sessions"), dataRoot: join(tmp.path, "data") };
  startThread(options.sessionsDir, THREAD, {}, 0, body);
  const history = readThreadHistory(options.sessionsDir, THREAD);
  const index = buildIndex(THREAD, history);
  const title = threadTitle(options.sessionsDir, THREAD, history);
  return (auto: boolean, unchecked: Selection["unchecked"] = {}) => {
    const selection = { threadId: THREAD, auto, unchecked };
    writeSelection(selection, selectionDirOf(options.dataRoot));
    const state = loadPanelState(THREAD, options);
    assert.deepEqual(state, panelState(THREAD, history, index, offKeys(index, selection), null, title, auto));
    const images = new Map(index.images.map(image => [image.id, image]));
    for (const [id, original] of index.aliases ?? []) images.set(id, original);
    for (const [id, image] of images) {
      const data = imageData(index.items!, image);
      assert.ok(data);
      for (const size of [16, 256]) {
        assert.deepEqual(imageFor(THREAD, id, size, options), {
          id, threadId: THREAD, revision: imageRevision(THREAD, image), dataUrl: imageUrl(image, data, size),
        });
      }
    }
    return state;
  };
}

test("a later upload names an earlier tool image while notes and requests stay on their own occurrences", t => {
  const check = fixture(t, turn("a") +
    line("event_msg", { type: "user_message", message: "  对比\n 两张图  " }) +
    item({ type: "message", role: "user", content: [{ type: "input_text", text: "对比两张图" }] }) +
    item({ type: "function_call", name: "inspect", arguments: '{"scene":"rain"}', call_id: "inspect" }) +
    line("event_msg", { type: "token_count", info: null }) +
    item({ type: "function_call_output", call_id: "inspect", output: [
      { type: "input_text", text: "log line\n".repeat(8192) }, frame(red),
    ] }) +
    assistant("[//]: # (cam IMG-001 深蓝雨夜｜近景)\n\n需要 IMG-001。", "a") +
    turn("b") + line("event_msg", { type: "user_message", message: "再看一次" }) +
    upload("still", "b", [["rain.png", red], ["sky.png", blue]]) +
    assistant("Please reattach IMG-003.", "b") + turn("c"));
  const state = check(false);
  assert.equal(state.title, "对比 两张图");
  assert.deepEqual(state.images.map(i => [i.name, i.search]), [
    ["rain.png", "深蓝雨夜｜近景"], ["rain.png", ""], ["sky.png", ""],
  ]);
  assert.equal(state.turnTexts["1"], '对比两张图 {"scene":"rain"} 需要 IMG-001。');
  assert.deepEqual(state.requested, ["IMG-003"]);
});

test("compaction keeps a grouped frame distinct from the same still and its recalled alias", t => {
  const clip = { type: "custom_tool_call_output", id: "clip", call_id: "video", output: [
    frame(red), { type: "input_audio", audio_url: "data:audio/wav;base64,AQID" },
  ] };
  const check = fixture(t, turn("a") + item(clip) + upload("still", "a", [["still.png", red]]) +
    line("compacted", { replacement_history: [{ ...clip, output: [frame(red)] }] }) +
    turn("b") + item({
      type: "custom_tool_call", namespace: "functions", name: "exec", call_id: "fetch",
      input: 'const r=await tools.cam_view_image({ids:["IMG-002"]});for(const p of r.content)if(p.type==="image")image(p);',
    }) +
    item({ type: "custom_tool_call_output", call_id: "fetch", output: [frame(red)] }) +
    assistant("I need IMG-003.", "b"));
  const unchecked = { "clip#0": { id: "IMG-001", at: "now" } };
  const automatic = check(true, unchecked);
  assert.deepEqual(automatic.images.map(i => [i.id, i.checked, i.grouped, i.compacted]), [
    ["IMG-001", true, true, false], ["IMG-002", false, undefined, true],
  ]);
  assert.deepEqual(automatic.requested, ["IMG-002"]);
  assert.deepEqual(automatic.fetched, ["IMG-002"]);
  assert.deepEqual(check(false, unchecked).images.map(i => [i.checked, i.replaceable]), [[false, true], [true, true]]);
});
