// #40: verify bytes leaving CAM, including items inserted into an empty input.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool, toolsFor } from "../../plugin/src/mcp-codex.ts";
import { capacityPng } from "./codex-capacity-fixture.ts";
import { line, startThread, THREAD, turn, upload } from "./testfixtures.ts";

type Item = Record<string, any>;
const reader = toolsFor("en").find(tool => tool.name === "cam_view_image")!;
const tools = [{ type: "function", name: reader.name, parameters: reader.inputSchema }];
const at = "2026-09-24T10:00:00Z";
const record = (items: Item[]) => items.map(item => line("response_item", item)).join("");
const message = (role: string, text: string) => ({ type: "message", role,
  content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] });
const bytes = Array.from({ length: 20 }, (_, i) => capacityPng(i + 1, 32));
const urls = bytes.map(data => "data:image/png;base64," + data.toString("base64"));
const part = (i: number) => ({ type: "input_image", image_url: urls[i] });
const uploaded = JSON.parse(upload("msg", "t", bytes.slice(0, 3).map((b, i) => [i + ".png", b]))).payload;
const step = (call_id: string, ...images: number[]) => [
  { type: "function_call", name: images.length ? "screen" : "status", call_id, arguments: "{}" },
  { type: "function_call_output", call_id, output: images.length ? images.map(part) : "done" },
];
const pictures = (body: Buffer) => JSON.parse(body.toString()).input.flatMap((i: Item) =>
  [i.content, i.output].flat().filter(p => p?.type === "input_image").map(p => p.image_url));

function task(t: TestContext, pre: Item[], disabled: string[] = []) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-used-images-"));
  t.after(() => tmp.remove());
  const sessions = join(tmp.path, "sessions"), dir = join(tmp.path, "selection");
  const file = startThread(sessions, THREAD, { source: "vscode" }, 0, turn("t") +
    line("turn_context", { turn_id: "t", disabled_plugin_ids: disabled }) + record(pre));
  const select = (auto: boolean, pinned = {}, unchecked = {}) =>
    writeSelection({ threadId: THREAD, auto, autoSince: at, pinned, unchecked }, dir);
  select(true);
  const append = (...items: Item[]) => appendFileSync(file, record(items));
  const compact = (replacement_history: Item[], message = "") =>
    appendFileSync(file, line("compacted", { message, replacement_history }));
  const send = (input: Item[], fields: Item = {}) =>
    rewriteBody(Buffer.from(JSON.stringify({ tools, input, ...fields })), undefined, THREAD, sessions, dir, "t");
  const fetch = (ids: string[]) => {
    const old = process.env.CAM_DATA_DIR;
    process.env.CAM_DATA_DIR = tmp.path;
    try {
      return callTool("cam_view_image", { ids }, { threadId: THREAD, turnId: "t" }, sessions)
        .content.map((p: Item) => p.type === "image" ? { type: "input_image", image_url: "data:" + p.mimeType + ";base64," + p.data }
          : { type: "input_text", text: p.text });
    } finally {
      if (old === undefined) delete process.env.CAM_DATA_DIR;
      else process.env.CAM_DATA_DIR = old;
    }
  };
  return { select, append, compact, send, fetch, file };
}

test("61 full requests after a local summary preserve IDs and deliver the last pending screenshot only once", t => {
  const pre = [uploaded, ...Array.from({ length: 8 }, (_, i) => step("s" + i, i + 3)).flat()];
  const s = task(t, pre);
  const summary = "SUMMARY";
  const kept = [{ type: "additional_tools", role: "developer" },
    ...[1, 2, 3, 4].map(n => message("developer", "dev " + n)),
    message("user", "context"), message("user", "inspect"), message("user", summary)];
  s.compact(kept, summary);
  const initial = s.send(kept);
  const input: Item[] = [...kept];
  let extra = 0;
  for (let n = 0; n < 61; n++) {
    if (n) {
      const pair = n === 7 ? step("live", 11) : step("check" + n);
      s.append(...pair);
      input.push(...pair);
    }
    const { body, report } = s.send(input);
    assert.equal(report.unknown, undefined);
    assert.equal(report.compacted.listed, 11);
    assert.equal(report.archivedImages, n ? 11 : 10);
    assert.deepEqual(report.compacted.resent, n ? [] : ["IMG-011"]);
    assert.deepEqual(pictures(body), n === 0 ? [urls[10]] : n >= 7 ? [urls[11]] : []);
    for (let i = 1; i <= 11; i++) assert(body.includes("IMG-" + String(i).padStart(3, "0")));
    extra += body.length - report.decodedBefore;
  }
  assert(extra < 61 * 8192, "bound cumulative added bytes including labels and the one pending image");
  assert.deepEqual(s.send(kept).body, initial.body);
  assert.deepEqual(pictures(s.send(pre).body), urls.slice(0, 11));
  assert.deepEqual(s.fetch(["IMG-003", "IMG-011"]).filter((p: Item) => p.image_url), [part(2), part(10)]);
});

