// Replay real full requests over synthetic rollouts. Changes are compared at
// the item level, without estimating server-side cache hits from JSON length.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { groupOriginals, SAME_SIZE } from "../../plugin/src/adapters/codex/ws-images.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

process.env.CAM_LANG = "en";
type Item = Record<string, any>;
const user = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
const reply = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const placeholder = (items: Item[], n: number): string =>
  items.find(i => i.type === "function_call_output" && i.call_id === "s" + n)!.output[0].text;

function task(root: string, pin = false) {
  const sessions = join(root, "sessions");
  const file = startThread(sessions, THREAD, {}, 0, turn("t"));
  const input: Item[] = [];
  const at = "2026-09-24T10:00:00Z";
  writeSelection({ threadId: THREAD, auto: true, unchecked: {}, autoSince: at,
    pinned: pin ? { "function_call_output:s1#0": { id: "IMG-001", at } } : {} }, root);
  function append(...items: Item[]) {
    input.push(...items);
    appendFileSync(file, items.map(item => line("response_item", item)).join(""));
  }
  append(user("Inspect the screens."));
  let count = 0;
  function screens(size = 1) {
    const call_id = "s" + (count + 1);
    const output = Array.from({ length: size }, () => {
      const n = ++count;
      const data = png(6, 6, (x, y) => [n, x, y]).toString("base64");
      return { type: "input_image", image_url: "data:image/png;base64," + data };
    });
    append({ type: "function_call", call_id, name: "screenshot", arguments: "{}" },
      { type: "function_call_output", call_id, output });
  }
  function send(turnId = "t", source = input) {
    const json = { input: source.slice() };
    const { report } = rewriteCodexInput({ json, text: JSON.stringify(json) }, THREAD, sessions, root, turnId, null);
    assert(report.auto);
    return json.input;
  }
  return { file, append, screens, send, input };
}

for (const late of [false, true]) test(`30 screenshots, late features=${late}: only new retirements change the prefix`, () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-screens-"));
  const s = task(tmp.path);
  const requests: Item[][] = [];
  for (let n = 1; n <= 30; n++) {
    s.screens();
    const sent = s.send();
    const newest = sent.findLast(i => i.type === "function_call_output")!;
    assert.equal(newest.call_id, "s" + n);
    assert.deepEqual(newest.output.at(-1), s.input.at(-1)?.output[0]);
    if (n > 1 && n !== 15 && n !== 25) assert.deepEqual(sent.slice(0, requests.at(-1)!.length), requests.at(-1));
    requests.push(sent);
    if (n === 15 && late) s.append(reply("[//]: # (cam IMG-009 screen: status | warning)"));
  }
  const original = s.input.slice();
  s.append(reply(late ? "[//]: # (cam IMG-009 corrected: screen: status | red warning)\nDone" : "Done"));
  appendFileSync(s.file, turn("next"));
  s.append(user("Change the copy."));
  const next = s.send("next");
  assert.deepEqual(s.send("t", original), requests[29]);
  const changed = requests[29].findIndex((item, i) => JSON.stringify(item) !== JSON.stringify(next[i]));
  assert.equal(next[changed].call_id, "s21");
  assert.equal(next[changed].type, "function_call_output");
  assert.match(placeholder(next, 9), /turn 1/);
  if (late) {
    assert.doesNotMatch(placeholder(next, 9), /warning/);
    assert.match(next.at(-2)!.content[0].text, /corrected: screen: status \| red warning/);
  }
});

test("an opaque file reference never moves the screenshot cutoff or its earlier notes", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-screens-"));
  const s = task(tmp.path);
  s.append({ type:"function_call", call_id:"file", name:"screenshot", arguments:"{}" },
    { type:"function_call_output", call_id:"file", output:[{ type:"input_image", file_id:"file-opaque" }] });
  for (let n=1;n<=14;n++) s.screens();
  assert.equal(findImages(s.send()).length, 15);
  s.append(reply("[//]: # (cam IMG-002 screen: status | ready)"));
  s.screens();
  const batch = s.send();
  assert.equal(findImages(batch).length, 6);
  assert.match(placeholder(batch, 1), /ready/);
  const original = placeholder(batch, 10);
  s.append(reply("[//]: # (cam IMG-011 screen: status | delayed)"));
  appendFileSync(s.file, turn("later"));
  s.append(user("Continue."));
  const later = s.send("later");
  assert.equal(placeholder(later, 1), placeholder(batch, 1));
  assert.equal(placeholder(later, 10), original);
});

