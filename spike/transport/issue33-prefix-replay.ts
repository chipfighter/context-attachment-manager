// Run with node spike/transport/issue33-prefix-replay.ts. No network, models or saved conversations.
// commonBytes is the UTF-8 prefix of JSON.stringify(input), including a partial final item.
// Neither that length nor the whole-item count measures provider tokens or predicted hits.
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { line, startThread, THREAD, turn } from "../src/testfixtures.ts";
import { png } from "../src/testkit.ts";

using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-prefix-"));
process.env.CAM_DATA_DIR = join(tmp.path, "data");
process.env.CODEX_HOME = join(tmp.path, "codex");
process.env.CAM_LANG = "en";
const { rewriteCodexInput } = await import("../../plugin/src/adapters/codex/engine.ts");
const { WsTurn } = await import("../../plugin/src/adapters/codex/ws.ts");
const { findImages } = await import("../../plugin/src/adapters/protocols/openai-responses/images.ts");
const { writeSelection } = await import("../../plugin/src/core/selection.ts");
const { autoFeatureNote, autoNote, autoPlaceholder, featureNote, fetchedLabel } = await import("../../plugin/src/core/words.ts");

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
  return value === autoNote("en") ? "autoNote" : value === autoFeatureNote("en") || value === featureNote("en") ? "featureNote" :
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

async function run(refetch: boolean, noteStart: 1 | 21) {
  const sessions = join(tmp.path, `sessions-${refetch}-${noteStart}`);
  const dir = join(tmp.path, "selection");
  const last = refetch ? [...initial, ...fetchPair] : initial;
  const answer = message("assistant", `[//]: # (cam ${id(noteStart - 1)}~IMG-030 screen | blue)\nDone.`);
  const followup = message("user", "Answer in one word.");
  const next = [...last, answer, followup];
  startThread(sessions, THREAD, {}, 0, turn("first") + history([...last, answer]) + turn("second") + history([followup]));
  writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoSince: "2026-09-24T10:00:00Z" }, dir);

  // HTTP can replay the WS boundaries of a partially sent turn. After a
  // rollover it must still agree with ordinary HTTP on the combined instruction.
  function replay(second: boolean, resumeGroups: boolean) {
    const source: Item[] = second ? next : last;
    const json = { input: structuredClone(source) };
    const { report } = rewriteCodexInput({ json, text: JSON.stringify(json) }, THREAD, sessions, dir,
      second ? "second" : "first", null, undefined, resumeGroups);
    const items = json.input;
    const kinds = items.map(kind);
    assert.equal(kinds.filter(k => k === "autoNote").length, 0);
    assert.equal(kinds.filter(k => k === "featureNote").length, 1);
    assert.equal(kinds.filter(k => k === "empty").length, !second && resumeGroups ? 10 : 0);
    assert.equal(report.featureAt, kinds.indexOf("featureNote"));
    assert.equal(items[report.featureAt].content[0].text, autoFeatureNote("en"));
    assert.equal(items[report.featureAt - 1].call_id, id(0));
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

  async function ws(input: Item[], turn_id: string) {
    const flow = new WsTurn({ threadId: THREAD, sessionsDir: sessions, dir });
    const { data } = await flow.prepare(Buffer.from(JSON.stringify({ type: "response.create",
      client_metadata: { thread_id: THREAD, turn_id }, input })));
    return JSON.parse(data.toString()).input as Item[];
  }
  const before = replay(false, true), http = replay(false, false);
  const kept = replay(true, false);
  assert.deepEqual(replay(true, true), kept);
  assert.deepEqual(before.filter(i => kind(i) !== "empty"), http);
  assert.deepEqual(await ws(next, "second"), kept);
  // Refetching twenty equal-sized originals requires HTTP for that group.
  const prior = await ws(initial, "first");
  assert.deepEqual(before.slice(0, prior.length), prior);
  assert.equal(before.length - prior.length, refetch ? 2 : 0);
  // Isolate the title and late annotations with the same selection and tool
  // trajectory. Reconstruct the old two-note arrangement for this fixture only.
  function simulated(items: Item[], second: boolean, numbered: boolean) {
    const result = structuredClone(items.filter(i => kind(i) !== "featureNote"));
    result.splice(1, 0, message("developer", featureNote("en")), message("developer", autoNote("en")));
    const screens = result.filter(i => i.type === "custom_tool_call_output" && i.call_id !== "fetch");
    for (let i = 0; i < 20; i++) {
      const notes = second && i + 1 >= noteStart ? { line: "screen | blue", ratings: [] } : undefined;
      screens[i].output[0].text = autoPlaceholder({ ...screenInfo(i), now: !numbered && !second, notes }, "en");
    }
    return result;
  }
  const legacyNext = simulated(kept, true, true);
  const legacy = compare(simulated(before, false, false), legacyNext);
  const titleOnly = compare(simulated(before, false, true), legacyNext);
  const current = compare(before, kept);
  assert.deepEqual(current, compare(http, kept));
  const changeAt = (n: number) => Array(2).fill("custom_tool_call_output/" + id(n - 1));
  assert.deepEqual(legacy.firstDifference, changeAt(1));
  assert.deepEqual(titleOnly.firstDifference, changeAt(noteStart));
  assert.deepEqual(current.firstDifference, changeAt(21));
  assert.deepEqual(kept.at(-2), answer);
  const annotated = kept.filter(item => item.type === "custom_tool_call_output" &&
    item.output[0].text.includes("screen | blue")).length;
  assert.equal(annotated, 10);
  return { refetched: refetch ? 20 : 0, noteStart, annotated, simulatedLegacy: legacy, simulatedTitleOnly: titleOnly, current };
}

// Cross refetch and annotation coverage independently to isolate the heading change.
const runs = [];
for (const refetch of [false, true]) runs.push(await run(refetch, 21), await run(refetch, 1));
console.log(JSON.stringify(runs, null, 2));