test("explicit selection, missing reader and retained uploads take precedence over the compacted list", t => {
  const pre = [uploaded, ...step("a", 3), ...step("b", 4), message("assistant", "checked")];
  const mark = { "function_call_output:a#0": { id: "IMG-004", at } };
  const kept = [uploaded, { type: "context_compaction", id: "C" }];
  const s = task(t, pre);
  s.compact(kept);
  assert.deepEqual(pictures(s.send(kept).body), urls.slice(0, 3));
  for (const fields of [{ tools: [] }, { tool_choice: "none" }])
    assert.deepEqual(pictures(s.send(kept, fields).body), urls.slice(0, 5));
  s.select(true, mark);
  assert.deepEqual(pictures(s.send(kept).body), urls.slice(0, 4));
  s.select(false, {}, mark);
  assert.deepEqual(pictures(s.send(kept).body), [...urls.slice(0, 3), urls[4]]);
  const disabled = task(t, pre, ["codex-attachment-manager@local"]);
  disabled.compact(kept);
  // Disabling CAM cannot give permission to reconstruct the two removed tool images.
  const originalOnly = disabled.send(kept);
  assert.deepEqual(pictures(originalOnly.body), urls.slice(0, 3));
  assert.deepEqual(JSON.parse(originalOnly.body.toString()).input, kept);
});

test("summary generation never consumes a pending parallel result or a fresh fetch across two compactions", t => {
  const [a, outA] = step("a", 3), [b, outB] = step("b", 4);
  const s = task(t, [uploaded, a, b, outA, outB]);
  function compact(text: string) {
    const summary = "Progress so far:\n" + text;
    const kept = [message("user", summary)];
    s.append(message("assistant", text), { type: "reasoning", summary: [] }, message("developer", "metadata"));
    s.compact(kept, summary);
    return kept;
  }
  const first = compact("Summary one");
  const pending = s.send(first);
  assert.deepEqual(pictures(pending.body), [urls[3], urls[4]]);
  const call = { type: "function_call", name: reader.name, call_id: "read", arguments: '{"ids":["IMG-001"]}' };
  s.append(call);
  const result = { type: "function_call_output", call_id: call.call_id, output: s.fetch(["IMG-001"]) };
  s.append(result);
  const second = compact("  Summary two\n\nmore.  \n");
  const fetched = s.send(second);
  assert.deepEqual(pictures(fetched.body), [urls[0]]);
  const next = step("next");
  s.append(...next);
  assert.deepEqual(pictures(s.send([...second, ...next]).body), []);
  assert.deepEqual(s.send(first).body, pending.body);
  assert.deepEqual(s.send(second).body, fetched.body);
});

test("an older replay cannot use a conflicting, unfinished or foreign action to drop the pending group", t => {
  const s = task(t, [...step("shot", 0, 1), { ...message("assistant", "not this turn"), turn_id: "other" }]);
  const kept = [{ type: "compaction", id: "one" }];
  s.compact(kept);
  const [call, result] = step("advance");
  s.append(call, result);
  const pending = urls.slice(0, 2);
  assert.deepEqual(pictures(s.send(kept).body), pending);
  for (const change of [{ status: "in_progress" }, { status: "failed" }, { name: "other" }, { arguments: '{"n":1}' },
    { turn_id: "other" }, { internal_chat_message_metadata_passthrough: { turn_id: "other" } }])
    assert.deepEqual(pictures(s.send([...kept, { ...call, ...change }, result]).body), pending);
  assert.deepEqual(pictures(s.send([...kept, call, result]).body), []);
});

test("a disable at the summary cut applies even before the next response item is recorded", t => {
  const s = task(t, [uploaded, ...step("status")]);
  const kept = [{ type: "compaction", id: "one" }];
  s.compact(kept);
  assert.deepEqual(pictures(s.send(kept).body), []);
  appendFileSync(s.file, line("turn_context", { turn_id: "t", disabled_plugin_ids: ["codex-attachment-manager@local"] }));
  const disabled = s.send(kept);
  assert.equal(disabled.report.disabled, true);
  assert.deepEqual(JSON.parse(disabled.body.toString()).input, kept);
});