test("the first omission boundary follows eligible images and whole groups, then compaction uses all corrections", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-screens-"));
  const s = task(tmp.path, true);
  s.screens();
  s.screens(12);
  s.screens(4);
  assert(s.send().some(item => item.call_id === "s2" && item.output?.length === 24));
  s.append(reply("[//]: # (cam IMG-002 screen: status | pending)"));
  s.screens();
  const before = s.send();
  assert.match(placeholder(before, 2), /pending/);
  s.append(reply("[//]: # (cam IMG-002 corrected: screen: status | complete)\n[//]: # (cam IMG-002 rated: good)"));
  s.screens();
  const after = s.send();
  assert.equal(placeholder(after, 2), placeholder(before, 2));
  assert.match(after.find(i => i.role === "assistant" && i.content[0].text.includes("corrected"))!.content[0].text, /complete/);
  const kept = [s.input[0], { type: "compaction", id: "c", encrypted_content: "opaque" }];
  appendFileSync(s.file, line("compacted", { replacement_history: kept }));
  const manifest = s.send("t", kept).find(i => i.role === "developer" && i.content[0].text.includes("IMG-002"))!;
  assert.match(manifest.content[0].text, /IMG-002.*complete.*good/);
});

test("a missing assistant reply cannot hide a late correction behind a frozen placeholder", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-screens-"));
  const s = task(tmp.path);
  s.screens(10);
  // An earlier, byte-identical correction cannot stand in for the missing one.
  s.append(reply("[//]: # (cam IMG-009 corrected: screen: status | failed)"));
  s.append(reply("[//]: # (cam IMG-009 corrected: screen: status | pending)"));
  s.screens(5);
  const correction = reply("[//]: # (cam IMG-009 corrected: screen: status | failed)");
  s.append(correction);
  appendFileSync(s.file, turn("next"));
  s.append(user("Continue."));
  const complete = s.send("next");
  const truncated = s.send("next", s.input.filter(i => i !== correction));
  assert.match(placeholder(complete, 1), /IMG-001/);
  const ninth = (items: Item[]) => items.find(i => i.type === "function_call_output")!.output[8].text;
  assert.match(ninth(complete), /pending/);
  assert.deepEqual(complete.at(-2), correction);
  assert.match(ninth(truncated), /failed/);
});

test("metadata between parallel outputs never splits them or hides a same-size WS collision", () => {
  for (const gap of [[], [{ type: "configuration_update", reasoning: { effort: "low" } },
    { type: "message", role: "developer", content: [{ type: "input_text", text: "tool update" }] }]]) {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-tool-group-"));
    const s = task(tmp.path);
    const call = (call_id: string) => ({ type: "function_call", call_id, name: "screenshot", arguments: "{}" });
    const result = (call_id: string, red: number) => ({ type: "function_call_output", call_id, output: [{
      type: "input_image", image_url: "data:image/png;base64," + png(4, 4, () => [red, 0, 0]).toString("base64"),
    }] });
    s.append(call("a"), call("b"), result("a", 1), ...gap, result("b", 2));
    const sent = s.send();
    assert.deepEqual(sent.slice(4, -2), gap);
    assert.equal(sent.at(-2)!.call_id, "b");
    assert.equal(sent.at(-1)!.role, "developer");
    assert.deepEqual(groupOriginals(sent, findImages(sent)), { reason: SAME_SIZE });
    assert.deepEqual(groupOriginals(sent, findImages(sent), "replay"), { input: sent });
  }
});
