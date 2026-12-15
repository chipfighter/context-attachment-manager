// Run with node spike/src/issue33-prefix-replay.ts. No network, models or saved conversations.
// commonBytes is the UTF-8 prefix of JSON.stringify(input), including a partial final item.
// Neither that length nor the whole-item count measures provider tokens or predicted hits.
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-prefix-"));
process.env.CAM_DATA_DIR = join(tmp.path, "data");
process.env.CODEX_HOME = join(tmp.path, "codex");
process.env.CAM_LANG = "en";
const { rewriteCodexInput } = await import("../../plugin/src/adapters/codex/engine.ts");
const { findImages } = await import("../../plugin/src/adapters/protocols/openai-responses/images.ts");
const { writeSelection } = await import("../../plugin/src/core/selection.ts");
const { autoNote, autoPlaceholder, featureNote, fetchedLabel } = await import("../../plugin/src/core/words.ts");

type Item = Record<string, any>;
const text = (text: string) => ({ type: "input_text", text });
const message = (role: string, value: string) => ({ type: "message", role,
  content: [role === "assistant" ? { type: "output_text", text: value } : text(value)] });
const pair = (call_id: string, input: string, output: Item[]) => [
  { type: "custom_tool_call", namespace: "functions", name: "exec", call_id, input },
  { type: "custom_tool_call_output", call_id, output },
];
const id = (i: number) => "IMG-" + String(i + 1).padStart(3, "0");
const screenInfo = (i: number) => ({ id: id(i), name: null, label: null, kind: "tool" as const, turn: 1, width: 8, height: 8 });
const screenshots = Array.from({ length: 30 }, (_, i) => ({
  type: "input_image", image_url: "data:image/png;base64," + png(8, 8, (x, y) => [i, x, y]).toString("base64"),
}));
const initial = [message("developer", "Synthetic run"), message("user", "Inspect the screens."),
  ...screenshots.flatMap((part, i) => pair(id(i), `image(screen(${i + 1}))`, [part]))];
const fetchPair = pair("fetch", "cam_view_image()", screenshots.slice(0, 20).flatMap((part, i) => [
  text(fetchedLabel(screenInfo(i), "en")), part,
]));
const history = (items: Item[]) => items.map(item => line("response_item", item)).join("");

function kind(item: Item) {
  if (item.role !== "developer") return item.call_id ? item.type + "/" + item.call_id : item.role;
  const value = item.content[0].text;
  return value === autoNote("en") ? "autoNote" : value === featureNote("en") ? "featureNote" :
    value === "" ? "empty" : "developer";
}

function compare(first: Item[], next: Item[]) {
  const i = first.findIndex((item, n) => JSON.stringify(item) !== JSON.stringify(next[n]));
  assert(i >= 0 && i < next.length);
  const a = Buffer.from(JSON.stringify(first)), b = Buffer.from(JSON.stringify(next));
  const commonBytes = a.findIndex((byte, n) => byte !== b[n]);
  assert(commonBytes >= 0);
  return { commonItems: i, commonBytes, includesFeature: first.slice(0, i).some(item => kind(item) === "featureNote"),
    firstDifference: [kind(first[i]), kind(next[i])] };
}

function run(refetch: boolean, noteStart: 1 | 21) {
  const sessions = join(tmp.path, `sessions-${refetch}-${noteStart}`);
  const dir = join(tmp.path, "selection");
  const last = refetch ? [...initial, ...fetchPair] : initial;
  const answer = message("assistant", `[//]: # (cam ${id(noteStart - 1)}~IMG-030 screen | blue)\nDone.`);
  const followup = message("user", "Answer in one word.");
  const next = [...last, answer, followup];
  startThread(sessions, THREAD, {}, 0, turn("first") + history([...last, answer]) + turn("second") + history([followup]));
  writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoSince: "2026-09-24T10:00:00Z" }, dir);

  // resumeGroups enables both featureAfterTools and replay of WS result boundaries.
  // On the next turn no images remain, so only the feature instruction can move.
  function replay(second: boolean, resumeGroups: boolean) {
    const source = second ? next : last;
    const json = { input: structuredClone(source) };
    const { report } = rewriteCodexInput({ json, text: JSON.stringify(json) }, THREAD, sessions, dir,
      second ? "second" : "first", null, undefined, resumeGroups);
    const items = json.input;
    const kinds = items.map(kind);
    assert.equal(kinds.filter(k => k === "autoNote").length, 1);
    assert.equal(kinds.filter(k => k === "featureNote").length, 1);
    assert.equal(kinds.filter(k => k === "empty").length, !second && resumeGroups ? 10 : 0);
    assert.equal(report.featureAt, kinds.indexOf("featureNote"));
    assert.equal(report.replaced.length, second ? 30 : 20);
    assert.equal(report.copies?.length ?? 0, second && refetch ? 20 : 0);
    assert.deepEqual(findImages(items).map(r => r.contentId),
      second ? [] : findImages(source).slice(20).map(r => r.contentId));
    assert.deepEqual(items.filter(item => item.call_id).map(kind), source.filter(item => item.call_id).map(kind));
    items.forEach((item, i) => {
      if (item.type === "custom_tool_call") assert.equal(items[i + 1].call_id, item.call_id);
    });
    return items;
  }

  const before = replay(false, true), http = replay(false, false);
  const moved = replay(true, false), kept = replay(true, true);
  const payload = (items: Item[]) => items.filter(i => !["featureNote", "empty"].includes(kind(i)));
  assert.deepEqual(payload(moved), payload(kept));
  assert.deepEqual(payload(before), payload(http));
  const changed = compare(before, moved), stable = compare(before, kept), ordinary = compare(http, moved);
  assert.deepEqual(changed.firstDifference, ["autoNote", "featureNote"]);
  // Even without a new annotation the same-turn heading becomes a numbered turn.
  const screen = "custom_tool_call_output/IMG-001";
  for (const result of [stable, ordinary]) assert.deepEqual(result.firstDifference, [screen, screen]);
  assert.deepEqual([changed, stable, ordinary].map(r => r.includesFeature), [false, false, true]);
  const heading = (items: Item[]) => items.find(i => kind(i) === screen)!.output[0].text.split("\n")[0];
  assert.equal(heading(before), autoPlaceholder({ ...screenInfo(0), now: true }, "en").split("\n")[0]);
  assert.equal(heading(kept), autoPlaceholder(screenInfo(0), "en").split("\n")[0]);
  assert.notEqual(heading(before), heading(kept));
  const annotated = kept.filter(item => item.type === "custom_tool_call_output" &&
    item.output[0].text.includes("screen | blue")).length;
  assert.equal(annotated, 31 - noteStart);
  return { refetched: refetch ? 20 : 0, annotated,
    trueToFalse: changed, trueToTrue: stable, falseToFalse: ordinary };
}

// Cross refetch and annotation coverage independently to isolate the heading change.
console.log(JSON.stringify([false, true].flatMap(refetch => [run(refetch, 21), run(refetch, 1)]), null, 2));
