// Counterfactual for full requests only. A delta cannot edit the screenshot
// preceding a log. Charge a full WS replacement at every such change.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rewriteBody, shownNotes } from "../../plugin/src/adapters/codex/engine.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { rewriteItems } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
import { wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { fetchToolFor } from "../../plugin/src/mcp-core.ts";
import { capacityPng } from "./eval-v20-capacity.ts";
import { followups } from "./eval-v20-followups.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { relative } from "./eval-v20-upload.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string, any>;
// Expose prices for the two rendered requests, never the script or the
// assistant's next response. The counterfactual can only omit this screenshot.
export type ExitQuote = { spent: number; now: number; warm: number; cold: number; deferred: number };
type Arm = "native" | "current" | "single" | "early" | "guarded" | ((quote: ExitQuote) => boolean);
export type Scene = {
  name: string; prompt: string; action: string; image: number; logs: number[];
  questions: string[]; tail: number; returnAfter?: boolean; needAtLog?: number;
  pinned?: boolean; noNote?: boolean; imageScale?: number;
  // Offline only. Observe the FINAL feature line timing and constrain
  // voluntary changes to independently scheduled full requests.
  finalNote?: boolean; fullLogs?: number[];
  fixture?: { context: string; files: { file: string; text: string }[]; summary: string };
};
const call = (name: string, call_id: string, args: object) =>
  ({ type: "function_call", name, call_id, arguments: JSON.stringify(args) });
const result = (call_id: string, output: string | Item[]) => ({ type: "function_call_output", call_id, output });
const picture = (data: string) => ({ type: "input_image", image_url: "data:image/png;base64," + data });
const answer = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
const key = "function_call_output:screen#0";
function tokens(item: Item, image: number) {
  let images = 0;
  const body = JSON.stringify(item, (k, v) => {
    if (k !== "image_url") return v;
    images++;
    return "";
  });
  return Math.ceil(Buffer.byteLength(body) / 4) + image * images;
}

// The observed log must still be NEW. Retiring before a large *next*
// response using that response's size would give the policy a look ahead.
function tryEarly(raw: Item[], sent: Item[], previous: Item[], sessions: string, image: number, arm: Arm, allowUnnoted = false) {
  const newest = raw.at(-1)!;
  if (newest.type !== "function_call_output" || typeof newest.output !== "string" ||
    previous.at(-1)?.call_id !== newest.call_id ||
    previous.at(-1)?.name !== "read_log") return;
  const refs = findImages(raw);
  const ref = refs[0];
  if (refs.length !== 1 || ref.key !== key || !ref.replaceable || ref.kind !== "tool" ||
    raw[ref.item - 1]?.name !== "screenshot" || !ref.base64Chars ||
    !findImages(previous).some(r => r.key === key && r.contentId === ref.contentId)) return;
  const logBytes = (arm !== "single" ? raw.slice(ref.item + 1) : [newest]).reduce((n, item) =>
    n + (item.type === "function_call_output" && typeof item.output === "string" ? Buffer.byteLength(item.output) : 0), 0);
  if (typeof arm !== "function" && logBytes < 4 * 2 * image) return;
  // Old logs have already been cached. They make a late rewrite more
  // expensive, not more valuable. Require a substantial *new* result.
  const fresh = Buffer.byteLength(newest.output);
  if (arm === "guarded" && (fresh < image * 4 || fresh * 2 < logBytes - fresh)) return;
  const idx = loadRequestIndex(sessions, THREAD, raw, "t1");
  const im = idx.byKey.get(key);
  if (!idx.requestTurn || idx.requestAmbiguous || idx.compaction || im?.turn !== 1 ||
    im.contentId !== ref.contentId || !verifiedImages(idx).available(im)) return;
  const notes = shownNotes(idx, im);
  if (!notes?.line && !allowUnnoted) return;
  const alt = rewriteItems(raw, () => ({ ...im, notes }), new Set([key]), () => null, {
    lang: "zh", features: true, featureAfterTools: true,
    auto: { currentTurn: 1, numberedScreens: true, sharedInstructions: true },
  });
  assert.equal(alt.report.replaced.length, 1);
  // All other items must remain identical, including developer instructions.
  assert.deepEqual(alt.items, sent.map(i => i.type === "function_call_output" && i.call_id === "screen"
    ? alt.items[ref.item] : i));
  return alt.items;
}

function envelope(cam: boolean) {
  const tool = fetchToolFor("zh");
  const tools = [["screenshot", "action"], ["read_log", "file"]].map(([name, field]) =>
    ({ type: "function", name, parameters: { type: "object", properties: { [field]: { type: "string" } },
      required: [field] } } as Item));
  if (cam) tools.push({ type: "function", name: tool.name, description: tool.description, parameters: tool.inputSchema });
  return { model: "offline", instructions: "Check the screenshot, inspect the logs and report the result.",
    stream: true, store: false, tools };
}

function logText(n: number) {
  const lines = [];
  for (let i = 0, size = 0; size < n * 4; i++) {
    const row = "stage=" + i + " status=ok duration=" + ((i * 61) % 970) + "ms\n";
    size += row.length;
    lines.push(row);
  }
  return lines.join("");
}

export function replayExit(arm: Arm, scene: Scene) {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-exit-"));
  const env = { CAM_DATA_DIR: process.env.CAM_DATA_DIR, CAM_LANG: process.env.CAM_LANG, CODEX_HOME: process.env.CODEX_HOME };
  try {
    Object.assign(process.env, { CAM_DATA_DIR: work.path, CAM_LANG: "zh", CODEX_HOME: work.path });
    return replay(arm, scene, work.path);
  } finally {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function replay(arm: Arm, scene: Scene, root: string) {
  const sessions = join(root, "sessions"), dir = selectionDirOf(root);
  const file = startThread(sessions, THREAD, { source: "cli" });
  const at = "2026-09-24T10:00:00Z";
  const pinned = scene.pinned ? { [key]: { id: "IMG-001", at } } : undefined;
  writeSelection({ threadId: THREAD, auto: true, autoSince: at, unchecked: {}, pinned }, dir);
  const cam = arm !== "native";
  const image = scene.image * (scene.imageScale ?? 1);
  const header = envelope(cam), base = tokens(header, 0);
  const png = capacityPng(7, scene.image <= 520 ? 152 : 240).toString("base64");
  const raw: Item[] = [];
  let previous: Item[] = [], turnId = "", step = 0, turnNo = 0, retired: Item | undefined;
  const events: LedgerEvent[] = [];
  const frames: { label: string; kind: string; common: number; ws: number; extra: number; images: number }[] = [];
  const size = (items: Item[]) => base + items.reduce((n, i) => n + tokens(i, image), 0);
  function shared(left: Item[], right: Item[]) {
    let n = 0;
    while (n < left.length && JSON.stringify(left[n]) === JSON.stringify(right[n])) n++;
    return { n, common: left.length ? size(left.slice(0, n)) : 0 };
  }
  function quote(current: Item[], changed: Item[]): ExitQuote {
    const rates = relative.base;
    const surcharge = rates.plain - rates.cached;
    const charge = (items: Item[], common: number) => size(items) * rates.plain - common * surcharge;
    const spent = ledger(events, relative).total.cost!;
    const now = charge(current, shared(previous, current).common);
    const warm = charge(changed, shared(previous, changed).common);
    const cold = charge(changed, 0);
    // If the user starts another turn after this response, both histories
    // converge to 'changed'. Count only the suffix already in hand.
    const deferred = (size(changed) - shared(current, changed).common) * surcharge;
    return { spent, now, warm, cold, deferred };
  }
  function record(item: Item) {
    raw.push(item);
    appendFileSync(file, line("response_item", item));
  }
  function user(text: string) {
    turnId = "t" + ++turnNo;
    appendFileSync(file, turn(turnId) + line("turn_context", { turn_id: turnId, disabled_plugin_ids: [] }));
    record({ type: "message", role: "user", content: [{ type: "input_text", text }] });
  }
  function render(fullLog:boolean): Item[] {
    const original = Buffer.from(JSON.stringify({ ...header, input: raw }));
    const body = cam ? rewriteBody(original, undefined, THREAD, sessions, dir, turnId).body : original;
    const { input, ...rest } = JSON.parse(body.toString());
    assert.deepEqual(rest, header);
    if (arm !== "native" && arm !== "current" && turnId === "t1" && !scene.pinned) {
      if (!retired && (scene.fullLogs===undefined || fullLog)) {
        const alt = tryEarly(raw, input, previous, sessions, image, arm, scene.finalNote);
        if (alt && (typeof arm !== "function" || arm(quote(input, alt)))) {
          retired = alt.find(i => i.call_id === "screen" && i.output);
          assert(retired);
        }
      }
      if (retired) {
        const at = input.findIndex((i: Item) => i.call_id === "screen" && i.output);
        assert(at >= 0);
        input[at] = retired;
      }
    }
    if (retired && turnId !== "t1") {
      const at=input.findIndex((i:Item)=>i.call_id==="screen"&&i.output);
      assert(at>=0);
      // The isolated early-exit rule has no live receipt. Model only its
      // display cutoff, and only if the final reply is still present.
      if(scene.finalNote&&!scene.noNote) {
        assert(input.some((i:Item)=>i.role==="assistant"&&i.content[0].text.includes("(cam IMG-001 ")));
        input[at]=retired;
      }
      assert.deepEqual(input[at],retired);
    }
    const keep = (i: Item) => i.type === "function_call" || typeof i.output === "string";
    assert.deepEqual(input.filter(keep), raw.filter(keep));
    return input;
  }
  function accept(label: string, input: Item[], output: Item[], recall = false) {
    const { n, common } = shared(previous, input);
    // New turns always start in full. Only a change within a turn forces a
    // replacement. The server has already appended the last assistant output.
    const scheduled=scene.fullLogs?.some(i=>label==="log"+i);
    const kind = raw.at(-1)!.role === "user" ? "full" : scheduled ? "scheduled" : n === previous.length ? "delta" : "replay";
    const wire = (items: Item[], incremental: boolean) => wsFrame(1, Buffer.from(JSON.stringify({
      type: "response.create", ...header, client_metadata: { thread_id: THREAD, turn_id: turnId },
      previous_response_id: incremental ? "resp_" + events.length : undefined, input: items,
    })), { masked: true, deflate: true }).length;
    const full = kind === "delta" ? 0 : wire(input, false);
    const delta = kind === "full" ? 0 : wire(input.slice(previous.length), true);
    frames.push({ label, kind, common, ws: kind === "delta" ? delta : full,
      extra: kind === "replay" ? full - delta : 0, images: findImages(input).length });
    events.push({ step, kind: recall ? "recall" : "request", attemptId: String(events.length), status: "completed",
      source: "estimate", input: size(input), cached: common, write: 0,
      bytes: bytes({ ...header, input }), output: size(output) - base });
    previous = input.concat(output);
    output.forEach(record);
  }
  function send(label: string, output: Item[], need = false) {
    step++;
    const sent = render(!!scene.fullLogs?.some(i=>label==="log"+i));
    if (!need || findImages(sent).length) return accept(label, sent, output);
    assert(cam);
    const id = "view" + step, args = { ids: ["IMG-001"] };
    accept(label, sent, [call("cam_view_image", id, args)]);
    const tool = callTool("cam_view_image", args, { threadId: THREAD, callId: id,
      "x-codex-turn-metadata": { thread_id: THREAD, turn_id: turnId } }, sessions);
    assert.equal(tool.isError, false);
    record(result(id, tool.content.map((p: Item) => p.type === "image" ? picture(p.data) : { type: "input_text", text: p.text })));
    const again = render(false);
    assert.deepEqual(again.slice(0, sent.length), sent);
    assert.deepEqual(findImages(again).map(r => r.fetchedId), ["IMG-001"]);
    assert.deepEqual(again.at(-1)!.output.at(-1), picture(png));
    accept(label + "-view", again, output, true);
  }
  if (scene.fixture) {
    assert.equal(scene.fixture.files.length, scene.logs.length);
    record({ type: "message", role: "developer", content: [{ type: "input_text", text: scene.fixture.context }] });
  }
  user(scene.prompt);
  send("start", [call("screenshot", "screen", { action: scene.action })]);
  record(result("screen", [picture(png)]));
  const feature = cam && !scene.noNote ? "[//]: # (cam IMG-001 界面: " + scene.action + ")" : "";
  const next = (i: number) => i < scene.logs.length ? call("read_log", "log" + i, {
    file: scene.fixture?.files[i].file ?? "run-" + i + ".log",
  }) : answer((scene.finalNote && feature ? feature+"\n\n" : "")+(scene.fixture?.summary ?? "All reported stages completed."));
  const note = feature && !scene.finalNote ? [answer(feature)] : [];
  send("screen", [...note, next(0)]);
  assert.equal(frames.at(-1)!.images, 1);
  for (const [i, count] of scene.logs.entries()) {
    record(result("log" + i, scene.fixture?.files[i].text ?? logText(count)));
    send("log" + i, [next(i + 1)], scene.needAtLog === i);
  }
  function review(text: string) {
    user(text);
    send("review", [answer("The requested detail appears in the preview.")], true);
  }
  scene.questions.forEach(review);
  for (let i = 1; i <= scene.tail; i++) {
    user("Rewrite the status update for team " + i + ". Keep it short.");
    send("text" + i, [answer("Team " + i + ", the run completed. All checks passed.")]);
  }
  if (scene.returnAfter) {
    review("Look back at the first screen. What color was the badge?");
    review("Which label was directly below it?");
    user("Write the final handoff.");
    send("close", [answer("Checks complete. Ready for review.")]);
  }
  const total = ledger(events, relative).total;
  // Also price a common unencoded background, to stress the cost of
  // losing the shared prefix on an extra mid-turn connection.
  const stress = (cold: boolean) => ledger(events.map((e, i) => ({ ...e, input: e.input! + 7000,
    cached: !i || (cold && ["replay","scheduled"].includes(frames[i].kind)) ? 0 : e.cached! + 7000 })), relative).total.cost!;
  return { cost: total.cost!, warm: stress(false), cold: stress(true), input: total.input!, uncached: total.uncached!, output: total.output!,
    recalls: total.recalls, http: total.bytes!, ws: frames.reduce((s, f) => s + f.ws, 0),
    replays: frames.filter(f => f.kind === "replay").length, frames: frames.map((f, i) => ({ ...events[i], ...f })) };
}

export function toolScenes(): Scene[] {
  return followups().filter(s => s.family === "tools").map(s => ({
    name: s.name, prompt: s.steps[0].prompt!, action: s.steps[1].prompt!, image: s.steps[1].imageTokens,
    logs: s.steps.filter(q => q.sameTurn).map(q => q.text), questions: s.steps.slice(2).filter(q => !q.sameTurn).map(q => q.prompt!),
    tail: 1,
  }));
}

export function exitGroups(): Record<string, Scene[]> {
  const tools = toolScenes();
  const chains: Scene[] = [
    { name: "bundle", prompt: "检查打包页面，再核对各平台的耗时。", action: "打开打包结果", image: 520,
      logs: [6000, 520, 780, 1800, 96, 77], questions: [], tail: 1 },
    { name: "renders", prompt: "Inspect the render queue and report failed jobs.", action: "Show queue", image: 960,
      logs: [280, 640, 960, 5180, 3090, 140, 120, 450], questions: [], tail: 1 },
    { name: "editions", prompt: "查看校样，再核对各版校对记录。", action: "切换到双页校样", image: 960,
      logs: [830, 890, 630, 1500, 1270, 810, 1210, 1450, 320, 530], questions: [], tail: 1 },
  ];
  return {
    tools, directText: tools.map(s => ({ ...s, questions: [] })),
    shortLog: tools.map(s => ({ ...s, logs: s.logs.map(() => 120) })),
    chain: chains, longTail: chains.map(s => ({ ...s, tail: 16 })),
    revisit: chains.map(s => ({ ...s, tail: 3, returnAfter: true })),
    inTurn: chains.map(s => ({ ...s, needAtLog: s.logs.length - 1 })),
    stop: chains.map(s => ({ ...s, tail: 0 })),
    doubleImage: chains.map(s => ({ ...s, imageScale: 2 })),
    // Fixed after adding the cumulative variant. Short repeated logs close
    // to the threshold, an abrupt stop and a same-turn visual dependency.
    mixed: [
      { name: "badges", prompt: "Look at the badges, then check each translation.", action: "Show badges",
        image: 520, logs: [430, 360, 305], questions: [], tail: 1 },
      { name: "posters", prompt: "看海报并核对导出目录。", action: "看海报缩略图",
        image: 960, logs: [550, 580, 760, 176], questions: [], tail: 0 },
      { name: "captions", prompt: "Verify timings, then match the subtitle against the screen.", action: "Play segment",
        image: 520, logs: [386, 420, 327, 82], questions: [], tail: 1, needAtLog: 3 },
    ],
    // Extra handoffs for the guarded experiment. Include a short stop and
    // an in-turn return as well as long tails and a slow trickle of results.
    handoffs: [
      { name: "receipts", prompt: "核对收据详情和税费导出结果。", action: "查看收据",
        image: 520, logs: [320, 1810, 1260, 460], questions: [], tail: 4 },
      { name: "build", prompt: "Inspect the desktop installer and check the build logs.", action: "Inspect final page",
        image: 960, logs: [621, 711, 862, 1104, 8220, 168], questions: [], tail: 2 },
      { name: "routes", prompt: "检查路线预览，再看分段用时。", action: "查看地图",
        image: 960, logs: [720, 735, 729, 780, 895, 615], questions: [], tail: 5 },
      { name: "import", prompt: "Inspect the import dialog and check for duplicate IDs.", action: "Open preview",
        image: 520, logs: [385, 710], questions: [], tail: 0 },
      { name: "tracks", prompt: "对照界面和导出轨道信息。", action: "查看轨道",
        image: 960, logs: [340, 2210, 160], questions: [], tail: 1, needAtLog: 2 },
    ],
  };
}

function summarize(scenes: Scene[], full: boolean) {
  const run = (arm: Arm) => {
    const rows = scenes.map(scene => ({ name: scene.name, ...replayExit(arm, scene) }));
    const sum = (value: (row: typeof rows[number]) => number) => rows.reduce((n, r) => n + value(r), 0);
    return { cost: sum(r => r.cost), warm: sum(r => r.warm), cold: sum(r => r.cold), recalls: sum(r => r.recalls),
      http: sum(r => r.http), ws: sum(r => r.ws), replays: sum(r => r.replays),
      extra: sum(r => r.frames.reduce((s, f) => s + f.extra, 0)), rows: full ? rows : undefined };
  };
  const native = run("native"), current = run("current"), single = run("single"), early = run("early"), guarded = run("guarded");
  const pct = (a: number, b: number) => Number((100 * (a / b - 1)).toFixed(2));
  return { currentNative: pct(current.cost, native.cost), singleNative: pct(single.cost, native.cost),
    earlyNative: pct(early.cost, native.cost), guardedNative: pct(guarded.cost, native.cost),
    guardedCurrent: pct(guarded.cost, current.cost), guarded,
    earlyCurrent: pct(early.cost, current.cost), warmNative: pct(early.warm, native.warm),
    coldNative: pct(early.cold, native.cold), coldCurrent: pct(early.cold, current.cold), native, current, single, early };
}

if (import.meta.main) {
  console.log(JSON.stringify(Object.fromEntries(Object.entries(exitGroups()).map(([name, scenes]) =>
    [name, summarize(scenes, process.argv.includes("--full"))])), null, 2));
}
